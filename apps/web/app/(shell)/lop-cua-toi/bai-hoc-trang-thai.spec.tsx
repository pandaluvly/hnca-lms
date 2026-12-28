/**
 * `/lop-cua-toi/[cohortId]/lich-hoc` khoá tự học: danh sách trạng thái ✓/→/○ (brief §14, DC 4.4a).
 *
 * Spec nằm cạnh `[cohortId]/`, không bên trong — lý do ở `home-assignments-degraded.spec.tsx`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { Suspense } from "react";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { renderInShell } from "../../../test/kit.js";
import SchedulePage from "./[cohortId]/lich-hoc/page.js";
import type { CohortSession } from "@/lib/schemas";

function enrollment(lessonsCompleted: number) {
  return {
    id: 9,
    status: "active",
    enrolled_at: "2026-09-01T00:00:00.000Z",
    activated_at: "2026-09-01T00:00:00.000Z",
    cohort: {
      id: 12,
      code: "K01",
      title: "K01",
      status: "active",
      delivery_mode: "self_paced",
      start_date: "2026-09-01",
      timezone: "Asia/Ho_Chi_Minh",
      course: { id: 1, slug: "s", title: "t" },
    },
    progress: { lessons_total: 5, lessons_completed: lessonsCompleted, assignments_total: 0, assignments_passed: 0 },
  };
}

function lesson(id: number, order: number, status: CohortSession["lesson_progress"]["status"] = "not_started"): CohortSession {
  return {
    id,
    session_date: "2026-09-01T00:00:00.000Z",
    duration_minutes: 60,
    end_time: "2026-09-01T01:00:00.000Z",
    status: "scheduled",
    is_released: true,
    lesson_progress: { status, missing: status === "completed" ? [] : ["video"] },
    lesson: { id, order_index: order, title: `Bài ${order}` },
    assignment_deadline: null,
    meeting_provider: null,
    meeting_url: null,
    meeting_passcode: null,
    meeting_recording_id: null,
    recording_set_at: null,
    location: null,
  } as CohortSession;
}

/** Server trả lộn thứ tự; id khác order_index để bắt nhầm id/thứ tự. */
const LESSONS = [lesson(53, 3), lesson(51, 1), lesson(55, 5), lesson(52, 2), lesson(54, 4)];

function stub(lessonsCompleted: number, sessions: readonly CohortSession[] = LESSONS) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
    if (url.startsWith("/v1/me/enrollments")) return json({ success: true, next_cursor: null, data: [enrollment(lessonsCompleted)] });
    if (url.startsWith("/v1/me/cohorts/")) return json({ success: true, next_cursor: null, data: sessions });
    if (url === "/v1/me") {
      return json({ success: true, data: { id: 1, email: "a@b.c", ho_ten: "Panda", avatar_url: null, sdt: null, roles: ["student"] } });
    }
    return json({ success: true, next_cursor: null, data: [] });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

async function renderPage() {
  await act(async () => {
    renderInShell(
      <Suspense fallback={null}>
        <SchedulePage params={Promise.resolve({ cohortId: "12" })} />
      </Suspense>,
      "/lop-cua-toi/12/lich-hoc",
    );
  });
  const region = await waitFor(() => screen.getByRole("region", { name: "Nội dung khoá học" }));
  return within(region).getAllByRole("listitem");
}

test("completion lệch thứ tự: bài 2/3/5 đã xong nhưng Tiếp tục vẫn trỏ bài 1 chưa xong", async () => {
  const restore = stub(3, [lesson(53, 3, "completed"), lesson(51, 1), lesson(55, 5, "completed"), lesson(52, 2, "completed"), lesson(54, 4)]);
  try {
    const rows = await renderPage();
    assert.deepEqual(rows.map((r) => r.getAttribute("data-state")), ["todo", "done", "done", "todo", "done"]);
    assert.deepEqual(
      rows.map((r) => within(r).getAllByRole("link")[0]!.textContent),
      ["01Bài 1Chưa học", "02Bài 2Đã hoàn thành", "03Bài 3Đã hoàn thành", "04Bài 4Chưa học", "05Bài 5Đã hoàn thành"],
    );
    assert.equal(rows[1]!.querySelectorAll("svg.lucide-check").length, 1);
    assert.equal(rows[0]!.querySelectorAll("svg.lucide-circle").length, 1);
    assert.equal(rows[3]!.querySelectorAll("svg.lucide-circle").length, 1);
    const cta = screen.getAllByRole("link", { name: "Tiếp tục" });
    assert.equal(cta.length, 1);
    assert.equal(cta[0]!.getAttribute("href"), "/lop-cua-toi/12/buoi/51");
    assert.ok(rows[0]!.contains(cta[0]!));
    assert.match(rows[0]!.className, /bg-primary-fill/);
    assert.doesNotMatch(rows[3]!.className, /bg-primary-fill/);
    assert.equal(within(rows[4]!).getAllByRole("link")[0]!.getAttribute("href"), "/lop-cua-toi/12/buoi/55");
  } finally {
    restore();
    cleanup();
  }
});

test("chưa học bài nào: bài 1 là Chưa học nhưng là đích Tiếp tục", async () => {
  const restore = stub(0);
  try {
    const rows = await renderPage();
    assert.deepEqual(rows.map((r) => r.getAttribute("data-state")), ["todo", "todo", "todo", "todo", "todo"]);
  } finally {
    restore();
    cleanup();
  }
});

test("học xong hết: mọi hàng ✓, không có nút Tiếp tục", async () => {
  const restore = stub(5, LESSONS.map((item) => ({ ...item, lesson_progress: { status: "completed", missing: [] } })));
  try {
    const rows = await renderPage();
    assert.deepEqual(rows.map((r) => r.getAttribute("data-state")), ["done", "done", "done", "done", "done"]);
    assert.equal(screen.queryAllByRole("link", { name: "Tiếp tục" }).length, 0);
  } finally {
    restore();
    cleanup();
  }
});

test("Thẻ đầu trang lớp tự học: ← tên lớp, h1 'Bài học' không icon, không có câu múi giờ (lớp tự học không có giờ cố định)", async () => {
  const restore = stub(2);
  try {
    await renderPage();
    const h1 = screen.getByRole("heading", { level: 1, name: "Bài học" });
    assert.equal(h1.querySelectorAll("svg").length, 0);
    assert.equal(within(h1.closest("section")!).getByRole("link", { name: /^← K01$/ }).getAttribute("href"), "/lop-cua-toi/12");
    assert.equal(screen.queryAllByText(/Tất cả giờ theo/).length, 0);
  } finally {
    restore();
    cleanup();
  }
});
