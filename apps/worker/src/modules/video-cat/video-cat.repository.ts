// Truy cập DB của job `zoom_video_cat` (migration 081). Mỗi bước chuyển trạng thái là MỘT câu UPDATE có điều kiện trạng
// thái hiện tại, nên hai replica hay người duyệt chen giữa không ghi đè nhau. Không câu nào xoá dòng, không câu nào đặt
// `da_mo` cho buổi chưa qua bước cắt. Không câu nào ghi người duyệt (`duyet_boi`): worker không có quyền cột đó.

import type { PoolClient } from "pg";
import type { LyDoKhongRo, MucChacChan } from "@hnca/shared";

/** Mở hồ sơ cho mọi buổi có MP4 đã chép mà chưa có dòng. Trả số dòng mới. */
export async function moHoSo(client: PoolClient): Promise<number> {
  const { rowCount } = await client.query(
    `INSERT INTO lop_hoc.zoom_video_cat (cohort_session_id)
     SELECT DISTINCT f.cohort_session_id
       FROM lop_hoc.zoom_recording_files f
      WHERE f.cohort_session_id IS NOT NULL AND f.file_type = 'MP4' AND f.status = 'copied'
        AND NOT EXISTS (SELECT 1 FROM lop_hoc.zoom_video_cat c WHERE c.cohort_session_id = f.cohort_session_id)
     ON CONFLICT (cohort_session_id) DO NOTHING`,
  );
  return rowCount ?? 0;
}

/**
 * `cho_file` → `tim_moc` khi không còn file nào của buổi đang chờ chép (pending/copying/failed còn giờ thử lại) VÀ đã có
 * lời thoại Zoom (TRANSCRIPT/CC) chép xong, hoặc MP4 đã chép xong quá `choLoiThoaiMs`.
 */
export async function chuyenSangTimMoc(client: PoolClient, choLoiThoaiMs: number): Promise<number> {
  const { rowCount } = await client.query(
    `UPDATE lop_hoc.zoom_video_cat c SET trang_thai = 'tim_moc', updated_at = now()
      WHERE c.trang_thai = 'cho_file'
        AND NOT EXISTS (
          SELECT 1 FROM lop_hoc.zoom_recording_files f
           WHERE f.cohort_session_id = c.cohort_session_id AND f.file_type IN ('MP4', 'M4A', 'TRANSCRIPT', 'CC')
             AND (f.status IN ('pending', 'copying') OR (f.status = 'failed' AND f.next_attempt_at IS NOT NULL)))
        AND (
          EXISTS (
            SELECT 1 FROM lop_hoc.zoom_recording_files f
             WHERE f.cohort_session_id = c.cohort_session_id AND f.file_type IN ('TRANSCRIPT', 'CC') AND f.status = 'copied')
          OR (SELECT max(f.copied_at) FROM lop_hoc.zoom_recording_files f
               WHERE f.cohort_session_id = c.cohort_session_id AND f.file_type = 'MP4' AND f.status = 'copied')
             <= now() - make_interval(secs => $1::double precision))`,
    [choLoiThoaiMs / 1000],
  );
  return rowCount ?? 0;
}

export interface BuoiTimMoc {
  readonly sessionId: string;
  readonly sessionDate: Date;
  readonly durationMinutes: number;
}

/** Giành MỘT buổi `tim_moc` (hoặc `dang_tim` bỏ dở quá `reclaimAfterMs`) ⇒ `dang_tim`. Người gọi commit ngay. */
export async function gianhTimMoc(client: PoolClient, reclaimAfterMs: number): Promise<BuoiTimMoc | undefined> {
  const { rows } = await client.query<{ id: string; session_date: Date; duration_minutes: number }>(
    `WITH claimed AS (
       UPDATE lop_hoc.zoom_video_cat c SET trang_thai = 'dang_tim', updated_at = now()
        WHERE c.cohort_session_id = (
          SELECT x.cohort_session_id FROM lop_hoc.zoom_video_cat x
           WHERE x.trang_thai = 'tim_moc'
              OR (x.trang_thai = 'dang_tim' AND x.updated_at < now() - make_interval(secs => $1::double precision))
           ORDER BY x.cohort_session_id
           LIMIT 1
             FOR UPDATE SKIP LOCKED)
        RETURNING c.cohort_session_id)
     SELECT claimed.cohort_session_id::text AS id, cs.session_date, cs.duration_minutes
       FROM claimed JOIN lop_hoc.cohort_sessions cs ON cs.id = claimed.cohort_session_id`,
    [reclaimAfterMs / 1000],
  );
  const row = rows[0];
  return row ? { sessionId: row.id, sessionDate: row.session_date, durationMinutes: row.duration_minutes } : undefined;
}

