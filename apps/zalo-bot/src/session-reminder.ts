import type pg from "pg";
import { buildSessionReminderText, buildSessionStaffReminderText } from "./copy.js";
import type { CronLivenessSource } from "./cron-liveness.js";
import type { SessionStaffRole } from "./session-staff-reminder-text.js";
import { ZALO_OUTBOUND_ALERT_THRESHOLD, type OutboundSendResult, type ZaloOutboundKind } from "./outbound.js";

export const SESSION_REMINDER_INTERVAL_MS = 60_000;

// Trạng thái ghi danh GỐC được nhận nhắc học bù: đúng tập mà API xếp học bù nhận. Nhánh buổi thường vẫn đòi `active`.
const HOC_BU_ORIGIN_STATUSES = ["active", "completed"] as const;
const HOC_BU_ORIGIN_STATUSES_SQL = `(${HOC_BU_ORIGIN_STATUSES.map((status) => `'${status}'`).join(", ")})`;

export type SendSessionReminder = (chatId: string, text: string, kind: ZaloOutboundKind) => Promise<OutboundSendResult>;

interface DueReminderTarget {
  session_id: string;
  /** Lớp chứa buổi; đích của link buổi học với nhóm lớp và học viên của chính lớp (người học bù đi qua `cohort_goc_id`). */
  cohort_id: string;
  session_date: Date;
  lesson_title: string;
  cohort_code: string;
  ordinal: number;
  total: number;
  zalo_chat_id: string;
  target_kind: "group" | "private";
  display_name: string | null;
  salutation: "anh" | "chi" | null;
  /** Lớp gốc của người học bù (id ghi danh gốc → lớp); `null` với nhóm và học viên của chính lớp. */
  cohort_goc_id: string | null;
  /** Link vào lớp riêng của người nhận (registrant Zoom `created` của đúng ghi danh); luôn `null` với nhóm. */
  join_url: string | null;
  /** Meeting ID + passcode Zoom của buổi (đường vào dự phòng) cho tin nhắn riêng; luôn `null` với nhóm. */
  zoom_meeting_id: string | null;
  zoom_passcode: string | null;
}

