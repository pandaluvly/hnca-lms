import { Injectable } from "@nestjs/common";
import type { PrismaTransactionClient } from "../../common/database/base.repository";
import { PrismaService } from "../../common/database/prisma.service";
import type { DongMp4CoCat } from "./video-cat-hoc-vien";

type QueryClient = Pick<PrismaService, "$queryRaw" | "$queryRawUnsafe">;

/** Dòng `lop_hoc.zoom_video_cat` của một buổi; giây là số JS (NUMERIC ép `float8` trong SQL). */
export interface VideoCatRow {
  readonly cohortSessionId: bigint;
  readonly trangThai: string;
  readonly soDoanGhi: number | null;
  readonly thoiLuongDauGiay: number | null;
  readonly thoiLuongCuoiGiay: number | null;
  readonly deXuatDauGiay: number | null;
  readonly deXuatCuoiGiay: number | null;
  readonly chacChanDau: string | null;
  readonly chacChanCuoi: string | null;
  readonly cauDau: string | null;
  readonly cauCuoi: string | null;
  readonly lyDoKhongRo: string[];
  readonly duyetDauGiay: number | null;
  readonly duyetCuoiGiay: number | null;
  readonly tuDong: boolean;
  readonly duyetBoi: bigint | null;
  readonly duyetQua: string | null;
  readonly duyetLuc: Date | null;
  readonly moLuc: Date | null;
  readonly attempts: number;
  readonly lastErrorCode: string | null;
}

type RawVideoCatRow = {
  cohort_session_id: bigint;
  trang_thai: string;
  so_doan_ghi: number | null;
  thoi_luong_dau_giay: number | null;
  thoi_luong_cuoi_giay: number | null;
  de_xuat_dau_giay: number | null;
  de_xuat_cuoi_giay: number | null;
  chac_chan_dau: string | null;
  chac_chan_cuoi: string | null;
  cau_dau: string | null;
  cau_cuoi: string | null;
  ly_do_khong_ro: string[];
  duyet_dau_giay: number | null;
  duyet_cuoi_giay: number | null;
  tu_dong: boolean;
  duyet_boi: bigint | null;
  duyet_qua: string | null;
  duyet_luc: Date | null;
  mo_luc: Date | null;
  attempts: number;
  last_error_code: string | null;
};

function toVideoCatRow(row: RawVideoCatRow): VideoCatRow {
  return {
    cohortSessionId: row.cohort_session_id,
    trangThai: row.trang_thai,
    soDoanGhi: row.so_doan_ghi,
    thoiLuongDauGiay: row.thoi_luong_dau_giay,
    thoiLuongCuoiGiay: row.thoi_luong_cuoi_giay,
    deXuatDauGiay: row.de_xuat_dau_giay,
    deXuatCuoiGiay: row.de_xuat_cuoi_giay,
    chacChanDau: row.chac_chan_dau,
    chacChanCuoi: row.chac_chan_cuoi,
    cauDau: row.cau_dau,
    cauCuoi: row.cau_cuoi,
    lyDoKhongRo: row.ly_do_khong_ro,
    duyetDauGiay: row.duyet_dau_giay,
    duyetCuoiGiay: row.duyet_cuoi_giay,
    tuDong: row.tu_dong,
    duyetBoi: row.duyet_boi,
    duyetQua: row.duyet_qua,
    duyetLuc: row.duyet_luc,
    moLuc: row.mo_luc,
    attempts: row.attempts,
    lastErrorCode: row.last_error_code,
  };
}

type RawMp4Row = {
  file_id: bigint;
  meeting_uuid: string | null;
  recording_type: string | null;
  recording_start: Date | null;
  status: string;
  r2_key: string | null;
  cat_trang_thai: string;
  duyet_dau_giay: number | null;
  duyet_cuoi_giay: number | null;
  cat_r2_key: string | null;
  cat_tu_giay: number | null;
  cat_den_giay: number | null;
};

