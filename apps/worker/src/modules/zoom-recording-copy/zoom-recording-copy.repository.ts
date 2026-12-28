// Truy cập DB của job `zoom_recording_copy`: nhận việc, ghi kết quả chép, chọn bản MP4 ưu tiên của buổi, báo staff
// khi chép lỗi quá hạn. Không câu nào ở đây xoá dòng: dòng chép giữ vĩnh viễn (nghiệm thu 14).

import { createHash } from "node:crypto";
import { selectRecordingParts } from "@hnca/shared";
import type { PoolClient } from "pg";
import { countRiengHealth } from "./zoom-recording-rieng.repository.js";

/** Zoom giữ bản gốc 30 ngày; bài video còn chưa chép xong khi đã qua chừng này ngày kể từ lúc ghi (còn ≤ 3 ngày) thì báo staff dù file chưa lỗi. */
export const VIDEO_ZOOM_EXPIRY_ALERT_AFTER_DAYS = 27;

/** `file_type` job này chép; khớp loại webhook xếp hàng. */
export const COPYABLE_FILE_TYPES = ["MP4", "M4A", "TRANSCRIPT", "CC"] as const;

/**
 * Một dòng chép: của buổi học (`cohortSessionId`, `cohortId` có giá trị, `baiVietId` NULL) hoặc của bài video
 * (`baiVietId` có giá trị, hai cột kia NULL) — đúng một trong hai, DB giữ bằng CHECK `num_nonnulls`.
 */
export interface ClaimedRecordingFile {
  readonly id: string;
  readonly cohortSessionId: string | null;
  readonly cohortId: string | null;
  readonly baiVietId: string | null;
  readonly meetingUuid: string;
  readonly zoomFileId: string;
  readonly fileType: string;
  readonly fileSize: number | null;
  readonly attempts: number;
}

export interface ZoomFileFacts {
  readonly fileSize: number | null;
  readonly recordingType: string | null;
  readonly recordingStart: Date | null;
}

/**
 * Giành tối đa một dòng tới hạn: `pending` tới giờ thử (hoặc chưa có giờ), `failed` có giờ thử lại đã tới (`failed`
 * mà `next_attempt_at` rỗng là lỗi cuối — không bao giờ được nhận lại), hoặc `copying` bị bỏ dở quá `reclaimAfterMs`.
 * Một câu `UPDATE … WHERE id IN (… FOR UPDATE SKIP LOCKED)`; người gọi commit ngay, không giữ transaction lúc tải.
 */
export async function claimNextFile(client: PoolClient, options: { reclaimAfterMs: number }): Promise<ClaimedRecordingFile | undefined> {
  const { rows } = await client.query<{
    id: string;
    cohort_session_id: string | null;
    cohort_id: string | null;
    bai_viet_id: string | null;
    meeting_uuid: string;
    zoom_file_id: string;
    file_type: string;
    file_size: string | null;
    attempts: number;
  }>(
    `WITH claimed AS (
       UPDATE lop_hoc.zoom_recording_files f
          SET status = 'copying', updated_at = now()
        WHERE f.id = (
          SELECT c.id FROM lop_hoc.zoom_recording_files c
           WHERE c.file_type = ANY($1::text[])
             AND (
               (c.status = 'pending' AND (c.next_attempt_at IS NULL OR c.next_attempt_at <= now()))
               OR (c.status = 'failed' AND c.next_attempt_at IS NOT NULL AND c.next_attempt_at <= now())
               OR (c.status = 'copying' AND c.updated_at < now() - make_interval(secs => $2::double precision))
             )
           ORDER BY c.id
           LIMIT 1
             FOR UPDATE SKIP LOCKED
        )
        RETURNING f.id, f.cohort_session_id, f.bai_viet_id, f.meeting_uuid, f.zoom_file_id, f.file_type, f.file_size, f.attempts
     )
     SELECT claimed.id::text, claimed.cohort_session_id::text, cs.cohort_id::text AS cohort_id, claimed.bai_viet_id::text AS bai_viet_id,
            claimed.meeting_uuid, claimed.zoom_file_id, claimed.file_type, claimed.file_size::text AS file_size, claimed.attempts
       FROM claimed
       LEFT JOIN lop_hoc.cohort_sessions cs ON cs.id = claimed.cohort_session_id`,
    [COPYABLE_FILE_TYPES, options.reclaimAfterMs / 1000],
  );
  const row = rows[0];
  if (!row) return undefined;
  if (row.bai_viet_id !== null && row.file_type === "MP4") {
    await client.query(
      `UPDATE lop_hoc.bai_viet_video SET xu_ly = 'dang_chep', loi_ma = NULL
        WHERE bai_viet_id = $1::bigint AND xu_ly IN ('cho_chep', 'loi')`,
      [row.bai_viet_id],
    );
  }
  return {
    id: row.id,
    cohortSessionId: row.cohort_session_id,
    cohortId: row.cohort_id,
    baiVietId: row.bai_viet_id,
    meetingUuid: row.meeting_uuid,
    zoomFileId: row.zoom_file_id,
    fileType: row.file_type,
    fileSize: row.file_size === null ? null : Number(row.file_size),
    attempts: row.attempts,
  };
}

