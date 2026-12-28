import type pg from "pg";
import { buildThankYouText } from "./copy.js";
import type { CronLivenessSource } from "./cron-liveness.js";
import type { OutboundSendResult, ZaloOutboundKind } from "./outbound.js";

export const THANK_YOU_INTERVAL_MS = 60_000;

// Zalo không kéo `@hnca/shared`; test canh ở package đó giữ bản sao này khớp nguồn chung.
export const ZALO_SURVEY_FORM_BY_COURSE_SLUG = {
  "co-ban": "khao-sat-cuoi-khoa-co-ban"
} as const;

export type SendThankYou = (chatId: string, text: string, kind: ZaloOutboundKind) => Promise<OutboundSendResult>;

interface DueThankYouTarget {
  cohort_id: string;
  cohort_code: string;
  course_slug: string;
  zalo_chat_id: string;
}

const SEND_MOMENT_SQL = `
  (((last_session.session_date AT TIME ZONE 'Asia/Ho_Chi_Minh')::date + 1) + TIME '09:00')
    AT TIME ZONE 'Asia/Ho_Chi_Minh'
`;

const DUE_TARGETS_SQL = `
  WITH last_sessions AS (
    SELECT DISTINCT ON (sessions.cohort_id)
      sessions.cohort_id,
      sessions.session_date
    FROM lop_hoc.cohort_sessions sessions
    WHERE sessions.status <> 'cancelled'
    ORDER BY sessions.cohort_id, sessions.session_date DESC, sessions.id DESC
  ), candidates AS (
    SELECT
      cohorts.id AS cohort_id,
      cohorts.code AS cohort_code,
      course.slug AS course_slug,
      groups.zalo_chat_id,
      (((last_sessions.session_date AT TIME ZONE 'Asia/Ho_Chi_Minh')::date + 1) + TIME '09:00')
        AT TIME ZONE 'Asia/Ho_Chi_Minh' AS send_at
    FROM last_sessions
    JOIN lop_hoc.cohorts cohorts ON cohorts.id = last_sessions.cohort_id
    JOIN lop_hoc.courses course ON course.id = cohorts.course_id
    JOIN he_thong.zalo_group_cohorts groups ON groups.cohort_id = cohorts.id
    WHERE cohorts.status <> 'archived'
  )
  SELECT cohort_id, cohort_code, course_slug, zalo_chat_id
  FROM candidates
  WHERE $1 >= send_at AND $1 < send_at + interval '48 hours'
  ORDER BY cohort_id, zalo_chat_id
`;

const CLAIM_SQL = `
  INSERT INTO he_thong.zalo_cohort_thank_you (cohort_id, zalo_chat_id)
  SELECT $1, $2
  WHERE EXISTS (
    SELECT 1
    FROM lop_hoc.cohorts cohorts
    JOIN LATERAL (
      SELECT sessions.session_date
      FROM lop_hoc.cohort_sessions sessions
      WHERE sessions.cohort_id = cohorts.id
        AND sessions.status <> 'cancelled'
      ORDER BY sessions.session_date DESC, sessions.id DESC
      LIMIT 1
    ) last_session ON TRUE
    WHERE cohorts.id = $1
      AND cohorts.status <> 'archived'
      AND EXISTS (
        SELECT 1
        FROM he_thong.zalo_group_cohorts groups
        WHERE groups.cohort_id = cohorts.id
          AND groups.zalo_chat_id = $2
      )
      AND $3 >= ${SEND_MOMENT_SQL}
      AND $3 < ${SEND_MOMENT_SQL} + interval '48 hours'
  )
  ON CONFLICT (cohort_id, zalo_chat_id) DO NOTHING
  RETURNING id
`;

const MARK_SENT_SQL = `
  UPDATE he_thong.zalo_cohort_thank_you
  SET status = 'sent', sent_at = now()
  WHERE cohort_id = $1 AND zalo_chat_id = $2 AND status = 'pending'
`;

const MARK_FAILED_SQL = `
  UPDATE he_thong.zalo_cohort_thank_you
  SET status = 'failed', failure_reason = $3, failed_at = now()
  WHERE cohort_id = $1 AND zalo_chat_id = $2 AND status = 'pending'
`;

function buildNonSurveyThankYouText(cohortCode: string): string {
  return `Cảm ơn các anh/chị đã học cùng lớp ${cohortCode}. Đội ngũ Hưng Nghiệp Cùng AI chúc anh/chị sớm áp dụng điều đã học vào công việc.`;
}

async function markFailed(pool: pg.Pool, target: DueThankYouTarget, reason: "cap" | "send_failed"): Promise<void> {
  await pool.query(MARK_FAILED_SQL, [target.cohort_id, target.zalo_chat_id, reason]);
}

export interface ThankYouTickResult {
  claimed: number;
  sent: number;
  failed: number;
}

export async function runThankYouTick(options: {
  pool: pg.Pool;
  send: SendThankYou;
  webBaseUrl: string;
  now?: Date;
  beforeClaim?: (target: Readonly<DueThankYouTarget>) => Promise<void>;
}): Promise<ThankYouTickResult> {
  const now = options.now ?? new Date();
  const targets = await options.pool.query<DueThankYouTarget>(DUE_TARGETS_SQL, [now]);
  const result: ThankYouTickResult = { claimed: 0, sent: 0, failed: 0 };

  for (const target of targets.rows) {
    await options.beforeClaim?.(target);
    const claim = await options.pool.query(CLAIM_SQL, [target.cohort_id, target.zalo_chat_id, now]);
    if (claim.rowCount === 0) continue;
    result.claimed += 1;
    const sent = await options.send(
      target.zalo_chat_id,
      ZALO_SURVEY_FORM_BY_COURSE_SLUG[target.course_slug as keyof typeof ZALO_SURVEY_FORM_BY_COURSE_SLUG]
        ? buildThankYouText({ cohortCode: target.cohort_code, cohortId: target.cohort_id, webBaseUrl: options.webBaseUrl })
        : buildNonSurveyThankYouText(target.cohort_code),
      "thank_you",
    );
    if (sent.ok) {
      await options.pool.query(MARK_SENT_SQL, [target.cohort_id, target.zalo_chat_id]);
      result.sent += 1;
    } else {
      await markFailed(options.pool, target, sent.reason === "cap" ? "cap" : "send_failed");
      result.failed += 1;
    }
  }
  return result;
}

export type StopThankYou = (() => Promise<void>) & CronLivenessSource;

export function startThankYouLoop(options: {
  pool: pg.Pool;
  send: SendThankYou;
  webBaseUrl: string;
  intervalMs?: number;
}): StopThankYou {
  const intervalMs = options.intervalMs !== undefined && Number.isFinite(options.intervalMs) && options.intervalMs > 0
    ? options.intervalMs
    : THANK_YOU_INTERVAL_MS;
  let inFlight = false;
  let current: Promise<void> = Promise.resolve();
  let lastTickAt = Date.now();
  let consecutiveFailures = 0;
  const tick = async (): Promise<void> => {
    inFlight = true;
    try {
      await runThankYouTick(options);
      consecutiveFailures = 0;
    } catch {
      consecutiveFailures += 1;
      console.warn("[zalo-bot] thank_you_tick_failed");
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
    name: { value: "zalo_thank_you" },
    intervalMs: { value: intervalMs },
    lastTickAt: { value: () => lastTickAt },
    consecutiveFailures: { value: () => consecutiveFailures },
  }) as StopThankYou;
}
