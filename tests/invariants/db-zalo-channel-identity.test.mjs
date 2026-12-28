import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) {
  throw new Error("db-zalo-channel-identity.test.mjs cần DATABASE_URL trỏ tới DB test đã chạy migration.");
}
assertNotProductionDatabase(DATABASE_URL, "db-zalo-channel-identity.test.mjs");

const USERS_REPOSITORY_SOURCE = readFileSync(
  new URL("../../apps/api/src/modules/users/users.repository.ts", import.meta.url),
  "utf8",
);

/**
 * L3 này chạy bản SQL độc lập với fixture DB để đo hành vi, và đồng thời đọc
 * phương thức production để khóa các predicate admission. Nó không thực thi
 * TypeScript repository qua Prisma, nên không khẳng định projection hay binding.
 */
function productionIdentityQuerySource() {
  const start = USERS_REPOSITORY_SOURCE.indexOf("async findByActiveZaloUserId(");
  const end = USERS_REPOSITORY_SOURCE.indexOf("\n  }\n", start);
  assert.notEqual(start, -1, "UsersRepository.findByActiveZaloUserId must exist");
  assert.notEqual(end, -1, "UsersRepository.findByActiveZaloUserId must end");
  return USERS_REPOSITORY_SOURCE.slice(start, end);
}

test("production Zalo identity query retains every admission predicate", () => {
  const query = productionIdentityQuerySource();
  assert.match(query, /AND zl\.unlinked_at IS NULL/);
  assert.match(query, /AND u\.is_active = true/);
  assert.match(
    query,
    /AND EXISTS \(\s*SELECT 1\s*FROM he_thong\.user_roles eligible_role\s*WHERE eligible_role\.user_id = u\.id\s*AND eligible_role\.role IN \('student', 'trainer', 'mentor', 'academic_admin', 'finance_admin', 'super_admin'\)\s*\)/s,
  );
});

async function createUser(client, prefix, name, isActive, roles) {
  const { rows } = await client.query(
    "INSERT INTO he_thong.nguoi_dung (email, ho_ten, is_active) VALUES ($1, $2, $3) RETURNING id::text AS id",
    [`${prefix}-${name}@example.invalid`, name, isActive],
  );
  const userId = rows[0].id;
  for (const role of roles) {
    await client.query("INSERT INTO he_thong.user_roles (user_id, role) VALUES ($1, $2)", [userId, role]);
  }
  return userId;
}

async function resolveActiveLinkedEligibleUser(client, zaloUserId) {
  const { rows } = await client.query(
    `SELECT u.id::text AS id,
            u.is_active AS "isActive",
            COALESCE(array_agg(ur.role::text) FILTER (WHERE ur.role IS NOT NULL), ARRAY[]::text[]) AS roles
       FROM he_thong.zalo_links zl
       JOIN he_thong.nguoi_dung u ON u.id = zl.user_id
       LEFT JOIN he_thong.user_roles ur ON ur.user_id = u.id
      WHERE zl.zalo_user_id = $1
        AND zl.unlinked_at IS NULL
        AND u.is_active = true
        AND EXISTS (
          SELECT 1
            FROM he_thong.user_roles eligible_role
           WHERE eligible_role.user_id = u.id
             AND eligible_role.role IN ('student', 'trainer', 'mentor', 'academic_admin', 'finance_admin', 'super_admin')
        )
      GROUP BY u.id, u.is_active`,
    [zaloUserId],
  );
  return rows[0] ?? null;
}

test("Zalo identity query admits active linked students and staff only", async () => {
  const prefix = `zalo-channel-identity-${randomUUID()}`;
  const client = new Client({ connectionString: DATABASE_URL });
  const userIds = [];
  await client.connect();
  await acquireGrantLock(client);

  try {
    const studentId = await createUser(client, prefix, "student", true, ["student"]);
    const inactiveStudentId = await createUser(client, prefix, "inactive", false, ["student"]);
    const mentorId = await createUser(client, prefix, "mentor", true, ["mentor"]);
    const noRoleId = await createUser(client, prefix, "no-role", true, []);
    const revokedStudentId = await createUser(client, prefix, "revoked", true, ["student"]);
    userIds.push(studentId, inactiveStudentId, mentorId, noRoleId, revokedStudentId);

    await client.query(
      `INSERT INTO he_thong.zalo_links (user_id, zalo_user_id, linked_via)
       VALUES ($1, $2, 'self_service'), ($3, $4, 'staff'), ($5, $6, 'staff'), ($7, $8, 'staff'), ($9, $10, 'staff')`,
      [
        studentId, `${prefix}-student`,
        inactiveStudentId, `${prefix}-inactive`,
        mentorId, `${prefix}-mentor`,
        noRoleId, `${prefix}-no-role`,
        revokedStudentId, `${prefix}-revoked`,
      ],
    );
    await client.query("UPDATE he_thong.zalo_links SET unlinked_at = now() WHERE zalo_user_id = $1", [`${prefix}-revoked`]);

    assert.deepEqual(await resolveActiveLinkedEligibleUser(client, `${prefix}-student`), {
      id: studentId,
      isActive: true,
      roles: ["student"],
    });
    assert.deepEqual(await resolveActiveLinkedEligibleUser(client, `${prefix}-mentor`), {
      id: mentorId,
      isActive: true,
      roles: ["mentor"],
    });
    for (const zaloUserId of [
      `${prefix}-inactive`,
      `${prefix}-no-role`,
      `${prefix}-revoked`,
      `${prefix}-unlinked`,
    ]) {
      assert.equal(await resolveActiveLinkedEligibleUser(client, zaloUserId), null);
    }
  } finally {
    if (userIds.length > 0) {
      await client.query("DELETE FROM he_thong.zalo_links WHERE user_id = ANY($1::bigint[])", [userIds]);
      await client.query("DELETE FROM he_thong.user_roles WHERE user_id = ANY($1::bigint[])", [userIds]);
      await client.query("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1::bigint[])", [userIds]);
    }
    await releaseGrantLock(client);
    await client.end();
  }
});
