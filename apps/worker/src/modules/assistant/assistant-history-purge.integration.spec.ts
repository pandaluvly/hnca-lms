// Test tích hợp THẬT — Postgres có migration 025 và role `hnca_worker_user`. Chạy qua `pnpm test:integration`.
//
// Cron chạy dưới `SET ROLE hnca_worker_user` để chứng minh đúng quyền production: worker gọi được hàm
// quét qua EXECUTE và xoá thật, dù không có quyền gì trên bảng. Fake client chỉ chứng minh "có gọi
// query", không chứng minh hàm SQL xoá đúng luồng (`mock-o-tang-tren-khong-canh-duoc-tang-duoi`).
//
// ⚠️ AN TOÀN: file này GHI vào DB; `assertNotProductionDatabase` chặn chạy nhầm vào prod.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import "dotenv/config";
import { Pool, type PoolClient } from "pg";
import type { Logger } from "pino";
import { ASSISTANT_PURGE_JOB } from "../../config/constants.js";
import { startAssistantHistoryPurgeCron } from "./assistant-history-purge.cron.js";

const CONNECTION = process.env.DATABASE_URL ?? "";

function assertNotProductionDatabase(url: string): void {
  if (url === "") throw new Error("DATABASE_URL trống — test tích hợp cần DB test.");
  const dbName = new URL(url).pathname.replace(/^\//, "");
  if (!/test/i.test(dbName)) {
    throw new Error(`Từ chối chạy: tên database "${dbName}" không chứa "test". Test này GHI dữ liệu.`);
  }
}
assertNotProductionDatabase(CONNECTION);

const owner = new Pool({ connectionString: CONNECTION });
const created: { userIds: string[]; chatIds: string[] } = { userIds: [], chatIds: [] };

after(async () => {
  await owner.query(
    "DELETE FROM he_thong.assistant_turns WHERE user_id = ANY($1::bigint[]) OR zalo_chat_id = ANY($2::text[])",
    [created.userIds, created.chatIds],
  );
  await owner.query("DELETE FROM he_thong.zalo_staff_groups WHERE zalo_chat_id = ANY($1::text[])", [created.chatIds]);
  await owner.query("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1::bigint[])", [created.userIds]);
  await owner.end();
});

/** Pool mà mọi client đã `SET ROLE <role>`; mặc định là worker, như connection production. */
function rolePool(role: "hnca_worker_user" | "hnca_api_user" = "hnca_worker_user"): Pool {
  return {
    connect: async () => {
      const client = await owner.connect();
      await client.query(`SET ROLE ${role}`);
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
    "INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Purge Test') RETURNING id",
    [`assistant-purge-${randomUUID()}@test.local`],
  );
  const id = rows[0]!.id;
  created.userIds.push(id);
  return id;
}

async function seed(userId: string, monthsAgo: number): Promise<void> {
  await owner.query(
    `INSERT INTO he_thong.assistant_turns (user_id, pham_vi, phien_id, vai, kenh, noi_dung, created_at)
     VALUES ($1, 'rieng', $2, 'hoc_vien', 'web', 'noi dung rieng', now() - make_interval(months => $3::int))`,
    [userId, randomUUID(), monthsAgo],
  );
}

async function seedInternal(chatId: string, nguoiHoiId: string, monthsAgo: number): Promise<void> {
  await owner.query(
    `INSERT INTO he_thong.assistant_turns (pham_vi, zalo_chat_id, nguoi_hoi_id, phien_id, vai, kenh, noi_dung, created_at)
     VALUES ('noi_bo', $1, $2, $3, 'be_thong', 'zalo_staff_group', 'noi dung noi bo', now() - make_interval(months => $4::int))`,
    [chatId, nguoiHoiId, randomUUID(), monthsAgo],
  );
}

async function turnCount(userId: string): Promise<number> {
  const { rows } = await owner.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM he_thong.assistant_turns WHERE user_id = $1",
    [userId],
  );
  return rows[0]!.n;
}

const silent = { debug() {}, info() {}, warn() {}, error() {} } as unknown as Logger;

test("cron dưới role worker xoá luồng quá 12 tháng, giữ luồng còn hạn và đẩy Kuma up kèm số luồng", async () => {
  const stale = await createUser();
  const fresh = await createUser();
  await seed(stale, 13);
  await seed(fresh, 11);

  const pushes: Array<[string, string]> = [];
  const handle = startAssistantHistoryPurgeCron(ASSISTANT_PURGE_JOB, rolePool(), silent, async (status, msg) => {
    pushes.push([status, msg]);
  });
  try {
    for (let i = 0; i < 50 && pushes.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  } finally {
    handle.stop();
  }

  assert.equal(await turnCount(stale), 0);
  assert.equal(await turnCount(fresh), 1);
  assert.equal(pushes.length, 1);
  assert.equal(pushes[0]?.[0], "up");
  assert.match(pushes[0]?.[1] ?? "", /^deleted=\d+$/);
  assert.ok(Number(pushes[0]?.[1].slice("deleted=".length)) >= 1);
  assert.equal(handle.consecutiveFailures(), 0);
});

test("cron production purge xoá trọn luồng noi_bo cũ, giữ trọn luồng staff còn hoạt động", async () => {
  const creator = await createUser();
  const staleChatId = `assistant-purge-stale-${randomUUID()}`;
  const activeChatId = `assistant-purge-active-${randomUUID()}`;
  created.chatIds.push(staleChatId, activeChatId);
  await owner.query(
    "INSERT INTO he_thong.zalo_staff_groups (zalo_chat_id, created_by) VALUES ($1, $3), ($2, $3)",
    [staleChatId, activeChatId, creator],
  );
  await seedInternal(staleChatId, creator, 14);
  await seedInternal(staleChatId, creator, 13);
  await seedInternal(activeChatId, creator, 13);
  await seedInternal(activeChatId, creator, 11);

  const pushes: Array<[string, string]> = [];
  const handle = startAssistantHistoryPurgeCron(ASSISTANT_PURGE_JOB, rolePool(), silent, async (status, msg) => {
    pushes.push([status, msg]);
  });
  try {
    for (let i = 0; i < 50 && pushes.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  } finally {
    handle.stop();
  }

  const internal = await owner.query<{ zalo_chat_id: string; n: number }>(
    "SELECT zalo_chat_id, count(*)::int AS n FROM he_thong.assistant_turns WHERE zalo_chat_id = ANY($1::text[]) GROUP BY zalo_chat_id ORDER BY zalo_chat_id",
    [[staleChatId, activeChatId]],
  );
  assert.deepEqual(internal.rows, [{ zalo_chat_id: activeChatId, n: 2 }]);
  assert.equal(pushes[0]?.[0], "up");
});

test("role không có EXECUTE trên hàm quét ⇒ nhịp lỗi và đẩy Kuma down (không im lặng)", async () => {
  const stale = await createUser();
  await seed(stale, 13);
  const pushes: Array<[string, string]> = [];
  const handle = startAssistantHistoryPurgeCron(ASSISTANT_PURGE_JOB, rolePool("hnca_api_user"), silent, async (status, msg) => {
    pushes.push([status, msg]);
  });
  try {
    for (let i = 0; i < 50 && pushes.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  } finally {
    handle.stop();
  }

  assert.deepEqual(pushes, [["down", "purge_failed"]]);
  assert.equal(await turnCount(stale), 1, "không có quyền thì không xoá gì");
  assert.equal(handle.consecutiveFailures(), 1);
});
