import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import type { ToolSet } from "ai";
import {
  STAFF_GROUP_TOOL_NAMES,
  ZALO_PRIVATE_STAFF_TOOL_NAMES,
  buildAssistantErrorCopy,
  buildSystemPrompt,
  cachGoi,
  type AssistantChannel,
} from "@hnca/assistant";
import { PrismaService } from "../../common/database/prisma.service";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { buildAssistantContext } from "./assistant-context";
import { prepareAssistantAttachment, toModelContent, type AssistantAttachmentInput, type PreparedAssistantAttachment } from "./assistant-attachments";
import { toAssistantLearner } from "./assistant-learner";
import { AssistantTurnsRepository, type AssistantTurnChannel } from "./assistant-turns.repository";
import { AssistantUsageRepository } from "./assistant-usage.repository";
import type { StaffCohortScope } from "./assistant-staff-tools.repository";
import { R2Client } from "../storage/r2.client";
import {
  ASSISTANT_MAX_STEPS,
  ASSISTANT_TURN_MAX_CHARS,
  usageDayColumnValue,
} from "./assistant.constants";
import { reserveAssistantUsage, usageCostUsdMicros } from "./assistant-usage-gate";
import { describeErrorSafely, formatAssistantLogLine } from "./assistant.logging";
import {
  ASSISTANT_MODEL,
  ASSISTANT_GROUP_TOOL_FACTORY,
  ASSISTANT_STAFF_GROUP_TOOL_FACTORY,
  ASSISTANT_TOOL_FACTORY,
  ASSISTANT_ZALO_SUBMIT_TOOL_FACTORY,
  type AssistantGenerateResult,
  type AssistantModel,
  type AssistantStream,
  type AssistantToolFactory,
  type AssistantGroupToolFactory,
  type AssistantStaffGroupToolFactory,
  type AssistantZaloSubmitToolFactory,
} from "./assistant.types";

export interface SendAssistantMessageResult {
  reply: string;
  proposedAction: { kind: "escalate_mentor"; summary: string } | null;
}

export interface ZaloPrivateAssistantOptions {
  isStaff: boolean;
  includeLearnerTools: boolean;
}

