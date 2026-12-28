/**
 * `lib/delivery-mode.ts` — D15 (DR §7, Plan C task 6). Test bảng THUẦN, cùng khuôn `todo.spec.ts`.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { isSelfPaced, resolveNextLesson } from "./delivery-mode.js";
import type { CohortSession } from "./schemas.js";

test("isSelfPaced: delivery_mode = 'self_paced' -> true", () => {
  assert.equal(isSelfPaced({ delivery_mode: "self_paced" }), true);
});

test("isSelfPaced: delivery_mode = 'live' -> false", () => {
  assert.equal(isSelfPaced({ delivery_mode: "live" }), false);
});

test("isSelfPaced: giá trị lạ -> false (không tự vỡ, W-13)", () => {
  assert.equal(isSelfPaced({ delivery_mode: "mot_gia_tri_la" }), false);
});

function session(id: number, orderIndex: number, status: CohortSession["lesson_progress"]["status"] = "not_started"): CohortSession {
  return {
    id,
    session_date: "2026-09-01T00:00:00.000Z",
    duration_minutes: 60,
    end_time: "2026-09-01T01:00:00.000Z",
    status: "scheduled",
    is_released: true,
    lesson_progress: { status, missing: status === "completed" ? [] : ["video"] },
    lesson: { id, order_index: orderIndex, title: `Buổi ${orderIndex}` },
    assignment_deadline: null,
    meeting_provider: null,
    meeting_url: null,
    meeting_passcode: null,
    recording_set_at: null,
    location: null,
  };
}

test("resolveNextLesson: completion lệch thứ tự vẫn chọn bài chưa completed đầu tiên theo order_index", () => {
  const s1 = session(101, 1);
  const s2 = session(102, 2, "completed");
  const s3 = session(103, 3, "completed");
  // Truyền SAI thứ tự cố ý — hàm phải tự sắp theo order_index, không tin thứ tự mảng đầu vào.
  const next = resolveNextLesson([s3, s1, s2]);
  assert.equal(next?.id, s1.id);
});

test("resolveNextLesson: bài đầu tiên chưa completed theo order_index", () => {
  const s1 = session(101, 1);
  const s2 = session(102, 2);
  const next = resolveNextLesson([s2, s1]);
  assert.equal(next?.id, s1.id);
});

test("resolveNextLesson: đã hoàn thành HẾT -> null", () => {
  const s1 = session(101, 1, "completed");
  const s2 = session(102, 2, "completed");
  const next = resolveNextLesson([s1, s2]);
  assert.equal(next, null);
});

test("resolveNextLesson: không chọn bài chưa release", () => {
  const s1 = { ...session(101, 1), is_released: false };
  const next = resolveNextLesson([s1]);
  assert.equal(next, null);
});

test("resolveNextLesson: không có buổi nào -> null", () => {
  assert.equal(resolveNextLesson([]), null);
});

test("resolveNextLesson: KHÔNG mutate mảng đầu vào", () => {
  const s1 = session(101, 2);
  const s2 = session(102, 1);
  const list = [s1, s2];
  const original = [...list];
  resolveNextLesson(list);
  assert.deepEqual(list, original);
});
