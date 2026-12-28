/**
 * `/giang-vien/hoc-vien` nhiều lớp: mỗi dòng lớp hiện số học viên chưa nộp lấy từ tiến độ R-22 của CHÍNH lớp đó
 * (gọi song song). Lớp nào lỗi thì dòng đó không có số; các lớp khác và danh sách vẫn đúng.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { screen, waitFor, within } from "@testing-library/react";
import { renderWithRouter } from "../../../../test/kit.js";
import HocVienPage from "./page.js";

const lop = (id: string) => ({ id, code: `K${id}`, title: `Lớp ${id}`, status: "in_progress", start_date: "2026-09-14", end_date: null, timezone: "Asia/Ho_Chi_Minh", capacity: 30, enrolled_count: 1, my_role: "trainer", delivery_mode: "live", self_paced_pace_days: null });

function tienDo(missing: number) {
  return { success: true, data: { pending_review_count: 4, students_missing_count: missing, assignments: [], students: [] } };
}

function stub(tienDoTheoLop: Readonly<Record<string, number | "loi">>): string[] {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (url === "/v1/me") return json({ success: true, data: { id: 1, email: "gv@hnca.vn", ho_ten: "Cô A", avatar_url: null, sdt: null, roles: ["trainer"] } });
    if (url === "/v1/staff/cohorts") return json({ success: true, next_cursor: null, data: Object.keys(tienDoTheoLop).map(lop) });
    const progress = /^\/v1\/staff\/cohorts\/(\d+)\/progress$/.exec(url);
    if (progress !== null) {
      const ket = tienDoTheoLop[progress[1]!];
      return ket === "loi" || ket === undefined
        ? json({ success: false, error: { code: "INTERNAL", message: "…", details: null, correlation_id: "c" } }, 500)
        : json(tienDo(ket));
    }
    return json({ success: true, next_cursor: null, unread_count: 0, data: [] });
  }) as typeof fetch;
  return calls;
}

const dongLop = (ten: RegExp) => screen.getByRole("link", { name: ten });

test("CLN-1: mỗi lớp hiện số học viên chưa nộp của đúng lớp đó, mỗi lớp được gọi tiến độ một lần", async () => {
  const calls = stub({ "12": 3, "13": 0, "14": 7 });
  renderWithRouter(<HocVienPage />);
  await waitFor(() => assert.ok(within(dongLop(/K12 · Lớp 12/)).getByText("3 học viên chưa nộp")));
  assert.ok(within(dongLop(/K13 · Lớp 13/)).getByText("0 học viên chưa nộp"));
  assert.ok(within(dongLop(/K14 · Lớp 14/)).getByText("7 học viên chưa nộp"));
  for (const id of ["12", "13", "14"]) {
    assert.equal(calls.filter((u) => u === `/v1/staff/cohorts/${id}/progress`).length, 1, `lớp ${id}`);
  }
});

test("CLN-2: tiến độ MỘT lớp lỗi ⇒ dòng lớp đó không có số, vẫn là link; lớp khác có số; không màn lỗi", async () => {
  stub({ "12": "loi", "13": 5 });
  renderWithRouter(<HocVienPage />);
  await waitFor(() => assert.ok(within(dongLop(/K13 · Lớp 13/)).getByText("5 học viên chưa nộp")));
  const loi = dongLop(/K12 · Lớp 12/);
  assert.equal(loi.getAttribute("href"), "/giang-vien/12/hoc-vien");
  assert.ok(within(loi).queryAllByText(/học viên chưa nộp/).length === 0);
  assert.ok(screen.queryAllByRole("alert").length === 0);
  assert.ok(screen.getByRole("heading", { level: 1, name: "Học viên" }));
});