export interface FileBuoi {
  readonly id: string;
  readonly fileType: string;
  readonly meetingUuid: string;
  readonly recordingType: string | null;
  readonly recordingStart: Date | null;
  readonly r2Key: string;
  readonly fileSize: number | null;
}

/** Các file đã chép xong của buổi (MP4 và lời thoại Zoom), để chọn phần và đọc VTT. */
export async function docFileBuoi(client: PoolClient, sessionId: string): Promise<FileBuoi[]> {
  const { rows } = await client.query<{
    id: string;
    file_type: string;
    meeting_uuid: string;
    recording_type: string | null;
    recording_start: Date | null;
    r2_key: string;
    file_size: string | null;
  }>(
    `SELECT id::text, file_type, meeting_uuid, recording_type, recording_start, r2_key, file_size::text
       FROM lop_hoc.zoom_recording_files
      WHERE cohort_session_id = $1::bigint AND file_type IN ('MP4', 'TRANSCRIPT', 'CC') AND status = 'copied' AND r2_key IS NOT NULL
      ORDER BY id`,
    [sessionId],
  );
  return rows.map((row) => ({
    id: row.id,
    fileType: row.file_type,
    meetingUuid: row.meeting_uuid,
    recordingType: row.recording_type,
    recordingStart: row.recording_start,
    r2Key: row.r2_key,
    fileSize: row.file_size === null ? null : Number(row.file_size),
  }));
}

export interface KetQuaTimMoc {
  /** `null` = không đọc được danh sách phần (lỗi trước khi chọn phần). */
  readonly soDoanGhi: number | null;
  readonly thoiLuongDauGiay: number | null;
  readonly thoiLuongCuoiGiay: number | null;
  readonly deXuatDauGiay: number | null;
  readonly deXuatCuoiGiay: number | null;
  readonly chacChanDau: MucChacChan | null;
  readonly chacChanCuoi: MucChacChan | null;
  readonly cauDau: string | null;
  readonly cauCuoi: string | null;
  readonly lyDo: readonly LyDoKhongRo[];
  /** `true` ⇒ `cho_cat` tự động với mốc đề xuất; `false` ⇒ `cho_duyet`. */
  readonly tuMo: boolean;
}

/** Ghi kết quả tìm mốc. Chỉ ghi khi dòng còn `dang_tim` (giành lại bởi lượt khác thì bỏ). Trả `true` nếu đã ghi. */
export async function ghiKetQuaTimMoc(client: PoolClient, sessionId: string, kq: KetQuaTimMoc): Promise<boolean> {
  const { rowCount } = await client.query(
    `UPDATE lop_hoc.zoom_video_cat
        SET trang_thai = CASE WHEN $11::boolean THEN 'cho_cat' ELSE 'cho_duyet' END,
            so_doan_ghi = $2, thoi_luong_dau_giay = $3, thoi_luong_cuoi_giay = $4,
            de_xuat_dau_giay = $5, de_xuat_cuoi_giay = $6, chac_chan_dau = $7, chac_chan_cuoi = $8,
            cau_dau = $9, cau_cuoi = $10, ly_do_khong_ro = $12::text[],
            tu_dong = $11::boolean,
            duyet_dau_giay = CASE WHEN $11::boolean THEN $5::numeric END,
            duyet_cuoi_giay = CASE WHEN $11::boolean THEN $6::numeric END,
            attempts = 0, next_attempt_at = NULL, last_error_code = NULL, updated_at = now()
      WHERE cohort_session_id = $1::bigint AND trang_thai = 'dang_tim'`,
    [
      sessionId,
      kq.soDoanGhi,
      kq.thoiLuongDauGiay,
      kq.thoiLuongCuoiGiay,
      kq.deXuatDauGiay,
      kq.deXuatCuoiGiay,
      kq.chacChanDau,
      kq.chacChanCuoi,
      kq.cauDau,
      kq.cauCuoi,
      kq.tuMo,
      kq.lyDo,
    ],
  );
  return (rowCount ?? 0) === 1;
}

