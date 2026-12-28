import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) throw new Error("db-zalo-group-actor.test.mjs needs DATABASE_URL for a migrated test database.");
assertNotProductionDatabase(DATABASE_URL, "db-zalo-group-actor.test.mjs");

const repositorySource = readFileSync(
  new URL("../../apps/api/src/modules/users/users.repository.ts", import.meta.url),
  "utf8",
);

test("group actor repository keeps one-query link, active-user, enrollment-or-staff-role admission", () => {
  const start = repositorySource.indexOf("async findByActiveZaloUserIdInCohort(");
  const end = repositorySource.indexOf("\n  }\n", start);
  assert.notEqual(start, -1);
  const source = repositorySource.slice(start, end);
  assert.equal((source.match(/\$queryRaw/g) ?? []).length, 1);
  assert.match(source, /zl\.unlinked_at IS NULL/);
  assert.match(source, /u\.is_active = true/);
  assert.match(source, /e\.status IN \('active', 'completed', 'suspended'\)/);
  // Mọi vai staff được nhận vào nhóm lớp; vai lấy từ STAFF_ROLES, không liệt kê tay.
  assert.match(source, /staff_role\.role::text IN \(\$\{Prisma\.join\(\[\.\.\.STAFF_ROLES\]\)\}\)/);
});
