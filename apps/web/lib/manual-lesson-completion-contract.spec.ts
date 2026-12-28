import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { manualLessonCompletionResponseSchema } from "./schemas.js";

const specPath = resolve(dirname(fileURLToPath(import.meta.url)), "../../../docs/spec/SPEC-web.md");

test("T5: bảng SPEC-web 8e và Zod cùng khóa response completion thủ công", () => {
  const section = readFileSync(specPath, "utf8").slice(
    readFileSync(specPath, "utf8").indexOf("### 8e. Đánh dấu hoàn thành thủ công"),
    readFileSync(specPath, "utf8").indexOf("### 8a. Ghi chú chuẩn tắc"),
  );
  const row = section.split("\n").find((line) => line.startsWith("| `POST /v1/cohorts/"));
  assert.ok(row, "bảng T5 phải có route completion thủ công");
  const cells = row.replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
  assert.equal(cells.length, 3);
  assert.equal(cells[1], "`status: \"completed\"; completed_at: ISO datetime`");
  assert.deepEqual(
    manualLessonCompletionResponseSchema.safeParse({
      success: true,
      data: { status: "completed", completed_at: "2026-10-06T00:00:00.000Z" },
    }).success,
    true,
  );
  assert.equal(
    manualLessonCompletionResponseSchema.safeParse({
      success: true,
      data: { status: "in_progress", completed_at: null },
    }).success,
    false,
  );
  for (const completedAt of ["2026-10-06", "abc"]) {
    assert.equal(
      manualLessonCompletionResponseSchema.safeParse({
        success: true,
        data: { status: "completed", completed_at: completedAt },
      }).success,
      false,
      `completed_at=${completedAt} phải là ISO datetime`,
    );
  }
});