export interface BuoiCat {
  readonly sessionId: string;
  readonly cohortId: string;
  readonly soDoanGhi: number | null;
  readonly duyetDauGiay: number | null;
  readonly duyetCuoiGiay: number | null;
  readonly attempts: number;
}

/** Giành MỘT buổi `cho_cat` tới hạn (hoặc `dang_cat` bỏ dở quá `reclaimAfterMs`) ⇒ `dang_cat`. Người gọi commit ngay. */
export async function gianhCat(client: PoolClient, reclaimAfterMs: number): Promise<BuoiCat | undefined> {
  const { rows } = await client.query<{
    id: string;
    cohort_id: string;
    so_doan_ghi: number | null;
    duyet_dau_giay: string | null;
    duyet_cuoi_giay: string | null;
    attempts: number;
  }>(
    `WITH claimed AS (
       UPDATE lop_hoc.zoom_video_cat c SET trang_thai = 'dang_cat', updated_at = now()
        WHERE c.cohort_session_id = (
          SELECT x.cohort_session_id FROM lop_hoc.zoom_video_cat x
           WHERE (x.trang_thai = 'cho_cat' AND (x.next_attempt_at IS NULL OR x.next_attempt_at <= now()))
              OR (x.trang_thai = 'dang_cat' AND x.updated_at < now() - make_interval(secs => $1::double precision))
           ORDER BY x.cohort_session_id
           LIMIT 1
             FOR UPDATE SKIP LOCKED)
        RETURNING c.cohort_session_id, c.so_doan_ghi, c.duyet_dau_giay, c.duyet_cuoi_giay, c.attempts)
     SELECT claimed.cohort_session_id::text AS id, cs.cohort_id::text AS cohort_id, claimed.so_doan_ghi,
            claimed.duyet_dau_giay::text, claimed.duyet_cuoi_giay::text, claimed.attempts
       FROM claimed JOIN lop_hoc.cohort_sessions cs ON cs.id = claimed.cohort_session_id`,
    [reclaimAfterMs / 1000],
  );
  const row = rows[0];
  if (!row) return undefined;
  return {
    sessionId: row.id,
    cohortId: row.cohort_id,
    soDoanGhi: row.so_doan_ghi,
    duyetDauGiay: row.duyet_dau_giay === null ? null : Number(row.duyet_dau_giay),
    duyetCuoiGiay: row.duyet_cuoi_giay === null ? null : Number(row.duyet_cuoi_giay),
    attempts: row.attempts,
  };
}

/** Ghi (hoặc thay) bản cắt của một file MP4 gốc. */
export async function ghiFileCat(
  client: PoolClient,
  input: { recordingFileId: string; sessionId: string; r2Key: string; tuGiay: number; denGiay: number | null },
): Promise<void> {
  await client.query(
    `INSERT INTO lop_hoc.zoom_video_cat_file (recording_file_id, cohort_session_id, r2_key, tu_giay, den_giay)
     VALUES ($1::bigint, $2::bigint, $3, $4, $5)
     ON CONFLICT (recording_file_id) DO UPDATE
        SET r2_key = EXCLUDED.r2_key, tu_giay = EXCLUDED.tu_giay, den_giay = EXCLUDED.den_giay, updated_at = now()`,
    [input.recordingFileId, input.sessionId, input.r2Key, input.tuGiay, input.denGiay],
  );
}

/** `dang_cat` → `da_mo`. Trả `true` nếu đã ghi (dòng còn `dang_cat`). */
export async function ghiDaMo(client: PoolClient, sessionId: string): Promise<boolean> {
  const { rowCount } = await client.query(
    `UPDATE lop_hoc.zoom_video_cat
        SET trang_thai = 'da_mo', mo_luc = now(), last_error_code = NULL, next_attempt_at = NULL, updated_at = now()
      WHERE cohort_session_id = $1::bigint AND trang_thai = 'dang_cat'`,
    [sessionId],
  );
  return (rowCount ?? 0) === 1;
}

/**
 * Một lần cắt lỗi: còn lượt ⇒ `cho_cat` thử lại sau `retryAfterMs`; hết lượt ⇒ `loi_cat` (dừng, chờ người duyệt lại). Video
 * KHÔNG bao giờ được mở vì lỗi. Trả trạng thái mới, hoặc `undefined` nếu dòng không còn `dang_cat`.
 */
