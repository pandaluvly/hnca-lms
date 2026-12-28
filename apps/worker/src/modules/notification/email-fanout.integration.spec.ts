import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Pool } from "pg";
import { runNotificationFanoutHandler } from "./notification-fanout.handler.js";
import type { OutboxClaimedItem } from "../outbox/outbox.types.js";

const databaseUrl = process.env.DATABASE_URL ?? "";
if (!/\/[^/?]*test[^/?]*/i.test(databaseUrl)) throw new Error("email fanout integration requires a test database");
const pool = new Pool({ connectionString: databaseUrl });

function item(userId: number): OutboxClaimedItem {
  return {
    id: 1,
    attempts: 0,
    correlation_id: null,
    event_id: randomUUID(),
    event_type: "escalation.assigned",
    aggregate_type: "escalation_ticket",
    aggregate_id: "1",
    payload_json: { ticket_id: "1", assigned_to_user_id: String(userId) },
    schema_version: 1,
    occurred_at: new Date(),
    max_attempts: 5,
  };
}

async function run(enabled: boolean): Promise<string[]> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const user = await client.query<{ id: number }>(`INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'email fanout') RETURNING id`, [
      `${randomUUID()}@example.invalid`,
    ]);
    if (enabled) {
      await client.query(
        `INSERT INTO he_thong.notification_preferences (user_id, notification_type, web_enabled, email_enabled)
         VALUES ($1, 'escalation_assigned', false, true)`,
        [user.rows[0]!.id],
      );
    }
    const event = item(user.rows[0]!.id);
    await runNotificationFanoutHandler(
      client,
      event,
      { NOTIFICATION_FANOUT_MIN_OCCURRED_AT: new Date("2000-01-01T00:00:00Z") },
      { info: () => undefined } as never,
    );
    const rows = await client.query<{ channel: string }>(
      `SELECT d.channel FROM he_thong.notification_deliveries d JOIN he_thong.notifications n ON n.id = d.notification_id WHERE n.source_event_id = $1`,
      [event.event_id],
    );
    await client.query("ROLLBACK");
    return rows.rows.map((row) => row.channel);
  } finally {
    client.release();
  }
}

test("email_enabled real preference inserts email delivery and disabled preference does not", async () => {
  assert.deepEqual(await run(true), ["email"]);
  assert.deepEqual(await run(false), ["web"]);
  await pool.end();
});
