// Chép file bản ghi Zoom sang R2: nhận từng dòng chờ, hỏi Zoom file nào/bao nhiêu byte, HEAD R2, tải luồng đẩy
// multipart, HEAD lại, rồi ghi kết quả. Mọi lỗi thành mã ngắn trên dòng + giờ thử lại; không log URL, token, tên file.
//
// An toàn chạy lại: khoá R2 cố định theo file, `copied` không bao giờ được nhận lại, và object đã có đúng kích thước
// (tiến trình chết sau khi đẩy, trước khi ghi DB) được coi là đã chép mà không gọi Zoom lẫn không ghi R2.

import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { normalizeRecordingType, riengContentType, riengTenHienThi, type RiengLoai } from "@hnca/shared";
import { ZoomApiError, type ZoomClient } from "@hnca/zoom-client";
import type { Pool } from "pg";
import type { Logger } from "pino";
import type { RetryPolicy } from "../../config/constants.js";
import { withTransaction } from "../../db/tx.js";
import { computeNextAttempt } from "../../runtime/retry.js";
import { errorCodeOf, nextAttemptFor } from "../zoom-meetings/zoom-meetings.service.js";
import {
  claimNextFile,
  claimOverdueFiles,
  findAlertRecipients,
  insertStaffNotification,
  recordCopied,
  recordFailure,
  recordingObjectKey,
  recordZoomFacts,
  VIDEO_ZOOM_EXPIRY_ALERT_AFTER_DAYS,
  type ClaimedRecordingFile,
} from "./zoom-recording-copy.repository.js";
import {
  chosenRiengExtension,
  claimNextRiengFile,
  claimOverdueRiengFiles,
  recordRiengCopied,
  recordRiengFacts,
  recordRiengFailure,
  riengKeyOf,
  type ClaimedRiengFile,
} from "./zoom-recording-rieng.repository.js";
import type { RecordingObjectStore } from "./zoom-recording-copy.store.js";

export type RecordingZoomGateway = Pick<ZoomClient, "listRecordingFiles" | "openRecordingDownload">;

export interface ZoomRecordingCopyDeps {
  readonly pool: Pool;
  readonly zoom: RecordingZoomGateway;
  readonly store: RecordingObjectStore;
  readonly logger: Logger;
  readonly retry: RetryPolicy;
  readonly reclaimAfterMs: number;
  readonly copyTimeoutMs: number;
  readonly maxFilesPerTick: number;
}

export interface ZoomRecordingCopySummary {
  /** File vừa chép xong (tải và đẩy). */
  copied: number;
  /** File đã có sẵn trên R2 đúng kích thước nên chỉ ghi lại kết quả. */
  alreadyOnR2: number;
  /** File ghi nhận một lần lỗi (có thể thử lại hoặc lỗi cuối). */
  failed: number;
  /** Zoom báo 429: nhịp dừng sớm tới mốc này. */
  pausedUntil: Date | undefined;
}

/** Zoom giữ bản gốc 30 ngày kể từ lúc ghi xong. */
const ZOOM_RETENTION_DAYS = 30;

const CONTENT_TYPES: Readonly<Record<string, string>> = { MP4: "video/mp4", M4A: "audio/mp4", TRANSCRIPT: "text/vtt", CC: "text/vtt" };

/** Lỗi do chính job phát hiện; `code` đi thẳng vào `last_error_code`. `final` = thử lại không sửa được. */
export class RecordingCopyError extends Error {
  constructor(
    readonly code: string,
    readonly final = false,
  ) {
    super(`recording copy: ${code}`);
    this.name = "RecordingCopyError";
  }
}

