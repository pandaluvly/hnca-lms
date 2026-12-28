import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { HOC_BU_ORIGIN_STATUSES_SQL } from "../../config/constants.js";

export interface DueSessionReminder {
  sessionId: string;
  /** Lớp chứa buổi; đích của link buổi học với học viên của chính lớp (người học bù đi qua `cohortGocId`). */
  cohortId: string;
  sessionDate: Date;
  durationMinutes: number;
  lessonTitle: string;
  sessionNumber: number;
  totalSessions: number;
  cohortTitle: string;
  enrollmentId: string;
  userId: string;
  registeredEmail: string;
  hoTen: string;
  danhXung: "anh" | "chi" | null;
  zaloGroupInviteUrl: string | null;
  isRescheduled: boolean;
  /** Một `hoc_bu.id` đang xếp của người nhận khi họ học bù buổi này từ ghi danh ở lớp khác (nhiều dòng cùng buổi vẫn là MỘT nhắc); ngược lại `null`. */
  hocBuId: string | null;
  /** Lớp gốc của người học bù (đích của link buổi học); `null` với học viên của chính lớp. */
  cohortGocId: string | null;
  /**
   * Link vào lớp riêng của CHÍNH người nhận: `join_url` của registrant `created` thuộc ghi danh `enrollmentId` cho
   * buổi này (Zoom tự động). `null` khi chưa có registrant dùng được, khi người nhận học bù từ ghi danh ở lớp khác,
   * hoặc khi buổi bị khoá (`release_policy = 'locked'`). Link nhập tay của buổi không đi theo thư nhắc.
   */
  joinUrl: string | null;
  /** Meeting ID Zoom của buổi (dự phòng khi link không mở được); `null` khi buổi không phải Zoom, chưa có ID hoặc bị khoá. */
  zoomMeetingId: string | null;
  /** Passcode của meeting; chỉ khác `null` khi có `zoomMeetingId`. Link nhập tay không đi theo thư nhắc, passcode thì có. */
  zoomPasscode: string | null;
}

export function sessionReminderDedupeKey(sessionId: string, sessionDate: Date, userId: string): string {
  return `session_reminder:${sessionId}:${Math.floor(sessionDate.getTime() / 1000)}:${userId}`;
}

