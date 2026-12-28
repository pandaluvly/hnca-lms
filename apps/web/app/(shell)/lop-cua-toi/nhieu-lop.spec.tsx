/**
 * QA C2 (04/10): học viên có từ 2 lớp đang ở trong một lớp phải có đường về `/lop-cua-toi` để đổi
 * lớp — mục "Lớp của tôi" ở menu ☰ và sidebar. Tab dưới giữ nguyên. Một lớp thì không có mục này.
 *
 * Đi qua shell thật (`renderInShell` dựng `ShellLayout`): số lớp do trang lớp báo lên qua
 * `useReportCohortDeliveryMode`, không qua prop dựng tay.
 *
 * Đặt ngoài `[cohortId]/`: `node:test` hiểu `[...]` trong đường dẫn spec là glob.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { Suspense, type ReactElement } from "react";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { renderInShell } from "../../../test/kit.js";
import CohortHomePage from "./[cohortId]/page.js";
import SchedulePage from "./[cohortId]/lich-hoc/page.js";
import AssignmentsPage from "./[cohortId]/bai-tap/page.js";
import AssignmentSubmitPage from "./[cohortId]/bai-tap/[assignmentId]/page.js";
import SessionDetailPage from "./[cohortId]/buoi/[sessionId]/page.js";

const ME = { id: 1, email: "hv@example.test", ho_ten: "Panda", avatar_url: null, sdt: null, roles: ["student"], co_quyen_thu_vien: true };

function enrollment(id: number) {
  return {
    id: 100 + id,
    status: "active",
    enrolled_at: "2026-09-01T00:00:00.000Z",
    activated_at: "2026-09-01T00:00:00.000Z",
    cohort: {
      id,
      code: `K${id}`,
      title: `Lớp ${id}`,
      status: "in_progress",
      delivery_mode: "live",
      start_date: "2026-09-01",
      timezone: "Asia/Ho_Chi_Minh",
      course: { id: 1, slug: "s", title: "t" },
    },
    progress: { lessons_total: 3, lessons_completed: 0, assignments_total: 0, assignments_passed: 0 },
  };
}

function stub(soLop: number) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
    if (url.startsWith("/v1/me/assistant/sessions")) return json({ success: true, data: { sessions: [] } });
    if (url.startsWith("/v1/me/enrollments")) {
      return json({ success: true, next_cursor: null, data: Array.from({ length: soLop }, (_, i) => enrollment(12 + i)) });
    }
    if (url === "/v1/me") return json({ success: true, data: ME });
    if (url.startsWith("/v1/me/cohort-sessions/")) {
      return new Response(JSON.stringify({ success: false, error: { code: "NOT_FOUND", message: "…", details: null, correlation_id: "c" } }), { status: 404, headers: { "Content-Type": "application/json" } });
    }
    return json({ success: true, next_cursor: null, unread_count: 0, data: [] });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

async function moTrang(ui: ReactElement, pathname: string) {
  await act(async () => {
    renderInShell(<Suspense fallback={null}>{ui}</Suspense>, pathname);
  });
}

async function moMenu() {
  const nut = await waitFor(() => screen.getByRole("button", { name: /^Tài khoản/ }));
  fireEvent.click(nut);
  return within(await waitFor(() => screen.getByRole("navigation", { name: "Điều hướng thêm" })));
}

for (const [ten, ui, pathname] of [
  ["Home lớp", <CohortHomePage key="h" params={Promise.resolve({ cohortId: "12" })} />, "/lop-cua-toi/12"],
  ["Lịch học", <SchedulePage key="l" params={Promise.resolve({ cohortId: "12" })} />, "/lop-cua-toi/12/lich-hoc"],
  ["Bài tập", <AssignmentsPage key="b" params={Promise.resolve({ cohortId: "12" })} />, "/lop-cua-toi/12/bai-tap"],
  ["Trang nộp bài", <AssignmentSubmitPage key="n" params={Promise.resolve({ cohortId: "12", assignmentId: "5" })} />, "/lop-cua-toi/12/bai-tap/5"],
  ["Chi tiết buổi", <SessionDetailPage key="s" params={Promise.resolve({ cohortId: "12", sessionId: "9" })} />, "/lop-cua-toi/12/buoi/9"],
] as const) {
  test(`C2 (${ten}): học viên 2 lớp → 'Lớp của tôi' ở ☰ và sidebar trỏ /lop-cua-toi; tab dưới không thêm mục`, async () => {
    const restore = stub(2);
    try {
      await moTrang(ui, pathname);
      const sidebar = screen.getByRole("navigation", { name: "Điều hướng chính trên desktop" });
      const lienKet = await waitFor(() => within(sidebar).getByRole("link", { name: "Lớp của tôi" }));
      assert.equal(lienKet.getAttribute("href"), "/lop-cua-toi");
      const menu = await moMenu();
      assert.equal(menu.getByRole("link", { name: "Lớp của tôi" }).getAttribute("href"), "/lop-cua-toi");
      const tabDuoi = screen.getByRole("navigation", { name: "Điều hướng chính" });
      const tab390 = within(tabDuoi).getAllByRole("link").filter((l) => !l.hasAttribute("data-chi-tu-md"));
      assert.equal(tab390.filter((l) => l.textContent === "Lớp của tôi").length, 0, "ở 390 'Lớp của tôi' không có trên tab dưới");
      assert.equal(tab390.length, 3);
      const tab768 = within(tabDuoi).getAllByRole("link").map((l) => l.textContent);
      assert.deepEqual(tab768, ["Tổng quan", "Lịch học", "Bài tập", "Khoá học", "Tài liệu", "Hồ sơ"], "ở 768 thanh dưới đúng sáu mục theo khung 531:8056");
      assert.equal(tab768.includes("Lớp của tôi"), false, "ở 768 'Lớp của tôi' không có trên thanh dưới (chỉ sidebar và ☰)");
    } finally {
      restore();
      cleanup();
    }
  });
}

test("C2: học viên chỉ 1 lớp → không có 'Lớp của tôi' ở sidebar", async () => {
  const restore = stub(1);
  try {
    await moTrang(<CohortHomePage params={Promise.resolve({ cohortId: "12" })} />, "/lop-cua-toi/12");
    await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Lớp 12" })));
    const sidebar = screen.getByRole("navigation", { name: "Điều hướng chính trên desktop" });
    assert.equal(within(sidebar).queryAllByRole("link", { name: "Lớp của tôi" }).length, 0);
  } finally {
    restore();
    cleanup();
  }
});