function cleanStart(value: string | undefined): Date | null {
  if (value === undefined) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

interface Failure {
  readonly errorCode: string;
  /** `null` = lỗi cuối: không bao giờ được nhận lại. */
  readonly nextAttemptAt: Date | null;
}

/** Phân loại lỗi thành mã ngắn + giờ thử lại. Không bao giờ đưa chữ lỗi tự do vào mã. */
export function failureFor(error: unknown, attemptsAfter: number, retry: RetryPolicy, timedOut: boolean): Failure {
  if (error instanceof ZoomApiError && (error.status === 404 || error.status === 410)) {
    return { errorCode: "zoom_gone", nextAttemptAt: null };
  }
  if (error instanceof RecordingCopyError) {
    return { errorCode: error.code, nextAttemptAt: error.final ? null : computeNextAttempt(retry, attemptsAfter) };
  }
  if (timedOut) return { errorCode: "copy_timeout", nextAttemptAt: computeNextAttempt(retry, attemptsAfter) };
  if (error instanceof ZoomApiError) {
    return { errorCode: errorCodeOf(error), nextAttemptAt: nextAttemptFor(error, attemptsAfter, retry) };
  }
  const status = (error as { $metadata?: { httpStatusCode?: unknown } } | null)?.$metadata?.httpStatusCode;
  if (typeof status === "number") return { errorCode: `r2:http_${status}`, nextAttemptAt: computeNextAttempt(retry, attemptsAfter) };
  return { errorCode: errorCodeOf(error), nextAttemptAt: computeNextAttempt(retry, attemptsAfter) };
}

type CopyOutcome = "copied" | "already_on_r2";

async function copyOneFile(deps: ZoomRecordingCopyDeps, file: ClaimedRecordingFile, signal: AbortSignal): Promise<CopyOutcome> {
  const key = recordingObjectKey(file);
  if (!key) throw new RecordingCopyError("bad_file", true);
  const finish = (outcome: CopyOutcome): Promise<CopyOutcome> =>
    withTransaction(deps.pool, (client) => recordCopied(client, file, key)).then(() => outcome);

  // Tiến trình chết sau khi đẩy mà trước khi ghi DB: kích thước đã ghi từ lượt trước, object đã nằm trên R2.
  if (file.fileSize !== null && (await deps.store.headSize(key)) === file.fileSize) return finish("already_on_r2");

  const listing = await deps.zoom.listRecordingFiles(file.meetingUuid);
  const zoomFile = listing.files.find((candidate) => candidate.id === file.zoomFileId);
  if (!zoomFile) throw new RecordingCopyError("zoom_file_missing");
  if (zoomFile.fileSize === undefined) throw new RecordingCopyError("zoom_no_size");
  if (zoomFile.downloadUrl === undefined) throw new RecordingCopyError("zoom_no_download_url");
  const size = zoomFile.fileSize;
  await withTransaction(deps.pool, (client) =>
    recordZoomFacts(client, file.id, {
      fileSize: size,
      recordingType: normalizeRecordingType(zoomFile.recordingType),
      recordingStart: cleanStart(zoomFile.recordingStart),
    }),
  );

  if (size !== file.fileSize && (await deps.store.headSize(key)) === size) return finish("already_on_r2");

  await downloadToStore(deps, {
    downloadUrl: zoomFile.downloadUrl,
    accessToken: listing.downloadAccessToken,
    size,
    key,
    contentType: CONTENT_TYPES[file.fileType] ?? "application/octet-stream",
    signal,
  });
  return finish("copied");
}

/**
 * Loại file riêng mà `file_size` Zoom liệt kê không khớp số byte tải về được (tóm tắt AI: Zoom khai lớn hơn, không gửi
 * `Content-Length`). Với các loại này, con số Zoom khai không dùng để chốt toàn vẹn; xem `downloadBufferedToStore`.
 */
const ZOOM_SIZE_UNRELIABLE: ReadonlySet<RiengLoai> = new Set<RiengLoai>(["summary", "summary_buoc_tiep"]);

/** Trần số byte của một file tải vào bộ nhớ (`downloadBufferedToStore`); vượt trần là lỗi cuối. */
const BUFFERED_DOWNLOAD_MAX_BYTES = 16 * 1024 * 1024;

/**
 * Tải trọn một file nhỏ từ Zoom vào bộ nhớ, kiểm rồi mới đẩy lên R2; trả số byte thật. Toàn vẹn chốt bằng số byte đếm
 * được: khác 0, bằng `Content-Length` nếu Zoom có gửi, là JSON đọc được khi `validateJson`, và bằng kích thước object trên R2
 * sau khi đẩy. Không so với `file_size` Zoom liệt kê.
 */
async function downloadBufferedToStore(
  deps: ZoomRecordingCopyDeps,
  input: { downloadUrl: string; accessToken: string; key: string; contentType: string; validateJson: boolean; signal: AbortSignal },
): Promise<number> {
  const download = await deps.zoom.openRecordingDownload(input.downloadUrl, input.accessToken);
  const onAbort = (): void => void download.stream.destroy(new Error("aborted"));
  if (input.signal.aborted) onAbort();
  else input.signal.addEventListener("abort", onAbort, { once: true });
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of download.stream as AsyncIterable<Buffer | Uint8Array | string>) {
      const bytes = typeof chunk === "string" ? Buffer.from(chunk) : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      total += bytes.byteLength;
      if (total > BUFFERED_DOWNLOAD_MAX_BYTES) throw new RecordingCopyError("zoom_file_too_large", true);
      chunks.push(bytes);
    }
  } finally {
    input.signal.removeEventListener("abort", onAbort);
    download.stream.destroy();
  }
  if (total === 0) throw new RecordingCopyError("zoom_empty_body");
  if (download.contentLength !== undefined && download.contentLength !== total) throw new RecordingCopyError("zoom_size_mismatch");
  const body = Buffer.concat(chunks, total);
  if (input.validateJson) {
    try {
      JSON.parse(body.toString("utf8").replace(/^\uFEFF/, ""));
    } catch {
      throw new RecordingCopyError("zoom_bad_json");
    }
  }
  await deps.store.upload(input.key, Readable.from([body], { objectMode: false }), { contentType: input.contentType, signal: input.signal });
  if ((await deps.store.headSize(input.key)) !== total) throw new RecordingCopyError("r2_size_mismatch");
  return total;
}

