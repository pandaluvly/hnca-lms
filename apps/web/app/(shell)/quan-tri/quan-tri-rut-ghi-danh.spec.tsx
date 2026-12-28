/**
 * Thẻ "Rút học viên khỏi lớp" chỉ ở `/quan-tri/[cohortId]` (tab "Chứng nhận"); `/giang-vien/[cohortId]` không có.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { Suspense, type ReactElement } from "react";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { renderInShell } from "../../../test/kit.js";
import QuanTriCohortPage from "./[cohortId]/page.js";
import GiangVienCohortPage from "../giang-vien/[cohortId]/page.js";

const LOP = {
  id: "12", code: "K12", title: "Lớp 12", status: "in_progress", start_date: "2099-09-14", end_date: null, timezone: "Asia/Ho_Chi_Minh",
  capacity: 30, enrolled_count: 1, my_role: "admin", delivery_mode: "live", self_paced_pace_days: null,
};

function stub() {
  const original = globalThis.fetch;
  const gets: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    gets.push(url);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    if (url === "/v1/staff/cohorts/12/progress") {
      return json({
        success: true,
        data: {
          pending_review_count: 0, students_missing_count: 0, assignments: [],
          students: [{ user_id: "u9", enrollment_id: "9", ho_ten: "Lan", enrollment_status: "active", attended_count: 0, passed_count: 0, missing_overdue_count: 0, manual_lessons: [] }],
        },
      });
    }
    if (url === "/v1/cohorts/12/hoc-bu") return json({ success: true, data: { no_buoi: [] } });
    if (url.startsWith("/v1/staff/cohorts/") && !url.includes("/zalo-link-status")) return json({ success: true, next_cursor: null, data: [] });
    if (url.startsWith("/v1/staff/cohorts")) return json({ success: true, next_cursor: null, data: [LOP] });
    if (url.startsWith("/v1/me")) {
      return json({ success: true, data: { id: 1, email: "ad@hnca.vn", ho_ten: "Admin", avatar_url: null, sdt: null, roles: ["academic_admin"] } });
    }
    return json({ success: true, next_cursor: null, data: [] });
  }) as typeof fetch;
  return { gets, restore: () => { globalThis.fetch = original; } };
}

async function mount(ui: ReactElement, pathname: string, search: string) {
  await act(async () => { renderInShell(<Suspense fallback={null}>{ui}</Suspense>, pathname, search); });
}

test("trang quản trị lớp: tab Chứng nhận có thẻ 'Rút học viên khỏi lớp' với nút cho học viên đang học", async () => {
  const { gets, restore } = stub();
  try {
    await mount(<QuanTriCohortPage params={Promise.resolve({ cohortId: "12" })} />, "/quan-tri/12", "?the=chung-nhan");
    await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Rút học viên khỏi lớp" })));
    await waitFor(() => assert.ok(screen.getByRole("button", { name: "Rút khỏi lớp Lan" })));
    assert.ok(gets.includes("/v1/staff/cohorts/12/progress"));
  } finally {
    restore();
    cleanup();
  }
});

test("trang giảng viên của lớp: không có thẻ rút học viên", async () => {
  const { gets, restore } = stub();
  try {
    await mount(<GiangVienCohortPage params={Promise.resolve({ cohortId: "12" })} />, "/giang-vien/12", "?the=chung-nhan");
    await waitFor(() => assert.ok(screen.getByRole("heading", { level: 1 })));
    assert.ok(screen.queryByRole("heading", { name: "Rút học viên khỏi lớp" }) === null);
    assert.equal(screen.queryAllByRole("button", { name: /Rút khỏi lớp/ }).length, 0);
    assert.ok(!gets.some((u) => u.startsWith("/v1/enrollments/")));
  } finally {
    restore();
    cleanup();
  }
});
