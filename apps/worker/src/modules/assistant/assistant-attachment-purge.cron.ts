import type { Pool } from "pg";
import type { Logger } from "pino";
import type { AssistantPurgeJobConfig } from "../../config/constants.js";
import type { Env } from "../../config/env.js";
import { withAdvisoryLock } from "../../db/tx.js";
import { pushKumaStatus } from "../../runtime/kuma-push.js";
import { redactErrorMessage } from "../../runtime/retry.js";
import type { CronHandle } from "../reconciliation/lease-reclaim.cron.js";
import { createAssistantAttachmentObjectStore, type AssistantAttachmentObjectStore } from "./assistant-attachment-r2.client.js";
import {
  enqueueExpiredAssistantAttachmentKeys,
  listQueuedAssistantAttachmentKeys,
  removeQueuedAssistantAttachmentKeys,
} from "./assistant-attachment-purge.repository.js";
import type { KumaPush } from "./assistant-history-purge.cron.js";

const R2_DELETE_BATCH_SIZE = 1000;

export function startAssistantAttachmentPurgeCron(
  config: AssistantPurgeJobConfig,
  pool: Pool,
  logger: Logger,
  objectStore: AssistantAttachmentObjectStore,
  push: KumaPush | undefined,
  now: () => number = Date.now,
): CronHandle {
  let stopped = false;
  let lastTickAt = now();
  let consecutiveFailures = 0;

  async function pushSafely(status: "up" | "down", msg: string): Promise<void> {
    if (!push) return;
    try {
      await push(status, msg);
    } catch (err) {
      logger.error(
        { job: config.name, status, err: redactErrorMessage(err instanceof Error ? err.message : String(err)) },
        "assistant attachment purge: đẩy Kuma thất bại.",
      );
    }
  }

  async function tick(): Promise<void> {
    if (stopped) return;
    let ranWork = false;
    let threw = false;
    let outcome: { status: "up" | "down"; msg: string } | undefined;
    try {
      const cleared = await withAdvisoryLock(pool, config.lockId, async (client) => {
        const queuedKeys = await listQueuedAssistantAttachmentKeys(client);
        const expiredKeys = await enqueueExpiredAssistantAttachmentKeys(client);
        const keys = [...new Set([...queuedKeys, ...expiredKeys])];
        const deletedKeys: string[] = [];
        for (let index = 0; index < keys.length; index += R2_DELETE_BATCH_SIZE) {
          deletedKeys.push(...await objectStore.deleteObjects(keys.slice(index, index + R2_DELETE_BATCH_SIZE)));
        }
        return removeQueuedAssistantAttachmentKeys(client, deletedKeys);
      });
      if (cleared === undefined) return;
      ranWork = true;
      logger.info({ job: config.name, clearedAttachments: cleared }, "assistant attachment purge: đã quét tệp quá hạn 90 ngày.");
      outcome = { status: "up", msg: `cleared=${cleared}` };
    } catch (err) {
      logger.error(
        { job: config.name, err: redactErrorMessage(err instanceof Error ? err.message : String(err)) },
        "assistant attachment purge: lỗi khi chạy — thử lại ở nhịp kế tiếp.",
      );
      threw = true;
      outcome = { status: "down", msg: "attachment_purge_failed" };
    } finally {
      if (threw) consecutiveFailures += 1;
      else if (ranWork) consecutiveFailures = 0;
      lastTickAt = now();
    }
    if (outcome) await pushSafely(outcome.status, outcome.msg);
  }

  void tick();
  const timer = setInterval(() => void tick(), config.intervalMs);
  return {
    stop() {
      stopped = true;
      clearInterval(timer);
    },
    name: config.name,
    intervalMs: config.intervalMs,
    lastTickAt: () => lastTickAt,
    consecutiveFailures: () => consecutiveFailures,
  };
}

export function startAssistantAttachmentPurge(
  env: Pick<Env, "KUMA_ASSISTANT_ATTACHMENT_PURGE_PUSH_URL" | "CF_ACCESS_CLIENT_ID" | "CF_ACCESS_CLIENT_SECRET" | "R2_ACCOUNT_ID" | "R2_ACCESS_KEY_ID" | "R2_SECRET_ACCESS_KEY" | "R2_BUCKET">,
  config: AssistantPurgeJobConfig,
  pool: Pool,
  logger: Logger,
): CronHandle {
  const url = env.KUMA_ASSISTANT_ATTACHMENT_PURGE_PUSH_URL;
  if (!url) {
    logger.warn(
      { job: config.name },
      "assistant attachment purge: KUMA_ASSISTANT_ATTACHMENT_PURGE_PUSH_URL chưa cấu hình — job quét tệp ĐANG CHẠY KHÔNG CÓ PUSH MONITOR (RULES §V9).",
    );
  }
  const push: KumaPush | undefined = url
    ? (status, msg) => pushKumaStatus(url, { status, msg, cfAccessClientId: env.CF_ACCESS_CLIENT_ID, cfAccessClientSecret: env.CF_ACCESS_CLIENT_SECRET })
    : undefined;
  return startAssistantAttachmentPurgeCron(config, pool, logger, createAssistantAttachmentObjectStore(env), push);
}
