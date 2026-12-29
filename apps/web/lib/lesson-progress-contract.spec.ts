import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { cohortSessionDetailSchema, cohortSessionSchema } from "./schemas.js";

const specPath = resolve(dirname(fileURLToPath(import.meta.url)), "../../../docs/spec/SPEC-web.md");

function enumValues(schema: z.ZodTypeAny): readonly string[] {
  const value = schema as z.ZodEnum<Record<string, string>>;
  return value.options;
}

test("T6: bảng lesson_progress R-03 trong SPEC-web và Zod cùng khóa enum", () => {
  const spec = readFileSync(specPath, "utf8");
  const start = spec.indexOf("| `lesson_progress.status` |");
  const table = spec.slice(start, spec.indexOf("\n> **Buổi chưa release", start));
  assert.ok(start >= 0, "thiếu bảng shape lesson_progress R-03");
  assert.match(table, /`enum\(not_started,in_progress,completed\)`/);
  assert.match(table, /`array\(enum\(video,submission,passed,manual\)\)`/);
  for (const schema of [cohortSessionSchema, cohortSessionDetailSchema]) {
    const progress = schema.shape.lesson_progress;
    assert.deepEqual(enumValues(progress.shape.status), ["not_started", "in_progress", "completed"]);
    assert.deepEqual(enumValues(progress.shape.missing.element), ["video", "submission", "passed", "manual"]);
  }
});
