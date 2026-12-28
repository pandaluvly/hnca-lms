// Truy cập DB của việc chép FILE RIÊNG của bản ghi Zoom (tiếng từng người, timeline, chat, tóm tắt AI) sang R2:
// `lop_hoc.zoom_recording_rieng`. Cùng khuôn `zoom-recording-copy.repository.ts` nhưng tách bảng: học viên không bao giờ đọc
// bảng này, và không câu nào ở đây ghi `zoom_recording_files` hay `cohort_sessions.recording_r2_key`. Không câu nào xoá dòng.
// Mỗi dòng thuộc một buổi học (`cohort_session_id`) hoặc một bài video của mục Tài liệu (`bai_viet_id`), đúng một trong hai.
//
// Tên hiển thị Zoom (`ten_hien_thi`) là dữ liệu cá nhân: chỉ đi từ Zoom vào cột này và, để gắn `nhan_su_user_id`, so với họ tên
// nhân sự của chính buổi đó; không trả ra log hay thông báo.

import { createHash } from "node:crypto";
import { riengExtension, riengObjectKey, type RiengChu, type RiengLoai } from "@hnca/shared";
import type { PoolClient } from "pg";

/** Một dòng file riêng giành được để chép: của buổi học (`cohortSessionId`, `cohortId`) hoặc của bài video (`baiVietId`). */
export interface ClaimedRiengFile {
  readonly id: string;
  readonly cohortSessionId: string | null;
  readonly cohortId: string | null;
  readonly baiVietId: string | null;
  readonly meetingUuid: string;
  readonly zoomFileId: string;
  readonly loai: RiengLoai;
  /** Đuôi đã lưu (từ webhook hoặc lượt chép trước); `null` nếu chưa biết. */
  readonly fileExtension: string | null;
  readonly fileSize: number | null;
  readonly attempts: number;
}

export interface RiengZoomFacts {
  readonly fileSize: number | null;
  readonly recordingType: string | null;
  readonly recordingStart: Date | null;
  readonly recordingEnd: Date | null;
  readonly tenHienThi: string | null;
  /** Đuôi sẽ dùng dựng khoá R2; chỉ được ghi khi dòng chưa có đuôi. */
  readonly fileExtension: string;
}

/**
 * Giành tối đa một dòng tới hạn, cùng luật với `claimNextFile`: `pending` tới giờ thử (hoặc chưa có giờ), `failed` có giờ thử
 * lại đã tới (`failed` mà `next_attempt_at` rỗng là lỗi cuối), hoặc `copying` bị bỏ dở quá `reclaimAfterMs`.
 */
export async function claimNextRiengFile(client: PoolClient, options: { reclaimAfterMs: number }): Promise<ClaimedRiengFile | undefined> {
  const { rows } = await client.query<{
    id: string;
    cohort_session_id: string | null;
    cohort_id: string | null;
    bai_viet_id: string | null;
    meeting_uuid: string;
    zoom_file_id: string;
    loai: RiengLoai;
    file_extension: string | null;
    file_size: string | null;
    attempts: number;
  }>(
    `WITH claimed AS (
       UPDATE lop_hoc.zoom_recording_rieng f
          SET status = 'copying', updated_at = now()
        WHERE f.id = (
          SELECT c.id FROM lop_hoc.zoom_recording_rieng c
           WHERE (
               (c.status = 'pending' AND (c.next_attempt_at IS NULL OR c.next_attempt_at <= now()))
               OR (c.status = 'failed' AND c.next_attempt_at IS NOT NULL AND c.next_attempt_at <= now())
               OR (c.status = 'copying' AND c.updated_at < now() - make_interval(secs => $1::double precision))
             )
           ORDER BY c.id
           LIMIT 1
             FOR UPDATE SKIP LOCKED
        )
        RETURNING f.id, f.cohort_session_id, f.bai_viet_id, f.meeting_uuid, f.zoom_file_id, f.loai, f.file_extension, f.file_size, f.attempts
     )
     SELECT claimed.id::text, claimed.cohort_session_id::text, cs.cohort_id::text AS cohort_id, claimed.bai_viet_id::text AS bai_viet_id,
            claimed.meeting_uuid, claimed.zoom_file_id, claimed.loai, claimed.file_extension, claimed.file_size::text AS file_size,
            claimed.attempts
       FROM claimed
       LEFT JOIN lop_hoc.cohort_sessions cs ON cs.id = claimed.cohort_session_id`,
    [options.reclaimAfterMs / 1000],
  );
  const row = rows[0];
  if (!row) return undefined;
  return {
    id: row.id,
    cohortSessionId: row.cohort_session_id,
    cohortId: row.cohort_id,
    baiVietId: row.bai_viet_id,
    meetingUuid: row.meeting_uuid,
    zoomFileId: row.zoom_file_id,
    loai: row.loai,
    fileExtension: row.file_extension,
    fileSize: row.file_size === null ? null : Number(row.file_size),
    attempts: row.attempts,
  };
}