const DUE_TARGETS_SQL = `
  WITH due_sessions AS (
    SELECT
      sessions.id AS session_id,
      sessions.cohort_id AS cohort_id,
      sessions.session_date,
      lessons.title AS lesson_title,
      cohorts.code AS cohort_code,
      (
        SELECT count(*)::int
        FROM lop_hoc.cohort_sessions ordered
        WHERE ordered.cohort_id = sessions.cohort_id
          AND ordered.status <> 'cancelled'
          AND ordered.session_date <= sessions.session_date
      ) AS ordinal,
      (
        SELECT count(*)::int
        FROM lop_hoc.cohort_sessions all_sessions
        WHERE all_sessions.cohort_id = sessions.cohort_id
          AND all_sessions.status <> 'cancelled'
      ) AS total
    FROM lop_hoc.cohort_sessions sessions
    JOIN lop_hoc.cohorts cohorts ON cohorts.id = sessions.cohort_id
    JOIN lop_hoc.lessons lessons ON lessons.id = sessions.lesson_id
    WHERE sessions.status = 'scheduled'
      AND cohorts.status <> 'archived'
      AND sessions.session_date - interval '2 hours' <= now()
      AND now() < sessions.session_date
  ), targets AS (
    SELECT due.*, groups.zalo_chat_id, 'group'::text AS target_kind,
      NULL::text AS display_name, NULL::text AS salutation, NULL::bigint AS cohort_goc_id,
      NULL::text AS join_url, NULL::text AS zoom_meeting_id, NULL::text AS zoom_passcode
    FROM due_sessions due
    JOIN he_thong.zalo_group_cohorts groups ON groups.cohort_id = (
      SELECT sessions.cohort_id FROM lop_hoc.cohort_sessions sessions WHERE sessions.id = due.session_id
    )
    UNION ALL
    SELECT due.*, links.zalo_user_id AS zalo_chat_id, 'private'::text AS target_kind,
      users.ho_ten AS display_name, users.danh_xung AS salutation, NULL::bigint AS cohort_goc_id,
      CASE WHEN sessions.release_policy <> 'locked' THEN registrants.join_url END AS join_url,
      CASE WHEN sessions.release_policy <> 'locked' AND sessions.meeting_provider = 'zoom' THEN NULLIF(btrim(sessions.meeting_id), '') END AS zoom_meeting_id,
      CASE WHEN sessions.release_policy <> 'locked' AND sessions.meeting_provider = 'zoom' AND NULLIF(btrim(sessions.meeting_id), '') IS NOT NULL
           THEN NULLIF(btrim(sessions.meeting_passcode), '') END AS zoom_passcode
    FROM due_sessions due
    JOIN lop_hoc.cohort_sessions sessions ON sessions.id = due.session_id
    JOIN lop_hoc.enrollments enrollments
      ON enrollments.cohort_id = sessions.cohort_id AND enrollments.status = 'active'
    LEFT JOIN lop_hoc.zoom_registrants registrants
      ON registrants.cohort_session_id = sessions.id
     AND registrants.enrollment_id = enrollments.id
     AND registrants.status = 'created'
    JOIN he_thong.zalo_links links ON links.user_id = enrollments.user_id AND links.unlinked_at IS NULL
    JOIN he_thong.nguoi_dung users ON users.id = enrollments.user_id
    UNION ALL
    -- Học bù: nhắc riêng cho người được xếp vào buổi này từ ghi danh GỐC (active|completed); không bao giờ gửi vào nhóm của lớp sau.
    SELECT due.*, links.zalo_user_id AS zalo_chat_id, 'private'::text AS target_kind,
      users.ho_ten AS display_name, users.danh_xung AS salutation, enrollments.cohort_id AS cohort_goc_id,
      CASE WHEN sessions.release_policy <> 'locked' THEN registrants.join_url END AS join_url,
      CASE WHEN sessions.release_policy <> 'locked' AND sessions.meeting_provider = 'zoom' THEN NULLIF(btrim(sessions.meeting_id), '') END AS zoom_meeting_id,
      CASE WHEN sessions.release_policy <> 'locked' AND sessions.meeting_provider = 'zoom' AND NULLIF(btrim(sessions.meeting_id), '') IS NOT NULL
           THEN NULLIF(btrim(sessions.meeting_passcode), '') END AS zoom_passcode
    FROM due_sessions due
    JOIN lop_hoc.cohort_sessions sessions ON sessions.id = due.session_id
    JOIN lop_hoc.hoc_bu hoc_bu ON hoc_bu.buoi_bu_id = due.session_id AND hoc_bu.trang_thai = 'da_xep'
    JOIN lop_hoc.enrollments enrollments ON enrollments.id = hoc_bu.enrollment_id AND enrollments.status IN ${HOC_BU_ORIGIN_STATUSES_SQL}
    LEFT JOIN lop_hoc.zoom_registrants registrants
      ON registrants.cohort_session_id = sessions.id
     AND registrants.enrollment_id = enrollments.id
     AND registrants.status = 'created'
    JOIN he_thong.zalo_links links ON links.user_id = enrollments.user_id AND links.unlinked_at IS NULL
    JOIN he_thong.nguoi_dung users ON users.id = enrollments.user_id
    WHERE NOT EXISTS (
      SELECT 1 FROM lop_hoc.enrollments own
      WHERE own.cohort_id = sessions.cohort_id AND own.user_id = enrollments.user_id AND own.status = 'active'
    )
  )
  SELECT * FROM targets
  ORDER BY session_date, CASE target_kind WHEN 'group' THEN 0 ELSE 1 END, zalo_chat_id
`;

