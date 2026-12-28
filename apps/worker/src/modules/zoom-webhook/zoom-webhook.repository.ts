// Truy cập DB của job `zoom_webhook`: lấy event thô chưa xử lý, áp từng loại event vào buổi học /
// khoảng có mặt / file bản ghi, đánh dấu kết quả, dọn event quá hạn.
//
// Danh tính người tham gia CHỈ đến từ `registrant_id` (tra `zoom_registrants` cùng buổi). Không có
// câu nào ở đây khớp theo tên hoặc email; `display_name` chỉ được lưu để staff đọc khi gán tay.
//
// Chỉ buổi của lớp bật `cohorts.zoom_auto` mới được áp event: lớp cũ giữ link nhập tay nên không
// được đổi gì dù meeting của nó nằm cùng tài khoản Zoom.

import type { RiengLoai } from "@hnca/shared";
import type { PoolClient } from "pg";

export interface ZoomEventRow {
  readonly id: string;
  readonly eventType: string;
  readonly eventTs: Date | null;
  readonly payload: unknown;
  readonly processAttempts: number;
}

export interface ZoomSessionRow {
  readonly id: string;
}

export type ZoomApplyOutcome =
  | "applied"
  | "ignored_event"
  | "no_session"
  | "ambiguous_session"
  | "no_open_interval"
  | "no_recording_files"
  | "video_meeting";

/** Event chưa xử lý, chưa quá số lần thử, đã tới giờ thử lại; cũ nhất trước. */
export async function listDueEventIds(client: PoolClient, options: { batchSize: number; maxAttempts: number }): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT id::text AS id
       FROM lop_hoc.zoom_webhook_events
      WHERE processed_at IS NULL
        AND process_attempts < $2::int
        AND (next_attempt_at IS NULL OR next_attempt_at <= now())
      ORDER BY received_at, id
      LIMIT $1::int`,
    [options.batchSize, options.maxAttempts],
  );
  return rows.map((row) => row.id);
}

/** Event đang lỗi (đã thử ≥ 1 lần mà chưa xong) và trong đó số event đã hết số lần thử — cần người xem. */
export async function countFailingEvents(client: PoolClient, maxAttempts: number): Promise<{ failing: number; stuck: number }> {
  const { rows } = await client.query<{ failing: string; stuck: string }>(
    `SELECT count(*)::text AS failing,
            count(*) FILTER (WHERE process_attempts >= $1::int)::text AS stuck
       FROM lop_hoc.zoom_webhook_events
      WHERE processed_at IS NULL AND process_attempts > 0`,
    [maxAttempts],
  );
  return { failing: Number(rows[0]?.failing ?? 0), stuck: Number(rows[0]?.stuck ?? 0) };
}

/** Khoá và đọc một event còn chưa xử lý; `undefined` nếu đã có nhịp khác xử lý xong. */
export async function lockPendingEvent(client: PoolClient, id: string): Promise<ZoomEventRow | undefined> {
  const { rows } = await client.query<{
    id: string;
    event_type: string;
    event_ts: Date | null;
    payload: unknown;
    process_attempts: number;
  }>(
    `SELECT id::text AS id, event_type, event_ts, payload, process_attempts
       FROM lop_hoc.zoom_webhook_events
      WHERE id = $1::bigint AND processed_at IS NULL
        FOR UPDATE SKIP LOCKED`,
    [id],
  );
  const row = rows[0];
  return row
    ? { id: row.id, eventType: row.event_type, eventTs: row.event_ts, payload: row.payload, processAttempts: row.process_attempts }
    : undefined;
}

export async function markEventProcessed(client: PoolClient, id: string, errorCode: string | null): Promise<void> {
  await client.query(
    `UPDATE lop_hoc.zoom_webhook_events
        SET processed_at = now(), last_error_code = $2, next_attempt_at = NULL
      WHERE id = $1::bigint`,
    [id, errorCode],
  );
}

/** Ghi một lần xử lý lỗi; chạy ngoài transaction của event (đã ROLLBACK). */
export async function markEventFailed(client: PoolClient, id: string, errorCode: string, nextAttemptAt: Date): Promise<void> {
  await client.query(
    `UPDATE lop_hoc.zoom_webhook_events
        SET process_attempts = process_attempts + 1, last_error_code = $2, next_attempt_at = $3::timestamptz
      WHERE id = $1::bigint AND processed_at IS NULL`,
    [id, errorCode, nextAttemptAt],
  );
}

export type ZoomSessionLookup =
  | { readonly kind: "found"; readonly session: ZoomSessionRow }
  | { readonly kind: "none" }
  | { readonly kind: "ambiguous" };

/** Buổi của lớp `zoom_auto` có `meeting_id` này, khoá dòng; trùng nhiều buổi thì không đoán. */
export async function lockSessionByMeetingId(client: PoolClient, meetingId: string): Promise<ZoomSessionLookup> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT s.id::text AS id
       FROM lop_hoc.cohort_sessions s
       JOIN lop_hoc.cohorts c ON c.id = s.cohort_id
      WHERE s.meeting_id = $1 AND c.zoom_auto
      ORDER BY s.id
        FOR UPDATE OF s`,
    [meetingId],
  );
  if (rows.length === 0) return { kind: "none" };
  if (rows.length > 1) return { kind: "ambiguous" };
  return { kind: "found", session: { id: rows[0]!.id } };
}

