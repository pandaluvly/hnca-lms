import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import "dotenv/config";
import { DeleteObjectsCommand, S3Client } from "@aws-sdk/client-s3";
import { Pool, type PoolClient } from "pg";
import type { Logger } from "pino";
import { ASSISTANT_ATTACHMENT_PURGE_JOB } from "../../config/constants.js";
import { createAssistantAttachmentObjectStore, type AssistantAttachmentObjectStore } from "./assistant-attachment-r2.client.js";
import { startAssistantAttachmentPurgeCron } from "./assistant-attachment-purge.cron.js";

const CONNECTION = process.env.DATABASE_URL ?? "";
if (!CONNECTION || !/\/[^/?]*test[^/?]*(?:\?|$)/i.test(CONNECTION)) {
  throw new Error("assistant attachment purge integration test requires DATABASE_URL for a test database.");
}

const owner = new Pool({ connectionString: CONNECTION });
const userIds: string[] = [];

after(async () => {
  await owner.query("DELETE FROM he_thong.assistant_turns WHERE user_id = ANY($1::bigint[])", [userIds]);
  await owner.query("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1::bigint[])", [userIds]);
  await owner.end();
});

function rolePool(): Pool {
  return {
    connect: async () => {
      const client = await owner.connect();
      await client.query("SET ROLE hnca_worker_user");
      const release = client.release.bind(client);
      (client as PoolClient).release = () => {
        void client.query("RESET ROLE").finally(() => release());
      };
      return client;
    },
  } as unknown as Pool;
}

async function createUser(): Promise<string> {
  const { rows } = await owner.query<{ id: string }>(
    "INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Attachment Purge') RETURNING id",
    [`assistant-attachment-purge-${randomUUID()}@test.local`],
  );
  const id = rows[0]!.id;
  userIds.push(id);
  return id;
}

async function seed(userId: string, key: string, daysAgo: number): Promise<string> {
  const phienId = randomUUID();
  await owner.query(
    `INSERT INTO he_thong.assistant_turns
     (user_id, pham_vi, phien_id, vai, kenh, noi_dung, tep_key, tep_mime, tep_ten, created_at)
     VALUES ($1, 'rieng', $2, 'hoc_vien', 'web', 'x', $3, 'image/png', 'a.png', now() - make_interval(days => $4::int))`,
    [userId, phienId, key, daysAgo],
  );
  return phienId;
}

async function attachmentKey(phienId: string): Promise<string | null> {
  const { rows } = await owner.query<{ tep_key: string | null }>(
    "SELECT tep_key FROM he_thong.assistant_turns WHERE phien_id = $1",
    [phienId],
  );
  return rows[0]?.tep_key ?? null;
}

async function outboxKeys(): Promise<string[]> {
  const { rows } = await owner.query<{ tep_key: string }>(
    "SELECT tep_key FROM he_thong.tep_tro_ly_cho_xoa ORDER BY tep_key",
  );
  return rows.map((row) => row.tep_key);
}

const logger = { debug() {}, info() {}, warn() {}, error() {} } as unknown as Logger;

