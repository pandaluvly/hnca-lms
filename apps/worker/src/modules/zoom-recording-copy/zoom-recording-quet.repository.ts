// Truy cập DB của nhịp quét lại danh sách file Zoom (`lop_hoc.zoom_recording_quet`, migration 083): một dòng mỗi lượt họp đã có
// dòng trong `zoom_recording_files`. File này chỉ ĐỌC `zoom_recording_files` (để biết lượt họp nào có bản ghi và của ai), không
// bao giờ ghi bảng đó. Không câu nào xoá dòng.

import type { PoolClient } from "pg";

/** Một lượt họp tới hạn quét: của buổi học (`cohortSessionId`) hoặc của bài video (`baiVietId`), đúng một trong hai. */
export interface DueQuet {
  readonly meetingUuid: string;
  readonly cohortSessionId: string | null;
  readonly baiVietId: string | null;
  readonly mocGhi: Date;
  readonly lanQuet: number;
  readonly loiLienTiep: number;
}

/**
 * Mở dòng nhịp quét cho lượt họp mới: mọi `meeting_uuid` trong `zoom_recording_files` chưa có dòng, có ĐÚNG MỘT chủ (buổi học
 * hoặc bài video) và mốc ghi còn trong `windowDays` ngày (Zoom còn giữ bản ghi). Mốc ghi là `recording_start` sớm nhất của lượt
 * họp; chưa có thì ngày ghi của bài video, rồi giờ của buổi học. Lượt quét đầu tới hạn ở `mốc + firstOffsetMs` (đã qua thì tới
 * hạn ngay). Trả số dòng vừa mở.
 */
export async function openNewQuet(client: PoolClient, options: { windowDays: number; firstOffsetMs: number }): Promise<number> {
  const { rowCount } = await client.query(
    `INSERT INTO lop_hoc.zoom_recording_quet (meeting_uuid, cohort_session_id, bai_viet_id, moc_ghi, quet_tiep_luc)
     SELECT g.meeting_uuid, g.cohort_session_id, g.bai_viet_id, g.moc_ghi,
            g.moc_ghi + make_interval(secs => $2::double precision)
       FROM (
         SELECT f.meeting_uuid,
                min(f.cohort_session_id) AS cohort_session_id,
                min(f.bai_viet_id) AS bai_viet_id,
                count(DISTINCT f.cohort_session_id) + count(DISTINCT f.bai_viet_id) AS so_chu,
                COALESCE(min(f.recording_start), min(bv.ngay_ghi), min(cs.session_date)) AS moc_ghi
           FROM lop_hoc.zoom_recording_files f
           LEFT JOIN lop_hoc.cohort_sessions cs ON cs.id = f.cohort_session_id
           LEFT JOIN lop_hoc.bai_viet_video bv ON bv.bai_viet_id = f.bai_viet_id
          WHERE NOT EXISTS (SELECT 1 FROM lop_hoc.zoom_recording_quet q WHERE q.meeting_uuid = f.meeting_uuid)
          GROUP BY f.meeting_uuid
       ) g
      WHERE g.so_chu = 1 AND g.moc_ghi IS NOT NULL AND g.moc_ghi >= now() - make_interval(days => $1::int)
     ON CONFLICT (meeting_uuid) DO NOTHING`,
    [options.windowDays, options.firstOffsetMs / 1000],
  );
  return rowCount ?? 0;
}

/** Tối đa `limit` lượt họp tới hạn quét, sớm nhất trước. */
export async function findDueQuet(client: PoolClient, limit: number): Promise<DueQuet[]> {
  const { rows } = await client.query<{
    meeting_uuid: string;
    cohort_session_id: string | null;
    bai_viet_id: string | null;
    moc_ghi: Date;
    lan_quet: number;
    loi_lien_tiep: number;
  }>(
    `SELECT meeting_uuid, cohort_session_id::text, bai_viet_id::text, moc_ghi, lan_quet, loi_lien_tiep
       FROM lop_hoc.zoom_recording_quet
      WHERE quet_tiep_luc IS NOT NULL AND quet_tiep_luc <= now()
      ORDER BY quet_tiep_luc, meeting_uuid
      LIMIT $1::int`,
    [limit],
  );
  return rows.map((row) => ({
    meetingUuid: row.meeting_uuid,
    cohortSessionId: row.cohort_session_id,
    baiVietId: row.bai_viet_id,
    mocGhi: row.moc_ghi,
    lanQuet: row.lan_quet,
    loiLienTiep: row.loi_lien_tiep,
  }));
}

/** Quét xong một lượt: tăng `lan_quet`, xoá dấu lỗi; `next = null` ⇒ hết nhịp (`het_luot`). */
export async function recordQuetDone(client: PoolClient, meetingUuid: string, next: Date | null): Promise<void> {
  await client.query(
    `UPDATE lop_hoc.zoom_recording_quet
        SET lan_quet = lan_quet + 1, quet_luc = now(), loi_lien_tiep = 0, last_error_code = NULL,
            quet_tiep_luc = $2::timestamptz,
            xong_luc = CASE WHEN $2::timestamptz IS NULL THEN now() END,
            ket_thuc = CASE WHEN $2::timestamptz IS NULL THEN 'het_luot' END,
            updated_at = now()
      WHERE meeting_uuid = $1`,
    [meetingUuid, next],
  );
}

/** Đóng dòng không quét nữa: `zoom_gone` (Zoom không còn bản ghi) hoặc `het_han` (quá hạn Zoom giữ mà vẫn lỗi). */
export async function recordQuetClosed(
  client: PoolClient,
  meetingUuid: string,
  ketThuc: "zoom_gone" | "het_han",
  errorCode: string | null,
): Promise<void> {
  await client.query(
    `UPDATE lop_hoc.zoom_recording_quet
        SET quet_tiep_luc = NULL, xong_luc = now(), ket_thuc = $2, last_error_code = $3, updated_at = now()
      WHERE meeting_uuid = $1`,
    [meetingUuid, ketThuc, errorCode],
  );
}

/**
 * Lượt quét lỗi, thử lại lúc `retryAt`. `countAsError = false` (Zoom báo 429) chỉ dời giờ, không tăng `loi_lien_tiep`.
 */
export async function recordQuetRetry(
  client: PoolClient,
  meetingUuid: string,
  failure: { errorCode: string; retryAt: Date; countAsError: boolean },
): Promise<void> {
  await client.query(
    `UPDATE lop_hoc.zoom_recording_quet
        SET quet_tiep_luc = $2::timestamptz, last_error_code = $3,
            loi_lien_tiep = loi_lien_tiep + CASE WHEN $4::boolean THEN 1 ELSE 0 END, updated_at = now()
      WHERE meeting_uuid = $1`,
    [meetingUuid, failure.retryAt, failure.errorCode, failure.countAsError],
  );
}