/**
 * Khoá R2 cố định theo file, trong thư mục `rieng/` của buổi (`zoom-recordings/<lớp>/<buổi>/<băm>/rieng/…`) hoặc của bài video
 * (`zoom-recordings/thu-vien/<băm>/rieng/…`, cùng `<băm>` với `recordingObjectKey`). `null` nếu `zoom_file_id` không dùng được
 * để dựng khoá an toàn hoặc dòng không có chủ. `extension` là đuôi đã chốt (xem `riengExtension`); cùng file luôn ra cùng khoá
 * nên chép lại không nhân đôi object.
 */
export function riengKeyOf(
  file: Pick<ClaimedRiengFile, "cohortId" | "cohortSessionId" | "baiVietId" | "meetingUuid" | "zoomFileId" | "loai">,
  extension: string,
): string | null {
  let chu: RiengChu;
  if (file.baiVietId !== null) chu = { thuVien: true };
  else if (file.cohortId !== null && file.cohortSessionId !== null) chu = { cohortId: file.cohortId, cohortSessionId: file.cohortSessionId };
  else return null;
  return riengObjectKey({
    ...chu,
    uuidHash: createHash("sha256").update(file.meetingUuid).digest("hex").slice(0, 16),
    loai: file.loai,
    zoomFileId: file.zoomFileId,
    extension,
  });
}

/** Đuôi dùng dựng khoá: đuôi đã lưu, rồi đuôi Zoom khai lúc này, rồi mặc định của loại. */
export function chosenRiengExtension(file: Pick<ClaimedRiengFile, "loai" | "fileExtension">, zoomExtension: string | undefined): string {
  return riengExtension(file.loai, file.fileExtension ?? zoomExtension);
}

/** Ghi điều Zoom khai về file ngay sau khi gọi danh sách bản ghi. Tên hiển thị và đuôi chỉ điền khi dòng chưa có. */
export async function recordRiengFacts(client: PoolClient, fileId: string, facts: RiengZoomFacts): Promise<void> {
  await client.query(
    `UPDATE lop_hoc.zoom_recording_rieng
        SET file_size = $2::bigint, recording_type = COALESCE($3, recording_type),
            recording_start = COALESCE($4::timestamptz, recording_start), recording_end = COALESCE($5::timestamptz, recording_end),
            ten_hien_thi = COALESCE(ten_hien_thi, $6), file_extension = COALESCE(file_extension, $7), updated_at = now()
      WHERE id = $1::bigint`,
    [fileId, facts.fileSize, facts.recordingType, facts.recordingStart, facts.recordingEnd, facts.tenHienThi, facts.fileExtension],
  );
}

/**
 * Xong một file: `copied` + khoá R2, xoá dấu vết lỗi, rồi (tiếng riêng) thử gắn nhân sự của buổi theo tên hiển thị.
 * `actualSize` (số byte thật đã đẩy lên R2) có thì ghi đè `file_size`; không có thì giữ nguyên.
 */
export async function recordRiengCopied(client: PoolClient, file: ClaimedRiengFile, r2Key: string, actualSize?: number): Promise<void> {
  await client.query(
    `UPDATE lop_hoc.zoom_recording_rieng
        SET status = 'copied', r2_key = $2, copied_at = now(), updated_at = now(), file_size = COALESCE($3::bigint, file_size),
            last_error_code = NULL, first_failed_at = NULL, next_attempt_at = NULL
      WHERE id = $1::bigint`,
    [file.id, r2Key, actualSize ?? null],
  );
  if (file.loai === "tieng_rieng") await attachStaffByDisplayName(client, file.id);
}

/**
 * Gắn `nhan_su_user_id` khi tên hiển thị của file tiếng riêng khớp ĐÚNG MỘT nhân sự của buổi (`session_staff` của buổi, hoặc
 * giảng viên được gán lớp của buổi) theo họ tên, so nguyên chữ sau khi bỏ khoảng trắng hai đầu, hạ chữ thường và chuẩn hoá
 * Unicode NFC. Không khớp hoặc khớp nhiều người ⇒ để trống, không đoán. Dòng của bài video không có nhân sự của buổi nên không
 * bao giờ được gắn. Trả `true` nếu đã gắn.
 */
