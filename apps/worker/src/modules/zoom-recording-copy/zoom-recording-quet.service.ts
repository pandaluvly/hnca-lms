// Quét lại danh sách file Zoom của các lượt họp đã có bản ghi (`.ai/DC-zoom-tu-luu-chat-tom-tat.md`): Zoom không gửi file
// SUMMARY trong webhook, chỉ hiện nó khi gọi `GET /meetings/{uuid}/recordings` lúc sau. Mỗi lượt quét xếp hàng file RIÊNG chưa
// có dòng (TIMELINE, CHAT, SUMMARY qua `riengLoaiOfRecordingFile`, và tiếng từng người) vào `zoom_recording_rieng`; job chép
// nhận chúng như dòng webhook xếp. Lượt quét KHÔNG BAO GIỜ thêm dòng vào `zoom_recording_files` (MP4/M4A/CC/TRANSCRIPT): bảng
// đó chỉ webhook và nút nhập video ghi, vì nó quyết video học viên xem, video Tài liệu và việc cắt video.
//
// Log chỉ chứa số và mã lỗi ngắn — không URL, token, tên file, `meeting_uuid`.

import { normalizeRecordingType, riengLoaiOfRecordingFile, riengTenHienThi, type RiengLoai } from "@hnca/shared";
import { ZoomApiError, type MeetingRecordings, type ZoomClient } from "@hnca/zoom-client";
import type { Pool } from "pg";
import type { Logger } from "pino";
import type { RetryPolicy } from "../../config/constants.js";
import { withTransaction } from "../../db/tx.js";
import { computeNextAttempt } from "../../runtime/retry.js";
import { errorCodeOf, nextAttemptFor } from "../zoom-meetings/zoom-meetings.service.js";
import { findDueQuet, openNewQuet, recordQuetClosed, recordQuetDone, recordQuetRetry, type DueQuet } from "./zoom-recording-quet.repository.js";
import { insertQuetRiengFile, type QuetRiengFileInput } from "./zoom-recording-rieng.repository.js";

export interface ZoomRecordingQuetDeps {
  readonly pool: Pool;
  readonly zoom: Pick<ZoomClient, "listRecordingFiles">;
  readonly logger: Logger;
  readonly retry: RetryPolicy;
  readonly quetSauMs: readonly number[];
  readonly maxQuetPerTick: number;
  readonly quetWindowDays: number;
  /** Đồng hồ tiêm được CHỈ để test; production dùng mặc định. */
  readonly now?: () => Date;
}

export interface ZoomRecordingQuetSummary {
  /** Lượt họp vừa mở dòng quét. */
  opened: number;
  /** Lượt quét đã gọi Zoom thành công. */
  scanned: number;
  /** File riêng vừa xếp hàng. */
  queued: number;
  /** Lượt họp Zoom không còn bản ghi: đóng, không quét nữa. */
  gone: number;
  /** Lượt quét lỗi (sẽ thử lại hoặc đã đóng vì quá hạn). */
  failed: number;
  /** Zoom báo 429: nhịp dừng sớm tới mốc này. */
  pausedUntil: Date | undefined;
}

/** Mã lỗi khi transaction xếp hàng file riêng của một lượt họp hỏng (lỗi DB); không mang chữ lỗi tự do. */
export const QUET_DB_WRITE_ERROR = "internal:db_write";

/** Mã Zoom "bản ghi không tồn tại" (đi kèm 404 hoặc 400 tuỳ endpoint). */
const ZOOM_RECORDING_NOT_EXIST_CODE = 3301;

const DAY_MS = 86_400_000;

/** Mốc quét kế tiếp sau `after`: mốc đầu tiên `mocGhi + quetSauMs[i]` còn ở tương lai; `null` nếu hết mốc. */
export function nextQuetAt(mocGhi: Date, after: Date, quetSauMs: readonly number[]): Date | null {
  for (const offset of quetSauMs) {
    const at = mocGhi.getTime() + offset;
    if (at > after.getTime()) return new Date(at);
  }
  return null;
}

/** Zoom không còn bản ghi của lượt họp: 404, 410, hoặc mã Zoom 3301. Thử lại không sửa được. */
export function isZoomRecordingGone(error: unknown): boolean {
  if (!(error instanceof ZoomApiError)) return false;
  return error.status === 404 || error.status === 410 || error.zoomCode === ZOOM_RECORDING_NOT_EXIST_CODE;
}

function cleanExtension(value: string | undefined): string | null {
  return value !== undefined && /^[a-z0-9]{1,8}$/.test(value) ? value : null;
}