/**
 * `POST /v1/me/assistant/messages` — mục 3+5 (`.ai/DC-be-thong-web-muc-3-5.md`) + mục 4
 * (`.ai/DC-be-thong-web-muc-4.md`, 3 tool CHỈ ĐỌC: `xem_lich_hoc`/`xem_bai_tap`/`tra_cuu_tai_lieu`).
 * `proposedAction` vẫn luôn `null`. Tool ghi chỉ có `nop_bai_bang_anh` và `nop_bai_bang_link`, chỉ ghép cho học viên
 * (không phải staff) ở kênh `zalo` riêng (`.ai/DC-nop-bai-qua-zalo.md`); mọi hành động ghi khác vẫn
 * đi qua endpoint cũ (DR §4). Bộ tool đọc dựng MỖI REQUEST qua `toolFactory({ userId })`
 * (`ASSISTANT_TOOL_FACTORY`) — đóng gói actor bằng closure, không tool nào nhận tham số định danh
 * người dùng (mục 4 §2 "Zero Authority qua tool"); `assignment_id`/`cohort_id` của hai tool ghi
 * luôn được kiểm lại theo actor ở server.
 *
 * Thứ tự bắt buộc, KHÔNG đảo:
 *  0. `model.isAvailable()` — `false` (ví dụ thiếu `ANTHROPIC_API_KEY`, optional ở env schema để
 *     process vẫn boot được) ⇒ log `outcome: "not_configured"` rồi ném `502` NGAY, TRƯỚC khi mở
 *     transaction/giữ khoá/ghi bất kỳ dòng usage nào — một lỗ cấu hình không được phép tốn một
 *     trong 30 câu/ngày của học viên (`.ai/DC-be-thong-web-muc-3-5.md` §3).
 *  1. `reserveAssistantUsage` (`assistant-usage-gate.ts`, dùng chung với "AI đọc giúp") — trong MỘT
 *     transaction có khoá advisory theo `user_id` (`AssistantUsageRepository
 *     .lockUserForUsage`): đếm số câu hôm nay ⇒ đủ 30 thì `429` (không gọi model); chưa đủ thì
 *     kiểm chi phí hệ thống hôm nay ⇒ ≥ $10 thì `503` (không gọi model); còn lại thì GHI một
 *     dòng "giữ chỗ" (`insertPendingUsage`) rồi COMMIT — khoá chỉ giữ trong bước đếm+ghi-chỗ
 *     này, không giữ suốt lúc gọi LLM (điều đó sẽ serialize mọi request của cùng một người
 *     không cần thiết).
 *  2. NGOÀI transaction, trong MỘT `try` riêng CHỈ bọc lời gọi model: lỗi thì cập nhật dòng giữ
 *     chỗ thành `outcome: 'upstream_error'` (contract §7 quyết định 4: lỗi upstream VẪN tính vào
 *     30 câu), log tên class lỗi + mã HTTP nếu có (KHÔNG BAO GIỜ message/body — có thể mang câu
 *     hỏi thật của học viên), rồi ném `502 ASSISTANT_UPSTREAM_ERROR`.
 *  3. Thành công: finalize + log nằm NGOÀI `try` ở bước 2 — một lỗi ở CHÍNH bước finalize/log
 *     của đường thành công không bị `catch` của bước 2 nuốt rồi ghi đè thành `upstream_error`
 *     (điều đó vừa xoá mất bằng chứng đã tính tiền thật, vừa trả 502 cho một câu hỏi ĐÃ được
 *     trả lời). `outcome: 'step_limit'` thì trả câu
 *     `buildAssistantErrorCopy("ASSISTANT_STEP_LIMIT", cachGoi)` thay vì `result.text` (vẫn `200`, vẫn tính 1 câu +
 *     token — contract §2 hàng "chạm 6 lượt").
 *
 * Trí nhớ hội thoại (`.ai/DR-assistant-lich-su-hoi-thoai.md`): trước transaction, đọc các lượt của
   * phiên hiện tại trong luồng của request (`rieng` cho web + Zalo riêng, nhóm theo cohort/chat và người
   * đang hỏi) và đưa cho model dưới dạng `messages`; lỗi đọc không đốt một câu trong hạn mức. Chỉ khi model
 * trả lời `ok` mới ghi cặp hỏi/đáp (`AssistantTurnsRepository.appendPair`); lỗi upstream, `step_limit`
 * và kênh `telegram` không ghi gì.
 */
@Injectable()
export class AssistantService {
  private readonly logger = new Logger(AssistantService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly repo: AssistantUsageRepository,
    private readonly turns: AssistantTurnsRepository,
    @Inject(ASSISTANT_MODEL) private readonly model: AssistantModel,
    @Inject(ASSISTANT_TOOL_FACTORY) private readonly toolFactory: AssistantToolFactory,
    @Inject(ASSISTANT_GROUP_TOOL_FACTORY) private readonly groupToolFactory: AssistantGroupToolFactory = (() => ({})),
    @Inject(ASSISTANT_STAFF_GROUP_TOOL_FACTORY) private readonly staffGroupToolFactory: AssistantStaffGroupToolFactory = (() => ({})),
    private readonly r2?: R2Client,
    @Optional() @Inject(ASSISTANT_ZALO_SUBMIT_TOOL_FACTORY) private readonly zaloSubmitToolFactory: AssistantZaloSubmitToolFactory = (() => ({})),
  ) {}