export async function attachStaffByDisplayName(client: PoolClient, fileId: string): Promise<boolean> {
  const { rowCount } = await client.query(
    `WITH target AS (
       SELECT r.id, r.cohort_session_id, normalize(lower(btrim(r.ten_hien_thi)), NFC) AS ten
         FROM lop_hoc.zoom_recording_rieng r
        WHERE r.id = $1::bigint AND r.loai = 'tieng_rieng' AND r.cohort_session_id IS NOT NULL AND r.nhan_su_user_id IS NULL
          AND btrim(coalesce(r.ten_hien_thi, '')) <> ''
     ),
     staff AS (
       SELECT ss.user_id FROM target t JOIN lop_hoc.session_staff ss ON ss.cohort_session_id = t.cohort_session_id
       UNION
       SELECT ta.trainer_id FROM target t
         JOIN lop_hoc.cohort_sessions cs ON cs.id = t.cohort_session_id
         JOIN lop_hoc.trainer_assignments ta ON ta.cohort_id = cs.cohort_id
     ),
     matched AS (
       SELECT DISTINCT u.id FROM staff
         JOIN he_thong.nguoi_dung u ON u.id = staff.user_id
         JOIN target t ON normalize(lower(btrim(u.ho_ten)), NFC) = t.ten
     )
     UPDATE lop_hoc.zoom_recording_rieng r
        SET nhan_su_user_id = (SELECT id FROM matched), updated_at = now()
       FROM target t
      WHERE r.id = t.id AND (SELECT count(*) FROM matched) = 1`,
    [fileId],
  );
  return (rowCount ?? 0) > 0;
}

/** Một file riêng thấy trong danh sách file Zoom ở lượt quét, kèm chủ của lượt họp. */
export interface QuetRiengFileInput {
  readonly cohortSessionId: string | null;
  readonly baiVietId: string | null;
  readonly meetingUuid: string;
  readonly zoomFileId: string;
  readonly loai: RiengLoai;
  readonly recordingType: string | null;
  readonly tenHienThi: string | null;
  readonly fileExtension: string | null;
  readonly fileSize: number | null;
  readonly recordingStart: Date | null;
  readonly recordingEnd: Date | null;
}

/**
 * Lượt quét: một dòng `pending` cho file riêng chưa có dòng. `ON CONFLICT (meeting_uuid, zoom_file_id)` giữ quét lại (và file
 * webhook đã xếp) không nhân dòng, không ghi đè dòng đã có. Trả `true` nếu vừa thêm dòng.
 */
export async function insertQuetRiengFile(client: PoolClient, input: QuetRiengFileInput): Promise<boolean> {
  const { rowCount } = await client.query(
    `INSERT INTO lop_hoc.zoom_recording_rieng
       (cohort_session_id, bai_viet_id, meeting_uuid, zoom_file_id, loai, recording_type, ten_hien_thi, file_extension, file_size,
        recording_start, recording_end, status)
     VALUES ($1::bigint, $2::bigint, $3, $4, $5, $6, $7, $8, $9::bigint, $10::timestamptz, $11::timestamptz, 'pending')
     ON CONFLICT (meeting_uuid, zoom_file_id) DO NOTHING`,
    [
      input.cohortSessionId,
      input.baiVietId,
      input.meetingUuid,
      input.zoomFileId,
      input.loai,
      input.recordingType,
      input.tenHienThi,
      input.fileExtension,
      input.fileSize,
      input.recordingStart,
      input.recordingEnd,
    ],
  );
  return (rowCount ?? 0) > 0;
}

/** Ghi một lần chép lỗi. `nextAttemptAt = null` là lỗi cuối: không bao giờ được nhận lại. */
export async function recordRiengFailure(
  client: PoolClient,
  fileId: string,
  failure: { errorCode: string; nextAttemptAt: Date | null },
): Promise<void> {
  await client.query(
    `UPDATE lop_hoc.zoom_recording_rieng
        SET status = 'failed', attempts = attempts + 1, last_error_code = $2,
            first_failed_at = COALESCE(first_failed_at, now()), next_attempt_at = $3::timestamptz, updated_at = now()
      WHERE id = $1::bigint`,
    [fileId, failure.errorCode, failure.nextAttemptAt],
  );
}

