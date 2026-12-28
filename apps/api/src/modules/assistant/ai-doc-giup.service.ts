import { Inject, Injectable, Logger } from "@nestjs/common";
import { randomBytes } from "node:crypto";
import type { Prisma } from "@prisma/client";
import {
  AI_DOC_GIUP_MAX_CANH_BAO,
  AI_DOC_GIUP_SYSTEM_PROMPT,
  aiDocGiupResultSchema,
  buildAiDocGiupMessage,
  parseAiDocGiupOutput,
  type AiDocGiupResult,
  type AiDocGiupTep,
} from "@hnca/assistant";
import { PrismaService } from "../../common/database/prisma.service";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { R2Client } from "../storage/r2.client";
import { SubmissionsRepository } from "../submissions/submissions.repository";
import { storedFilesMetaSchema } from "../submissions/submissions.service";
import { ATTACHMENT_TEXT_MAX_CHARS, DOCUMENT_MAX_BYTES, prepareAssistantAttachment } from "./assistant-attachments";
import { AssistantUsageRepository } from "./assistant-usage.repository";
import { reserveAssistantUsage, usageCostUsdMicros } from "./assistant-usage-gate";
import { usageDayColumnValue, vnDateString } from "./assistant.constants";
import { describeErrorSafely } from "./assistant.logging";
import { ASSISTANT_MODEL, type AssistantGenerateResult, type AssistantModel } from "./assistant.types";

/** Trần đầu vào và trần bấm lặp (`.ai/DC-ai-ho-tro-kiem-bai.md` §6). */
export const AI_DOC_GIUP_TEXT_MAX_CHARS = 20_000;
export const AI_DOC_GIUP_MAX_FILES = 5;
export const AI_DOC_GIUP_SUBMISSION_DAILY_LIMIT = 3;

/** Seam DI: sinh mã khối ngẫu nhiên mỗi lượt. Test tiêm mã cố định để gài đúng mã vào bài nộp. */
export const AI_DOC_GIUP_TOKEN_FACTORY = Symbol("AI_DOC_GIUP_TOKEN_FACTORY");
export type AiDocGiupTokenFactory = () => string;
export const randomAiDocGiupToken: AiDocGiupTokenFactory = () => randomBytes(16).toString("hex");

/**
 * Trần 3 lượt/bài nộp/ngày VN, đếm trong bộ nhớ của tiến trình API. Không đếm ở DB vì DB không được
 * giữ dấu vết bài nộp nào đã được AI đọc (DC §7), mà `assistant_usage` không có cột bài nộp.
 * `tryReserve` kiểm và tăng trong cùng một bước đồng bộ, nên các request song song trong một tiến
 * trình không vượt trần. Giới hạn đã biết: đếm lại từ 0 khi API khởi động lại, và mỗi instance đếm
 * riêng. Trần chung 30 lượt/người/ngày và $10/ngày vẫn đếm ở DB.
 */
export class SubmissionDailyCounter {
  /**
   * Chỉ giữ số đếm của MỘT ngày (ngày mới nhất từng thấy); ngày chỉ tiến, không lùi. `day` là
   * `YYYY-MM-DD` nên so chuỗi đúng thứ tự ngày. Request mang ngày cũ hơn (bắt đầu trước nửa đêm, tới
   * đây sau) tính vào ngày hiện tại và không bỏ Map; `release` mang ngày cũ là no-op. Hai ca này chỉ
   * làm trần chặt hơn, không bao giờ cho quá trần.
   */
  private day = "";
  private counts = new Map<bigint, number>();

  constructor(private readonly limit: number) {}

  tryReserve(submissionId: bigint, day: string): boolean {
    if (day > this.day) {
      this.day = day;
      this.counts = new Map();
    }
    const used = this.counts.get(submissionId) ?? 0;
    if (used >= this.limit) return false;
    this.counts.set(submissionId, used + 1);
    return true;
  }

  release(submissionId: bigint, day: string): void {
    if (day !== this.day) return;
    this.counts.set(submissionId, Math.max(0, (this.counts.get(submissionId) ?? 0) - 1));
  }
}