/** `meeting.started`: ghi uuid và giờ bắt đầu thực nếu buổi chưa có. */
export async function applyMeetingStarted(
  client: PoolClient,
  sessionId: string,
  input: { meetingUuid: string | null; startedAt: Date },
): Promise<void> {
  await client.query(
    `UPDATE lop_hoc.cohort_sessions
        SET meeting_uuid = COALESCE(meeting_uuid, $2),
            actual_started_at = COALESCE(actual_started_at, $3::timestamptz),
            updated_at = now()
      WHERE id = $1::bigint`,
    [sessionId, input.meetingUuid, input.startedAt],
  );
}

/** `meeting.ended`: giờ kết thúc thực (lấy mốc muộn nhất đã biết) và `attendance_status = 'pending'` nếu còn NULL. */
export async function applyMeetingEnded(client: PoolClient, sessionId: string, input: { endedAt: Date }): Promise<void> {
  await client.query(
    `UPDATE lop_hoc.cohort_sessions
        SET actual_ended_at = GREATEST(COALESCE(actual_ended_at, $2::timestamptz), $2::timestamptz),
            attendance_status = COALESCE(attendance_status, 'pending'),
            updated_at = now()
      WHERE id = $1::bigint`,
    [sessionId, input.endedAt],
  );
}

/** `enrollment_id` của registrant thuộc ĐÚNG buổi này; `null` nếu không có / không khớp. */
export async function findEnrollmentByRegistrant(
  client: PoolClient,
  sessionId: string,
  registrantId: string,
): Promise<string | null> {
  const { rows } = await client.query<{ enrollment_id: string }>(
    `SELECT enrollment_id::text AS enrollment_id
       FROM lop_hoc.zoom_registrants
      WHERE cohort_session_id = $1::bigint AND registrant_id = $2`,
    [sessionId, registrantId],
  );
  return rows[0]?.enrollment_id ?? null;
}

export interface WebhookIntervalInput {
  readonly sessionId: string;
  readonly meetingUuid: string;
  readonly enrollmentId: string | null;
  readonly registrantId: string | null;
  readonly participantKey: string;
  readonly displayName: string | null;
  readonly joinAt: Date;
}

/** `participant_joined`: một khoảng mở `source = 'webhook'`; xử lý lại cùng event không nhân dòng. */
export async function insertWebhookInterval(client: PoolClient, input: WebhookIntervalInput): Promise<void> {
  await client.query(
    `INSERT INTO lop_hoc.zoom_participant_intervals
       (cohort_session_id, meeting_uuid, enrollment_id, registrant_id, participant_key, display_name, join_at, source)
     VALUES ($1::bigint, $2, $3::bigint, $4, $5, $6, $7::timestamptz, 'webhook')
     ON CONFLICT (meeting_uuid, participant_key, join_at, source) DO NOTHING`,
    [
      input.sessionId,
      input.meetingUuid,
      input.enrollmentId,
      input.registrantId,
      input.participantKey,
      input.displayName,
      input.joinAt,
    ],
  );
}

