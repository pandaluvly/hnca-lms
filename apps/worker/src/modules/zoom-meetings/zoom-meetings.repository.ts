import type { PoolClient } from "pg";

export interface DueZoomSession {
  sessionId: string;
  sessionDate: Date;
  durationMinutes: number;
  calendarSequence: number;
  /** `null`: buổi chưa có meeting, job sẽ tạo. Có giá trị: job tạo trước đó, cần đẩy lại giờ. */
  meetingId: string | null;
  topic: string;
  attempts: number;
}

/**
 * Buổi cần tạo hoặc cập nhật meeting: lớp `zoom_auto`, buổi `scheduled` chưa diễn ra, CÓ giảng viên chính
 * (`session_staff.role = 'lead'`, QĐ6 — thiếu thì bỏ qua, không lỗi), tới hạn thử lại, và hoặc chưa có
 * `meeting_id`, hoặc job đã tạo meeting (`zoom_synced_sequence` có giá trị) mà buổi đã dời sau đó.
 * Buổi có `meeting_id` nhập tay (`zoom_synced_sequence` NULL) không bao giờ bị job đụng.
 *
 * `at` chỉ để test cố định "bây giờ"; production truyền `undefined` và DB tự dùng `now()`.
 */
export async function findDueZoomSessions(client: PoolClient, limit: number, at?: Date): Promise<DueZoomSession[]> {
  const { rows } = await client.query<{
    id: string;
    session_date: Date;
    duration_minutes: number;
    calendar_sequence: number;
    meeting_id: string | null;
    topic: string;
    attempts: number;
  }>(
    `SELECT cs.id::text AS id, cs.session_date, cs.duration_minutes, cs.calendar_sequence, cs.meeting_id,
            left(c.title || ' — ' || l.title, 200) AS topic, cs.zoom_sync_attempts AS attempts
       FROM lop_hoc.cohort_sessions cs
       JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id
       JOIN lop_hoc.lessons l ON l.id = cs.lesson_id
      WHERE c.zoom_auto
        AND cs.status = 'scheduled'
        AND cs.session_date > COALESCE($2::timestamptz, now())
        AND (cs.zoom_sync_next_at IS NULL OR cs.zoom_sync_next_at <= COALESCE($2::timestamptz, now()))
        AND EXISTS (
          SELECT 1 FROM lop_hoc.session_staff ss
           WHERE ss.cohort_session_id = cs.id AND ss.role = 'lead'
        )
        AND (
          cs.meeting_id IS NULL
          OR (cs.zoom_synced_sequence IS NOT NULL AND cs.zoom_synced_sequence < cs.calendar_sequence)
        )
      ORDER BY cs.session_date, cs.id
      LIMIT $1`,
    [limit, at ?? null],
  );
  return rows.map((row) => ({
    sessionId: row.id,
    sessionDate: row.session_date,
    durationMinutes: row.duration_minutes,
    calendarSequence: row.calendar_sequence,
    meetingId: row.meeting_id,
    topic: row.topic,
    attempts: row.attempts,
  }));
}

/**
 * Ghi meeting vừa tạo, chỉ khi buổi VẪN đủ điều kiện mà truy vấn chọn đã dùng: lớp còn `zoom_auto`, buổi còn
 * `scheduled`, chưa có `meeting_id`. Admin có thể tắt cờ trong lúc job đang chờ Zoom trả lời, nên điều kiện
 * được kiểm lại ngay trong câu UPDATE (CAS). Trước đó lấy khoá advisory chia sẻ theo lớp — cùng khoá mà
 * `PATCH /cohorts/:id/zoom-auto` lấy độc quyền — để câu UPDATE đọc cờ SAU khi một lần tắt cờ đang dở đã
 * commit, và lần tắt cờ đến sau phải chờ giao dịch ghi này xong. Không dùng `SELECT … FOR SHARE` trên dòng
 * lớp vì lệnh đó đòi quyền UPDATE trên `lop_hoc.cohorts`, mà worker chỉ có SELECT.
 *
 * `meeting_url` để NULL: link vào học là của từng registrant, `join_url`/`start_url` của host không được lưu.
 * Trả `false` ⇒ caller xoá meeting vừa tạo và không ghi gì lên buổi.
 */