/** Ghi điều Zoom khai về file (kích thước, loại hình, mốc bắt đầu) ngay sau khi gọi danh sách bản ghi. */
export async function recordZoomFacts(client: PoolClient, fileId: string, facts: ZoomFileFacts): Promise<void> {
  await client.query(
    `UPDATE lop_hoc.zoom_recording_files
        SET file_size = $2::bigint, recording_type = $3, recording_start = $4::timestamptz, updated_at = now()
      WHERE id = $1::bigint`,
    [fileId, facts.fileSize, facts.recordingType, facts.recordingStart],
  );
}

/**
 * Khoá R2 cố định theo file: lượt chép nào của cùng file cũng ra cùng khoá nên chép lại không nhân đôi object.
 * `null` nếu loại file hoặc id file không dùng được để dựng khoá an toàn.
 */
export function recordingObjectKey(
  file: Pick<ClaimedRecordingFile, "cohortId" | "cohortSessionId" | "baiVietId" | "meetingUuid" | "zoomFileId" | "fileType">,
): string | null {
  const extension = ({ MP4: "mp4", M4A: "m4a", TRANSCRIPT: "vtt", CC: "vtt" } as Record<string, string | undefined>)[file.fileType];
  if (!extension || !/^[A-Za-z0-9_-]{1,128}$/.test(file.zoomFileId)) return null;
  const uuidHash = createHash("sha256").update(file.meetingUuid).digest("hex").slice(0, 16);
  if (file.baiVietId !== null) return `zoom-recordings/thu-vien/${uuidHash}/${file.zoomFileId}.${extension}`;
  if (file.cohortId === null || file.cohortSessionId === null) return null;
  return `zoom-recordings/${file.cohortId}/${file.cohortSessionId}/${uuidHash}/${file.zoomFileId}.${extension}`;
}

/**
 * Xong một file, MỘT transaction: `copied` + khoá R2, xoá dấu vết lỗi, rồi (nếu là MP4) đặt lại
 * `cohort_sessions.recording_r2_key` = bản ưu tiên của phần ĐẦU TIÊN trong số MP4 đã chép của buổi.
 */