interface PreparedFiles {
  tep: AiDocGiupTep[];
  canhBao: string[];
  skipped: number;
  truncated: boolean;
}

type AiDocGiupOutcome = "ok" | "unreadable" | "upstream_error" | "not_configured";

/**
 * `POST /v1/submissions/:id/ai-doc-giup` — bản soi bài cho giảng viên (`.ai/DC-ai-ho-tro-kiem-bai.md`).
 * AI chỉ đọc và đối chiếu với đề; không chấm, không ghi gì vào bài nộp hay bản chấm, không lưu bản soi.
 *
 * Thứ tự:
 *  1. Quyền: `SubmissionsRepository.findSubmissionForReview` (predicate chấm bài: trainer/mentor được
 *     gán lớp). Không có bài và không có quyền cùng trả `404 NOT_FOUND`. Bài không còn `submitted` ⇒
 *     `409 SUBMISSION_ALREADY_REVIEWED`, như chấm bài.
 *  2. Model chưa cấu hình ⇒ `502` trước khi tốn lượt nào.
 *  3. Trần 3 lượt/bài/ngày (`SubmissionDailyCounter`) ⇒ `429 AI_DOC_GIUP_SUBMISSION_DAILY_LIMIT`.
 *  4. Đọc tệp từ R2 bằng bộ đọc của Bé Thông. Tệp hỏng/lạ/quá lớn ⇒ bỏ qua, ghi `canh_bao`.
 *  5. `reserveAssistantUsage(..., "doc_bai")`: chung trần 30 lượt/người/ngày và $10/ngày với Bé Thông.
 *     Bị chặn ở bước này thì trả lại lượt của bước 3.
 *  6. Gọi model một lượt, không tool, qua `ASSISTANT_MODEL` (agy trước, Claude dự phòng). Lỗi ⇒ `502
 *     ASSISTANT_UPSTREAM_ERROR`; đầu ra sai khuôn hoặc có trường điểm ⇒ `502 AI_DOC_GIUP_UNREADABLE`.
 *     Cả hai vẫn tính lượt.
 *
 * Gửi model: đề bài, phần chữ, tệp, số lần nộp, nộp muộn, có link ngoài hay không. Không gửi họ tên,
 * email, SĐT, mã học viên, tên lớp, tên tệp do học viên đặt, nhận xét hay điểm các lần trước.
 * Log ứng dụng chỉ có số và enum, không có chữ của học viên hay id bài nộp.
 */
@Injectable()
export class AiDocGiupService {
  private readonly logger = new Logger(AiDocGiupService.name);
  private readonly perSubmission = new SubmissionDailyCounter(AI_DOC_GIUP_SUBMISSION_DAILY_LIMIT);

  constructor(
    private readonly prisma: PrismaService,
    private readonly usage: AssistantUsageRepository,
    private readonly submissions: SubmissionsRepository,
    private readonly r2: R2Client,
    @Inject(ASSISTANT_MODEL) private readonly model: AssistantModel,
    @Inject(AI_DOC_GIUP_TOKEN_FACTORY) private readonly newToken: AiDocGiupTokenFactory,
  ) {}