export async function ghiLoiCat(
  client: PoolClient,
  sessionId: string,
  input: { errorCode: string; maxAttempts: number; retryAfterMs: number },
): Promise<"cho_cat" | "loi_cat" | undefined> {
  const { rows } = await client.query<{ trang_thai: "cho_cat" | "loi_cat" }>(
    `UPDATE lop_hoc.zoom_video_cat
        SET attempts = attempts + 1,
            trang_thai = CASE WHEN attempts + 1 >= $3::int THEN 'loi_cat' ELSE 'cho_cat' END,
            next_attempt_at = CASE WHEN attempts + 1 >= $3::int THEN NULL
                                   ELSE now() + make_interval(secs => $4::double precision) END,
            last_error_code = $2, staff_alerted_at = NULL, updated_at = now()
      WHERE cohort_session_id = $1::bigint AND trang_thai = 'dang_cat'
      RETURNING trang_thai`,
    [sessionId, input.errorCode, input.maxAttempts, input.retryAfterMs / 1000],
  );
  return rows[0]?.trang_thai;
}

export interface BuoiLoiCat {
  readonly sessionId: string;
  readonly cohortId: string;
  readonly cohortTitle: string | null;
  readonly sessionDate: Date;
}

/** Giành (đánh `staff_alerted_at`) các buổi `loi_cat` chưa báo chuông; mỗi lần lỗi báo một lần. */
export async function gianhLoiCatChuaBao(client: PoolClient): Promise<BuoiLoiCat[]> {
  const { rows } = await client.query<{ id: string; cohort_id: string; title: string | null; session_date: Date }>(
    `WITH claimed AS (
       UPDATE lop_hoc.zoom_video_cat c SET staff_alerted_at = now()
        WHERE c.cohort_session_id IN (
          SELECT x.cohort_session_id FROM lop_hoc.zoom_video_cat x
           WHERE x.trang_thai = 'loi_cat' AND x.staff_alerted_at IS NULL
           ORDER BY x.cohort_session_id FOR UPDATE SKIP LOCKED)
        RETURNING c.cohort_session_id)
     SELECT claimed.cohort_session_id::text AS id, cs.cohort_id::text AS cohort_id, co.title, cs.session_date
       FROM claimed
       JOIN lop_hoc.cohort_sessions cs ON cs.id = claimed.cohort_session_id
       JOIN lop_hoc.cohorts co ON co.id = cs.cohort_id
      ORDER BY claimed.cohort_session_id`,
  );
  return rows.map((row) => ({ sessionId: row.id, cohortId: row.cohort_id, cohortTitle: row.title, sessionDate: row.session_date }));
}

export interface SucKhoeCat {
  readonly choDuyet: number;
  readonly dangXuLy: number;
  readonly loiCat: number;
  /** `dang_cat` / `dang_tim` treo quá hạn giành lại. */
  readonly treo: number;
}

export async function demSucKhoe(client: PoolClient, input: { timReclaimAfterMs: number; catReclaimAfterMs: number }): Promise<SucKhoeCat> {
  const { rows } = await client.query<{ cho_duyet: string; dang_xu_ly: string; loi_cat: string; treo: string }>(
    `SELECT count(*) FILTER (WHERE trang_thai = 'cho_duyet')::text AS cho_duyet,
            count(*) FILTER (WHERE trang_thai IN ('cho_file', 'tim_moc', 'dang_tim', 'cho_cat', 'dang_cat'))::text AS dang_xu_ly,
            count(*) FILTER (WHERE trang_thai = 'loi_cat')::text AS loi_cat,
            count(*) FILTER (WHERE (trang_thai = 'dang_tim' AND updated_at < now() - make_interval(secs => $1::double precision))
                                OR (trang_thai = 'dang_cat' AND updated_at < now() - make_interval(secs => $2::double precision)))::text AS treo
       FROM lop_hoc.zoom_video_cat`,
    [input.timReclaimAfterMs / 1000, input.catReclaimAfterMs / 1000],
  );
  const row = rows[0];
  return { choDuyet: Number(row?.cho_duyet ?? 0), dangXuLy: Number(row?.dang_xu_ly ?? 0), loiCat: Number(row?.loi_cat ?? 0), treo: Number(row?.treo ?? 0) };
}