/** Người đứng lớp (`session_staff`) đã liên kết Zalo, của các buổi đến hạn nhắc 2 giờ — cùng điều kiện buổi với `DUE_TARGETS_SQL`. */
interface DueStaffTarget {
  session_id: string;
  session_date: Date;
  lesson_title: string;
  cohort_code: string;
  timezone: string;
  ordinal: number;
  total: number;
  role: SessionStaffRole;
  zalo_chat_id: string;
  display_name: string | null;
  salutation: "anh" | "chi" | null;
  zoom_meeting_id: string | null;
  zoom_passcode: string | null;
  location_name: string | null;
  location_address: string | null;
  lead_name: string | null;
  assistant_name: string | null;
  technician_name: string | null;
}

const DUE_STAFF_TARGETS_SQL = `
  SELECT sessions.id::text AS session_id, sessions.session_date, lessons.title AS lesson_title, cohorts.code AS cohort_code,
    cohorts.timezone AS timezone,
    (
      SELECT count(*)::int
      FROM lop_hoc.cohort_sessions ordered
      WHERE ordered.cohort_id = sessions.cohort_id
        AND ordered.status <> 'cancelled'
        AND ordered.session_date <= sessions.session_date
    ) AS ordinal,
    (
      SELECT count(*)::int
      FROM lop_hoc.cohort_sessions all_sessions
      WHERE all_sessions.cohort_id = sessions.cohort_id
        AND all_sessions.status <> 'cancelled'
    ) AS total,
    staff.role AS role, links.zalo_user_id AS zalo_chat_id, users.ho_ten AS display_name, users.danh_xung AS salutation,
    CASE WHEN sessions.meeting_provider = 'zoom' THEN NULLIF(btrim(sessions.meeting_id), '') END AS zoom_meeting_id,
    CASE WHEN sessions.meeting_provider = 'zoom' AND NULLIF(btrim(sessions.meeting_id), '') IS NOT NULL
         THEN NULLIF(btrim(sessions.meeting_passcode), '') END AS zoom_passcode,
    NULLIF(btrim(sessions.location_name), '') AS location_name, NULLIF(btrim(sessions.location_address), '') AS location_address,
    lead_user.ho_ten AS lead_name, assistant_user.ho_ten AS assistant_name, technician_user.ho_ten AS technician_name
  FROM lop_hoc.cohort_sessions sessions
  JOIN lop_hoc.cohorts cohorts ON cohorts.id = sessions.cohort_id
  JOIN lop_hoc.lessons lessons ON lessons.id = sessions.lesson_id
  JOIN lop_hoc.session_staff staff ON staff.cohort_session_id = sessions.id
  JOIN he_thong.zalo_links links ON links.user_id = staff.user_id AND links.unlinked_at IS NULL
  JOIN he_thong.nguoi_dung users ON users.id = staff.user_id
  LEFT JOIN lop_hoc.session_staff lead_staff ON lead_staff.cohort_session_id = sessions.id AND lead_staff.role = 'lead'
  LEFT JOIN he_thong.nguoi_dung lead_user ON lead_user.id = lead_staff.user_id
  LEFT JOIN lop_hoc.session_staff assistant_staff ON assistant_staff.cohort_session_id = sessions.id AND assistant_staff.role = 'assistant'
  LEFT JOIN he_thong.nguoi_dung assistant_user ON assistant_user.id = assistant_staff.user_id
  LEFT JOIN lop_hoc.session_staff technician_staff ON technician_staff.cohort_session_id = sessions.id AND technician_staff.role = 'technician'
  LEFT JOIN he_thong.nguoi_dung technician_user ON technician_user.id = technician_staff.user_id
  WHERE sessions.status = 'scheduled'
    AND cohorts.status <> 'archived'
    AND sessions.session_date - interval '2 hours' <= now()
    AND now() < sessions.session_date
  ORDER BY sessions.session_date, sessions.id, links.zalo_user_id
`;

