import { createHash } from "node:crypto";
import type { PoolClient } from "pg";

export interface DueThankYou {
  cohortId: string;
  enrollmentId: string;
  userId: string;
}

export function thankYouDedupeKey(cohortId: string, userId: string): string {
  return `cohort_thank_you:${cohortId}:${userId}`;
}

function deterministicEventId(key: string): string {
  const bytes = createHash("sha256").update(key).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export async function findDueThankYous(client: PoolClient, at?: Date, cohortId?: string): Promise<DueThankYou[]> {
  const { rows } = await client.query<DueThankYou>(
    `WITH last_sessions AS (
       SELECT DISTINCT ON (cs.cohort_id) cs.cohort_id, cs.session_date
         FROM lop_hoc.cohort_sessions cs
        WHERE cs.status <> 'cancelled'
        ORDER BY cs.cohort_id, cs.session_date DESC, cs.id DESC
     ), due_cohorts AS (
       SELECT ls.cohort_id
         FROM last_sessions ls
         JOIN lop_hoc.cohorts c ON c.id = ls.cohort_id
        CROSS JOIN LATERAL (
          SELECT ((ls.session_date AT TIME ZONE 'Asia/Ho_Chi_Minh')::date + 1 + time '09:00')
                   AT TIME ZONE 'Asia/Ho_Chi_Minh' AS send_at
        ) moment
        WHERE c.status <> 'archived'
          AND ($2::bigint IS NULL OR ls.cohort_id = $2::bigint)
          AND COALESCE($1::timestamptz, now()) >= moment.send_at
          AND COALESCE($1::timestamptz, now()) < moment.send_at + interval '48 hours'
     )
     SELECT e.cohort_id::text AS "cohortId", e.id::text AS "enrollmentId", e.user_id::text AS "userId"
       FROM lop_hoc.enrollments e
       JOIN due_cohorts d ON d.cohort_id = e.cohort_id
      WHERE e.status IN ('active', 'completed')
      ORDER BY e.cohort_id, e.user_id`,
    [at ?? null, cohortId ?? null],
  );
  return rows;
}

export async function emitDueThankYouEvents(client: PoolClient, at?: Date, cohortId?: string): Promise<number> {
  const candidates = await findDueThankYous(client, at, cohortId);
  let emitted = 0;
  for (const candidate of candidates) {
    const dedupeKey = thankYouDedupeKey(candidate.cohortId, candidate.userId);
    const result = await client.query(
      `INSERT INTO he_thong.outbox_events (event_id, event_type, aggregate_type, aggregate_id, payload_json, correlation_id)
       VALUES ($1, 'cohort.thank_you_due', 'cohort', $2, $3::jsonb, $4)
       ON CONFLICT (event_id) DO NOTHING`,
      [
        deterministicEventId(dedupeKey),
        candidate.cohortId,
        JSON.stringify({
          cohort_id: candidate.cohortId,
          enrollment_id: candidate.enrollmentId,
          user_id: candidate.userId,
          thank_you_dedupe_key: dedupeKey,
        }),
        dedupeKey,
      ],
    );
    emitted += result.rowCount ?? 0;
  }
  return emitted;
}