  async read(submissionId: bigint, actorUserId: bigint, now: Date = new Date()): Promise<AiDocGiupResult> {
    const startedAt = Date.now();
    const allowed = await this.submissions.findSubmissionForReview(submissionId, actorUserId);
    if (!allowed) throw notFound();
    if (allowed.status !== "submitted") {
      throw new HncaException({ code: "SUBMISSION_ALREADY_REVIEWED", message: "Submission is no longer awaiting review." });
    }
    const detail = await this.submissions.findStaffSubmissionDetail(submissionId, actorUserId, false);
    if (!detail) throw notFound();

    if (!this.model.isAvailable()) {
      this.log({ userId: actorUserId, outcome: "not_configured", startedAt });
      throw new HncaException({ code: "ASSISTANT_UPSTREAM_ERROR", message: "Assistant model is not configured." });
    }

    const day = vnDateString(now);
    if (!this.perSubmission.tryReserve(submissionId, day)) {
      throw new HncaException({ code: "AI_DOC_GIUP_SUBMISSION_DAILY_LIMIT", message: "This submission was read by AI too many times today." });
    }

    let pendingUsageId: bigint;
    let files: PreparedFiles;
    const canhBao: string[] = [];
    let baiLam = detail.submissionText;
    try {
      files = await this.readFiles(detail.filesMeta);
      if (baiLam !== null && Array.from(baiLam).length > AI_DOC_GIUP_TEXT_MAX_CHARS) {
        baiLam = Array.from(baiLam).slice(0, AI_DOC_GIUP_TEXT_MAX_CHARS).join("");
        files.truncated = true;
        canhBao.push(`Phần chữ của bài dài hơn ${AI_DOC_GIUP_TEXT_MAX_CHARS.toLocaleString("vi-VN")} ký tự, AI chỉ đọc phần đầu.`);
      }
      if (detail.externalUrl) canhBao.push("Bài nộp có link ngoài. AI không mở link, giảng viên tự xem.");
      canhBao.push(...files.canhBao);
      pendingUsageId = await reserveAssistantUsage(this.prisma, this.usage, actorUserId, usageDayColumnValue(now), "doc_bai");
    } catch (error) {
      this.perSubmission.release(submissionId, day);
      throw error;
    }

    const token = this.newToken();
    const deBai = Array.from(`${detail.assignment.title}\n\n${detail.assignment.promptMarkdown}`).slice(0, AI_DOC_GIUP_TEXT_MAX_CHARS).join("");
    let result: AssistantGenerateResult;
    try {
      result = await this.model.generate({
        systemPrompt: AI_DOC_GIUP_SYSTEM_PROMPT,
        messages: [{
          role: "user",
          content: buildAiDocGiupMessage({
            deBai,
            attemptNo: detail.attemptNo,
            isLate: detail.isLate,
            coLinkNgoai: detail.externalUrl !== null,
            baiLam,
            tep: files.tep,
          }, token),
        }],
        maxSteps: 1,
        tools: {},
      });
    } catch (error) {
      const { errorName, httpStatus } = describeErrorSafely(error);
      await this.usage.finalizeUsage(pendingUsageId, { steps: 0, inputTokens: 0, outputTokens: 0, costUsdMicros: 0n, outcome: "upstream_error" });
      this.log({ userId: actorUserId, outcome: "upstream_error", startedAt, files, errorName, httpStatus });
      throw new HncaException({ code: "ASSISTANT_UPSTREAM_ERROR", message: "Assistant upstream model error." });
    }

    const parsed = parseAiDocGiupOutput(result.text);
    const costUsdMicros = usageCostUsdMicros(result);
    await this.usage.finalizeUsage(pendingUsageId, {
      steps: result.steps,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      costUsdMicros,
      outcome: parsed ? "ok" : "upstream_error",
    });
    this.log({
      userId: actorUserId,
      outcome: parsed ? "ok" : "unreadable",
      startedAt,
      files,
      result,
      costUsdMicros,
    });
    if (!parsed) {
      throw new HncaException({ code: "AI_DOC_GIUP_UNREADABLE", message: "AI output did not match the expected shape." });
    }

    return aiDocGiupResultSchema.parse({
      ...parsed,
      canh_bao: [...canhBao, ...parsed.canh_bao].slice(0, AI_DOC_GIUP_MAX_CANH_BAO),
    });
  }

