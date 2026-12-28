import type { Pool } from "pg";
import type { Logger } from "pino";
import type { Env } from "../../config/env.js";
import { pushKumaStatus } from "../../runtime/kuma-push.js";
import { redactErrorMessage } from "../../runtime/retry.js";
import type { KumaPush } from "../assistant/assistant-history-purge.cron.js";
import type { CronHandle } from "../reconciliation/lease-reclaim.cron.js";
import { emitDueThankYouEvents } from "./thank-you.repository.js";

const THANK_YOU_INTERVAL_MS = 60_000;

export function startThankYouLoop(pool: Pool, logger: Logger, push: KumaPush | undefined, now: () => number = Date.now): CronHandle {
  let stopped = false;
  let lastTickAt = now();
  let consecutiveFailures = 0;

  async function pushSafely(status: "up" | "down", msg: string): Promise<void> {
    if (!push) return;
    try {
      await push(status, msg);
    } catch (error) {
      logger.error(
        { err: redactErrorMessage(error instanceof Error ? error.message : String(error)) },
        "thank you: đẩy Kuma thất bại.",
      );
    }
  }

  async function tick(): Promise<void> {
    if (stopped) return;
    let succeeded = false;
    let outcome: { status: "up" | "down"; msg: string } | undefined;
    try {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const emitted = await emitDueThankYouEvents(client);
        await client.query("COMMIT");
        logger.info({ emitted }, "thank you: đã xếp thư cảm ơn sau khoá.");
        succeeded = true;
        outcome = { status: "up", msg: `emitted=${emitted}` };
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    } catch {
      logger.error({ reason: "thank_you_tick_failed" }, "thank you: không xếp được thư cảm ơn sau khoá.");
      outcome = { status: "down", msg: "cohort_thank_you_failed" };
    } finally {
      consecutiveFailures = succeeded ? 0 : consecutiveFailures + 1;
      lastTickAt = now();
    }
    if (outcome) await pushSafely(outcome.status, outcome.msg);
  }

  void tick();
  const timer = setInterval(() => void tick(), THANK_YOU_INTERVAL_MS);
  return {
    stop() {
      stopped = true;
      clearInterval(timer);
    },
    name: "cohort_thank_you",
    intervalMs: THANK_YOU_INTERVAL_MS,
    lastTickAt: () => lastTickAt,
    consecutiveFailures: () => consecutiveFailures,
  };
}

export function startThankYou(
  env: Pick<Env, "KUMA_COHORT_THANK_YOU_PUSH_URL" | "CF_ACCESS_CLIENT_ID" | "CF_ACCESS_CLIENT_SECRET">,
  pool: Pool,
  logger: Logger,
): CronHandle {
  const url = env.KUMA_COHORT_THANK_YOU_PUSH_URL;
  if (!url) {
    logger.warn(
      "thank you: KUMA_COHORT_THANK_YOU_PUSH_URL chưa cấu hình — cron cảm ơn sau khoá ĐANG CHẠY KHÔNG CÓ PUSH MONITOR (RULES §V9).",
    );
  }
  const push: KumaPush | undefined = url
    ? (status, msg) =>
        pushKumaStatus(url, {
          status,
          msg,
          cfAccessClientId: env.CF_ACCESS_CLIENT_ID,
          cfAccessClientSecret: env.CF_ACCESS_CLIENT_SECRET,
        })
    : undefined;
  return startThankYouLoop(pool, logger, push);
}