const CLAIM_SQL = `
  INSERT INTO he_thong.zalo_session_reminders (session_id, session_date_at_send, zalo_chat_id)
  SELECT $1, $2, $3
  WHERE EXISTS (
    SELECT 1
    FROM lop_hoc.cohort_sessions sessions
    JOIN lop_hoc.cohorts cohorts ON cohorts.id = sessions.cohort_id
    WHERE sessions.id = $1
      AND sessions.session_date = $2
      AND sessions.status = 'scheduled'
      AND cohorts.status <> 'archived'
      AND sessions.session_date - interval '2 hours' <= now()
      AND now() < sessions.session_date
      AND (
        ($4 = 'group' AND EXISTS (
          SELECT 1
          FROM he_thong.zalo_group_cohorts groups
          WHERE groups.cohort_id = sessions.cohort_id
            AND groups.zalo_chat_id = $3
        ))
        OR ($4 = 'private' AND EXISTS (
          SELECT 1
          FROM lop_hoc.enrollments enrollments
          JOIN he_thong.zalo_links links ON links.user_id = enrollments.user_id
          WHERE enrollments.cohort_id = sessions.cohort_id
            AND enrollments.status = 'active'
            AND links.zalo_user_id = $3
            AND links.unlinked_at IS NULL
        ))
        OR ($4 = 'staff' AND EXISTS (
          SELECT 1
          FROM lop_hoc.session_staff staff
          JOIN he_thong.zalo_links links ON links.user_id = staff.user_id
          WHERE staff.cohort_session_id = sessions.id
            AND links.zalo_user_id = $3
            AND links.unlinked_at IS NULL
        ))
        OR ($4 = 'private' AND EXISTS (
          SELECT 1
          FROM lop_hoc.hoc_bu hoc_bu
          JOIN lop_hoc.enrollments enrollments ON enrollments.id = hoc_bu.enrollment_id
          JOIN he_thong.zalo_links links ON links.user_id = enrollments.user_id
          WHERE hoc_bu.buoi_bu_id = sessions.id
            AND hoc_bu.trang_thai = 'da_xep'
            AND enrollments.status IN ${HOC_BU_ORIGIN_STATUSES_SQL}
            AND links.zalo_user_id = $3
            AND links.unlinked_at IS NULL
        ))
      )
  )
  ON CONFLICT (session_id, session_date_at_send, zalo_chat_id) DO NOTHING
  RETURNING id
`;

const MARK_SENT_SQL = `
  UPDATE he_thong.zalo_session_reminders
  SET status = 'sent', sent_at = now()
  WHERE session_id = $1 AND session_date_at_send = $2 AND zalo_chat_id = $3 AND status = 'pending'
`;

const MARK_FAILED_SQL = `
  UPDATE he_thong.zalo_session_reminders
  SET status = 'failed', failure_reason = $4, failed_at = now()
  WHERE session_id = $1 AND session_date_at_send = $2 AND zalo_chat_id = $3 AND status = 'pending'
`;

async function monthCount(pool: pg.Pool): Promise<number> {
  const result = await pool.query<{ count: number }>(
    `SELECT count(*)::int AS count
     FROM he_thong.zalo_outbound_messages
     WHERE thang = to_char(now() AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM')`,
  );
  return Number(result.rows[0]?.count ?? 0);
}

async function wasPreviouslySent(pool: pg.Pool, target: DueReminderTarget): Promise<boolean> {
  const result = await pool.query(
    `SELECT 1 FROM he_thong.zalo_session_reminders
     WHERE session_id = $1 AND session_date_at_send <> $2 AND status = 'sent'
     LIMIT 1`,
    [target.session_id, target.session_date],
  );
  return (result.rowCount ?? 0) > 0;
}