  /** Tệp đọc lần lượt (giữ bộ nhớ thấp); tệp nào hỏng thì bỏ qua và ghi cảnh báo, không làm hỏng cả lượt. */
  private async readFiles(filesMeta: Prisma.JsonValue | null): Promise<PreparedFiles> {
    const out: PreparedFiles = { tep: [], canhBao: [], skipped: 0, truncated: false };
    if (filesMeta === null) return out;
    const parsed = storedFilesMetaSchema.safeParse(filesMeta);
    if (!parsed.success) {
      out.canhBao.push("Không đọc được danh sách tệp của bài nộp.");
      return out;
    }
    const all = parsed.data.files;
    if (all.length > AI_DOC_GIUP_MAX_FILES) {
      out.canhBao.push(`Bài có ${all.length} tệp, AI chỉ đọc ${AI_DOC_GIUP_MAX_FILES} tệp đầu.`);
      out.skipped += all.length - AI_DOC_GIUP_MAX_FILES;
    }
    for (const [index, file] of all.slice(0, AI_DOC_GIUP_MAX_FILES).entries()) {
      const tenChoGiangVien = `Tệp ${index + 1} (${file.file_name})`;
      const skip = (lyDo: string) => {
        out.canhBao.push(`${tenChoGiangVien}: ${lyDo}`);
        out.skipped += 1;
      };
      if (Number(file.size_bytes) > DOCUMENT_MAX_BYTES) {
        skip("tệp quá lớn, AI không đọc.");
        continue;
      }
      let bytes: Uint8Array | null;
      try {
        bytes = await this.r2.getObjectPrefix(file.storage_key, DOCUMENT_MAX_BYTES + 1);
      } catch {
        skip("không tải được tệp.");
        continue;
      }
      if (bytes === null) {
        skip("không tìm thấy tệp trên kho lưu trữ.");
        continue;
      }
      if (bytes.length > DOCUMENT_MAX_BYTES) {
        skip("tệp quá lớn, AI không đọc.");
        continue;
      }
      let prepared: Awaited<ReturnType<typeof prepareAssistantAttachment>>;
      try {
        prepared = await prepareAssistantAttachment({ bytes, fileName: file.file_name });
      } catch (error) {
        const tooLarge = error instanceof HncaException && error.code === "ASSISTANT_ATTACHMENT_TOO_LARGE";
        skip(tooLarge ? "tệp quá lớn, AI không đọc." : "định dạng tệp AI không đọc được.");
        continue;
      }
      if (prepared.scannedPdf) {
        skip("PDF có vẻ là ảnh chụp, AI chưa đọc được chữ.");
        continue;
      }
      const nhan = `Tệp ${index + 1} (${prepared.extension})`;
      if (prepared.kind === "image") {
        out.tep.push({ nhan, kind: "image", image: prepared.bytes, mediaType: prepared.mime });
        continue;
      }
      const text = prepared.extractedText ?? "";
      if (text.endsWith("\n(đã cắt bớt)")) {
        out.truncated = true;
        out.canhBao.push(`${tenChoGiangVien}: dài hơn ${ATTACHMENT_TEXT_MAX_CHARS.toLocaleString("vi-VN")} ký tự, AI chỉ đọc phần đầu.`);
      }
      out.tep.push({ nhan, kind: "text", text });
    }
    return out;
  }

  private log(entry: {
    userId: bigint;
    outcome: AiDocGiupOutcome;
    startedAt: number;
    files?: PreparedFiles;
    result?: AssistantGenerateResult;
    costUsdMicros?: bigint;
    errorName?: string;
    httpStatus?: number;
  }): void {
    this.logger.log(JSON.stringify({
      feature: "ai_doc_giup",
      user_id: entry.userId.toString(),
      outcome: entry.outcome,
      files_read: entry.files?.tep.length ?? 0,
      files_skipped: entry.files?.skipped ?? 0,
      truncated: entry.files?.truncated ?? false,
      input_tokens: entry.result?.inputTokens ?? 0,
      output_tokens: entry.result?.outputTokens ?? 0,
      cost_usd: Number(entry.costUsdMicros ?? 0n) / 1_000_000,
      provider: entry.result?.provider ?? null,
      reason: entry.result?.providerReason ?? null,
      ms: Date.now() - entry.startedAt,
      error_name: entry.errorName ?? null,
      http_status: entry.httpStatus ?? null,
    }));
  }
}

function notFound(): HncaException {
  return new HncaException({ code: "NOT_FOUND", message: "Submission not found." });
}
