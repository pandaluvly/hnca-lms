/**
 * Cột phụ desktop của `/lop-cua-toi/[cohortId]/bai-tap` (brief §38.11 "optional assistant rail", DC 4.3b):
 * tiến độ khoá, hạn nộp sắp tới, Bé Thông. Trên mobile cột ẩn (`hidden lg:flex`).
 *
 * Spec nằm cạnh `[cohortId]/`, không bên trong — lý do ở `home-assignments-degraded.spec.tsx`.
 */
import assert from "node:assert/strict";
import test, { afterEach, beforeEach, mock } from "node:test";
import { Suspense } from "react";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { renderInShell } from "../../../test/kit.js";
import AssignmentsPage from "./[cohortId]/bai-tap/page.js";
import { upcomingDeadlines } from "@/components/course/AssignmentsRail";
import type { MyAssignment } from "@/lib/schemas";

const ENROLLMENT = {
  id: 9,
  status: "active",
  enrolled_at: "2026-09-01T00:00:00.000Z",
  activated_at: "2026-09-01T00:00:00.000Z",
  cohort: {
    id: 12,
    code: "K01",
    title: "K01",
    status: "active",
    delivery_mode: "live",
    start_date: "2026-09-01",
    timezone: "Asia/Ho_Chi_Minh",
    course: { id: 1, slug: "s", title: "t" },
  },
  progress: { lessons_total: 9, lessons_completed: 4, assignments_total: 6, assignments_passed: 2 },
};

/** Đồng hồ client cố định, trước mọi `deadline` mẫu (10/2026): "Hạn nộp sắp tới" so với mốc này. */
const NOW = new Date("2026-10-01T00:00:00.000Z");

beforeEach(() => {
  mock.timers.enable({ apis: ["Date"], now: NOW.getTime() });
});
afterEach(() => {
  mock.timers.reset();
});

function assignment(id: number, over: Partial<MyAssignment> = {}): MyAssignment {
  return {
    assignment_id: id,
    title: `BT ${id}`,
    max_attempts: 3,
    cohort_id: 12,
    session_id: id,
    deadline: `2026-10-${String(10 + id).padStart(2, "0")}T10:00:00.000Z`,
    is_overdue: false,
    latest_submission: null,
    attempts_used: 0,
    attempts_remaining: 3,
    ...over,
  };
}

function sub(status: string) {
  return { id: 100, attempt_no: 1, status, submitted_at: "2026-09-07T10:00:00.000Z", is_late: false };
}

function stub(assignments: readonly MyAssignment[]) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
    if (url.startsWith("/v1/me/assistant/sessions")) return json({ success: true, data: { sessions: [] } });
    if (url.startsWith("/v1/me/assignments")) return json({ success: true, next_cursor: null, data: assignments });
    if (url.startsWith("/v1/me/enrollments")) return json({ success: true, next_cursor: null, data: [ENROLLMENT] });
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
        <AssignmentsPage params={Promise.resolve({ cohortId: "12" })} />
      </Suspense>,
      "/lop-cua-toi/12/bai-tap",
    );
  });
  return waitFor(() => screen.getByTestId("bai-tap-rail"));
}

test("cột phụ: đủ ba khối Tiến độ, Hạn nộp sắp tới, Bé Thông; chỉ hiện từ lg, danh sách chính đứng trước trong DOM", async () => {
  const restore = stub([assignment(1)]);
  try {
    const rail = await renderPage();
    assert.match(rail.className, /(^|\s)hidden(\s|$)/, "mobile: cột phụ ẩn");
    assert.match(rail.className, /lg:flex/, "desktop: cột phụ hiện");
    assert.equal(rail.tagName, "ASIDE");
    assert.ok(within(rail).getByRole("region", { name: "Tiến độ khoá học" }));
    assert.ok(within(rail).getByRole("region", { name: "Hạn nộp sắp tới" }));
    assert.equal(within(rail).queryAllByRole("region", { name: "Bé Thông" }).length, 1);

    const layout = screen.getByTestId("bai-tap-layout");
    assert.match(layout.className, /lg:grid-cols-/);
    const main = screen.getByTestId("bai-tap-main");
    assert.ok(main.compareDocumentPosition(rail) & Node.DOCUMENT_POSITION_FOLLOWING, "danh sách chính trước cột phụ");
    assert.equal(rail.contains(main), false);
  } finally {
    restore();
    cleanup();
  }
});

test("tiến độ khoá đọc thẳng enrollment.progress", async () => {
  const restore = stub([]);
  try {
    const rail = await renderPage();
    const progress = within(rail).getByRole("region", { name: "Tiến độ khoá học" });
    assert.ok(within(progress).getByText("Đã học 4/9 buổi"));
    assert.ok(within(progress).getByText("Đạt 2/6 bài tập"));
    assert.ok(within(rail).getByText("Không có hạn nộp nào sắp tới."));
  } finally {
    restore();
    cleanup();
  }
});