export async function recordCopied(client: PoolClient, file: ClaimedRecordingFile, r2Key: string): Promise<void> {
  await client.query(
    `UPDATE lop_hoc.zoom_recording_files
        SET status = 'copied', r2_key = $2, copied_at = now(), updated_at = now(),
            last_error_code = NULL, first_failed_at = NULL, next_attempt_at = NULL
      WHERE id = $1::bigint`,
    [file.id, r2Key],
  );
  if (file.fileType !== "MP4") return;
  if (file.baiVietId !== null) {
    // Bài video: `da_chep` khi MỌI dòng MP4 của bài đã chép xong (đăng được từ đây).
    await client.query(
      `UPDATE lop_hoc.bai_viet_video v SET xu_ly = 'da_chep', loi_ma = NULL
        WHERE v.bai_viet_id = $1::bigint AND v.xu_ly <> 'da_chep'
          AND NOT EXISTS (
            SELECT 1 FROM lop_hoc.zoom_recording_files f
             WHERE f.bai_viet_id = v.bai_viet_id AND f.file_type = 'MP4' AND f.status <> 'copied')`,
      [file.baiVietId],
    );
    return;
  }
  const { rows } = await client.query<{ id: string; meeting_uuid: string; recording_type: string | null; recording_start: Date | null; r2_key: string }>(
    `SELECT id::text, meeting_uuid, recording_type, recording_start, r2_key
       FROM lop_hoc.zoom_recording_files
      WHERE cohort_session_id = $1::bigint AND file_type = 'MP4' AND status = 'copied' AND r2_key IS NOT NULL`,
    [file.cohortSessionId],
  );
  const first = selectRecordingParts(
    rows.map((row) => ({ id: row.id, meetingUuid: row.meeting_uuid, recordingType: row.recording_type, recordingStart: row.recording_start, r2Key: row.r2_key })),
  )[0];
  if (!first) return;
  await client.query(`UPDATE lop_hoc.cohort_sessions SET recording_r2_key = $2, updated_at = now() WHERE id = $1::bigint`, [file.cohortSessionId, first.r2Key]);
}

/** Ghi một lần chép lỗi. `nextAttemptAt = null` là lỗi cuối: không bao giờ được nhận lại. */
export async function recordFailure(
  client: PoolClient,
  fileId: string,
  failure: { errorCode: string; nextAttemptAt: Date | null },
): Promise<void> {
  await client.query(
    `UPDATE lop_hoc.zoom_recording_files
        SET status = 'failed', attempts = attempts + 1, last_error_code = $2,
            first_failed_at = COALESCE(first_failed_at, now()), next_attempt_at = $3::timestamptz, updated_at = now()
      WHERE id = $1::bigint`,
    [fileId, failure.errorCode, failure.nextAttemptAt],
  );
  // Dòng MP4 của bài video lỗi ⇒ bài hiện `loi` kèm mã (lượt giành kế tiếp đặt lại `dang_chep`). Bài đã `da_chep` không lùi.
  await client.query(
    `UPDATE lop_hoc.bai_viet_video v SET xu_ly = 'loi', loi_ma = $2
       FROM lop_hoc.zoom_recording_files f
      WHERE f.id = $1::bigint AND f.bai_viet_id = v.bai_viet_id AND f.file_type = 'MP4' AND v.xu_ly <> 'da_chep'`,
    [fileId, failure.errorCode],
  );
}

export interface CopyHealth {
  readonly pending: number;
  readonly failed: number;
  readonly overdue: number;
}

/** File chưa chép xong, trong đó số file đã lỗi liên tiếp quá `alertAfterMs` (Kuma `down` khi còn file như vậy). */
export async function countCopyHealth(client: PoolClient, alertAfterMs: number): Promise<CopyHealth> {
  const { rows } = await client.query<{ pending: string; failed: string; overdue: string }>(
    `SELECT count(*) FILTER (WHERE status IN ('pending', 'copying'))::text AS pending,
            count(*) FILTER (WHERE status = 'failed')::text AS failed,
            count(*) FILTER (WHERE first_failed_at <= now() - make_interval(secs => $2::double precision))::text AS overdue
       FROM lop_hoc.zoom_recording_files
      WHERE status <> 'copied' AND file_type = ANY($1::text[])`,
    [COPYABLE_FILE_TYPES, alertAfterMs / 1000],
  );
  const row = rows[0];
  const rieng = await countRiengHealth(client, alertAfterMs);
  return {
    pending: Number(row?.pending ?? 0) + rieng.pending,
    failed: Number(row?.failed ?? 0) + rieng.failed,
    overdue: Number(row?.overdue ?? 0) + rieng.overdue,
  };
}

/** File chép lỗi quá hạn của buổi học (`cohortSessionId` có giá trị) hoặc của bài video (`baiVietId` có giá trị; `sessionDate` = ngày ghi). */
export interface OverdueFile {
  readonly id: string;
  readonly cohortId: string | null;
  readonly cohortSessionId: string | null;
  readonly baiVietId: string | null;
  readonly cohortTitle: string | null;
  readonly sessionDate: Date;
  readonly createdAt: Date;
}