/** Tải luồng từ Zoom, đẩy lên R2 và kiểm lại kích thước; lệch ở đâu ném `RecordingCopyError` mã ngắn tương ứng. */
async function downloadToStore(
  deps: ZoomRecordingCopyDeps,
  input: { downloadUrl: string; accessToken: string; size: number; key: string; contentType: string; signal: AbortSignal },
): Promise<void> {
  const download = await deps.zoom.openRecordingDownload(input.downloadUrl, input.accessToken);
  if (download.contentLength !== undefined && download.contentLength !== input.size) {
    download.stream.destroy();
    throw new RecordingCopyError("zoom_size_mismatch");
  }
  await deps.store.upload(input.key, download.stream, { contentType: input.contentType, signal: input.signal });
  if ((await deps.store.headSize(input.key)) !== input.size) throw new RecordingCopyError("r2_size_mismatch");
}

/**
 * Chép một FILE RIÊNG (tiếng từng người, timeline, chat, tóm tắt AI) sang `…/rieng/…`. Cùng luật chạy lại an toàn với
 * `copyOneFile`: khoá R2 cố định theo file, object đã có đúng kích thước thì chỉ ghi lại kết quả. Tiếng riêng tìm trong
 * `participant_audio_files` của Zoom, các loại khác trong `recording_files`.
 *
 * Loại trong `ZOOM_SIZE_UNRELIABLE` (tóm tắt AI, vài chục KB) không có kích thước tin được để đối chiếu object sẵn có, nên luôn
 * tải lại qua `downloadBufferedToStore`, ghi đè cùng khoá, và lưu số byte thật vào `file_size`.
 */
