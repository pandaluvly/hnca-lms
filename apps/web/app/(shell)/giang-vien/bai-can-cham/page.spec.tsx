import assert from "node:assert/strict";
import test from "node:test";
import userEvent from "@testing-library/user-event";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { renderWithRouter } from "../../../../test/kit.js";
import BaiCanChamPage from "./page.js";

function lop(id: string) {
  return { id, code: `K${id}`, title: `Lớp ${id}`, status: "in_progress", start_date: "2026-09-14", end_date: null, timezone: "Asia/Ho_Chi_Minh", capacity: 30, enrolled_count: 1, my_role: "trainer", delivery_mode: "live", self_paced_pace_days: null };
}

function baiNop(id: string, submittedAt: string, over: Record<string, unknown> = {}) {
  return { id, status: "submitted", attempt_no: 1, is_late: false, submitted_at: submittedAt, assignment: { id: "11", title: `Bài ${id}` }, session: null, student: { user_id: `u-${id}`, ho_ten: `Học viên ${id}` }, ...over };
}

function stubNet() {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (url === "/v1/me") return json({ success: true, data: { id: 1, email: "gv@hnca.vn", ho_ten: "Cô A", avatar_url: null, sdt: null, roles: ["trainer"] } });
    if (url === "/v1/staff/cohorts") return json({ success: true, next_cursor: null, data: [lop("1"), lop("2")] });
    if (url === "/v1/staff/cohorts/1/submissions") return json({ success: true, next_cursor: null, data: [baiNop("new", "2026-09-14T13:00:00.000Z")] });
    if (url === "/v1/staff/cohorts/2/submissions") return json({ success: true, next_cursor: null, data: [baiNop("old", "2026-09-13T13:00:00.000Z", { is_late: true })] });
    return json({ success: true, data: [] });
  }) as typeof fetch;
  return () => { globalThis.fetch = original; };
}

test("C-T2: gộp bài các lớp, cũ nhất trước, báo muộn và trỏ tới màn chấm", async () => {
  const restore = stubNet();
  try {
    renderWithRouter(<BaiCanChamPage />);
    await waitFor(() => assert.ok(screen.getByText("Học viên old")));
    const links = screen.getAllByRole("link", { name: /Học viên/ });
    assert.deepEqual(links.map((link) => link.getAttribute("href")), ["/giang-vien/bai-nop/old", "/giang-vien/bai-nop/new"]);
    assert.ok(screen.getByText("Nộp muộn"));
    assert.equal(screen.getAllByText(/nộp lúc/i).length, 2);
  } finally {
    restore();
    cleanup();
  }
});

test("fix C3: lớp lỗi retry riêng, không làm mất bài lớp khác", async () => {
  const original = globalThis.fetch;
  let cohortOneAttempts = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (url === "/v1/me") return json({ success: true, data: { id: 1, email: "gv@hnca.vn", ho_ten: "Cô A", avatar_url: null, sdt: null, roles: ["trainer"] } });
    if (url === "/v1/staff/cohorts") return json({ success: true, next_cursor: null, data: [lop("1"), lop("2")] });
    if (url === "/v1/staff/cohorts/1/submissions") {
      cohortOneAttempts += 1;
      if (cohortOneAttempts === 1) return json({ success: false, error: { code: "X", message: "…", details: null, correlation_id: "c" } }, 500);
      return json({ success: true, next_cursor: null, data: [baiNop("recovered", "2026-09-12T13:00:00.000Z")] });
    }
    if (url === "/v1/staff/cohorts/2/submissions") return json({ success: true, next_cursor: null, data: [baiNop("kept", "2026-09-13T13:00:00.000Z")] });
    return json({ success: true, data: [] });
  }) as typeof fetch;
  try {
    renderWithRouter(<BaiCanChamPage />);
    await waitFor(() => assert.ok(screen.getByText("Học viên kept")));
    assert.ok(screen.getByText("Không tải được bài cần chấm của lớp K1."));
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Thử lại lớp K1" }));
    await waitFor(() => assert.ok(screen.getByText("Học viên recovered")));
    assert.ok(screen.getByText("Học viên kept"));
    assert.equal(cohortOneAttempts, 2);
  } finally {
    globalThis.fetch = original;
    cleanup();
  }
});

test("P1-D: Thẻ đầu trang (eyebrow Giảng viên, h1 không icon); mỗi bài là một thẻ link cả thẻ có chevron", async () => {
  const restore = stubNet();
  try {
    renderWithRouter(<BaiCanChamPage />);
    await waitFor(() => assert.ok(screen.getByText("Học viên old")));
    const h1 = screen.getByRole("heading", { level: 1, name: "Bài cần chấm" });
    assert.ok(h1.querySelector("svg") === null, "không icon cạnh tiêu đề");
    assert.equal(h1.parentElement?.getAttribute("data-variant"), "thuong");
    assert.match(screen.getByText("Giảng viên").className, /kieu-label-sm uppercase/);
    const link = screen.getByRole("link", { name: /Học viên old/ });
    assert.match(link.textContent ?? "", /Bài old · K2 · Lớp 2/);
    assert.ok(link.querySelector("svg.lucide-chevron-right"), "chevron");
    assert.equal(link.parentElement?.getAttribute("data-variant"), "thuong", "link nằm trong một Card");
    assert.ok(within(link).getByText("Nộp muộn"), "chip nằm trong thẻ");
  } finally {
    restore();
    cleanup();
  }
});

test("P1-D: không có bài nào ⇒ EmptyState nằm trong một thẻ, không chữ trần trên nền", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
    if (url === "/v1/me") return json({ success: true, data: { id: 1, email: "gv@hnca.vn", ho_ten: "Cô A", avatar_url: null, sdt: null, roles: ["trainer"] } });
    if (url === "/v1/staff/cohorts") return json({ success: true, next_cursor: null, data: [lop("1")] });
    return json({ success: true, next_cursor: null, data: [] });
  }) as typeof fetch;
  try {
    renderWithRouter(<BaiCanChamPage />);
    const tieuDe = await waitFor(() => screen.getByText("Không có bài nào cần chấm."));
    const khoi = tieuDe.parentElement!;
    assert.ok(khoi.classList.contains("bg-background"), "EmptyState");
    assert.equal(khoi.parentElement?.getAttribute("data-variant"), "thuong", "EmptyState nằm trong Card");
    assert.ok(screen.getByText("Các bài học viên nộp sẽ hiện ở đây."));
  } finally {
    globalThis.fetch = original;
    cleanup();
  }
});
