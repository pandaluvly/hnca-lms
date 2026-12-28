import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { renderWithRouter } from "../../../../test/kit.js";
import HocVienPage from "./page.js";

test("C-T4: /giang-vien/hoc-vien có một lớp thì hiện roster, không bắt chọn lớp", async () => {
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
    if (url === "/v1/me") return json({ success: true, data: { id: 1, email: "gv@hnca.vn", ho_ten: "Cô A", avatar_url: null, sdt: null, roles: ["trainer"] } });
    if (url === "/v1/staff/cohorts") return json({ success: true, next_cursor: null, data: [{ id: "12", code: "K12", title: "Lớp 12", status: "active", start_date: "2026-09-14", end_date: null, timezone: "Asia/Ho_Chi_Minh", capacity: 30, enrolled_count: 1, my_role: "trainer", delivery_mode: "live", self_paced_pace_days: null }] });
    if (url === "/v1/staff/cohorts/12/progress") return json({ success: true, data: { pending_review_count: 0, students_missing_count: 0, assignments: [], students: [{ user_id: "31", enrollment_id: "71", ho_ten: "Học viên A", enrollment_status: "active", attended_count: 0, passed_count: 0, missing_overdue_count: 0, manual_lessons: [] }] } });
    if (url.startsWith("/v1/me/notifications")) return json({ success: true, next_cursor: null, unread_count: 0, data: [] });
    throw new Error(`unexpected request ${url}`);
  }) as typeof fetch;
  try {
    renderWithRouter(<HocVienPage />);
    await waitFor(() => assert.ok(screen.getAllByText("Học viên A").length > 0));
    assert.ok(screen.queryByText("Chọn lớp") === null);
    assert.ok(screen.getByText("K12 · Lớp 12"), "roster ghi tên lớp dưới tiêu đề");
    assert.equal(calls.filter((u) => u === "/v1/staff/cohorts").length, 1, "tên lớp lấy từ danh sách đã tải, không gọi lại");
  } finally {
    globalThis.fetch = original;
    cleanup();
  }
});

function stubDanhSachLop(cohorts: unknown[]) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
    if (url === "/v1/me") return json({ success: true, data: { id: 1, email: "gv@hnca.vn", ho_ten: "Cô A", avatar_url: null, sdt: null, roles: ["trainer"] } });
    if (url === "/v1/staff/cohorts") return json({ success: true, next_cursor: null, data: cohorts });
    if (url.startsWith("/v1/me/notifications")) return json({ success: true, next_cursor: null, unread_count: 0, data: [] });
    throw new Error(`unexpected request ${url}`);
  }) as typeof fetch;
  return () => { globalThis.fetch = original; };
}

const lop = (id: string) => ({ id, code: `K${id}`, title: `Lớp ${id}`, status: "in_progress", start_date: "2026-09-14", end_date: null, timezone: "Asia/Ho_Chi_Minh", capacity: 30, enrolled_count: 1, my_role: "trainer", delivery_mode: "live", self_paced_pace_days: null });

test("P1-D: nhiều lớp ⇒ Thẻ đầu trang 'Học viên' kèm câu hướng dẫn, danh sách lớp nằm trong một thẻ, mỗi dòng là link", async () => {
  const restore = stubDanhSachLop([lop("12"), lop("13")]);
  try {
    renderWithRouter(<HocVienPage />);
    const h1 = await waitFor(() => screen.getByRole("heading", { level: 1, name: "Học viên" }));
    assert.ok(h1.querySelector("svg") === null, "không icon cạnh tiêu đề");
    const the = h1.parentElement!;
    assert.equal(the.getAttribute("data-variant"), "thuong");
    assert.ok(within(the).getByText("Chọn lớp để xem học viên và bài chưa nộp."), "câu hướng dẫn nằm trong Thẻ đầu trang");
    const link = screen.getByRole("link", { name: /K13 · Lớp 13/ });
    assert.equal(link.getAttribute("href"), "/giang-vien/13/hoc-vien");
    assert.equal(link.closest("[data-variant]")?.getAttribute("data-variant"), "thuong");
    assert.ok(link.querySelector("svg.lucide-chevron-right"));
  } finally {
    restore();
    cleanup();
  }
});

test("P1-D: chưa có lớp nào ⇒ EmptyState trong một thẻ", async () => {
  const restore = stubDanhSachLop([]);
  try {
    renderWithRouter(<HocVienPage />);
    const tieuDe = await waitFor(() => screen.getByText("Anh/chị chưa được phân công lớp nào."));
    assert.ok(tieuDe.parentElement!.classList.contains("bg-background"), "EmptyState");
    assert.equal(tieuDe.parentElement!.parentElement?.getAttribute("data-variant"), "thuong");
  } finally {
    restore();
    cleanup();
  }
});