/** Người này đã nhận nhắc buổi này ở một giờ học khác (buổi đã dời). */
async function staffPreviouslySent(pool: pg.Pool, target: DueStaffTarget): Promise<boolean> {
  const result = await pool.query(
    `SELECT 1 FROM he_thong.zalo_session_reminders
     WHERE session_id = $1 AND session_date_at_send <> $2 AND zalo_chat_id = $3 AND status = 'sent'
     LIMIT 1`,
    [target.session_id, target.session_date, target.zalo_chat_id],
  );
  return (result.rowCount ?? 0) > 0;
}

async function markFailed(pool: pg.Pool, target: Pick<DueReminderTarget, "session_id" | "session_date" | "zalo_chat_id">, reason: "send_failed" | "cap" | "cap_reserved_for_group"): Promise<void> {
  await pool.query(MARK_FAILED_SQL, [target.session_id, target.session_date, target.zalo_chat_id, reason]);
}

export interface SessionReminderTickResult {
  claimed: number;
  sent: number;
  failed: number;
}

/** Quét buổi học đến hạn; INSERT claim nguyên tử giữ mỗi target đúng một lượt cho mỗi giờ học. */
export async function runSessionReminderTick(options: {
  pool: pg.Pool;
  send: SendSessionReminder;
  webBaseUrl: string;
  beforeClaim?: (target: Readonly<DueReminderTarget>) => Promise<void>;
}): Promise<SessionReminderTickResult> {
  const targets = await options.pool.query<DueReminderTarget>(DUE_TARGETS_SQL);
  const result: SessionReminderTickResult = { claimed: 0, sent: 0, failed: 0 };

  for (const target of targets.rows) {
    await options.beforeClaim?.(target);
    const claim = await options.pool.query(CLAIM_SQL, [target.session_id, target.session_date, target.zalo_chat_id, target.target_kind]);
    if (claim.rowCount === 0) continue;
    result.claimed += 1;

    if (target.target_kind === "private" && await monthCount(options.pool) >= ZALO_OUTBOUND_ALERT_THRESHOLD) {
      await markFailed(options.pool, target, "cap_reserved_for_group");
      result.failed += 1;
      continue;
    }

    const text = buildSessionReminderText({
      ordinal: Number(target.ordinal),
      total: Number(target.total),
      lessonTitle: target.lesson_title,
      cohortCode: target.cohort_code,
      sessionId: target.session_id,
      cohortId: String(target.cohort_id),
      sessionDate: new Date(target.session_date),
      webBaseUrl: options.webBaseUrl,
      rescheduled: await wasPreviouslySent(options.pool, target),
      hocBu: target.cohort_goc_id === null ? undefined : { cohortGocId: String(target.cohort_goc_id) },
      recipient: target.target_kind === "private"
        ? { displayName: target.display_name ?? "", salutation: target.salutation, joinUrl: target.join_url, zoomMeetingId: target.zoom_meeting_id, zoomPasscode: target.zoom_passcode }
        : undefined,
    });
    const sent = await options.send(target.zalo_chat_id, text, "session_reminder");
    if (sent.ok) {
      await options.pool.query(MARK_SENT_SQL, [target.session_id, target.session_date, target.zalo_chat_id]);
      result.sent += 1;
    } else {
      await markFailed(options.pool, target, sent.reason === "cap" ? "cap" : "send_failed");
      result.failed += 1;
    }
  }

  // Người đứng lớp đi SAU học viên và nhóm, và mọi lỗi của vế này (câu truy vấn, từng người) bị giữ lại ở đây:
  // chỉ làm mất phần nhắc người đứng lớp, không làm hỏng nhịp của học viên/nhóm. Tin này chỉ gửi vào tin nhắn riêng
  // của chính họ, không bao giờ vào nhóm Zalo của lớp.
  try {
    await runStaffReminders(options, result);
  } catch (error) {
    console.warn(`[zalo-bot] session_staff_reminder_tick_failed ${errorCode(error)}`);
  }
  return result;
}

/** Tên lỗi hoặc mã SQLSTATE; không bao giờ là message vì message có thể chứa dữ liệu người dùng. */
function errorCode(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? code : error.name;
  }
  return "unknown";
}

