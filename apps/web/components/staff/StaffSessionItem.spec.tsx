import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, screen } from "@testing-library/react";
import { renderWithRouter } from "../../test/kit.js";
import { StaffSessionItem } from "./StaffSessionItem.js";
import type { StaffCohortSession } from "@/lib/schemas";

const session: StaffCohortSession = {
  id: 501,
  session_date: "2026-10-12T13:00:00.000Z",
  duration_minutes: 120,
  end_time: "2026-10-12T15:00:00.000Z",
  status: "scheduled",
  is_released: false,
  lesson: { id: 1, order_index: 1, title: "Bài 1" },
  assignment_deadline: null,
  meeting_provider: "zoom",
  meeting_url: null,
  meeting_passcode: null,
  meeting_recording_id: null,
  bai_tap_bat_buoc: true,
  co_bai_tap: false,
  location: null,
  staffing: { lead: null, assistant: null, technician: null, missingLead: true, missingAssistant: true },
};

const HREF = "/giang-vien/12/buoi/501";

test.afterEach(cleanup);

test("buổi đã mở, status còn 'scheduled' nhưng đã qua giờ kết thúc -> 'Đã học xong', không 'Sắp diễn ra'", () => {
  renderWithRouter(
    <StaffSessionItem
      session={{ ...session, is_released: true }}
      timeZone="Asia/Ho_Chi_Minh"
      href={HREF}
      now={new Date("2026-10-13T00:00:00.000Z")}
    />,
  );
  assert.ok(screen.getByText("Đã học xong"));
  assert.ok(screen.queryByText("Sắp diễn ra") === null, "buổi đã qua giờ không còn nhãn sắp diễn ra");
});

test("chưa có đồng hồ (now = null) -> nhãn theo status", () => {
  renderWithRouter(<StaffSessionItem session={{ ...session, is_released: true }} timeZone="Asia/Ho_Chi_Minh" href={HREF} />);
  assert.ok(screen.getByText("Sắp diễn ra"));
});

test("tiêu đề buổi: title đã có 'Buổi N' ⇒ không lặp; title không có tiền tố ⇒ vẫn ghép 'Buổi N · '", () => {
  renderWithRouter(
    <StaffSessionItem session={{ ...session, lesson: { id: 1, order_index: 1, title: "Buổi 1: Làm quen" } }} timeZone="Asia/Ho_Chi_Minh" href={HREF} />,
  );
  assert.ok(screen.getByText("Buổi 1: Làm quen"));
  assert.equal(screen.queryAllByText(/Buổi 1 · /).length, 0);
  cleanup();
  renderWithRouter(
    <StaffSessionItem session={{ ...session, lesson: { id: 1, order_index: 1, title: "Làm quen với AI" } }} timeZone="Asia/Ho_Chi_Minh" href={HREF} />,
  );
  assert.ok(screen.getByText("Buổi 1 · Làm quen với AI"));
});

test("ngày giờ buổi theo mẫu §2.2; khác năm của now thì thêm năm; chưa có đồng hồ vẫn đúng mẫu", () => {
  renderWithRouter(<StaffSessionItem session={session} timeZone="Asia/Ho_Chi_Minh" href={HREF} now={new Date("2026-10-01T00:00:00.000Z")} />);
  assert.ok(screen.getByText("T2, 12/10 · 20:00 – 22:00"));
  cleanup();
  renderWithRouter(<StaffSessionItem session={session} timeZone="Asia/Ho_Chi_Minh" href={HREF} now={new Date("2027-02-01T00:00:00.000Z")} />);
  assert.ok(screen.getByText("T2, 12/10/2026 · 20:00 – 22:00"));
});

test("Dòng buổi: cả hàng là MỘT link tới trang buổi, chứa tên, ngày giờ, chip và chevron; vùng chạm >= 44", () => {
  renderWithRouter(
    <StaffSessionItem session={session} timeZone="Asia/Ho_Chi_Minh" href="/quan-tri/12/buoi/501" now={new Date("2026-10-01T00:00:00.000Z")} />,
  );
  const links = screen.getAllByRole("link");
  assert.equal(links.length, 1);
  const link = links[0]!;
  assert.equal(link.getAttribute("href"), "/quan-tri/12/buoi/501");
  assert.ok(link.textContent?.includes("Bài 1"));
  assert.ok(link.textContent?.includes("T2, 12/10 · 20:00 – 22:00"));
  assert.ok(link.textContent?.includes("Chưa mở"));
  assert.ok(link.querySelector("svg") !== null, "có chevron");
  assert.ok(link.className.includes("min-h-11"));
});

test("Dòng buổi không còn công cụ nào của buổi: không form, không nút, không tóm tắt nhân sự, không <details>", () => {
  renderWithRouter(
    <StaffSessionItem
      session={{ ...session, meeting_url: "https://example.test/phong", location: { name: "P1", address: "A", map_url: null } }}
      timeZone="Asia/Ho_Chi_Minh"
      href={HREF}
    />,
  );
  assert.equal(screen.queryAllByRole("button").length, 0);
  assert.equal(screen.queryAllByRole("textbox").length, 0);
  assert.ok(document.querySelector("details") === null);
  assert.ok(screen.queryByText(/Nhân sự/) === null);
  assert.ok(screen.queryByText(/Tự mở lúc/) === null);
  assert.ok(screen.queryByText(/phòng học/i) === null);
  assert.equal(screen.getAllByRole("link").length, 1);
});

test("bài của lớp tự học: chỉ tên bài, không link", () => {
  renderWithRouter(<StaffSessionItem session={session} timeZone="Asia/Ho_Chi_Minh" href={HREF} selfPaced />);
  assert.equal(screen.queryAllByRole("link").length, 0);
  assert.ok(screen.getByText("Bài 1"));
});
