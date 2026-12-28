import type { Pool } from "pg";
import type { Logger } from "pino";
import type { CronHandle } from "../reconciliation/lease-reclaim.cron.js";
import { emitDueSessionReminderEvents, emitDueSessionStaffReminderEvents } from "./session-reminder.repository.js";

const SESSION_REMINDER_INTERVAL_MS = 60_000;

/** Mã SQLSTATE hoặc tên lỗi; không lấy message vì message có thể chứa dữ liệu người dùng. */
function errorCode(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? code : error.name;
  }
  return "unknown";
}

export function startSessionReminderLoop(pool: Pool, logger: Logger, now: () => number = Date.now): CronHandle {
  let stopped = false;
  let lastTickAt = now();
  let consecutiveFailures = 0;

  async function tick(): Promise<void> {
    if (stopped) return;
    let succeeded = false;
    try {
      const client = await pool.connect();
      try {
        // Học viên và người đứng lớp cùng nhịp, cùng mốc 2 giờ nhưng hai giao dịch riêng: lỗi ở vế này không làm mất vế kia.
        let learnerOk = false;
        try {
          await client.query("BEGIN");
          const emitted = await emitDueSessionReminderEvents(client);
          await client.query("COMMIT");
          logger.info({ emitted }, "session reminder: đã xếp thư nhắc học.");
          learnerOk = true;
        } catch (error) {
          await client.query("ROLLBACK").catch(() => undefined);
          logger.error({ reason: "session_reminder_tick_failed", error_code: errorCode(error) }, "session reminder: không xếp được thư nhắc học.");
        }
        let staffOk = false;
        try {
          await client.query("BEGIN");
          const emitted = await emitDueSessionStaffReminderEvents(client);
          await client.query("COMMIT");
          logger.info({ emitted }, "session reminder: đã xếp thư nhắc người đứng lớp.");
          staffOk = true;
        } catch (error) {
          await client.query("ROLLBACK").catch(() => undefined);
          logger.error({ reason: "session_staff_reminder_tick_failed", error_code: errorCode(error) }, "session reminder: không xếp được thư nhắc người đứng lớp.");
        }
        succeeded = learnerOk && staffOk;
      } finally {
        client.release();
      }
    } catch (error) {
      logger.error({ reason: "session_reminder_tick_failed", error_code: errorCode(error) }, "session reminder: không xếp được thư nhắc học.");
    } finally {
      consecutiveFailures = succeeded ? 0 : consecutiveFailures + 1;
      lastTickAt = now();
    }
  }

  void tick();
  const timer = setInterval(() => void tick(), SESSION_REMINDER_INTERVAL_MS);
  return {
    stop() {
      stopped = true;
      clearInterval(timer);
    },
    name: "session_reminder",
    intervalMs: SESSION_REMINDER_INTERVAL_MS,
    lastTickAt: () => lastTickAt,
    consecutiveFailures: () => consecutiveFailures,
  };
}
