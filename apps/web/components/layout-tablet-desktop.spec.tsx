/**
 * Bố cục ở 390 / 768 / 1440: khoá bằng class thật của phần tử vì jsdom không dựng layout
 * (cùng cách `app/(shell)/lop-cua-toi/touch-targets.spec.tsx`).
 *
 *  - Tên buổi / tên học liệu dài xuống tối đa hai dòng thay vì bị cắt một dòng còn ~20 ký tự ở 390px.
 *  - Ô tick "bắt buộc để cấp chứng nhận": vùng bấm của nhãn cao ≥44px (input chỉ 20px).
 */

import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, render, screen } from "@testing-library/react";
import { renderWithRouter } from "../test/kit.js";
import { SessionResourceList } from "./course/SessionResourceList.js";
import { TodoList } from "./course/TodoList.js";
import { SessionBaiTapBatBuoc } from "./staff/SessionBaiTapBatBuoc.js";
import { StaffSessionItem } from "./staff/StaffSessionItem.js";
import type { StaffCohortSession } from "@/lib/schemas";

const DAI = "Buổi 2 — Viết yêu cầu (prompt) hiệu quả cho công việc văn phòng hằng ngày";

function assertXuongHaiDong(el: Element | null, nhan: string) {
  assert.ok(el, `${nhan}: không tìm thấy phần tử`);
  assert.doesNotMatch(el.className, /\btruncate\b/, `${nhan}: còn truncate trong "${el.className}"`);
  assert.match(el.className, /\bline-clamp-2\b/, `${nhan}: thiếu line-clamp-2 trong "${el.className}"`);
  assert.match(el.className, /\bbreak-words\b/, `${nhan}: thiếu break-words trong "${el.className}"`);
}

const session: StaffCohortSession = {
  id: 501,
  session_date: "2026-10-12T13:00:00.000Z",
  duration_minutes: 120,
  end_time: "2026-10-12T15:00:00.000Z",
  status: "scheduled",
  is_released: false,
  lesson: { id: 1, order_index: 2, title: DAI },
  assignment_deadline: null,
  meeting_provider: null,
  meeting_url: null,
  meeting_passcode: null,
  meeting_recording_id: null,
  bai_tap_bat_buoc: true,
  co_bai_tap: true,
  location: null,
  staffing: { lead: null, assistant: null, technician: null, missingLead: true, missingAssistant: true },
};

test.afterEach(cleanup);

test("TodoList: tên buổi dài xuống tối đa hai dòng", () => {
  render(
    <TodoList
      items={[{ kind: "overdue", key: "overdue:1", sessionId: 9, title: DAI, deadline: "2026-09-08T16:59:59.000Z", sessionDate: null }]}
      timeZone="Asia/Ho_Chi_Minh"
      cohortId={12}
    />,
  );
  assertXuongHaiDong(screen.getByText(DAI), "TodoList");
});

test("StaffSessionItem: tên buổi dài xuống tối đa hai dòng (cả hàng lớp tự học)", () => {
  renderWithRouter(<StaffSessionItem session={session} timeZone="Asia/Ho_Chi_Minh" href="/giang-vien/12/buoi/501" />);
  assertXuongHaiDong(screen.getByText(/Viết yêu cầu \(prompt\)/), "StaffSessionItem");
  cleanup();
  renderWithRouter(<StaffSessionItem session={session} timeZone="Asia/Ho_Chi_Minh" href="/giang-vien/12/buoi/501" selfPaced />);
  assertXuongHaiDong(screen.getByText(/Viết yêu cầu \(prompt\)/), "StaffSessionItem tự học");
});

test("SessionResourceList: tên học liệu dài xuống tối đa hai dòng", () => {
  render(
    <SessionResourceList
      resources={[{ id: 1, title: DAI, resource_type: "external_link", file_size_bytes: null, external_url: "https://example.com/doc" }]}
    />,
  );
  assertXuongHaiDong(screen.getByText(DAI), "SessionResourceList");
});

test("SessionBaiTapBatBuoc: nhãn là vùng bấm cao ≥44px", () => {
  renderWithRouter(<SessionBaiTapBatBuoc session={session} reload={() => {}} />);
  const nhan = screen.getByText("Bài tập buổi này bắt buộc để cấp chứng nhận").closest("label");
  assert.ok(nhan, "chữ nhãn phải nằm trong <label>");
  assert.match(nhan.className, /\bmin-h-11\b/, `nhãn thiếu min-h-11 trong "${nhan.className}"`);
  assert.ok(nhan.contains(screen.getByRole("checkbox")), "ô tick phải nằm trong vùng bấm của nhãn");
});