  async sendMessage(
    userId: bigint,
    message: string,
    channel: AssistantChannel = "web",
    now: Date = new Date(),
    cohortId?: bigint,
    zaloChatId?: string,
    zaloPrivateOptions?: ZaloPrivateAssistantOptions,
    attachmentInput?: AssistantAttachmentInput,
    webStaffScope?: StaffCohortScope,
  ): Promise<SendAssistantMessageResult> {
    const startedAt = Date.now();
    const attachment = attachmentInput ? await prepareAssistantAttachment(attachmentInput) : undefined;

    if (!this.model.isAvailable()) {
      this.logger.log(
        formatAssistantLogLine({
          userId,
          channel,
          steps: 0,
          inputTokens: 0,
          outputTokens: 0,
          costUsdMicros: 0n,
          outcome: "not_configured",
          ms: Date.now() - startedAt,
        }),
      );
      throw new HncaException({
        code: "ASSISTANT_UPSTREAM_ERROR",
        message: "Assistant model is not configured.",
      });
    }

    const stream = this.resolveStream(userId, channel, cohortId, zaloChatId);

    // Trước transaction: lỗi đọc hồ sơ hay lịch sử không được đốt một câu trong hạn mức ngày của học viên.
    const learner = toAssistantLearner(await this.repo.findLearnerProfile(userId));
    const historyTurns = stream ? await this.turns.findCurrentSessionTurns(stream, now) : [];
    const context = buildAssistantContext(historyTurns);
    const history = context.messages;
    const latestSessionAttachment = stream ? await this.turns.findLatestSessionAttachment(stream, now) : undefined;
    const detachedLatestAttachment = await this.addLatestAttachmentContent(history, latestSessionAttachment, context.latestAttachmentMessageIndex);

    const usageDay = usageDayColumnValue(now);

    const pendingUsageId = await reserveAssistantUsage(this.prisma, this.repo, userId, usageDay, "hoi_dap");

    let result: AssistantGenerateResult;
    if (attachment?.scannedPdf) {
      result = { text: "Tệp PDF này có vẻ là ảnh chụp nên em chưa đọc được chữ. Anh/chị hãy gửi ảnh rõ từng trang để em hỗ trợ nhé.", steps: 0, inputTokens: 0, outputTokens: 0, outcome: "ok" };
    } else try {
      const systemPrompt = channel === "zalo" && zaloPrivateOptions?.isStaff
        ? buildSystemPrompt(channel, learner, {
            isStaff: true,
            includeLearnerTools: zaloPrivateOptions.includeLearnerTools,
          })
        : buildSystemPrompt(channel, learner);
      result = await this.model.generate({
        systemPrompt,
        messages: [...history, {
          role: "user",
          // If the owning historic turn fell outside the context window, attach its bytes to
          // this current turn.  Never insert it after later history as a fabricated old turn.
          content: attachment
            ? toModelContent(attachment, message)
            : detachedLatestAttachment
              ? [...(Array.isArray(detachedLatestAttachment.content) ? detachedLatestAttachment.content : []), { type: "text", text: message }]
              : message,
        }],
        maxSteps: ASSISTANT_MAX_STEPS,
        tools: this.toolsForRequest(userId, channel, cohortId, zaloChatId, zaloPrivateOptions, webStaffScope),
      });
    } catch (err) {
      const { errorName, httpStatus, errorType } = describeErrorSafely(err);
      await this.repo.finalizeUsage(pendingUsageId, {
        steps: 0,
        inputTokens: 0,
        outputTokens: 0,
        costUsdMicros: 0n,
        outcome: "upstream_error",
      });
      this.logger.log(
        formatAssistantLogLine({
          userId,
          channel,
          steps: 0,
          inputTokens: 0,
          outputTokens: 0,
          costUsdMicros: 0n,
          outcome: "upstream_error",
          ms: Date.now() - startedAt,
          errorName,
          httpStatus,
          errorType,
        }),
      );
      throw new HncaException({
        code: "ASSISTANT_UPSTREAM_ERROR",
        message: "Assistant upstream model error.",
      });
    }

    // Đường thành công — cố ý NGOÀI `try` ở trên: một lỗi ở đây (ví dụ `finalizeUsage` timeout)
    // là một 500 thật, không bị hiểu nhầm thành lỗi model.
    const costUsdMicros = usageCostUsdMicros(result);
    await this.repo.finalizeUsage(pendingUsageId, {
      steps: result.steps,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      costUsdMicros,
      outcome: result.outcome,
    });
    this.logger.log(
      formatAssistantLogLine({
        userId,
        channel,
        steps: result.steps,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        costUsdMicros,
        outcome: result.outcome,
        ms: Date.now() - startedAt,
        provider: result.provider,
        providerReason: result.providerReason,
      }),
    );

    let stored: { key: string; attachment: PreparedAssistantAttachment } | undefined;
    if (stream && result.outcome === "ok" && result.text.length > 0) {
      try {
        const appendInput = {
          askerUserId: userId,
          kenh: channel as AssistantTurnChannel,
          question: message,
          reply: result.text.slice(0, ASSISTANT_TURN_MAX_CHARS),
          now,
        };
        if (attachment) {
          const phienId = await this.turns.resolveSessionId(stream, now);
          const pending = this.prepareStoredAttachment(stream, attachment, phienId);
          await this.turns.enqueueAttachmentDeleteOutboxKey(pending.key);
          await this.putStoredAttachment(pending);
          stored = pending;
          await this.turns.appendPair(stream, {
            ...appendInput,
            phienId,
            attachment: { tepKey: pending.key, tepMime: pending.attachment.mime, tepTen: pending.attachment.fileName },
          });
        } else {
          await this.turns.appendPair(stream, appendInput);
        }
      } catch (error) {
        if (stored) await this.compensateStoredAttachment(stored.key);
        throw error;
      }
    }

    return {
      reply:
        result.outcome === "step_limit"
          ? buildAssistantErrorCopy("ASSISTANT_STEP_LIMIT", cachGoi(learner.danhXung, learner.tenGoi))
          : result.text,
      proposedAction: null,
    };
  }