/**
 * Mọi dòng MP4 của buổi kèm trạng thái cắt của buổi và khung bản cắt (`zoom_video_cat_file`) của từng file. Không có cổng
 * quyền: người gọi phải đã qua cổng của mình (phụ đề học viên, hoặc route quản trị). Buổi không có dòng `zoom_video_cat`
 * ⇒ mảng rỗng.
 */
export async function findMp4CoCat(client: QueryClient, sessionId: bigint): Promise<DongMp4CoCat[]> {
  const rows = await client.$queryRaw<RawMp4Row[]>`
    SELECT f.id AS file_id, f.meeting_uuid, f.recording_type, f.recording_start, f.status, f.r2_key,
           vc.trang_thai AS cat_trang_thai,
           vc.duyet_dau_giay::float8 AS duyet_dau_giay,
           vc.duyet_cuoi_giay::float8 AS duyet_cuoi_giay,
           vf.r2_key AS cat_r2_key,
           vf.tu_giay::float8 AS cat_tu_giay,
           vf.den_giay::float8 AS cat_den_giay
      FROM lop_hoc.zoom_video_cat vc
      JOIN lop_hoc.zoom_recording_files f ON f.cohort_session_id = vc.cohort_session_id AND f.file_type = 'MP4'
      LEFT JOIN lop_hoc.zoom_video_cat_file vf ON vf.recording_file_id = f.id AND vf.cohort_session_id = vc.cohort_session_id
     WHERE vc.cohort_session_id = ${sessionId}
     ORDER BY f.id
  `;
  return rows.map((row) => ({
    fileId: row.file_id,
    meetingUuid: row.meeting_uuid,
    recordingType: row.recording_type,
    recordingStart: row.recording_start,
    status: row.status,
    r2Key: row.r2_key,
    catTrangThai: row.cat_trang_thai,
    duyetDauGiay: row.duyet_dau_giay,
    duyetCuoiGiay: row.duyet_cuoi_giay,
    catR2Key: row.cat_r2_key,
    catTuGiay: row.cat_tu_giay,
    catDenGiay: row.cat_den_giay,
  }));
}

/** Buổi đang chờ đúng người duyệt này trả lời "ok" trên Zalo. */
export interface ZaloChoDuyetRow {
  readonly cohortSessionId: bigint;
  readonly cohortId: bigint;
  readonly cohortCode: string;
  readonly soBuoiHoc: number;
  readonly soDoanGhi: number | null;
  readonly thoiLuongDauGiay: number | null;
  readonly thoiLuongCuoiGiay: number | null;
  readonly deXuatDauGiay: number;
  readonly deXuatCuoiGiay: number;
}

export interface GhiDuyetInput {
  readonly sessionId: bigint;
  readonly trangThaiTruoc: string;
  readonly dauGiay: number | null;
  readonly cuoiGiay: number | null;
  readonly actorId: bigint;
  readonly qua: "web" | "zalo";
  /**
   * Duyệt qua Zalo: câu UPDATE kiểm lại trong CHÍNH nó rằng đề xuất chưa đổi, buổi đã được nhắn xin duyệt tới chat này cho
   * người này, và người này còn liên kết Zalo + vai quản trị.
   */
  readonly zalo?: { readonly zaloUserId: string; readonly deXuatDauGiay: number; readonly deXuatCuoiGiay: number };
}

const VIDEO_CAT_COLUMNS = `
  cohort_session_id, trang_thai, so_doan_ghi,
  thoi_luong_dau_giay::float8 AS thoi_luong_dau_giay, thoi_luong_cuoi_giay::float8 AS thoi_luong_cuoi_giay,
  de_xuat_dau_giay::float8 AS de_xuat_dau_giay, de_xuat_cuoi_giay::float8 AS de_xuat_cuoi_giay,
  chac_chan_dau, chac_chan_cuoi, cau_dau, cau_cuoi, ly_do_khong_ro,
  duyet_dau_giay::float8 AS duyet_dau_giay, duyet_cuoi_giay::float8 AS duyet_cuoi_giay,
  tu_dong, duyet_boi, duyet_qua, duyet_luc, mo_luc, attempts, last_error_code`;