/**
 * Giành (đánh `staff_alerted_at`) các file chưa chép xong mà lỗi liên tiếp quá `alertAfterMs`, mỗi file đúng một
 * lần: `UPDATE … WHERE staff_alerted_at IS NULL … RETURNING` nên hai lượt chạy không báo trùng. Chạy trong
 * transaction của người gọi để đánh dấu và thông báo thành công/thất bại cùng nhau.
 */
export async function claimOverdueFiles(client: PoolClient, alertAfterMs: number): Promise<OverdueFile[]> {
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
       UPDATE lop_hoc.zoom_recording_files f
          SET staff_alerted_at = now()
        WHERE f.id IN (
          SELECT o.id FROM lop_hoc.zoom_recording_files o
           WHERE o.status <> 'copied' AND o.file_type = ANY($1::text[])
             AND o.staff_alerted_at IS NULL
             AND (
               o.first_failed_at <= now() - make_interval(secs => $2::double precision)
               OR (
                 o.bai_viet_id IS NOT NULL AND EXISTS (
                   SELECT 1 FROM lop_hoc.bai_viet_video bv
                    WHERE bv.bai_viet_id = o.bai_viet_id AND bv.xu_ly <> 'da_chep'
                      AND bv.ngay_ghi <= now() - make_interval(days => $3::int))
               )
             )
           ORDER BY o.id
             FOR UPDATE SKIP LOCKED
        )
        RETURNING f.id, f.cohort_session_id, f.bai_viet_id, f.created_at
     )
     SELECT claimed.id::text, cs.cohort_id::text AS cohort_id, claimed.cohort_session_id::text AS cohort_session_id,
            claimed.bai_viet_id::text AS bai_viet_id, c.title AS cohort_title,
            COALESCE(cs.session_date, v.ngay_ghi) AS session_date, claimed.created_at
       FROM claimed
       LEFT JOIN lop_hoc.cohort_sessions cs ON cs.id = claimed.cohort_session_id
       LEFT JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id
       LEFT JOIN lop_hoc.bai_viet_video v ON v.bai_viet_id = claimed.bai_viet_id
      ORDER BY claimed.id`,
    [COPYABLE_FILE_TYPES, alertAfterMs / 1000, VIDEO_ZOOM_EXPIRY_ALERT_AFTER_DAYS],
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

/**
 * Người nhận cảnh báo vận hành: admin học vụ; chưa có ai giữ vai đó thì super admin, để cảnh báo không rơi vào
 * khoảng trống. Danh sách rỗng ⇒ người gọi KHÔNG được coi file là đã báo.
 */
export async function findAlertRecipients(client: PoolClient): Promise<number[]> {
  const pick = async (role: string): Promise<number[]> => {
    const { rows } = await client.query<{ user_id: string }>(
      `SELECT DISTINCT ur.user_id::text AS user_id FROM he_thong.user_roles ur WHERE ur.role = $1 ORDER BY 1`,
      [role],
    );
    return rows.map((row) => Number(row.user_id));
  };
  const admins = await pick("academic_admin");
  return admins.length > 0 ? admins : pick("super_admin");
}

/** Một dòng thông báo trong app (chuông) cho `userId`; `sourceEventId` cố định theo file nên báo lại không nhân dòng. */
export async function insertStaffNotification(
  client: PoolClient,
  input: { userId: number; sourceEventId: string; type: string; title: string; body: string; data: Record<string, string | number> },
): Promise<void> {
  await client.query(
    `INSERT INTO he_thong.notifications (user_id, target_type, source_event_id, type, title, body, data_json)
     VALUES ($1::bigint, 'user', $2::uuid, $3, $4, $5, $6::jsonb)
     ON CONFLICT (source_event_id, user_id) WHERE source_event_id IS NOT NULL AND user_id IS NOT NULL DO NOTHING`,
    [input.userId, input.sourceEventId, input.type, input.title, input.body, JSON.stringify(input.data)],
  );
}
