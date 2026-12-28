// Truy cập DB của job `zoom_attendance`: nhận buổi tới hạn, thay khoảng có mặt bằng bản Report, ghi điểm danh theo quy tắc ưu
// tiên (chỉ ghi đè bản ghi do chính Zoom ghi), tính lại tiến độ bài học, chốt trạng thái buổi và ghi dấu lỗi/báo staff.
//
// Điểm danh ghi bằng `INSERT … ON CONFLICT DO NOTHING` rồi một câu `UPDATE … WHERE source = 'zoom_webhook' AND status <> 'excused'`,
// để quy tắc ưu tiên nằm ở DB, không ở bước "đọc rồi ghi": bản ghi `manual`, `csv_import`, `self_checkin` hay `excused` bị
// check-in/staff ghi chen giữa vẫn không bị đè.

import type { PoolClient } from "pg";
import { deriveLessonProgress } from "@hnca/shared";
import { HOC_BU_ORIGIN_STATUSES_SQL } from "../../config/constants.js";

export interface DueSession {
  readonly id: string;
  readonly cohortId: string;
  readonly lessonId: string;
  readonly meetingUuid: string | null;
  /** Giờ bắt đầu trên lịch (`session_date`). */
  readonly scheduledStartAt: Date;
  /** Thời lượng trên lịch (`duration_minutes`). */
  readonly durationMinutes: number;
  readonly startedAt: Date | null;
  readonly endedAt: Date;
  readonly attempts: number;
  readonly firstFailedAt: Date | null;
}

/**
 * Buổi `pending` đã kết thúc quá `settleAfterMs` và tới hạn thử lại. Cũ nhất trước. `at` chỉ để test; production để trống
 * (đồng hồ DB).
 */
export async function findDueSessions(
  client: PoolClient,
  options: { batchSize: number; settleAfterMs: number; at?: Date },
): Promise<DueSession[]> {
  const { rows } = await client.query<{
    id: string;
    cohort_id: string;
    lesson_id: string;
    meeting_uuid: string | null;
    session_date: Date;
    duration_minutes: number;
    actual_started_at: Date | null;
    actual_ended_at: Date;
    attendance_sync_attempts: number;
    attendance_sync_first_failed_at: Date | null;
  }>(
    `SELECT cs.id::text, cs.cohort_id::text, cs.lesson_id::text, cs.meeting_uuid, cs.session_date, cs.duration_minutes, cs.actual_started_at,
            cs.actual_ended_at, cs.attendance_sync_attempts, cs.attendance_sync_first_failed_at
       FROM lop_hoc.cohort_sessions cs
      WHERE cs.attendance_status = 'pending'
        AND cs.actual_ended_at IS NOT NULL
        AND cs.actual_ended_at <= COALESCE($3::timestamptz, now()) - make_interval(secs => $2::double precision)
        AND (cs.attendance_sync_next_at IS NULL OR cs.attendance_sync_next_at <= COALESCE($3::timestamptz, now()))
      ORDER BY cs.actual_ended_at, cs.id
      LIMIT $1`,
    [options.batchSize, options.settleAfterMs / 1000, options.at ?? null],
  );
  return rows.map((row) => ({
    id: row.id,
    cohortId: row.cohort_id,
    lessonId: row.lesson_id,
    meetingUuid: row.meeting_uuid,
    scheduledStartAt: row.session_date,
    durationMinutes: row.duration_minutes,
    startedAt: row.actual_started_at,
    endedAt: row.actual_ended_at,
    attempts: row.attendance_sync_attempts,
    firstFailedAt: row.attendance_sync_first_failed_at,
  }));
}

export interface SessionMeetingFacts {
  /** Mọi `meeting_uuid` của buổi (cột buổi, khoảng có mặt, file bản ghi). */
  readonly meetingUuids: string[];
  /**
   * `meeting_uuid` → số khoảng `webhook`/`report` đã tự khớp một ghi danh qua registrant (không tính khoảng staff gán tay): người học
   * thật sự thấy trong phòng. Buổi chạy lại sau khi đã chốt chỉ còn khoảng `report` của lần chốt trước, nên đếm cả hai nguồn.
   */
  readonly matchedLearnerIntervals: ReadonlyMap<string, number>;
  /** Tổng số khoảng có mặt của buổi (mọi nguồn, kể cả chưa khớp). */
  readonly totalIntervals: number;
}

