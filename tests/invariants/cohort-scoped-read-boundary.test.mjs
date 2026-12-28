import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const root = path.resolve(import.meta.dirname, "../..");
const modulesRoot = path.join(root, "apps/api/src/modules");
const groupToolsPath = path.join(modulesRoot, "assistant/assistant.tools.ts");
const methods = [
  "getUpcomingSessionsForCohort",
  "listOpenAssignmentsForCohort",
  "queryCohortKnowledge",
];
const definingFiles = new Map([
  ["getUpcomingSessionsForCohort", path.join(modulesRoot, "cohorts/cohorts.service.ts")],
  ["listOpenAssignmentsForCohort", path.join(modulesRoot, "submissions/submissions.service.ts")],
  ["queryCohortKnowledge", path.join(modulesRoot, "rag/rag-query.service.ts")],
]);

function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(target);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".spec.ts") ? [target] : [];
  });
}

function externalCallViolations() {
  return sourceFiles(modulesRoot).flatMap((file) => {
    if (file === groupToolsPath) return [];
    const source = fs.readFileSync(file, "utf8");
    return methods.flatMap((method) =>
      file !== definingFiles.get(method) && new RegExp(
        `\\.${method}\\b|\\[\\s*["']${method}["']\\s*\\]|\\{[^}]*\\b${method}\\b[^}]*\\}`,
      ).test(source)
        ? [`${path.relative(root, file)} references ${method}`]
        : [],
    );
  });
}

test("cohort-scoped reads are reachable only from Zalo group or internal-staff toolsets", () => {
  const source = fs.readFileSync(groupToolsPath, "utf8");
  const marker = "export function createZaloGroupToolFactory";
  const staffMarker = "export function createZaloStaffGroupToolFactory";
  const groupStart = source.indexOf(marker);
  const staffStart = source.indexOf(staffMarker);
  assert.notEqual(groupStart, -1, "group tool factory must exist");
  assert.notEqual(staffStart, -1, "staff group tool factory must exist");
  const privateToolset = source.slice(0, groupStart);
  const groupToolset = source.slice(groupStart, staffStart);
  const staffToolset = source.slice(staffStart);

  for (const method of methods) {
    assert.doesNotMatch(privateToolset, new RegExp(`\\.${method}\\b`));
    assert.match(groupToolset + staffToolset, new RegExp(`\\.${method}\\b`));
  }
  assert.deepEqual(externalCallViolations(), []);
});