  private async addLatestAttachmentContent(history: import("./assistant.types").AssistantModelMessage[], latest: import("./assistant.types").AssistantStoredTurn | undefined, ownerMessageIndex: number | undefined): Promise<import("./assistant.types").AssistantModelMessage | undefined> {
    if (!latest?.tepKey || !latest.tepTen) return undefined;
    if (!this.r2) throw new HncaException({ code: "ASSISTANT_UPSTREAM_ERROR", message: "Attachment storage is unavailable." });
    const attachment = await prepareAssistantAttachment({ bytes: await this.r2.getObject(latest.tepKey), fileName: latest.tepTen });
    const content = toModelContent(attachment, latest.noiDung);
    if (ownerMessageIndex !== undefined && history[ownerMessageIndex]?.role === "user") {
      history[ownerMessageIndex] = { role: "user", content };
      return undefined;
    }
    return { role: "user", content };
  }

  private prepareStoredAttachment(stream: AssistantStream, attachment: PreparedAssistantAttachment, phienId: string): { key: string; attachment: PreparedAssistantAttachment } {
    const ownerId = stream.phamVi === "rieng" || stream.phamVi === "giang_vien" ? stream.userId : stream.nguoiHoiId;
    return { key: `tro-ly/${ownerId}/${phienId}/${randomUUID()}.${attachment.extension}`, attachment };
  }

  private async putStoredAttachment(stored: { key: string; attachment: PreparedAssistantAttachment }): Promise<void> {
    if (!this.r2) throw new HncaException({ code: "ASSISTANT_UPSTREAM_ERROR", message: "Attachment storage is unavailable." });
    try { await this.r2.putObject(stored.key, stored.attachment.bytes, stored.attachment.mime); }
    catch { this.logger.error({ reason: "ASSISTANT_ATTACHMENT_PUT_FAILED" }); throw new HncaException({ code: "ASSISTANT_UPSTREAM_ERROR", message: "Attachment storage failed." }); }
  }