async function runStaffReminders(
  options: { pool: pg.Pool; send: SendSessionReminder; webBaseUrl: string },
  result: SessionReminderTickResult,
): Promise<void> {
  const staffTargets = await options.pool.query<DueStaffTarget>(DUE_STAFF_TARGETS_SQL);
  for (const target of staffTargets.rows) {
    let claimed = false;
    try {
      const claim = await options.pool.query(CLAIM_SQL, [target.session_id, target.session_date, target.zalo_chat_id, "staff"]);
      if (claim.rowCount === 0) continue;
      claimed = true;
      result.claimed += 1;

      if (await monthCount(options.pool) >= ZALO_OUTBOUND_ALERT_THRESHOLD) {
        await markFailed(options.pool, target, "cap_reserved_for_group");
        result.failed += 1;
        continue;
      }

      const text = buildSessionStaffReminderText({
        role: target.role,
        hoTen: target.display_name ?? "",
        danhXung: target.salutation,
        sessionId: target.session_id,
        sessionDate: new Date(target.session_date),
        timeZone: target.timezone,
        cohortCode: target.cohort_code,
        sessionNumber: Number(target.ordinal),
        totalSessions: Number(target.total),
        lessonTitle: target.lesson_title,
        isRescheduled: await staffPreviouslySent(options.pool, target),
        webBaseUrl: options.webBaseUrl,
        zoomMeetingId: target.zoom_meeting_id,
        zoomPasscode: target.zoom_passcode,
        locationName: target.location_name,
        locationAddress: target.location_address,
        leadName: target.lead_name,
        assistantName: target.assistant_name,
        technicianName: target.technician_name,
      });
      const sent = await options.send(target.zalo_chat_id, text, "session_reminder");
      if (sent.ok) {
        await options.pool.query(MARK_SENT_SQL, [target.session_id, target.session_date, target.zalo_chat_id]);
        result.sent += 1;
      } else {
        await markFailed(options.pool, target, sent.reason === "cap" ? "cap" : "send_failed");
        result.failed += 1;
      }
    } catch (error) {
      console.warn(`[zalo-bot] session_staff_reminder_target_failed ${errorCode(error)}`);
      if (claimed) {
        result.failed += 1;
        await markFailed(options.pool, target, "send_failed").catch(() => undefined);
      }
    }
  }
}

export type StopSessionReminder = (() => Promise<void>) & CronLivenessSource;

/** Chạy quét ngay khi start rồi lặp mỗi phút; không để các nhịp chồng lên nhau. */
export function startSessionReminderLoop(options: {
  pool: pg.Pool;
  send: SendSessionReminder;
  webBaseUrl: string;
  intervalMs?: number;
}): StopSessionReminder {
  const intervalMs = options.intervalMs !== undefined && Number.isFinite(options.intervalMs) && options.intervalMs > 0
    ? options.intervalMs
    : SESSION_REMINDER_INTERVAL_MS;
  let inFlight = false;
  let current: Promise<void> = Promise.resolve();
  let lastTickAt = Date.now();
  let consecutiveFailures = 0;
  const tick = async (): Promise<void> => {
    inFlight = true;
    try {
      await runSessionReminderTick(options);
      consecutiveFailures = 0;
    } catch {
      consecutiveFailures += 1;
      console.warn("[zalo-bot] session_reminder_tick_failed");
    } finally {
      lastTickAt = Date.now();
      inFlight = false;
    }
  };
  const run = (): void => {
    if (!inFlight) current = tick();
  };
  const handle = setInterval(run, intervalMs);
  handle.unref?.();
  run();
  const stop = async () => {
    clearInterval(handle);
    await current;
  };
  return Object.defineProperties(stop, {
    name: { value: "zalo_session_reminder" },
    intervalMs: { value: intervalMs },
    lastTickAt: { value: () => lastTickAt },
    consecutiveFailures: { value: () => consecutiveFailures },
  }) as StopSessionReminder;
}