export async function loadSessionMeetingFacts(client: PoolClient, session: DueSession): Promise<SessionMeetingFacts> {
  const uuids = await client.query<{ meeting_uuid: string }>(
    `SELECT meeting_uuid FROM lop_hoc.zoom_participant_intervals WHERE cohort_session_id = $1::bigint
     UNION
     SELECT meeting_uuid FROM lop_hoc.zoom_recording_files WHERE cohort_session_id = $1::bigint`,
    [session.id],
  );
  const set = new Set<string>(uuids.rows.map((row) => row.meeting_uuid));
  if (session.meetingUuid !== null && session.meetingUuid !== "") set.add(session.meetingUuid);

  const matched = await client.query<{ meeting_uuid: string; n: string }>(
    `SELECT meeting_uuid, count(*)::text AS n
       FROM lop_hoc.zoom_participant_intervals
      WHERE cohort_session_id = $1::bigint AND source IN ('webhook', 'report') AND enrollment_id IS NOT NULL AND assigned_by IS NULL
      GROUP BY meeting_uuid`,
    [session.id],
  );
  const total = await client.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM lop_hoc.zoom_participant_intervals WHERE cohort_session_id = $1::bigint`,
    [session.id],
  );
  return {
    meetingUuids: [...set].sort(),
    matchedLearnerIntervals: new Map(matched.rows.map((row) => [row.meeting_uuid, Number(row.n)])),
    totalIntervals: Number(total.rows[0]?.n ?? 0),
  };
}

/** Khoá buổi và xác nhận còn `pending`; trả `false` khi đã có lượt khác chốt (hoặc buổi biến mất). */
export async function lockPendingSession(client: PoolClient, sessionId: string): Promise<boolean> {
  const { rows } = await client.query<{ attendance_status: string | null }>(
    `SELECT attendance_status FROM lop_hoc.cohort_sessions WHERE id = $1::bigint FOR UPDATE`,
    [sessionId],
  );
  return rows[0]?.attendance_status === "pending";
}

/** `registrant_id` → ghi danh, chỉ trong các registrant của ĐÚNG buổi này. Không có đường khớp nào khác (tên, email). */
export async function loadRegistrantMap(client: PoolClient, sessionId: string, registrantIds: readonly string[]): Promise<Map<string, string>> {
  if (registrantIds.length === 0) return new Map();
  const { rows } = await client.query<{ registrant_id: string; enrollment_id: string }>(
    `SELECT registrant_id, enrollment_id::text FROM lop_hoc.zoom_registrants
      WHERE cohort_session_id = $1::bigint AND registrant_id = ANY($2::text[])`,
    [sessionId, [...registrantIds]],
  );
  return new Map(rows.map((row) => [row.registrant_id, row.enrollment_id]));
}

export interface ReportIntervalRow {
  readonly meetingUuid: string;
  readonly enrollmentId: string | null;
  readonly registrantId: string | null;
  readonly participantKey: string;
  readonly displayName: string | null;
  readonly joinAt: Date;
  readonly leaveAt: Date | null;
}

/**
 * Thay các khoảng `webhook`/`report` của buổi bằng bản Report. Khoảng staff đã gán tay (`assigned_by`) được giữ nguyên;
 * hàng Report trùng khoá với hàng được giữ thì bỏ qua (`ON CONFLICT DO NOTHING`). Trả số khoảng đã chèn.
 */
export async function replaceIntervalsWithReport(client: PoolClient, sessionId: string, rows: readonly ReportIntervalRow[]): Promise<number> {
  await client.query(
    `DELETE FROM lop_hoc.zoom_participant_intervals
      WHERE cohort_session_id = $1::bigint AND source IN ('webhook', 'report') AND assigned_by IS NULL`,
    [sessionId],
  );
  if (rows.length === 0) return 0;
  const result = await client.query(
    `INSERT INTO lop_hoc.zoom_participant_intervals
       (cohort_session_id, meeting_uuid, enrollment_id, registrant_id, participant_key, display_name, join_at, leave_at, source)
     SELECT $1::bigint, t.meeting_uuid, t.enrollment_id, t.registrant_id, t.participant_key, t.display_name, t.join_at, t.leave_at, 'report'
       FROM unnest($2::text[], $3::bigint[], $4::text[], $5::text[], $6::text[], $7::timestamptz[], $8::timestamptz[])
            AS t(meeting_uuid, enrollment_id, registrant_id, participant_key, display_name, join_at, leave_at)
     ON CONFLICT (meeting_uuid, participant_key, join_at, source) DO NOTHING`,
    [
      sessionId,
      rows.map((row) => row.meetingUuid),
      rows.map((row) => row.enrollmentId),
      rows.map((row) => row.registrantId),
      rows.map((row) => row.participantKey),
      rows.map((row) => row.displayName),
      rows.map((row) => row.joinAt),
      rows.map((row) => row.leaveAt),
    ],
  );
  return result.rowCount ?? 0;
}

export interface MatchedInterval {
  readonly enrollmentId: string;
  readonly joinAt: Date;
  readonly leaveAt: Date | null;
}

/** Mọi khoảng đã khớp một ghi danh của buổi (mọi nguồn): nguồn tính phút. */
export async function loadMatchedIntervals(client: PoolClient, sessionId: string): Promise<MatchedInterval[]> {
  const { rows } = await client.query<{ enrollment_id: string; join_at: Date; leave_at: Date | null }>(
    `SELECT enrollment_id::text, join_at, leave_at FROM lop_hoc.zoom_participant_intervals
      WHERE cohort_session_id = $1::bigint AND enrollment_id IS NOT NULL`,
    [sessionId],
  );
  return rows.map((row) => ({ enrollmentId: row.enrollment_id, joinAt: row.join_at, leaveAt: row.leave_at }));
}

export async function countIntervals(client: PoolClient, sessionId: string): Promise<number> {
  const { rows } = await client.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM lop_hoc.zoom_participant_intervals WHERE cohort_session_id = $1::bigint`,
    [sessionId],
  );
  return Number(rows[0]?.n ?? 0);
}

