import { selectRecordingParts, type KhungCat } from "@hnca/shared";

/** Một dòng MP4 của buổi kèm trạng thái cắt của buổi và khung bản cắt của chính file đó (nếu có). */
export interface DongMp4CoCat {
  readonly fileId: bigint | null;
  readonly meetingUuid: string | null;
  readonly recordingType: string | null;
  readonly recordingStart: Date | null;
  readonly status: string | null;
  readonly r2Key: string | null;
  readonly catTrangThai: string | null;
  readonly duyetDauGiay: number | null;
  readonly duyetCuoiGiay: number | null;
  readonly catR2Key: string | null;
  readonly catTuGiay: number | null;
  readonly catDenGiay: number | null;
}

export interface PhanHocVien {
  readonly part: number;
  readonly meetingUuid: string;
  /** Khoá R2 học viên được nhận: bản cắt cho phần phải cắt, file gốc cho phần còn lại. */
  readonly r2Key: string;
  /** Khung giữ lại trên file gốc khi phần này dùng bản cắt; `null` = file gốc nguyên vẹn. */
  readonly khung: KhungCat | null;
}

/**
 * Các phần bản ghi học viên được xem (`.ai/DR-cat-dau-cuoi-video-buoi-hoc.md` §5.4). Chọn phần như trình phát
 * (`selectRecordingParts`), rồi:
 *   - `bo_qua`: mọi phần dùng file gốc.
 *   - `da_mo`: phần 1 dùng bản cắt khi `duyet_dau_giay > 0`, phần cuối dùng bản cắt khi `duyet_cuoi_giay` không NULL; phần
 *     lẽ ra có bản cắt mà không có dòng `zoom_video_cat_file` cho ĐÚNG file được chọn ⇒ `null` (chưa xem được), không bao
 *     giờ rơi về file gốc.
 *   - trạng thái khác hoặc không có dòng ⇒ `null`.
 * Không có MP4 nào đã chép ⇒ mảng rỗng (người gọi tự xét đang chờ hay không có).
 */
export function phanChoHocVien(rows: readonly DongMp4CoCat[]): PhanHocVien[] | null {
  const copied = rows.flatMap((row) =>
    row.status === "copied" && row.r2Key !== null && row.fileId !== null && row.meetingUuid !== null
      ? [{ id: row.fileId.toString(), meetingUuid: row.meetingUuid, recordingType: row.recordingType, recordingStart: row.recordingStart, r2Key: row.r2Key, row }]
      : [],
  );
  const parts = selectRecordingParts(copied);
  if (parts.length === 0) return [];
  const trangThai = rows[0]?.catTrangThai ?? null;
  if (trangThai === "bo_qua") {
    return parts.map((part) => ({ part: part.part, meetingUuid: part.meetingUuid, r2Key: part.r2Key, khung: null }));
  }
  if (trangThai !== "da_mo") return null;
  const gate = rows[0]!;
  const catDau = gate.duyetDauGiay !== null && gate.duyetDauGiay > 0;
  const catCuoi = gate.duyetCuoiGiay !== null;
  const byKey = new Map(copied.map((file) => [file.r2Key, file.row]));
  const result: PhanHocVien[] = [];
  for (const [index, part] of parts.entries()) {
    const phaiCat = (index === 0 && catDau) || (index === parts.length - 1 && catCuoi);
    if (!phaiCat) {
      result.push({ part: part.part, meetingUuid: part.meetingUuid, r2Key: part.r2Key, khung: null });
      continue;
    }
    const row = byKey.get(part.r2Key);
    if (!row || row.catR2Key === null || row.catTuGiay === null) return null;
    result.push({ part: part.part, meetingUuid: part.meetingUuid, r2Key: row.catR2Key, khung: { tuGiay: row.catTuGiay, denGiay: row.catDenGiay } });
  }
  return result;
}
