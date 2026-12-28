// Test tích hợp THẬT — Postgres có migration 043 + 046 và role `hnca_worker_user`. Chạy qua `pnpm test:integration`.
//
// Mỗi test chạy trên MỘT client trong transaction rollback: fixture ghi bằng owner, rồi `SET LOCAL ROLE
// hnca_worker_user` để câu DELETE chạy đúng quyền production. Không để lại dữ liệu.
//
// ⚠️ AN TOÀN: file này GHI vào DB; `assertNotProductionDatabase` chặn chạy nhầm vào prod.

import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, test } from "node:test";
import "dotenv/config";
import { Pool, type PoolClient } from "pg";
import type { Logger } from "pino";
import { SUBMISSION_UPLOAD_LINK_CLEANUP_JOB } from "../../config/constants.js";
import { startSubmissionUploadLinkCleanupCron } from "./submission-upload-link-cleanup.cron.js";
import { deleteStaleSubmissionUploadLinks } from "./submission-upload-link-cleanup.repository.js";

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
after(async () => {
  await owner.end();
});

const JOB = SUBMISSION_UPLOAD_LINK_CLEANUP_JOB;
const OPTIONS = { graceHours: JOB.graceHours, batchSize: JOB.batchSize };
const silentLogger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } as unknown as Logger;

