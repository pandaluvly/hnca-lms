import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const ROOT = new URL("../..", import.meta.url);
const STAFF_ROLES = ["trainer", "mentor", "academic_admin", "finance_admin", "super_admin"];
const repository = readFileSync(new URL("apps/api/src/modules/users/users.repository.ts", ROOT), "utf8");
const migration = readFileSync(new URL("db/migrations/001_init_core_he_thong.sql", ROOT), "utf8");

test("Zalo staff resolver chỉ chấp nhận đúng các role mà CHECK he_thong.user_roles cho phép", () => {
  const predicate = repository.match(/HAVING bool_or\(ur\.role IN \(([^)]*)\)\)/)?.[1];
  assert.ok(predicate, "không tìm thấy predicate role của Zalo staff resolver");
  assert.deepEqual([...predicate.matchAll(/'([^']+)'/g)].map((match) => match[1]), STAFF_ROLES);

  const userRolesCheck = migration.match(/CREATE TABLE he_thong\.user_roles \([\s\S]*?role\s+TEXT NOT NULL CHECK \(role IN \(([\s\S]*?)\)\)/)?.[1];
  assert.ok(userRolesCheck, "không tìm thấy CHECK role của he_thong.user_roles");
  const allowedUserRoles = [...userRolesCheck.matchAll(/'([^']+)'/g)].map((match) => match[1]);
  assert.deepEqual(allowedUserRoles.filter((role) => role !== "student"), STAFF_ROLES);
});