async function copyOneRiengFile(deps: ZoomRecordingCopyDeps, file: ClaimedRiengFile, signal: AbortSignal): Promise<CopyOutcome> {
  const finish = (key: string, outcome: CopyOutcome, actualSize?: number): Promise<CopyOutcome> =>
    withTransaction(deps.pool, (client) => recordRiengCopied(client, file, key, actualSize)).then(() => outcome);
  const sizeUnreliable = ZOOM_SIZE_UNRELIABLE.has(file.loai);

  // Đuôi đã lưu ⇒ khoá đã chốt từ lượt trước: kích thước đã ghi và object có thể đã nằm trên R2.
  if (!sizeUnreliable && file.fileExtension !== null && file.fileSize !== null) {
    const savedKey = riengKeyOf(file, file.fileExtension);
    if (savedKey !== null && (await deps.store.headSize(savedKey)) === file.fileSize) return finish(savedKey, "already_on_r2");
  }

  const listing = await deps.zoom.listRecordingFiles(file.meetingUuid);
  const zoomFile =
    file.loai === "tieng_rieng"
      ? listing.participantAudioFiles.find((candidate) => candidate.id === file.zoomFileId)
      : listing.files.find((candidate) => candidate.id === file.zoomFileId);
  if (!zoomFile) throw new RecordingCopyError("zoom_file_missing");
  if (zoomFile.fileSize === undefined && !sizeUnreliable) throw new RecordingCopyError("zoom_no_size");
  if (zoomFile.downloadUrl === undefined) throw new RecordingCopyError("zoom_no_download_url");
  const downloadUrl = zoomFile.downloadUrl;
  const extension = chosenRiengExtension(file, zoomFile.fileExtension);
  const key = riengKeyOf(file, extension);
  if (!key) throw new RecordingCopyError("bad_file", true);
  await withTransaction(deps.pool, (client) =>
    recordRiengFacts(client, file.id, {
      fileSize: zoomFile.fileSize ?? null,
      recordingType: "recordingType" in zoomFile ? normalizeRecordingType(zoomFile.recordingType) : null,
      recordingStart: cleanStart(zoomFile.recordingStart),
      recordingEnd: cleanStart(zoomFile.recordingEnd),
      tenHienThi: "fileName" in zoomFile ? riengTenHienThi(zoomFile.fileName) : null,
      fileExtension: extension,
    }),
  );

  if (sizeUnreliable) {
    const actualSize = await downloadBufferedToStore(deps, {
      downloadUrl,
      accessToken: listing.downloadAccessToken,
      key,
      contentType: riengContentType(extension),
      validateJson: extension === "json",
      signal,
    });
    return finish(key, "copied", actualSize);
  }

  const size = zoomFile.fileSize!;
  if (size !== file.fileSize && (await deps.store.headSize(key)) === size) return finish(key, "already_on_r2");

  await downloadToStore(deps, {
    downloadUrl,
    accessToken: listing.downloadAccessToken,
    size,
    key,
    contentType: riengContentType(extension),
    signal,
  });
  return finish(key, "copied");
}

/**
 * Chép tuần tự tối đa `maxFilesPerTick` file tới hạn. Mỗi file: giành dòng (commit ngay), chép, ghi kết quả. Lỗi một
 * file không chặn file sau; Zoom báo 429 thì dừng nhịp.
 */