function deterministicEventId(key: string): string {
  const bytes = createHash("sha256").update(key).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export async function findDueSessionReminders(client: PoolClient): Promise<DueSessionReminder[]> {
  const { rows } = await client.query<DueSessionReminder>(
    `SELECT cs.id::text AS "sessionId", cs.cohort_id::text AS "cohortId", cs.session_date AS "sessionDate", cs.duration_minutes AS "durationMinutes",
            l.title AS "lessonTitle", c.title AS "cohortTitle", t.enrollment_id::text AS "enrollmentId", t.user_id::text AS "userId",
            t.hoc_bu_id::text AS "hocBuId", t.cohort_goc_id::text AS "cohortGocId",
            CASE WHEN cs.release_policy <> 'locked' THEN zr.join_url END AS "joinUrl",
            CASE WHEN cs.release_policy <> 'locked' AND cs.meeting_provider = 'zoom' THEN NULLIF(btrim(cs.meeting_id), '') END AS "zoomMeetingId",
            CASE WHEN cs.release_policy <> 'locked' AND cs.meeting_provider = 'zoom' AND NULLIF(btrim(cs.meeting_id), '') IS NOT NULL
                 THEN NULLIF(btrim(cs.meeting_passcode), '') END AS "zoomPasscode",
            u.email AS "registeredEmail", u.ho_ten AS "hoTen", u.danh_xung AS "danhXung", CASE WHEN t.hoc_bu_id IS NULL THEN c.zalo_group_invite_url END AS "zaloGroupInviteUrl",
            (SELECT count(*)::int FROM lop_hoc.cohort_sessions all_sessions
              WHERE all_sessions.cohort_id = cs.cohort_id AND all_sessions.status <> 'cancelled') AS "totalSessions",
            (SELECT count(*)::int FROM lop_hoc.cohort_sessions prior_sessions
              WHERE prior_sessions.cohort_id = cs.cohort_id AND prior_sessions.status <> 'cancelled'
                AND (prior_sessions.session_date, prior_sessions.id) <= (cs.session_date, cs.id)) AS "sessionNumber",
            EXISTS (
              SELECT 1 FROM he_thong.outbox_events previous
               WHERE previous.event_type = 'session.reminder_due'
                 AND previous.aggregate_id = cs.id
                 AND previous.payload_json->>'user_id' = t.user_id::text
                 AND (previous.payload_json->>'session_date')::timestamptz <> cs.session_date
            ) AS "isRescheduled"
       FROM lop_hoc.cohort_sessions cs
       JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id
       JOIN lop_hoc.lessons l ON l.id = cs.lesson_id
       JOIN (
         SELECT s.id AS session_id, e.id AS enrollment_id, e.user_id, NULL::bigint AS hoc_bu_id, NULL::bigint AS cohort_goc_id
           FROM lop_hoc.cohort_sessions s
           JOIN lop_hoc.enrollments e ON e.cohort_id = s.cohort_id AND e.status = 'active'
         UNION ALL
         -- Học bù: ghi danh GỐC (active|completed) của người được xếp vào buổi này, chỉ khi họ không có ghi danh active ở chính lớp của buổi.
         -- Một người một buổi một nhắc dù có nhiều dòng da_xep cùng trỏ buổi đó.
         (SELECT DISTINCT ON (hb.buoi_bu_id, e.user_id) hb.buoi_bu_id, e.id, e.user_id, hb.id, e.cohort_id
           FROM lop_hoc.hoc_bu hb
           JOIN lop_hoc.enrollments e ON e.id = hb.enrollment_id AND e.status IN ${HOC_BU_ORIGIN_STATUSES_SQL}
           JOIN lop_hoc.cohort_sessions s ON s.id = hb.buoi_bu_id
          WHERE hb.trang_thai = 'da_xep'
            AND NOT EXISTS (
              SELECT 1 FROM lop_hoc.enrollments own
               WHERE own.cohort_id = s.cohort_id AND own.user_id = e.user_id AND own.status = 'active'
            )
          ORDER BY hb.buoi_bu_id, e.user_id, hb.id)
       ) t ON t.session_id = cs.id
       JOIN he_thong.nguoi_dung u ON u.id = t.user_id
       LEFT JOIN lop_hoc.zoom_registrants zr
         ON zr.cohort_session_id = cs.id AND zr.enrollment_id = t.enrollment_id AND zr.status = 'created'
      WHERE cs.status = 'scheduled'
        AND c.status <> 'archived'
        AND cs.session_date - interval '2 hours' <= now()
        AND now() < cs.session_date
      ORDER BY cs.id, t.user_id`,
  );
  return rows;
}

export async function emitDueSessionReminderEvents(client: PoolClient): Promise<number> {
  const candidates = await findDueSessionReminders(client);
  let emitted = 0;
  for (const candidate of candidates) {
    const dedupeKey = sessionReminderDedupeKey(candidate.sessionId, candidate.sessionDate, candidate.userId);
    const payload = {
      session_id: candidate.sessionId,
      cohort_id: candidate.cohortId,
      session_date: candidate.sessionDate.toISOString(),
      duration_minutes: candidate.durationMinutes,
      lesson_title: candidate.lessonTitle,
      session_number: candidate.sessionNumber,
      total_sessions: candidate.totalSessions,
      cohort_title: candidate.cohortTitle,
      enrollment_id: candidate.enrollmentId,
      user_id: candidate.userId,
      registered_email: candidate.registeredEmail,
      ho_ten: candidate.hoTen,
      danh_xung: candidate.danhXung,
      zalo_group_invite_url: candidate.zaloGroupInviteUrl,
      is_rescheduled: candidate.isRescheduled,
      hoc_bu_id: candidate.hocBuId,
      cohort_goc_id: candidate.cohortGocId,
      join_url: candidate.joinUrl,
      zoom_meeting_id: candidate.zoomMeetingId,
      zoom_passcode: candidate.zoomPasscode,
      reminder_dedupe_key: dedupeKey,
    };
    const result = await client.query(
      `INSERT INTO he_thong.outbox_events (event_id, event_type, aggregate_type, aggregate_id, payload_json, correlation_id)
       VALUES ($1, 'session.reminder_due', 'cohort_session', $2, $3::jsonb, $4)
       ON CONFLICT (event_id) DO NOTHING`,
      [deterministicEventId(dedupeKey), candidate.sessionId, JSON.stringify(payload), dedupeKey],
    );
    emitted += result.rowCount ?? 0;
  }
  return emitted;
}

export type SessionStaffRole = "lead" | "assistant" | "technician";

export interface DueSessionStaffReminder {
  sessionId: string;
  sessionDate: Date;
  durationMinutes: number;
  lessonTitle: string;
  sessionNumber: number;
  totalSessions: number;
  cohortCode: string;
  cohortTitle: string;
  timezone: string;
  userId: string;
  role: SessionStaffRole;
  registeredEmail: string;
  hoTen: string;
  danhXung: "anh" | "chi" | null;
  /** Meeting ID Zoom của buổi; `null` khi buổi không phải Zoom hoặc chưa có ID. Không phụ thuộc `release_policy`: người đứng lớp luôn cần phòng. */
  zoomMeetingId: string | null;
  zoomPasscode: string | null;
  locationName: string | null;
  locationAddress: string | null;
  leadName: string | null;
  assistantName: string | null;
  technicianName: string | null;
  isRescheduled: boolean;
}

export function sessionStaffReminderDedupeKey(sessionId: string, sessionDate: Date, userId: string): string {
  return `session_staff_reminder:${sessionId}:${Math.floor(sessionDate.getTime() / 1000)}:${userId}`;
}

/** Buổi đến hạn nhắc 2 giờ (cùng điều kiện với học viên) × người được phân công ở `session_staff`. */
export async function findDueSessionStaffReminders(client: PoolClient): Promise<DueSessionStaffReminder[]> {
  const { rows } = await client.query<DueSessionStaffReminder>(
    `SELECT cs.id::text AS "sessionId", cs.session_date AS "sessionDate", cs.duration_minutes AS "durationMinutes",
            l.title AS "lessonTitle", c.code AS "cohortCode", c.title AS "cohortTitle", c.timezone AS "timezone",
            ss.user_id::text AS "userId", ss.role AS "role",
            u.email AS "registeredEmail", u.ho_ten AS "hoTen", u.danh_xung AS "danhXung",
            CASE WHEN cs.meeting_provider = 'zoom' THEN NULLIF(btrim(cs.meeting_id), '') END AS "zoomMeetingId",
            CASE WHEN cs.meeting_provider = 'zoom' AND NULLIF(btrim(cs.meeting_id), '') IS NOT NULL
                 THEN NULLIF(btrim(cs.meeting_passcode), '') END AS "zoomPasscode",
            NULLIF(btrim(cs.location_name), '') AS "locationName", NULLIF(btrim(cs.location_address), '') AS "locationAddress",
            lead_u.ho_ten AS "leadName", assistant_u.ho_ten AS "assistantName", technician_u.ho_ten AS "technicianName",
            (SELECT count(*)::int FROM lop_hoc.cohort_sessions all_sessions
              WHERE all_sessions.cohort_id = cs.cohort_id AND all_sessions.status <> 'cancelled') AS "totalSessions",
            (SELECT count(*)::int FROM lop_hoc.cohort_sessions prior_sessions
              WHERE prior_sessions.cohort_id = cs.cohort_id AND prior_sessions.status <> 'cancelled'
                AND (prior_sessions.session_date, prior_sessions.id) <= (cs.session_date, cs.id)) AS "sessionNumber",
            EXISTS (
              SELECT 1 FROM he_thong.outbox_events previous
               WHERE previous.event_type = 'session.staff_reminder_due'
                 AND previous.aggregate_id = cs.id
                 AND previous.payload_json->>'user_id' = ss.user_id::text
                 AND (previous.payload_json->>'session_date')::timestamptz <> cs.session_date
            ) AS "isRescheduled"
       FROM lop_hoc.cohort_sessions cs
       JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id
       JOIN lop_hoc.lessons l ON l.id = cs.lesson_id
       JOIN lop_hoc.session_staff ss ON ss.cohort_session_id = cs.id
       JOIN he_thong.nguoi_dung u ON u.id = ss.user_id
       LEFT JOIN lop_hoc.session_staff lead_ss ON lead_ss.cohort_session_id = cs.id AND lead_ss.role = 'lead'
       LEFT JOIN he_thong.nguoi_dung lead_u ON lead_u.id = lead_ss.user_id
       LEFT JOIN lop_hoc.session_staff assistant_ss ON assistant_ss.cohort_session_id = cs.id AND assistant_ss.role = 'assistant'
       LEFT JOIN he_thong.nguoi_dung assistant_u ON assistant_u.id = assistant_ss.user_id
       LEFT JOIN lop_hoc.session_staff technician_ss ON technician_ss.cohort_session_id = cs.id AND technician_ss.role = 'technician'
       LEFT JOIN he_thong.nguoi_dung technician_u ON technician_u.id = technician_ss.user_id
      WHERE cs.status = 'scheduled'
        AND c.status <> 'archived'
        AND cs.session_date - interval '2 hours' <= now()
        AND now() < cs.session_date
      ORDER BY cs.id, ss.user_id`,
  );
  return rows;
}

export async function emitDueSessionStaffReminderEvents(client: PoolClient): Promise<number> {
  const candidates = await findDueSessionStaffReminders(client);
  let emitted = 0;
  for (const candidate of candidates) {
    const dedupeKey = sessionStaffReminderDedupeKey(candidate.sessionId, candidate.sessionDate, candidate.userId);
    const payload = {
      session_id: candidate.sessionId,
      session_date: candidate.sessionDate.toISOString(),
      duration_minutes: candidate.durationMinutes,
      lesson_title: candidate.lessonTitle,
      session_number: candidate.sessionNumber,
      total_sessions: candidate.totalSessions,
      cohort_code: candidate.cohortCode,
      cohort_title: candidate.cohortTitle,
      timezone: candidate.timezone,
      user_id: candidate.userId,
      role: candidate.role,
      registered_email: candidate.registeredEmail,
      ho_ten: candidate.hoTen,
      danh_xung: candidate.danhXung,
      zoom_meeting_id: candidate.zoomMeetingId,
      zoom_passcode: candidate.zoomPasscode,
      location_name: candidate.locationName,
      location_address: candidate.locationAddress,
      lead_name: candidate.leadName,
      assistant_name: candidate.assistantName,
      technician_name: candidate.technicianName,
      is_rescheduled: candidate.isRescheduled,
      reminder_dedupe_key: dedupeKey,
    };
    const result = await client.query(
      `INSERT INTO he_thong.outbox_events (event_id, event_type, aggregate_type, aggregate_id, payload_json, correlation_id)
       VALUES ($1, 'session.staff_reminder_due', 'cohort_session', $2, $3::jsonb, $4)
       ON CONFLICT (event_id) DO NOTHING`,
      [deterministicEventId(dedupeKey), candidate.sessionId, JSON.stringify(payload), dedupeKey],
    );
    emitted += result.rowCount ?? 0;
  }
  return emitted;
}