/** `participant_left`: đóng khoảng mở gần nhất của cùng `participant_key`; `false` nếu không có khoảng mở. */
export async function closeLatestOpenInterval(
  client: PoolClient,
  input: { sessionId: string; meetingUuid: string; participantKey: string; leaveAt: Date },
): Promise<boolean> {
  const { rowCount } = await client.query(
    `UPDATE lop_hoc.zoom_participant_intervals
        SET leave_at = GREATEST(join_at, $4::timestamptz)
      WHERE id = (
        SELECT id FROM lop_hoc.zoom_participant_intervals
         WHERE cohort_session_id = $1::bigint AND meeting_uuid = $2 AND participant_key = $3
           AND source = 'webhook' AND leave_at IS NULL
         ORDER BY join_at DESC, id DESC
         LIMIT 1
           FOR UPDATE
      )`,
    [input.sessionId, input.meetingUuid, input.participantKey, input.leaveAt],
  );
  return (rowCount ?? 0) > 0;
}

/** Lượt họp này đã gắn một bài video (`bai_viet_video.meeting_uuid`): bản ghi của nó thuộc bài, không thuộc buổi học. */
export async function isVideoMeeting(client: PoolClient, meetingUuid: string): Promise<boolean> {
  const { rows } = await client.query(`SELECT 1 FROM lop_hoc.bai_viet_video WHERE meeting_uuid = $1`, [meetingUuid]);
  return rows.length > 0;
}

/** `recording.completed`: một dòng `pending` mỗi file của BUỔI HỌC; gửi lại event không nhân dòng. */
export async function insertRecordingFile(
  client: PoolClient,
  input: { sessionId: string; meetingUuid: string; zoomFileId: string; fileType: string },
): Promise<void> {
  await client.query(
    `INSERT INTO lop_hoc.zoom_recording_files (cohort_session_id, meeting_uuid, zoom_file_id, file_type, status)
     VALUES ($1::bigint, $2, $3, $4, 'pending')
     ON CONFLICT (meeting_uuid, zoom_file_id) DO NOTHING`,
    [input.sessionId, input.meetingUuid, input.zoomFileId, input.fileType],
  );
}

export interface RiengFileInput {
  readonly sessionId: string;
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
 * `recording.completed`: một dòng `pending` mỗi file RIÊNG của buổi học (tiếng từng người, timeline, chat, tóm tắt AI) ở bảng
 * riêng, tách khỏi `zoom_recording_files`. Gửi lại event không nhân dòng và không ghi đè dòng đã có.
 */
export async function insertRiengFile(client: PoolClient, input: RiengFileInput): Promise<void> {
  await client.query(
    `INSERT INTO lop_hoc.zoom_recording_rieng
       (cohort_session_id, meeting_uuid, zoom_file_id, loai, recording_type, ten_hien_thi, file_extension, file_size,
        recording_start, recording_end, status)
     VALUES ($1::bigint, $2, $3, $4, $5, $6, $7, $8::bigint, $9::timestamptz, $10::timestamptz, 'pending')
     ON CONFLICT (meeting_uuid, zoom_file_id) DO NOTHING`,
    [
      input.sessionId,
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
}

/** Xoá tối đa `batchSize` event có `received_at` quá `retentionDays` ngày; trả số dòng đã xoá. */
export async function purgeExpiredEvents(client: PoolClient, options: { retentionDays: number; batchSize: number }): Promise<number> {
  const { rowCount } = await client.query(
    `DELETE FROM lop_hoc.zoom_webhook_events
      WHERE id IN (
        SELECT id FROM lop_hoc.zoom_webhook_events
         WHERE received_at < now() - make_interval(days => $1::int)
         ORDER BY received_at
         LIMIT $2::int
      )`,
    [options.retentionDays, options.batchSize],
  );
  return rowCount ?? 0;
}