export interface ParticipantEnrollment {
  readonly enrollmentId: string;
  readonly cohortId: string;
}

/**
 * Ghi danh bị ghi `absent` khi không có mặt: còn hiệu lực (cùng tập "nợ buổi" của hoc-bu: `active`, `completed`) và đã có hiệu
 * lực trước khi buổi kết thúc. Gồm ghi danh của lớp và ghi danh đang được xếp học bù vào buổi này (`lop_hoc.hoc_bu`,
 * `buoi_bu_id` = buổi, `trang_thai = 'da_xep'`; học bù đã huỷ không tính — cùng nguồn sự thật với `hoc-bu.service` của API).
 */
export async function listEligibleEnrollments(
  client: PoolClient,
  options: { sessionId: string; cohortId: string; endedAt: Date },
): Promise<ParticipantEnrollment[]> {
  const { rows } = await client.query<{ id: string; cohort_id: string }>(
    `SELECT e.id::text, e.cohort_id::text AS cohort_id
       FROM lop_hoc.enrollments e
      WHERE e.status IN ${HOC_BU_ORIGIN_STATUSES_SQL}
        AND COALESCE(e.activated_at, e.enrolled_at) <= $3::timestamptz
        AND (e.cohort_id = $2::bigint
             OR e.id IN (SELECT hb.enrollment_id FROM lop_hoc.hoc_bu hb WHERE hb.buoi_bu_id = $1::bigint AND hb.trang_thai = 'da_xep'))
      ORDER BY e.id`,
    [options.sessionId, options.cohortId, options.endedAt],
  );
  return rows.map((row) => ({ enrollmentId: row.id, cohortId: row.cohort_id }));
}

/** Cohort của các ghi danh (để biết ghi danh nào thuộc đúng lớp của buổi khi tính lại tiến độ). */
export async function loadEnrollmentCohorts(client: PoolClient, enrollmentIds: readonly string[]): Promise<Map<string, string>> {
  if (enrollmentIds.length === 0) return new Map();
  const { rows } = await client.query<{ id: string; cohort_id: string }>(
    `SELECT id::text, cohort_id::text AS cohort_id FROM lop_hoc.enrollments WHERE id = ANY($1::bigint[])`,
    [[...enrollmentIds]],
  );
  return new Map(rows.map((row) => [row.id, row.cohort_id]));
}

export interface AttendanceWrite {
  readonly enrollmentId: string;
  readonly status: "present" | "late" | "absent";
  readonly minutes: number;
}

export interface AttendanceWriteResult {
  /** Dòng mới hoặc đã đổi (kèm trạng thái cũ nếu có). */
  readonly written: ReadonlyArray<{ enrollmentId: string; status: string; previousStatus: string | null }>;
  /** Dòng được giữ nguyên vì nguồn khác `zoom_webhook` hoặc đã `excused`. */
  readonly keptByPrecedence: number;
}