export interface RiengHealth {
  readonly pending: number;
  readonly failed: number;
  readonly overdue: number;
}

/** File riêng chưa chép xong, trong đó số file lỗi liên tiếp quá `alertAfterMs`. */
export async function countRiengHealth(client: PoolClient, alertAfterMs: number): Promise<RiengHealth> {
  const { rows } = await client.query<{ pending: string; failed: string; overdue: string }>(
    `SELECT count(*) FILTER (WHERE status IN ('pending', 'copying'))::text AS pending,
            count(*) FILTER (WHERE status = 'failed')::text AS failed,
            count(*) FILTER (WHERE first_failed_at <= now() - make_interval(secs => $1::double precision))::text AS overdue
       FROM lop_hoc.zoom_recording_rieng
      WHERE status <> 'copied'`,
    [alertAfterMs / 1000],
  );
  const row = rows[0];
  return { pending: Number(row?.pending ?? 0), failed: Number(row?.failed ?? 0), overdue: Number(row?.overdue ?? 0) };
}

/**
 * File riêng chép lỗi quá hạn của buổi học (`cohortSessionId` có giá trị) hoặc của bài video (`baiVietId` có giá trị;
 * `sessionDate` = ngày ghi). Không có tên hiển thị: thông báo cho staff không được mang dữ liệu cá nhân.
 */
export interface OverdueRiengFile {
  readonly id: string;
  readonly cohortId: string | null;
  readonly cohortSessionId: string | null;
  readonly baiVietId: string | null;
  readonly cohortTitle: string | null;
  readonly sessionDate: Date;
  readonly createdAt: Date;
}

/**
 * Giành (đánh `staff_alerted_at`) các file riêng chưa chép xong mà lỗi liên tiếp quá `alertAfterMs`, hoặc (dòng bài video) đã
 * qua `expiryAlertAfterDays` ngày kể từ ngày ghi mà chưa chép xong, mỗi file đúng một lần (`UPDATE … WHERE staff_alerted_at IS
 * NULL … RETURNING`). Chạy trong transaction của người gọi.
 */
export async function claimOverdueRiengFiles(
  client: PoolClient,
  alertAfterMs: number,
  expiryAlertAfterDays: number,
): Promise<OverdueRiengFile[]> {
  const { rows } = await client.query<{
    id: string;
    cohort_id: string | null;
    cohort_session_id: string | null;
    bai_viet_id: string | null;
    cohort_title: string | null;
    session_date: Date;
    created_at: Date;
  }>(
    `WITH claimed AS (
       UPDATE lop_hoc.zoom_recording_rieng f
          SET staff_alerted_at = now()
        WHERE f.id IN (
          SELECT o.id FROM lop_hoc.zoom_recording_rieng o
           WHERE o.status <> 'copied' AND o.staff_alerted_at IS NULL
             AND (
               o.first_failed_at <= now() - make_interval(secs => $1::double precision)
               OR (
                 o.bai_viet_id IS NOT NULL AND EXISTS (
                   SELECT 1 FROM lop_hoc.bai_viet_video bv
                    WHERE bv.bai_viet_id = o.bai_viet_id AND bv.ngay_ghi <= now() - make_interval(days => $2::int))
               )
             )
           ORDER BY o.id
             FOR UPDATE SKIP LOCKED
        )
        RETURNING f.id, f.cohort_session_id, f.bai_viet_id, f.created_at
     )
     SELECT claimed.id::text, cs.cohort_id::text AS cohort_id, claimed.cohort_session_id::text AS cohort_session_id,
            claimed.bai_viet_id::text AS bai_viet_id, c.title AS cohort_title,
            COALESCE(cs.session_date, v.ngay_ghi, claimed.created_at) AS session_date, claimed.created_at
       FROM claimed
       LEFT JOIN lop_hoc.cohort_sessions cs ON cs.id = claimed.cohort_session_id
       LEFT JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id
       LEFT JOIN lop_hoc.bai_viet_video v ON v.bai_viet_id = claimed.bai_viet_id
      ORDER BY claimed.id`,
    [alertAfterMs / 1000, expiryAlertAfterDays],
  );
  return rows.map((row) => ({
    id: row.id,
    cohortId: row.cohort_id,
    cohortSessionId: row.cohort_session_id,
    baiVietId: row.bai_viet_id,
    cohortTitle: row.cohort_title,
    sessionDate: row.session_date,
    createdAt: row.created_at,
  }));
}