async function waitFor(pushes: unknown[]): Promise<void> {
  for (let i = 0; i < 50 && pushes.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
}

test("91-day attachment bị xoá object + null metadata; 89-day và object delete thất bại được giữ", async () => {
  const userId = await createUser();
  const oldKey = `tro-ly/${userId}/old.png`;
  const freshKey = `tro-ly/${userId}/fresh.png`;
  const failedKey = `tro-ly/${userId}/failed.png`;
  const oldTurn = await seed(userId, oldKey, 91);
  const freshTurn = await seed(userId, freshKey, 89);
  const failedTurn = await seed(userId, failedKey, 91);
  const deleted: string[][] = [];
  const objectStore: AssistantAttachmentObjectStore = {
    deleteObjects: async (keys) => {
      deleted.push([...keys]);
      return keys.filter((key) => key !== failedKey);
    },
  };
  const pushes: Array<[string, string]> = [];
  const handle = startAssistantAttachmentPurgeCron(
    ASSISTANT_ATTACHMENT_PURGE_JOB,
    rolePool(),
    logger,
    objectStore,
    async (status, msg) => {
      pushes.push([status, msg]);
    },
  );
  try {
    await waitFor(pushes);
  } finally {
    handle.stop();
  }

  assert.deepEqual(deleted, [[oldKey, failedKey]]);
  assert.equal(await attachmentKey(oldTurn), null);
  assert.equal(await attachmentKey(freshTurn), freshKey);
  assert.equal(await attachmentKey(failedTurn), null);
  assert.equal(await attachmentKey(freshTurn), freshKey);
  assert.deepEqual(await outboxKeys(), [failedKey]);
  assert.deepEqual(pushes, [["up", "cleared=1"]]);
  await owner.query("DELETE FROM he_thong.tep_tro_ly_cho_xoa WHERE tep_key = $1", [failedKey]);
});

test("outbox retry chỉ xoá key quá một giờ, giữ key upload đang bay", async () => {
  const userId = await createUser();
  const freshKey = `tro-ly/${userId}/fresh.png`;
  const oldKey = `tro-ly/${userId}/old.png`;
  await owner.query(
    "INSERT INTO he_thong.tep_tro_ly_cho_xoa (tep_key, created_at) VALUES ($1, now()), ($2, now() - interval '61 minutes')",
    [freshKey, oldKey],
  );
  const deleted: string[][] = [];
  const objectStore: AssistantAttachmentObjectStore = {
    deleteObjects: async (keys) => {
      deleted.push([...keys]);
      return [...keys];
    },
  };
  const pushes: Array<[string, string]> = [];
  const handle = startAssistantAttachmentPurgeCron(
    ASSISTANT_ATTACHMENT_PURGE_JOB,
    rolePool(),
    logger,
    objectStore,
    async (status, msg) => {
      pushes.push([status, msg]);
    },
  );
  try {
    await waitFor(pushes);
  } finally {
    handle.stop();
  }

  assert.deepEqual(deleted, [[oldKey]]);
  assert.deepEqual(await outboxKeys(), [freshKey]);
  assert.deepEqual(pushes, [["up", "cleared=1"]]);
  await owner.query("DELETE FROM he_thong.tep_tro_ly_cho_xoa WHERE tep_key = $1", [freshKey]);
});

/**
 * Runs the cron against the real R2 adapter (`createAssistantAttachmentObjectStore`) with only
 * `S3Client.prototype.send` replaced: the fake records every command the SDK client is asked to
 * send and answers like R2 (Deleted / Errors, or a thrown network error). The shared test DB may
 * hold other workers' outbox rows, so assertions only look at keys under this test's user prefix.
 */
async function runWithFakeR2(
  respond: (keys: string[]) => { Deleted?: Array<{ Key: string }>; Errors?: Array<{ Key: string; Code: string }> },
): Promise<{ commands: Array<{ bucket: string | undefined; keys: string[] }>; pushes: Array<[string, string]> }> {
  const originalSend = S3Client.prototype.send;
  const commands: Array<{ bucket: string | undefined; keys: string[] }> = [];
  S3Client.prototype.send = (async (command: unknown) => {
    assert.ok(command instanceof DeleteObjectsCommand, "purge chỉ được gửi DeleteObjects");
    const keys = (command.input.Delete?.Objects ?? []).map((object) => object.Key ?? "");
    commands.push({ bucket: command.input.Bucket, keys });
    return respond(keys);
  }) as typeof S3Client.prototype.send;
  const pushes: Array<[string, string]> = [];
  try {
    const handle = startAssistantAttachmentPurgeCron(
      ASSISTANT_ATTACHMENT_PURGE_JOB,
      rolePool(),
      logger,
      createAssistantAttachmentObjectStore({
        R2_ACCOUNT_ID: "fake-account",
        R2_ACCESS_KEY_ID: "fake-key",
        R2_SECRET_ACCESS_KEY: "fake-secret",
        R2_BUCKET: "fake-bucket",
      }),
      async (status, msg) => {
        pushes.push([status, msg]);
      },
    );
    try {
      await waitFor(pushes);
    } finally {
      handle.stop();
    }
  } finally {
    S3Client.prototype.send = originalSend;
  }
  return { commands, pushes };
}

function mine(keys: readonly string[], userId: string): string[] {
  return keys.filter((key) => key.startsWith(`tro-ly/${userId}/`)).sort();
}

test("R2 qua SDK: DeleteObjects mang đúng bucket và key; key R2 báo lỗi ở lại hàng chờ, không mất dấu", async () => {
  const userId = await createUser();
  const okKey = `tro-ly/${userId}/ok.png`;
  const failedKey = `tro-ly/${userId}/r2-error.png`;
  const freshKey = `tro-ly/${userId}/fresh.png`;
  const okTurn = await seed(userId, okKey, 91);
  const failedTurn = await seed(userId, failedKey, 91);
  const freshTurn = await seed(userId, freshKey, 89);

  const { commands, pushes } = await runWithFakeR2((keys) => ({
    Deleted: keys.filter((key) => key !== failedKey).map((Key) => ({ Key })),
    Errors: keys.includes(failedKey) ? [{ Key: failedKey, Code: "InternalError" }] : [],
  }));

  assert.equal(commands.length, 1);
  assert.equal(commands[0]!.bucket, "fake-bucket");
  assert.deepEqual(mine(commands[0]!.keys, userId), [failedKey, okKey].sort());
  assert.equal(await attachmentKey(okTurn), null);
  assert.equal(await attachmentKey(failedTurn), null);
  assert.equal(await attachmentKey(freshTurn), freshKey);
  assert.deepEqual(mine(await outboxKeys(), userId), [failedKey]);
  assert.equal(pushes[0]?.[0], "up");
  await owner.query("DELETE FROM he_thong.tep_tro_ly_cho_xoa WHERE tep_key = $1", [failedKey]);
});

test("R2 qua SDK ném lỗi mạng: push down, key giữ trong hàng chờ; nhịp sau R2 lành thì hàng chờ được dọn", async () => {
  const userId = await createUser();
  const keyA = `tro-ly/${userId}/a.png`;
  const keyB = `tro-ly/${userId}/b.pdf`;
  const turnA = await seed(userId, keyA, 120);
  const turnB = await seed(userId, keyB, 95);

  const failed = await runWithFakeR2(() => {
    throw new Error("connect ECONNREFUSED fake-r2");
  });
  assert.deepEqual(mine(failed.commands.flatMap((command) => command.keys), userId), [keyA, keyB].sort());
  assert.deepEqual(failed.pushes, [["down", "attachment_purge_failed"]]);
  assert.equal(await attachmentKey(turnA), null);
  assert.equal(await attachmentKey(turnB), null);
  assert.deepEqual(mine(await outboxKeys(), userId), [keyA, keyB].sort(), "R2 lỗi thì key phải còn trong hàng chờ");

  await owner.query(
    "UPDATE he_thong.tep_tro_ly_cho_xoa SET created_at = now() - interval '61 minutes' WHERE tep_key = ANY($1::text[])",
    [[keyA, keyB]],
  );
  const healed = await runWithFakeR2((keys) => ({ Deleted: keys.map((Key) => ({ Key })) }));
  assert.deepEqual(mine(healed.commands.flatMap((command) => command.keys), userId), [keyA, keyB].sort());
  assert.equal(healed.pushes[0]?.[0], "up");
  assert.deepEqual(mine(await outboxKeys(), userId), []);
});
