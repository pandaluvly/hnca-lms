import assert from "node:assert/strict";
import { test } from "node:test";
import type { Pool, PoolClient } from "pg";
import type { Logger } from "pino";
import { ASSISTANT_ATTACHMENT_PURGE_JOB } from "../../config/constants.js";
import type { AssistantAttachmentObjectStore } from "./assistant-attachment-r2.client.js";
import { startAssistantAttachmentPurgeCron } from "./assistant-attachment-purge.cron.js";

interface Call {
  sql: string;
  params?: unknown[];
}

function makeFakePool(input: { queuedKeys?: string[]; expiredKeys?: string[] }): { pool: Pool; calls: Call[] } {
  const calls: Call[] = [];
  const client = {
    query: async (sql: string, params?: unknown[]) => {
      calls.push({ sql, params });
      if (sql.includes("pg_try_advisory_lock")) return { rows: [{ locked: true }] };
      if (sql.includes("pg_advisory_unlock")) return { rows: [] };
      if (sql.includes("liet_ke_tep_tro_ly_cho_xoa")) return { rows: (input.queuedKeys ?? []).map((tep_key) => ({ tep_key })) };
      if (sql.includes("chuyen_tep_tro_ly_qua_han_vao_hang_cho")) return { rows: (input.expiredKeys ?? []).map((tep_key) => ({ tep_key })) };
      if (sql.includes("xoa_tep_tro_ly_cho_xoa")) {
        return { rows: [{ cleared: String(Array.isArray(params?.[0]) ? params[0].length : 0) }] };
      }
      return { rows: [] };
    },
    release: () => {},
  } as unknown as PoolClient;
  return { pool: { connect: async () => client } as unknown as Pool, calls };
}

const logger = { debug() {}, info() {}, warn() {}, error() {} } as unknown as Logger;

async function flush(): Promise<void> {
  for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

test("attachment purge xoá R2 trước rồi chỉ null các key R2 báo thành công", async () => {
  const oldKeys = ["tro-ly/1/a.png", "tro-ly/2/b.png"];
  const { pool, calls } = makeFakePool({ expiredKeys: oldKeys });
  const deleted: string[][] = [];
  const objectStore: AssistantAttachmentObjectStore = {
    deleteObjects: async (keys) => {
      deleted.push([...keys]);
      return [keys[0]!];
    },
  };
  const pushes: Array<[string, string]> = [];
  const handle = startAssistantAttachmentPurgeCron(
    ASSISTANT_ATTACHMENT_PURGE_JOB,
    pool,
    logger,
    objectStore,
    async (status, msg) => {
      pushes.push([status, msg]);
    },
  );
  try {
    await flush();
    assert.deepEqual(deleted, [oldKeys]);
    const clear = calls.find((call) => call.sql.includes("xoa_tep_tro_ly_cho_xoa"));
    assert.deepEqual(clear?.params, [[oldKeys[0]]]);
    assert.deepEqual(pushes, [["up", "cleared=1"]]);
  } finally {
    handle.stop();
  }
});

test("attachment purge thử lại outbox rồi chỉ bỏ key R2 đã xác nhận", async () => {
  const queuedKey = "tro-ly/1/retry.png";
  const freshExpiredKey = "tro-ly/2/fresh-expired.png";
  const { pool, calls } = makeFakePool({ queuedKeys: [queuedKey], expiredKeys: [freshExpiredKey] });
  const objectStore: AssistantAttachmentObjectStore = {
    deleteObjects: async (keys) => [keys[0]!],
  };
  const handle = startAssistantAttachmentPurgeCron(ASSISTANT_ATTACHMENT_PURGE_JOB, pool, logger, objectStore, undefined);
  try {
    await flush();
    const remove = calls.find((call) => call.sql.includes("xoa_tep_tro_ly_cho_xoa"));
    assert.deepEqual(remove?.params, [[queuedKey]]);
  } finally {
    handle.stop();
  }
});

test("attachment purge dùng advisory lock riêng và chạy mỗi 24 giờ", () => {
  assert.equal(ASSISTANT_ATTACHMENT_PURGE_JOB.lockId, 9007);
  assert.equal(ASSISTANT_ATTACHMENT_PURGE_JOB.intervalMs, 24 * 60 * 60_000);
});