export async function copyDueRecordingFiles(deps: ZoomRecordingCopyDeps): Promise<ZoomRecordingCopySummary> {
  const summary: ZoomRecordingCopySummary = { copied: 0, alreadyOnR2: 0, failed: 0, pausedUntil: undefined };
  for (let n = 0; n < deps.maxFilesPerTick; n += 1) {
    const work = await claimNextWork(deps);
    if (!work) break;
    const { file } = work;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), deps.copyTimeoutMs);
    try {
      const outcome = work.kind === "chung" ? await copyOneFile(deps, work.file, controller.signal) : await copyOneRiengFile(deps, work.file, controller.signal);
      if (outcome === "copied") summary.copied += 1;
      else summary.alreadyOnR2 += 1;
    } catch (error) {
      summary.failed += 1;
      const failure = failureFor(error, file.attempts + 1, deps.retry, controller.signal.aborted);
      await withTransaction(deps.pool, (client) =>
        work.kind === "chung" ? recordFailure(client, file.id, failure) : recordRiengFailure(client, file.id, failure),
      );
      deps.logger.warn(
        { job: "zoom_recording_copy", fileId: file.id, kind: work.kind, errorCode: failure.errorCode, attempts: file.attempts + 1, final: failure.nextAttemptAt === null },
        "zoom recording copy: chép file lỗi.",
      );
      if (error instanceof ZoomApiError && error.kind === "rate_limited" && failure.nextAttemptAt) {
        summary.pausedUntil = failure.nextAttemptAt;
        break;
      }
    } finally {
      clearTimeout(timer);
    }
  }
  return summary;
}

export type ClaimedWork =
  | { readonly kind: "chung"; readonly file: ClaimedRecordingFile }
  | { readonly kind: "rieng"; readonly file: ClaimedRiengFile };

/** File chung (bản ghi học viên xem được) trước, file riêng sau: việc đang chờ của học viên không bị file riêng chen ngang. */
export async function claimNextWork(deps: ZoomRecordingCopyDeps): Promise<ClaimedWork | undefined> {
  const chung = await withTransaction(deps.pool, (client) => claimNextFile(client, { reclaimAfterMs: deps.reclaimAfterMs }));
  if (chung) return { kind: "chung", file: chung };
  const rieng = await withTransaction(deps.pool, (client) => claimNextRiengFile(client, { reclaimAfterMs: deps.reclaimAfterMs }));
  return rieng ? { kind: "rieng", file: rieng } : undefined;
}

/** UUID cố định theo chuỗi, để thông báo cho cùng file/người nhận luôn có cùng `source_event_id` (dedupe). */
export function uuidFromString(value: string): string {
  const hex = createHash("sha256").update(value).digest("hex").slice(0, 32).split("");
  hex[12] = "5";
  hex[16] = "89ab"[Number.parseInt(hex[16]!, 16) % 4]!;
  const joined = hex.join("");
  return `${joined.slice(0, 8)}-${joined.slice(8, 12)}-${joined.slice(12, 16)}-${joined.slice(16, 20)}-${joined.slice(20, 32)}`;
}

export interface OverdueAlertSummary {
  /** File vừa được báo staff (mỗi file một lần). */
  readonly alerted: number;
  /** Chưa có ai giữ vai admin học vụ / super admin: không đánh dấu file nào là đã báo. */
  readonly noRecipients: boolean;
}

/**
 * Báo staff trong app (chuông) mỗi file chép lỗi quá `alertAfterMs`, đúng một lần mỗi file (`staff_alerted_at`).
 * Đánh dấu và thông báo cùng một transaction.
 */