async function inRollback(fn: (client: PoolClient) => Promise<void>): Promise<void> {
  const client = await owner.connect();
  await client.query("BEGIN");
  try {
    await fn(client);
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
}

async function asWorker<T>(client: PoolClient, fn: () => Promise<T>): Promise<T> {
  await client.query("SET LOCAL ROLE hnca_worker_user");
  // Không bọc finally: câu lỗi làm hỏng transaction, RESET ROLE lúc đó sẽ che mất lỗi gốc; ROLLBACK của
  // `inRollback` tự trả role về.
  const result = await fn();
  await client.query("RESET ROLE");
  return result;
}

interface Ids {
  userId: string;
  assignmentId: string;
  cohortId: string;
}

async function seedAssignment(client: PoolClient): Promise<Ids> {
  const tag = randomUUID();
  const one = async (sql: string, params: unknown[]) => (await client.query<{ id: string }>(sql, params)).rows[0]!.id;
  const userId = await one("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'link cleanup') RETURNING id", [
    `link-cleanup-${tag}@test.local`,
  ]);
  const courseId = await one("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 't046') RETURNING id", [`t046-${tag}`]);
  const versionId = await one(
    "INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'v') RETURNING id",
    [courseId, `t046-${tag}`],
  );
  const lessonId = await one(
    "INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, 1, 'L') RETURNING id",
    [versionId],
  );
  const assignmentId = await one(
    "INSERT INTO lop_hoc.assignments (lesson_id, title, prompt_markdown) VALUES ($1, 'A', 'p') RETURNING id",
    [lessonId],
  );
  const cohortId = await one(
    `INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date)
     VALUES ($1, $2, $3, 't046', CURRENT_DATE) RETURNING id`,
    [courseId, versionId, `T046-${tag}`],
  );
  return { userId, assignmentId, cohortId };
}

/** Thời điểm viết dạng biểu thức SQL tương đối so với `now()`, vd `now() - interval '2 days'`. */
interface LinkTimes {
  created: string;
  expires: string;
  used?: string;
}

async function insertLink(client: PoolClient, ids: Ids, t: LinkTimes): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO lop_hoc.submission_upload_links (token_hash, user_id, assignment_id, cohort_id, created_at, expires_at, used_at)
     VALUES ($1, $2, $3, $4, ${t.created}, ${t.expires}, ${t.used ?? "NULL"}) RETURNING id`,
    [createHash("sha256").update(randomUUID()).digest("hex"), ids.userId, ids.assignmentId, ids.cohortId],
  );
  return rows[0]!.id;
}

async function existing(client: PoolClient, ids: string[]): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM lop_hoc.submission_upload_links WHERE id = ANY($1::bigint[]) ORDER BY id",
    [ids],
  );
  return rows.map((r) => r.id);
}

const EXPIRED_OLD: LinkTimes = { created: "now() - interval '3 days'", expires: "now() - interval '3 days' + interval '30 minutes'" };
// Link sống dài (DDL cho phép mọi `expires_at > created_at`): chưa hết hạn, nhưng đã dùng từ 2 ngày trước.
const USED_OLD: LinkTimes = {
  created: "now() - interval '3 days'",
  expires: "now() + interval '1 day'",
  used: "now() - interval '2 days'",
};
const STILL_VALID: LinkTimes = { created: "now()", expires: "now() + interval '30 minutes'" };
const STILL_VALID_OLD_CREATED: LinkTimes = { created: "now() - interval '5 days'", expires: "now() + interval '1 hour'" };
const EXPIRED_IN_GRACE: LinkTimes = { created: "now() - interval '2 hours'", expires: "now() - interval '90 minutes'" };
const USED_IN_GRACE: LinkTimes = {
  created: "now() - interval '2 hours'",
  expires: "now() - interval '90 minutes'",
  used: "now() - interval '100 minutes'",
};

test("cron dưới quyền worker: xoá link hết hạn và link đã dùng quá 24 giờ", async () => {
  await inRollback(async (client) => {
    const ids = await seedAssignment(client);
    const expiredOld = await insertLink(client, ids, EXPIRED_OLD);
    const usedOld = await insertLink(client, ids, USED_OLD);
    await client.query("SET LOCAL ROLE hnca_worker_user");
    // `withAdvisoryLock` trả client về pool sau mỗi nhịp; client này thuộc `inRollback`, nên tạm thay
    // release bằng no-op và chỉ trả lại khi nhịp cron đã kết thúc hẳn — nhịp còn nửa chừng mà trả release
    // thật thì nhịp đó gọi release lần hai trên client đã về pool.
    const release = client.release;
    client.release = () => {};
    // Cron đọc đồng hồ một lần lúc dựng và một lần ở `finally` của mỗi nhịp, sau khi đã cập nhật
    // `consecutiveFailures`; lần đọc thứ hai đánh dấu nhịp đầu tiên kết thúc.
    let clockReads = 0;
    let markTickDone!: () => void;
    const tickDone = new Promise<void>((resolve) => {
      markTickDone = resolve;
    });
    const clock = () => {
      clockReads += 1;
      if (clockReads === 2) markTickDone();
      return Date.now();
    };
    const pool = { connect: async () => client } as unknown as Pool;
    const handle = startSubmissionUploadLinkCleanupCron(JOB, pool, silentLogger, undefined, clock);
    let timeout: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        tickDone,
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error("nhịp cron đầu tiên không kết thúc trong 10 giây")), 10_000);
        }),
      ]);
    } finally {
      clearTimeout(timeout);
      handle.stop();
      client.release = release;
    }
    assert.equal(handle.consecutiveFailures(), 0, "tick dưới quyền worker không được lỗi (thiếu GRANT DELETE?)");
    assert.deepEqual(await existing(client, [expiredOld, usedOld]), []);
  });
});

test("link hết hạn quá 24 giờ bị xoá", async () => {
  await inRollback(async (client) => {
    const id = await insertLink(client, await seedAssignment(client), EXPIRED_OLD);
    await asWorker(client, () => deleteStaleSubmissionUploadLinks(client, OPTIONS));
    assert.deepEqual(await existing(client, [id]), []);
  });
});

test("link đã dùng quá 24 giờ bị xoá dù chưa tới hạn", async () => {
  await inRollback(async (client) => {
    const id = await insertLink(client, await seedAssignment(client), USED_OLD);
    await asWorker(client, () => deleteStaleSubmissionUploadLinks(client, OPTIONS));
    assert.deepEqual(await existing(client, [id]), []);
  });
});

test("link còn hạn, chưa dùng không bị đụng — kể cả tạo đã lâu", async () => {
  await inRollback(async (client) => {
    const ids = await seedAssignment(client);
    const kept = [await insertLink(client, ids, STILL_VALID), await insertLink(client, ids, STILL_VALID_OLD_CREATED)];
    const before = await client.query("SELECT * FROM lop_hoc.submission_upload_links WHERE id = ANY($1::bigint[]) ORDER BY id", [kept]);
    await asWorker(client, () => deleteStaleSubmissionUploadLinks(client, OPTIONS));
    const afterRun = await client.query("SELECT * FROM lop_hoc.submission_upload_links WHERE id = ANY($1::bigint[]) ORDER BY id", [kept]);
    assert.deepEqual(afterRun.rows, before.rows);
  });
});

test("link hết hạn hoặc đã dùng trong vòng 24 giờ được giữ lại", async () => {
  await inRollback(async (client) => {
    const ids = await seedAssignment(client);
    const kept = [await insertLink(client, ids, EXPIRED_IN_GRACE), await insertLink(client, ids, USED_IN_GRACE)];
    await asWorker(client, () => deleteStaleSubmissionUploadLinks(client, OPTIONS));
    assert.deepEqual(await existing(client, kept), [...kept].sort((a, b) => Number(a) - Number(b)));
  });
});

test("bài nộp và upload_intents không bị đụng", async () => {
  await inRollback(async (client) => {
    const ids = await seedAssignment(client);
    const enrollment = await client.query<{ id: string }>(
      "INSERT INTO lop_hoc.enrollments (user_id, cohort_id) VALUES ($1, $2) RETURNING id",
      [ids.userId, ids.cohortId],
    );
    await client.query(
      "INSERT INTO lop_hoc.assignment_submissions (enrollment_id, assignment_id, submission_text) VALUES ($1, $2, 'bai nop')",
      [enrollment.rows[0]!.id, ids.assignmentId],
    );
    await client.query(
      `INSERT INTO lop_hoc.upload_intents
         (upload_id, user_id, assignment_id, cohort_id, file_name, expected_mime, expected_size_bytes, storage_key, expires_at, created_at)
       VALUES ($1, $2, $3, $4, 'f.pdf', 'application/pdf', 10, $5, now() - interval '3 days', now() - interval '4 days')`,
      [randomUUID(), ids.userId, ids.assignmentId, ids.cohortId, `t046/${randomUUID()}`],
    );
    await insertLink(client, ids, EXPIRED_OLD);
    await insertLink(client, ids, USED_OLD);

    const snapshot = async () =>
      (
        await client.query(
          `SELECT (SELECT count(*) FROM lop_hoc.assignment_submissions) AS submissions,
                  (SELECT count(*) FROM lop_hoc.upload_intents) AS intents,
                  (SELECT count(*) FROM lop_hoc.assignment_submissions WHERE assignment_id = $1) AS own_submissions,
                  (SELECT count(*) FROM lop_hoc.upload_intents WHERE assignment_id = $1) AS own_intents`,
          [ids.assignmentId],
        )
      ).rows[0];
    const before = await snapshot();
    assert.deepEqual([before.own_submissions, before.own_intents], ["1", "1"]);
    const deleted = await asWorker(client, () => deleteStaleSubmissionUploadLinks(client, OPTIONS));
    assert.ok(deleted >= 2);
    assert.deepEqual(await snapshot(), before);
  });
});

test("mỗi lần gọi xoá tối đa batchSize dòng", async () => {
  await inRollback(async (client) => {
    const ids = await seedAssignment(client);
    for (let i = 0; i < 5; i += 1) await insertLink(client, ids, EXPIRED_OLD);
    const stale = async () =>
      Number(
        (
          await client.query<{ n: string }>(
            `SELECT count(*) AS n FROM lop_hoc.submission_upload_links
              WHERE expires_at < now() - interval '24 hours' OR used_at < now() - interval '24 hours'`,
          )
        ).rows[0]!.n,
      );
    const before = await stale();
    const deleted = await asWorker(client, () => deleteStaleSubmissionUploadLinks(client, { graceHours: 24, batchSize: 2 }));
    assert.equal(deleted, 2);
    assert.equal(await stale(), before - 2);
  });
});

test("chạy lần hai sau khi đã dọn hết thì xoá 0 dòng", async () => {
  await inRollback(async (client) => {
    const ids = await seedAssignment(client);
    await insertLink(client, ids, EXPIRED_OLD);
    await insertLink(client, ids, USED_OLD);
    const first = await asWorker(client, () => deleteStaleSubmissionUploadLinks(client, { graceHours: 24, batchSize: 1_000_000 }));
    assert.ok(first >= 2);
    const second = await asWorker(client, () => deleteStaleSubmissionUploadLinks(client, OPTIONS));
    assert.equal(second, 0);
  });
});

test("hnca_api_user vẫn không xoá được link", async () => {
  await inRollback(async (client) => {
    await insertLink(client, await seedAssignment(client), EXPIRED_OLD);
    await client.query("SET LOCAL ROLE hnca_api_user");
    await assert.rejects(deleteStaleSubmissionUploadLinks(client, OPTIONS), { code: "42501" });
  });
});