export async function recordMeetingCreated(
  client: PoolClient,
  input: { sessionId: string; meetingId: string; syncedSequence: number },
): Promise<boolean> {
  await client.query(
    `SELECT pg_advisory_xact_lock_shared(hashtext('zoom_cohort'), hashtext(cs.cohort_id::text))
       FROM lop_hoc.cohort_sessions cs WHERE cs.id = $1`,
    [input.sessionId],
  );
  const result = await client.query(
    `UPDATE lop_hoc.cohort_sessions cs
        SET meeting_id = $2, meeting_provider = 'zoom', meeting_url = NULL,
            zoom_synced_sequence = $3, zoom_sync_attempts = 0, zoom_sync_next_at = NULL,
            zoom_sync_last_error_code = NULL
       FROM lop_hoc.cohorts c
      WHERE cs.id = $1
        AND c.id = cs.cohort_id
        AND c.zoom_auto
        AND cs.status = 'scheduled'
        AND cs.meeting_id IS NULL`,
    [input.sessionId, input.meetingId, input.syncedSequence],
  );
  return result.rowCount === 1;
}

/**
 * Ghi lần đẩy giờ thành công. `GREATEST` để một nhịp chậm không kéo `zoom_synced_sequence` lùi lại khi
 * buổi lại dời trong lúc đang gọi Zoom — lần dời sau vẫn còn `synced < calendar` và được đẩy ở nhịp kế.
 */
export async function recordMeetingUpdated(
  client: PoolClient,
  input: { sessionId: string; meetingId: string; syncedSequence: number },
): Promise<boolean> {
  const result = await client.query(
    `UPDATE lop_hoc.cohort_sessions
        SET zoom_synced_sequence = GREATEST(zoom_synced_sequence, $3), zoom_sync_attempts = 0,
            zoom_sync_next_at = NULL, zoom_sync_last_error_code = NULL
      WHERE id = $1 AND meeting_id = $2 AND zoom_synced_sequence IS NOT NULL`,
    [input.sessionId, input.meetingId, input.syncedSequence],
  );
  return result.rowCount === 1;
}

export async function recordSyncFailure(
  client: PoolClient,
  input: { sessionId: string; errorCode: string; nextAt: Date },
): Promise<void> {
  await client.query(
    `UPDATE lop_hoc.cohort_sessions
        SET zoom_sync_attempts = zoom_sync_attempts + 1, zoom_sync_next_at = $3, zoom_sync_last_error_code = $2
      WHERE id = $1`,
    [input.sessionId, input.errorCode, input.nextAt],
  );
}

export interface PasscodeBackfillSession {
  sessionId: string;
  meetingId: string;
}

/**
 * Buổi job đã tạo meeting (`zoom_synced_sequence` có giá trị) nhưng chưa có `meeting_passcode`: lớp còn `zoom_auto`,
 * buổi còn `scheduled` và chưa diễn ra. KHÔNG xét `zoom_sync_next_at`/`zoom_sync_attempts`: các cột đó là backoff của đồng bộ
 * meeting (tạo, đẩy giờ), bước bù passcode có backoff riêng trong bộ nhớ. Buổi có meeting nhập tay không bao giờ bị job
 * đụng. `at` chỉ để test cố định "bây giờ".
 */
export async function findSessionsMissingPasscode(
  client: PoolClient,
  limit: number,
  at?: Date,
): Promise<PasscodeBackfillSession[]> {
  const { rows } = await client.query<{ id: string; meeting_id: string }>(
    `SELECT cs.id::text AS id, cs.meeting_id
       FROM lop_hoc.cohort_sessions cs
       JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id
      WHERE c.zoom_auto
        AND cs.status = 'scheduled'
        AND cs.session_date > COALESCE($2::timestamptz, now())
        AND cs.meeting_id IS NOT NULL
        AND cs.zoom_synced_sequence IS NOT NULL
        AND cs.meeting_passcode IS NULL
      ORDER BY cs.session_date, cs.id
      LIMIT $1`,
    [limit, at ?? null],
  );
  return rows.map((row) => ({ sessionId: row.id, meetingId: row.meeting_id }));
}

/**
 * Ghi passcode của meeting do job tạo. Chỉ ghi khi buổi vẫn giữ đúng meeting đó, vẫn do job tạo và chưa có
 * passcode: không đè passcode admin nhập tay. Passcode là bí mật của meeting, không log.
 */
export async function recordMeetingPasscode(
  client: PoolClient,
  input: { sessionId: string; meetingId: string; passcode: string },
): Promise<boolean> {
  const result = await client.query(
    `UPDATE lop_hoc.cohort_sessions
        SET meeting_passcode = $3
      WHERE id = $1 AND meeting_id = $2 AND zoom_synced_sequence IS NOT NULL AND meeting_passcode IS NULL`,
    [input.sessionId, input.meetingId, input.passcode],
  );
  return result.rowCount === 1;
}