  private async compensateStoredAttachment(key: string): Promise<void> {
    if (!this.r2) return;
    try {
      const deleted = await this.r2.deleteAssistantAttachmentObjects([key]);
      if (!deleted.includes(key)) throw new Error("ASSISTANT_ATTACHMENT_DELETE_INCOMPLETE");
      await this.turns.removeAttachmentDeleteOutboxKeys([key]);
    } catch {
      this.logger.error({ reason: "ASSISTANT_ATTACHMENT_DELETE_FAILED" });
      await this.turns.enqueueAttachmentDeleteOutboxKey(key);
    }
  }

  /** Luồng lịch sử của request; `null` cho kênh không lưu lịch sử (Telegram). Workspace giảng viên trên
   * web có luồng `giang_vien` riêng, không lẫn vào luồng `rieng` học viên của cùng người. */
  private resolveStream(userId: bigint, channel: AssistantChannel, cohortId: bigint | undefined, zaloChatId: string | undefined): AssistantStream | null {
    if (channel === "telegram") return null;
    if (channel === "web_staff") return { phamVi: "giang_vien", userId };
    if (channel === "zalo_group") return { phamVi: "nhom", cohortId: this.requireGroupCohortId(cohortId), nguoiHoiId: userId };
    if (channel === "zalo_staff_group") return { phamVi: "noi_bo", zaloChatId: this.requireStaffGroupChatId(zaloChatId), nguoiHoiId: userId };
    return { phamVi: "rieng", userId };
  }

  private requireGroupCohortId(cohortId: bigint | undefined): bigint {
    if (cohortId === undefined) {
      throw new HncaException({ code: "INTERNAL_SERVER_ERROR", message: "Missing group cohort context." });
    }
    return cohortId;
  }

  private requireStaffGroupChatId(zaloChatId: string | undefined): string {
    if (!zaloChatId) throw new HncaException({ code: "INTERNAL_SERVER_ERROR", message: "Missing internal Zalo group context." });
    return zaloChatId;
  }

  private toolsForRequest(
    userId: bigint,
    channel: AssistantChannel,
    cohortId: bigint | undefined,
    zaloChatId: string | undefined,
    zaloPrivateOptions: ZaloPrivateAssistantOptions | undefined,
    webStaffScope: StaffCohortScope | undefined,
  ): ToolSet {
    if (channel === "web_staff") {
      if (!webStaffScope) throw new HncaException({ code: "INTERNAL_SERVER_ERROR", message: "Missing staff scope." });
      return this.staffGroupToolFactory({ webStaffUserId: userId, scope: webStaffScope });
    }
    if (channel === "zalo_group") return this.groupToolFactory({ cohortId: this.requireGroupCohortId(cohortId) });
    if (channel === "zalo_staff_group") return this.staffGroupToolFactory({ zaloChatId: this.requireStaffGroupChatId(zaloChatId) });
    if (channel === "zalo" && !zaloPrivateOptions?.isStaff) return { ...this.toolFactory({ userId }), ...this.zaloSubmitToolFactory({ userId, luotXacNhan: randomUUID() }) };
    if (channel !== "zalo" || !zaloPrivateOptions?.isStaff) return this.toolFactory({ userId });

    const staffTools = this.privateZaloStaffTools(this.staffGroupToolFactory({ userId }));
    return zaloPrivateOptions.includeLearnerTools ? { ...this.toolFactory({ userId }), ...staffTools } : staffTools;
  }

  private privateZaloStaffTools(staffTools: ToolSet): ToolSet {
    const staffKnowledge = staffTools[STAFF_GROUP_TOOL_NAMES.TRA_CUU_TAI_LIEU];
    const { [STAFF_GROUP_TOOL_NAMES.TRA_CUU_TAI_LIEU]: _staffKnowledge, ...otherStaffTools } = staffTools;
    return { ...otherStaffTools, [ZALO_PRIVATE_STAFF_TOOL_NAMES.TRA_CUU_TAI_LIEU]: staffKnowledge! };
  }
}