test("hạn nộp sắp tới: bỏ bài quá hạn/đã nộp/đã đạt/không hạn, sắp theo hạn, tối đa 3, link tới trang nộp bài", async () => {
  const restore = stub([
    assignment(5),
    assignment(1, { is_overdue: true }),
    assignment(2, { latest_submission: sub("submitted") }),
    assignment(3, { latest_submission: sub("passed") }),
    assignment(4, { deadline: null }),
    assignment(6, { latest_submission: sub("needs_revision") }),
    assignment(7),
    assignment(8),
  ]);
  try {
    const rail = await renderPage();
    const box = within(rail).getByRole("region", { name: "Hạn nộp sắp tới" });
    const links = within(box).getAllByRole("link");
    assert.deepEqual(
      links.map((l) => l.querySelector("span")?.textContent),
      ["BT 5", "BT 6", "BT 7"],
    );
    assert.deepEqual(
      links.map((l) => l.getAttribute("href")),
      ["/lop-cua-toi/12/bai-tap/5", "/lop-cua-toi/12/bai-tap/6", "/lop-cua-toi/12/bai-tap/7"],
    );
    // Danh sách chính vẫn giữ nhãn "Quá hạn" cho bài quá hạn.
    const main = screen.getByTestId("bai-tap-main");
    assert.equal(within(main).queryAllByText("Quá hạn").length, 1);
  } finally {
    restore();
    cleanup();
  }
});

test("upcomingDeadlines: chỉ bài quá hạn ⇒ rỗng", () => {
  assert.equal(upcomingDeadlines([assignment(1, { is_overdue: true })], NOW).length, 0);
});

test("upcomingDeadlines: chỉ giữ bài có hạn nộp sau `now`", () => {
  const now = new Date("2026-10-15T00:00:00.000Z");
  const past = "2026-10-14T23:59:00.000Z";
  const future = "2026-10-15T00:01:00.000Z";
  const ids = (list: readonly MyAssignment[]) => upcomingDeadlines(list, now).map((a) => a.assignment_id);

  assert.deepEqual(ids([assignment(1, { deadline: past, latest_submission: sub("needs_revision") })]), [], "Cần nộp lại, hạn đã qua ⇒ ẩn");
  assert.deepEqual(ids([assignment(2, { deadline: future, latest_submission: sub("needs_revision") })]), [2], "Cần nộp lại, hạn chưa tới ⇒ hiện");
  assert.deepEqual(ids([assignment(3, { deadline: past, is_overdue: true })]), [], "Cần làm chưa nộp, hạn đã qua ⇒ ẩn");
  assert.deepEqual(ids([assignment(4, { deadline: future })]), [4], "Cần làm, hạn chưa tới ⇒ hiện");
  assert.deepEqual(ids([assignment(5, { deadline: null })]), [], "không có hạn nộp ⇒ ẩn");
  assert.deepEqual(ids([assignment(6, { deadline: now.toISOString() })]), [], "hạn đúng bằng `now` ⇒ ẩn");
});

test("khung Hạn nộp sắp tới ẩn bài Cần nộp lại đã qua hạn theo đồng hồ client", async () => {
  const restore = stub([
    assignment(1, { deadline: "2026-09-30T10:00:00.000Z", latest_submission: sub("needs_revision") }),
    assignment(2, { latest_submission: sub("needs_revision") }),
  ]);
  try {
    const rail = await renderPage();
    const box = within(rail).getByRole("region", { name: "Hạn nộp sắp tới" });
    assert.deepEqual(
      within(box).getAllByRole("link").map((l) => l.getAttribute("href")),
      ["/lop-cua-toi/12/bai-tap/2"],
    );
  } finally {
    restore();
    cleanup();
  }
});

test("Thẻ đầu trang Bài tập: ← tên lớp, h1 'Bài tập' không icon; mỗi nhóm bài là một thẻ", async () => {
  const restore = stub([assignment(1)]);
  try {
    await renderPage();
    const h1 = screen.getByRole("heading", { level: 1, name: "Bài tập" });
    assert.equal(h1.querySelectorAll("svg").length, 0);
    const the = h1.closest("section")!;
    assert.equal(within(the).getByRole("link", { name: /^← K01$/ }).getAttribute("href"), "/lop-cua-toi/12");
    assert.equal(screen.getByTestId("bai-tap-main").querySelectorAll(":scope > [data-variant]").length, screen.getByTestId("bai-tap-main").children.length, "mọi khối của cột chính là thẻ");
    assert.equal(screen.getAllByText(/^Tất cả giờ theo /).length, 1, "câu múi giờ đúng một lần");
  } finally {
    restore();
    cleanup();
  }
});