/**
 * Ghi điểm danh Zoom bằng hai câu liền nhau (chạy trong transaction của người gọi):
 *   1. `INSERT … ON CONFLICT DO NOTHING` cho ghi danh chưa có dòng — một dòng do check-in/staff chen vào trước không bị đè.
 *   2. `UPDATE … WHERE` cho dòng đã có: CHỈ đổi khi dòng đó do chính Zoom ghi (`source = 'zoom_webhook'`), chưa `excused`, và
 *      trạng thái/số phút thật sự đổi (chạy lại không đổi `updated_at`).
 * Mọi nguồn khác (`manual`, `csv_import`, `self_checkin`) giữ nguyên. Điều kiện nằm trong câu SQL nên kiểm trên dòng mới nhất
 * sau khi khoá dòng, không phải trên bản đọc trước đó.
 */
export async function upsertZoomAttendance(
  client: PoolClient,
  sessionId: string,
  writes: readonly AttendanceWrite[],
): Promise<AttendanceWriteResult> {
  if (writes.length === 0) return { written: [], keptByPrecedence: 0 };
  const ids = writes.map((write) => write.enrollmentId);
  const statuses = writes.map((write) => write.status);
  const minutes = writes.map((write) => write.minutes);

  const before = await client.query<{ enrollment_id: string; status: string }>(
    `SELECT enrollment_id::text, status FROM lop_hoc.attendance_records
      WHERE cohort_session_id = $1::bigint AND enrollment_id = ANY($2::bigint[])`,
    [sessionId, ids],
  );
  const previous = new Map(before.rows.map((row) => [row.enrollment_id, row.status]));

  const inserted = await client.query<{ enrollment_id: string; status: string }>(
    `INSERT INTO lop_hoc.attendance_records (enrollment_id, cohort_session_id, status, attendance_minutes, source)
     SELECT t.enrollment_id, $1::bigint, t.status, t.minutes, 'zoom_webhook'
       FROM unnest($2::bigint[], $3::text[], $4::int[]) AS t(enrollment_id, status, minutes)
     ON CONFLICT (enrollment_id, cohort_session_id) DO NOTHING
     RETURNING enrollment_id::text, status`,
    [sessionId, ids, statuses, minutes],
  );
  const updated = await client.query<{ enrollment_id: string; status: string }>(
    `UPDATE lop_hoc.attendance_records ar
        SET status = t.status, attendance_minutes = t.minutes, updated_at = now()
       FROM unnest($2::bigint[], $3::text[], $4::int[]) AS t(enrollment_id, status, minutes)
      WHERE ar.cohort_session_id = $1::bigint AND ar.enrollment_id = t.enrollment_id
        AND ar.source = 'zoom_webhook'
        AND ar.status <> 'excused'
        AND (ar.status, ar.attendance_minutes) IS DISTINCT FROM (t.status, t.minutes)
    RETURNING ar.enrollment_id::text, ar.status`,
    [sessionId, ids, statuses, minutes],
  );
  const kept = await client.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM lop_hoc.attendance_records
      WHERE cohort_session_id = $1::bigint AND enrollment_id = ANY($2::bigint[])
        AND (source <> 'zoom_webhook' OR status = 'excused')`,
    [sessionId, ids],
  );
  return {
    written: [
      ...inserted.rows.map((row) => ({ enrollmentId: row.enrollment_id, status: row.status, previousStatus: null })),
      ...updated.rows.map((row) => ({ enrollmentId: row.enrollment_id, status: row.status, previousStatus: previous.get(row.enrollment_id) ?? null })),
    ],
    keptByPrecedence: Number(kept.rows[0]?.n ?? 0),
  };
}

/**
 * Tính lại tiến độ bài học của một ghi danh sau khi điểm danh đổi — cùng quy tắc `recomputeLessonProgress` của API (luật ở
 * `@hnca/shared`): dòng `completed` là cố định; còn lại suy ra từ tín hiệu hiện có.
 */
export async function recomputeLessonProgress(client: PoolClient, enrollmentId: string, lessonId: string): Promise<void> {
  const existing = await client.query<{ id: string; status: string; video_percent: number }>(
    `SELECT id::text, status, video_percent FROM lop_hoc.lesson_progress
      WHERE enrollment_id = $1::bigint AND lesson_id = $2::bigint FOR UPDATE`,
    [enrollmentId, lessonId],
  );
  let progress = existing.rows[0];
  if (!progress) {
    await client.query(
      `INSERT INTO lop_hoc.lesson_progress (enrollment_id, lesson_id) VALUES ($1::bigint, $2::bigint)
       ON CONFLICT (enrollment_id, lesson_id) DO NOTHING`,
      [enrollmentId, lessonId],
    );
    const inserted = await client.query<{ id: string; status: string; video_percent: number }>(
      `SELECT id::text, status, video_percent FROM lop_hoc.lesson_progress
        WHERE enrollment_id = $1::bigint AND lesson_id = $2::bigint FOR UPDATE`,
      [enrollmentId, lessonId],
    );
    progress = inserted.rows[0];
  }
  if (!progress) throw new Error("zoom attendance: lesson_progress biến mất sau khi chèn");
  if (progress.status === "completed") return;

  const signals = await client.query<{
    completion_policy: string;
    delivery_mode: string;
    has_video: boolean;
    has_assignment: boolean;
    has_attendance: boolean;
    has_submission: boolean;
    has_passed_submission: boolean;
  }>(
    `SELECT l.completion_policy,
            c.delivery_mode,
            l.video_id IS NOT NULL AS has_video,
            EXISTS (SELECT 1 FROM lop_hoc.assignments a WHERE a.lesson_id = l.id) AS has_assignment,
            EXISTS (
              SELECT 1 FROM lop_hoc.attendance_records ar
                JOIN lop_hoc.cohort_sessions cs ON cs.id = ar.cohort_session_id
               WHERE ar.enrollment_id = e.id AND cs.cohort_id = e.cohort_id AND cs.lesson_id = l.id
                 AND ar.status IN ('present', 'late')
            ) AS has_attendance,
            EXISTS (
              SELECT 1 FROM lop_hoc.assignment_submissions s JOIN lop_hoc.assignments a ON a.id = s.assignment_id
               WHERE s.enrollment_id = e.id AND a.lesson_id = l.id AND s.status <> 'draft'
            ) AS has_submission,
            EXISTS (
              SELECT 1 FROM lop_hoc.assignment_submissions s JOIN lop_hoc.assignments a ON a.id = s.assignment_id
               WHERE s.enrollment_id = e.id AND a.lesson_id = l.id AND s.status = 'passed'
            ) AS has_passed_submission
       FROM lop_hoc.enrollments e
       JOIN lop_hoc.cohorts c ON c.id = e.cohort_id
       JOIN lop_hoc.lessons l ON l.id = $2::bigint
      WHERE e.id = $1::bigint`,
    [enrollmentId, lessonId],
  );
  const row = signals.rows[0];
  if (!row) throw new Error("zoom attendance: thiếu ghi danh hoặc bài học khi tính lại tiến độ");
  const { status } = deriveLessonProgress({
    completionPolicy: row.completion_policy,
    deliveryMode: row.delivery_mode,
    hasVideo: row.has_video,
    hasAssignment: row.has_assignment,
    hasAttendance: row.has_attendance,
    hasSubmission: row.has_submission,
    hasPassedSubmission: row.has_passed_submission,
    videoPercent: progress.video_percent,
  });
  await client.query(
    `UPDATE lop_hoc.lesson_progress
        SET status = $2, completed_at = CASE WHEN $2 = 'completed' THEN now() ELSE NULL END, last_accessed_at = now()
      WHERE id = $1::bigint`,
    [progress.id, status],
  );
}

/**
 * Chốt buổi `final` (kèm `attendance_finalized_at`): xoá dấu lỗi của chuỗi thử lại, kể cả mã lỗi cuối.
 */
export async function markSessionFinal(client: PoolClient, sessionId: string): Promise<void> {
  await client.query(
    `UPDATE lop_hoc.cohort_sessions
        SET attendance_status = 'final', attendance_finalized_at = now(),
            attendance_sync_attempts = 0, attendance_sync_next_at = NULL, attendance_sync_first_failed_at = NULL,
            attendance_sync_last_error_code = NULL, updated_at = now()
      WHERE id = $1::bigint AND attendance_status = 'pending'`,
    [sessionId],
  );
}

/**
 * Chốt buổi `provisional`: không có `attendance_finalized_at`. Dấu thử lại (số lần, giờ thử, mốc lỗi đầu) được xoá; mã lỗi
 * của lần đối soát lỗi cuối ở lại để tra lý do.
 */
export async function markSessionProvisional(client: PoolClient, sessionId: string): Promise<void> {
  await client.query(
    `UPDATE lop_hoc.cohort_sessions
        SET attendance_status = 'provisional', attendance_finalized_at = NULL,
            attendance_sync_attempts = 0, attendance_sync_next_at = NULL, attendance_sync_first_failed_at = NULL, updated_at = now()
      WHERE id = $1::bigint AND attendance_status = 'pending'`,
    [sessionId],
  );
}

/** Ghi một lần đối soát lỗi: tăng số lần, giữ mốc lỗi đầu của chuỗi, đặt mã lỗi và giờ thử lại. */
export async function recordSyncFailure(
  client: PoolClient,
  sessionId: string,
  failure: { errorCode: string; nextAttemptAt: Date },
): Promise<void> {
  await client.query(
    `UPDATE lop_hoc.cohort_sessions
        SET attendance_sync_attempts = attendance_sync_attempts + 1,
            attendance_sync_first_failed_at = COALESCE(attendance_sync_first_failed_at, now()),
            attendance_sync_last_error_code = $2, attendance_sync_next_at = $3::timestamptz, updated_at = now()
      WHERE id = $1::bigint AND attendance_status = 'pending'`,
    [sessionId, failure.errorCode, failure.nextAttemptAt],
  );
}

export interface AttendanceHealth {
  /** Buổi `pending` đang lỗi liên tiếp quá `downAfterMs`. */
  readonly stuck: number;
  /** Buổi `pending` đang trong chuỗi thử lại (đã lỗi ít nhất một lần). */
  readonly retrying: number;
  /** Buổi `provisional` chưa báo staff hoặc mới báo trong `provisionalDownForMs` gần đây. */
  readonly degraded: number;
}

export async function countAttendanceHealth(
  client: PoolClient,
  options: { downAfterMs: number; provisionalDownForMs: number },
): Promise<AttendanceHealth> {
  const { rows } = await client.query<{ stuck: string; retrying: string; degraded: string }>(
    `SELECT count(*) FILTER (WHERE attendance_status = 'pending'
                              AND attendance_sync_first_failed_at <= now() - make_interval(secs => $1::double precision))::text AS stuck,
            count(*) FILTER (WHERE attendance_status = 'pending' AND attendance_sync_attempts > 0)::text AS retrying,
            count(*) FILTER (WHERE attendance_status = 'provisional'
                              AND (attendance_alerted_at IS NULL
                                   OR attendance_alerted_at > now() - make_interval(secs => $2::double precision)))::text AS degraded
       FROM lop_hoc.cohort_sessions
      WHERE attendance_status IN ('pending', 'provisional')`,
    [options.downAfterMs / 1000, options.provisionalDownForMs / 1000],
  );
  const row = rows[0];
  return { stuck: Number(row?.stuck ?? 0), retrying: Number(row?.retrying ?? 0), degraded: Number(row?.degraded ?? 0) };
}

export interface ProvisionalAlertSession {
  readonly id: string;
  readonly cohortId: string;
  readonly cohortTitle: string;
  readonly sessionDate: Date;
}

/**
 * Giành (đánh `attendance_alerted_at`) các buổi `provisional` chưa báo staff, mỗi buổi đúng một lần: `UPDATE … WHERE
 * attendance_alerted_at IS NULL … RETURNING` nên hai lượt không báo trùng. Chạy trong transaction của người gọi để đánh dấu và
 * thông báo thành công/thất bại cùng nhau.
 */
export async function claimProvisionalSessions(client: PoolClient): Promise<ProvisionalAlertSession[]> {
  const { rows } = await client.query<{ id: string; cohort_id: string; cohort_title: string; session_date: Date }>(
    `WITH claimed AS (
       UPDATE lop_hoc.cohort_sessions cs
          SET attendance_alerted_at = now()
        WHERE cs.id IN (
          SELECT p.id FROM lop_hoc.cohort_sessions p
           WHERE p.attendance_status = 'provisional' AND p.attendance_alerted_at IS NULL
           ORDER BY p.id
             FOR UPDATE SKIP LOCKED
        )
        RETURNING cs.id, cs.cohort_id, cs.session_date
     )
     SELECT claimed.id::text, claimed.cohort_id::text AS cohort_id, c.title AS cohort_title, claimed.session_date
       FROM claimed JOIN lop_hoc.cohorts c ON c.id = claimed.cohort_id
      ORDER BY claimed.id`,
  );
  return rows.map((row) => ({ id: row.id, cohortId: row.cohort_id, cohortTitle: row.cohort_title, sessionDate: row.session_date }));
}
