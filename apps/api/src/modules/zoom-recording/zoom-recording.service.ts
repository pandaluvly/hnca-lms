import { Injectable } from "@nestjs/common";
import { dichGiayChuong, selectRecordingParts } from "@hnca/shared";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { StorageService } from "../storage/storage.service";
import { VideoChaptersService, type VideoChapterDto } from "./video-chapters.service";
import { phanChoHocVien } from "./video-cat-hoc-vien";
import { ZoomRecordingRepository, type RecordingFileRow } from "./zoom-recording.repository";

/** URL R2 ký sống 300 giây: đủ để trình duyệt mở và tua, ngắn để link lộ ra ngoài chết nhanh. */
export const RECORDING_URL_TTL_SECONDS = 300;

export interface RecordingPartDto {
  part: number;
  url: string;
  expires_at: string;
}

/**
 * `ready` có ít nhất một phần; `processing` chưa phần nào xong nhưng còn dòng chép đang chờ hoặc sẽ thử lại;
 * `none` không có gì đang chờ (chưa có bản ghi, hoặc bản ghi gốc đã mất).
 */
export interface SessionRecordingDto {
  status: "ready" | "processing" | "none";
  parts: RecordingPartDto[];
  /** Chương đã duyệt, giây tính từ đầu phần 1. Chỉ có khi `ready`; còn lại là mảng rỗng. */
  chapters: VideoChapterDto[];
}

@Injectable()
export class ZoomRecordingService {
  constructor(
    private readonly repository: ZoomRecordingRepository,
    private readonly storage: StorageService,
    private readonly chapters: VideoChaptersService,
  ) {}

  /**
   * Học viên chỉ nhận bản ghi khi buổi đã qua bước cắt đầu/cuối (`phanChoHocVien`): chưa mở mà đã có MP4 chép xong ⇒
   * `processing` như đang chép. Phần đầu/cuối đã cắt dùng khoá bản cắt; chương dời theo mốc cắt đầu của phần 1.
   */
  async getStudentRecording(userId: bigint, sessionId: bigint): Promise<SessionRecordingDto> {
    const rows = await this.repository.findStudentRecordingRows(userId, sessionId);
    if (rows.length === 0) throw forbidden();
    const parts = rows[0]!.videoMo ? phanChoHocVien(rows) : hasCopiedPart(rows) ? null : [];
    if (parts === null) return { status: "processing", parts: [], chapters: [] };
    if (parts.length === 0) return waitingDto(rows);
    const signed = await this.sign(parts.map((part) => ({ part: part.part, r2Key: part.r2Key })));
    const chapters = await this.chapters.listVisible({ kind: "session", id: sessionId });
    const tuDau = parts[0]!.khung?.tuGiay ?? null;
    return {
      status: "ready",
      parts: signed,
      chapters: tuDau === null ? chapters : chapters.map((chapter) => ({ ...chapter, start_sec: dichGiayChuong(chapter.start_sec, tuDau) })),
    };
  }

  async getStaffRecording(userId: bigint, sessionId: bigint, isAdmin: boolean): Promise<SessionRecordingDto> {
    return this.toDto(sessionId, await this.repository.findStaffRecordingRows(userId, sessionId, isAdmin));
  }

  /** Chương chỉ đọc SAU khi cổng quyền trong câu lấy khoá R2 đã cho qua (`rows` khác rỗng). Staff luôn nhận file gốc. */
  private async toDto(sessionId: bigint, rows: RecordingFileRow[]): Promise<SessionRecordingDto> {
    // Không dòng nào = cổng từ chối. Không phân biệt "không có quyền" với "buổi không tồn tại".
    if (rows.length === 0) throw forbidden();
    const parts = selectRecordingParts(copiedCandidates(rows));
    if (parts.length > 0) {
      return { status: "ready", parts: await this.sign(parts), chapters: await this.chapters.listVisible({ kind: "session", id: sessionId }) };
    }
    return waitingDto(rows);
  }

  private async sign(parts: readonly { part: number; r2Key: string }[]): Promise<RecordingPartDto[]> {
    const expiresAt = new Date(Date.now() + RECORDING_URL_TTL_SECONDS * 1000).toISOString();
    return Promise.all(
      parts.map(async (part) => ({
        part: part.part,
        url: await this.storage.signDownloadUrl(part.r2Key, RECORDING_URL_TTL_SECONDS, {
          contentType: "video/mp4",
          contentDisposition: "inline",
        }),
        expires_at: expiresAt,
      })),
    );
  }
}

function forbidden(): HncaException {
  return new HncaException({ code: "FORBIDDEN", message: "Bạn không có quyền xem bản ghi buổi học này." });
}

function copiedCandidates(rows: readonly RecordingFileRow[]) {
  return rows.flatMap((row) =>
    row.status === "copied" && row.r2Key !== null && row.fileId !== null && row.meetingUuid !== null
      ? [{ id: row.fileId.toString(), meetingUuid: row.meetingUuid, recordingType: row.recordingType, recordingStart: row.recordingStart, r2Key: row.r2Key }]
      : [],
  );
}

function hasCopiedPart(rows: readonly RecordingFileRow[]): boolean {
  return selectRecordingParts(copiedCandidates(rows)).length > 0;
}

/** Chưa phần nào xem được: còn dòng chờ/đang chép/sẽ thử lại ⇒ `processing`, còn lại `none`. */
function waitingDto(rows: readonly RecordingFileRow[]): SessionRecordingDto {
  const waiting = rows.some((row) => row.status === "pending" || row.status === "copying" || row.retriable);
  return { status: waiting ? "processing" : "none", parts: [], chapters: [] };
}