function cleanSize(value: number | undefined): number | null {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function cleanTime(value: string | undefined): Date | null {
  if (value === undefined) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * File RIÊNG trong danh sách Zoom của một lượt họp, gắn chủ của lượt họp. MP4/M4A/TRANSCRIPT/CC và loại lạ bị bỏ (phân loại
 * bằng đúng hàm của webhook).
 */
export function riengFilesOfListing(quet: Pick<DueQuet, "meetingUuid" | "cohortSessionId" | "baiVietId">, listing: MeetingRecordings): QuetRiengFileInput[] {
  const chu = { cohortSessionId: quet.cohortSessionId, baiVietId: quet.baiVietId, meetingUuid: quet.meetingUuid };
  const out: QuetRiengFileInput[] = [];
  for (const file of listing.files) {
    const recordingType = normalizeRecordingType(file.recordingType);
    const loai: RiengLoai | null = riengLoaiOfRecordingFile(file.fileType, recordingType);
    if (loai === null) continue;
    out.push({
      ...chu,
      zoomFileId: file.id,
      loai,
      recordingType,
      tenHienThi: null,
      fileExtension: cleanExtension(file.fileExtension),
      fileSize: cleanSize(file.fileSize),
      recordingStart: cleanTime(file.recordingStart),
      recordingEnd: cleanTime(file.recordingEnd),
    });
  }
  for (const audio of listing.participantAudioFiles) {
    out.push({
      ...chu,
      zoomFileId: audio.id,
      loai: "tieng_rieng",
      recordingType: null,
      tenHienThi: riengTenHienThi(audio.fileName),
      fileExtension: cleanExtension(audio.fileExtension),
      fileSize: cleanSize(audio.fileSize),
      recordingStart: cleanTime(audio.recordingStart),
      recordingEnd: cleanTime(audio.recordingEnd),
    });
  }
  return out;
}

/**
 * Mở dòng quét cho lượt họp mới, rồi quét tuần tự tối đa `maxQuetPerTick` lượt họp tới hạn. Mỗi lượt: gọi Zoom, rồi MỘT
 * transaction xếp hàng file riêng chưa có dòng và dời mốc quét. Lỗi một lượt họp (gọi Zoom hay ghi DB) ghi lỗi + dời giờ cho
 * đúng lượt họp đó rồi đi tiếp lượt sau; Zoom báo 429 thì dừng nhịp. Chạy dưới advisory lock của cron chép nên không có hai
 * lượt quét cùng lúc.
 */
export async function quetDueMeetings(deps: ZoomRecordingQuetDeps): Promise<ZoomRecordingQuetSummary> {
  const now = deps.now ?? (() => new Date());
  const summary: ZoomRecordingQuetSummary = { opened: 0, scanned: 0, queued: 0, gone: 0, failed: 0, pausedUntil: undefined };
  const firstOffsetMs = deps.quetSauMs[0];
  if (firstOffsetMs === undefined || deps.maxQuetPerTick <= 0) return summary;

  summary.opened = await withTransaction(deps.pool, (client) => openNewQuet(client, { windowDays: deps.quetWindowDays, firstOffsetMs }));
  const due = await withTransaction(deps.pool, (client) => findDueQuet(client, deps.maxQuetPerTick));

  /** Lượt quét lỗi không phải 429: thử lại theo `retry`, hoặc đóng `het_han` khi đã quá hạn Zoom giữ bản ghi. */
  const retryOrExpire = async (quet: DueQuet, errorCode: string): Promise<void> => {
    if (now().getTime() >= quet.mocGhi.getTime() + deps.quetWindowDays * DAY_MS) {
      await withTransaction(deps.pool, (client) => recordQuetClosed(client, quet.meetingUuid, "het_han", errorCode));
      return;
    }
    const retryAt = computeNextAttempt(deps.retry, quet.loiLienTiep + 1);
    await withTransaction(deps.pool, (client) => recordQuetRetry(client, quet.meetingUuid, { errorCode, retryAt, countAsError: true }));
  };

  for (const quet of due) {
    let listing: MeetingRecordings;
    try {
      listing = await deps.zoom.listRecordingFiles(quet.meetingUuid);
    } catch (error) {
      if (isZoomRecordingGone(error)) {
        summary.gone += 1;
        await withTransaction(deps.pool, (client) => recordQuetClosed(client, quet.meetingUuid, "zoom_gone", null));
        continue;
      }
      summary.failed += 1;
      const errorCode = errorCodeOf(error);
      deps.logger.warn({ job: "zoom_recording_quet", errorCode, loiLienTiep: quet.loiLienTiep + 1 }, "zoom recording quét: gọi danh sách file lỗi.");
      if (error instanceof ZoomApiError && error.kind === "rate_limited") {
        const retryAt = nextAttemptFor(error, quet.loiLienTiep + 1, deps.retry);
        await withTransaction(deps.pool, (client) => recordQuetRetry(client, quet.meetingUuid, { errorCode, retryAt, countAsError: false }));
        summary.pausedUntil = retryAt;
        break;
      }
      await retryOrExpire(quet, errorCode);
      continue;
    }

    const files = riengFilesOfListing(quet, listing);
    let queued: number;
    try {
      queued = await withTransaction(deps.pool, async (client) => {
        let added = 0;
        for (const file of files) if (await insertQuetRiengFile(client, file)) added += 1;
        await recordQuetDone(client, quet.meetingUuid, nextQuetAt(quet.mocGhi, now(), deps.quetSauMs));
        return added;
      });
    } catch {
      // Transaction đã rollback: chưa dòng riêng nào được xếp. Ghi lỗi cho đúng lượt họp này để nó không bị gọi Zoom lại mỗi
      // phút và không chặn lượt họp xếp sau. Lỗi khi ghi chính dấu lỗi (DB chết hẳn) thì để nhịp hỏng như mọi lỗi DB khác.
      summary.failed += 1;
      deps.logger.warn({ job: "zoom_recording_quet", errorCode: QUET_DB_WRITE_ERROR, loiLienTiep: quet.loiLienTiep + 1 }, "zoom recording quét: xếp hàng file riêng lỗi.");
      await retryOrExpire(quet, QUET_DB_WRITE_ERROR);
      continue;
    }
    summary.scanned += 1;
    summary.queued += queued;
  }
  return summary;
}