export async function alertOverdueFiles(
  pool: Pool,
  options: { alertAfterMs: number; now?: () => Date },
): Promise<OverdueAlertSummary> {
  const now = options.now ?? (() => new Date());
  return withTransaction(pool, async (client) => {
    const recipients = await findAlertRecipients(client);
    if (recipients.length === 0) return { alerted: 0, noRecipients: true };
    const files = await claimOverdueFiles(client, options.alertAfterMs);
    for (const file of files) {
      // Video: Zoom đếm 30 ngày từ lúc ghi (`sessionDate` = `ngay_ghi`); dòng được tạo lúc nhập nên `createdAt` muộn hơn.
      const since = file.baiVietId !== null ? file.sessionDate : file.createdAt;
      const daysSince = Math.floor((now().getTime() - since.getTime()) / 86_400_000);
      const daysLeft = Math.max(0, ZOOM_RETENTION_DAYS - daysSince);
      const when = file.sessionDate.toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", dateStyle: "short", timeStyle: "short" });
      const notice: { type: string; title: string; body: string; data: Record<string, string | number> } =
        file.baiVietId !== null
          ? {
              type: "zoom.recording_copy_overdue",
              title: "Chưa chép được bản ghi video Tài liệu sang kho lưu trữ",
              body:
                `Bản ghi video buổi ${when} chưa chép được sau hơn 24 giờ. ` +
                `Zoom sẽ xoá bản gốc sau khoảng ${daysLeft} ngày — cần kiểm tra job chép hoặc tải tay trước hạn.`,
              data: { bai_viet_id: Number(file.baiVietId), days_left: daysLeft },
            }
          : {
              type: "zoom.recording_copy_overdue",
              title: "Chưa chép được bản ghi Zoom sang kho lưu trữ",
              body:
                `Buổi ${when} của lớp "${file.cohortTitle ?? ""}" chưa chép được bản ghi sau hơn 24 giờ. ` +
                `Zoom sẽ xoá bản gốc sau khoảng ${daysLeft} ngày — cần kiểm tra job chép hoặc tải tay trước hạn.`,
              data: { cohort_id: Number(file.cohortId), cohort_session_id: Number(file.cohortSessionId), days_left: daysLeft },
            };
      for (const userId of recipients) {
        await insertStaffNotification(client, {
          userId,
          sourceEventId: uuidFromString(`zoom-recording-copy-overdue:${file.id}`),
          ...notice,
        });
      }
    }
    const riengFiles = await claimOverdueRiengFiles(client, options.alertAfterMs, VIDEO_ZOOM_EXPIRY_ALERT_AFTER_DAYS);
    for (const file of riengFiles) {
      // Bài video: Zoom đếm 30 ngày từ lúc ghi (`sessionDate` = `ngay_ghi`), như dòng chung của bài.
      const since = file.baiVietId !== null ? file.sessionDate : file.createdAt;
      const daysSince = Math.floor((now().getTime() - since.getTime()) / 86_400_000);
      const daysLeft = Math.max(0, ZOOM_RETENTION_DAYS - daysSince);
      const when = file.sessionDate.toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", dateStyle: "short", timeStyle: "short" });
      const notice: { title: string; body: string; data: Record<string, string | number> } =
        file.baiVietId !== null
          ? {
              title: "Chưa chép được file riêng của bản ghi video Tài liệu sang kho lưu trữ",
              body:
                `Bản ghi video buổi ${when} còn file riêng (tiếng từng người, chat, tóm tắt) chưa chép xong. ` +
                `Zoom sẽ xoá bản gốc sau khoảng ${daysLeft} ngày — cần kiểm tra job chép hoặc tải tay trước hạn.`,
              data: { bai_viet_id: Number(file.baiVietId), days_left: daysLeft },
            }
          : {
              title: "Chưa chép được file riêng của bản ghi Zoom sang kho lưu trữ",
              body:
                `Buổi ${when} của lớp "${file.cohortTitle ?? ""}" còn file riêng (tiếng từng người, chat, tóm tắt) chưa chép được sau hơn 24 giờ. ` +
                `Zoom sẽ xoá bản gốc sau khoảng ${daysLeft} ngày — cần kiểm tra job chép hoặc tải tay trước hạn.`,
              data: { cohort_id: Number(file.cohortId), cohort_session_id: Number(file.cohortSessionId), days_left: daysLeft },
            };
      for (const userId of recipients) {
        await insertStaffNotification(client, {
          userId,
          sourceEventId: uuidFromString(`zoom-recording-rieng-overdue:${file.id}`),
          type: "zoom.recording_copy_overdue",
          ...notice,
        });
      }
    }
    return { alerted: files.length + riengFiles.length, noRecipients: false };
  });
}