/** Điều kiện thêm của duyệt qua Zalo; `$5` = người duyệt, `$7` = zalo_user_id, `$8`/`$9` = đề xuất đã đọc. */
const ZALO_DIEU_KIEN = `
          AND de_xuat_dau_giay::float8 = $8::float8 AND de_xuat_cuoi_giay::float8 = $9::float8
          AND EXISTS (
            SELECT 1 FROM he_thong.zalo_video_cat_tin t
             WHERE t.cohort_session_id = zoom_video_cat.cohort_session_id AND t.loai IN ('xin_duyet', 'nhac_lai')
               AND t.trang_thai = 'sent' AND t.zalo_chat_id = $7 AND t.user_id = $5::bigint)
          AND EXISTS (
            SELECT 1 FROM he_thong.zalo_links zl
              JOIN he_thong.nguoi_dung u ON u.id = zl.user_id
             WHERE zl.user_id = $5::bigint AND zl.zalo_user_id = $7 AND zl.unlinked_at IS NULL AND u.is_active)
          AND EXISTS (
            SELECT 1 FROM he_thong.user_roles ur WHERE ur.user_id = $5::bigint AND ur.role IN ('academic_admin', 'super_admin'))`;

/** Đọc và duyệt việc cắt đầu/cuối video buổi học (`.ai/DR-cat-dau-cuoi-video-buoi-hoc.md` §5.3). */
@Injectable()
export class VideoCatRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findRow(sessionId: bigint, client: QueryClient = this.prisma): Promise<VideoCatRow | null> {
    const rows = await client.$queryRawUnsafe<RawVideoCatRow[]>(
      `SELECT ${VIDEO_CAT_COLUMNS} FROM lop_hoc.zoom_video_cat WHERE cohort_session_id = $1`,
      sessionId,
    );
    return rows[0] ? toVideoCatRow(rows[0]) : null;
  }

  findMp4Rows(sessionId: bigint): Promise<DongMp4CoCat[]> {
    return findMp4CoCat(this.prisma, sessionId);
  }

  /**
   * Ghi mốc duyệt trong MỘT câu UPDATE có điều kiện trạng thái đang là `trangThaiTruoc`: lệnh khác chen giữa (worker đổi
   * trạng thái, người duyệt khác) làm câu này không khớp dòng nào ⇒ `null`. Đưa dòng về `cho_cat` cho worker cắt.
   */
  async ghiDuyet(tx: PrismaTransactionClient, input: GhiDuyetInput): Promise<VideoCatRow | null> {
    const rows = await tx.$queryRawUnsafe<RawVideoCatRow[]>(
      `UPDATE lop_hoc.zoom_video_cat
          SET trang_thai = 'cho_cat', duyet_dau_giay = $3, duyet_cuoi_giay = $4, tu_dong = false,
              duyet_boi = $5, duyet_qua = $6, duyet_luc = now(), attempts = 0, next_attempt_at = NULL,
              last_error_code = NULL, staff_alerted_at = NULL, updated_at = now()
        WHERE cohort_session_id = $1 AND trang_thai = $2${input.zalo ? ZALO_DIEU_KIEN : ""}
        RETURNING ${VIDEO_CAT_COLUMNS}`,
      input.sessionId,
      input.trangThaiTruoc,
      input.dauGiay,
      input.cuoiGiay,
      input.actorId,
      input.qua,
      ...(input.zalo ? [input.zalo.zaloUserId, input.zalo.deXuatDauGiay, input.zalo.deXuatCuoiGiay] : []),
    );
    return rows[0] ? toVideoCatRow(rows[0]) : null;
  }

  /**
   * Buổi đang chờ duyệt (`cho_duyet`, có đủ hai mốc đề xuất) mà Bé Thông đã nhắn tin xin duyệt / nhắc lại TỚI CHÍNH chat
   * này cho CHÍNH người này. Người phải còn liên kết Zalo, còn hoạt động và có vai `academic_admin|super_admin`: quyền kiểm
   * ở đây, không dựa vào chữ trong tin.
   */
  async findZaloChoDuyet(actorId: bigint, zaloUserId: string): Promise<ZaloChoDuyetRow[]> {
    const rows = await this.prisma.$queryRaw<Array<{
      cohort_session_id: bigint;
      cohort_id: bigint;
      cohort_code: string;
      so_buoi_hoc: number;
      so_doan_ghi: number | null;
      thoi_luong_dau_giay: number | null;
      thoi_luong_cuoi_giay: number | null;
      de_xuat_dau_giay: number;
      de_xuat_cuoi_giay: number;
    }>>`
      SELECT vc.cohort_session_id, cs.cohort_id, c.code AS cohort_code, l.order_index AS so_buoi_hoc, vc.so_doan_ghi,
             vc.thoi_luong_dau_giay::float8 AS thoi_luong_dau_giay, vc.thoi_luong_cuoi_giay::float8 AS thoi_luong_cuoi_giay,
             vc.de_xuat_dau_giay::float8 AS de_xuat_dau_giay, vc.de_xuat_cuoi_giay::float8 AS de_xuat_cuoi_giay
        FROM lop_hoc.zoom_video_cat vc
        JOIN lop_hoc.cohort_sessions cs ON cs.id = vc.cohort_session_id
        JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id
        JOIN lop_hoc.lessons l ON l.id = cs.lesson_id
       WHERE vc.trang_thai = 'cho_duyet'
         AND vc.de_xuat_dau_giay IS NOT NULL
         AND vc.de_xuat_cuoi_giay IS NOT NULL
         AND EXISTS (
           SELECT 1 FROM he_thong.zalo_video_cat_tin t
            WHERE t.cohort_session_id = vc.cohort_session_id AND t.loai IN ('xin_duyet', 'nhac_lai')
              AND t.trang_thai = 'sent' AND t.zalo_chat_id = ${zaloUserId} AND t.user_id = ${actorId})
         AND EXISTS (
           SELECT 1 FROM he_thong.zalo_links zl
             JOIN he_thong.nguoi_dung u ON u.id = zl.user_id
            WHERE zl.user_id = ${actorId} AND zl.zalo_user_id = ${zaloUserId} AND zl.unlinked_at IS NULL AND u.is_active)
         AND EXISTS (
           SELECT 1 FROM he_thong.user_roles ur
            WHERE ur.user_id = ${actorId} AND ur.role IN ('academic_admin', 'super_admin'))
       ORDER BY vc.cohort_session_id
    `;
    return rows.map((row) => ({
      cohortSessionId: row.cohort_session_id,
      cohortId: row.cohort_id,
      cohortCode: row.cohort_code,
      soBuoiHoc: row.so_buoi_hoc,
      soDoanGhi: row.so_doan_ghi,
      thoiLuongDauGiay: row.thoi_luong_dau_giay,
      thoiLuongCuoiGiay: row.thoi_luong_cuoi_giay,
      deXuatDauGiay: row.de_xuat_dau_giay,
      deXuatCuoiGiay: row.de_xuat_cuoi_giay,
    }));
  }

  /** `cohort_id` của buổi (dựng link trang quản trị); `null` khi buổi không tồn tại. */
  async findCohortId(sessionId: bigint): Promise<bigint | null> {
    const rows = await this.prisma.$queryRaw<Array<{ cohort_id: bigint }>>`
      SELECT cohort_id FROM lop_hoc.cohort_sessions WHERE id = ${sessionId}
    `;
    return rows[0]?.cohort_id ?? null;
  }
}
