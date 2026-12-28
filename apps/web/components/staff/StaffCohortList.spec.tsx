import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithRouter } from "../../test/kit.js";
import { sapLopStaff } from "../../lib/staff-cohort-order.js";
import type { StaffCohort } from "@/lib/schemas";
import { StaffCohortList } from "./StaffCohortList.js";

function lop(id: number, status: string): StaffCohort {
  return {
    id: String(id),
    code: `K${id}`,
    title: `Lớp ${id}`,
    status,
    start_date: "2026-09-14",
    end_date: null,
    timezone: "Asia/Ho_Chi_Minh",
    capacity: 30,
    enrolled_count: 1,
    my_role: "admin",
    delivery_mode: "live",
    self_paced_pace_days: null,
  };
}

// API trả theo id tăng dần: hai lớp lưu trữ id thấp đứng trên lớp đang chạy.
const TRON = [
  lop(1, "archived"),
  lop(2, "completed"),
  lop(3, "draft"),
  lop(4, "enrollment_open"),
  lop(5, "in_progress"),
  lop(6, "archived"),
  lop(7, "upcoming"),
  lop(8, "in_progress"),
  lop(9, "trang_thai_la"),
];

test.afterEach(cleanup);

test("sapLopStaff: nhóm trạng thái in_progress → upcoming → enrollment_open → draft → (lạ) → completed; giữ thứ tự id trong nhóm; archived tách riêng", () => {
  const { dangDung, luuTru } = sapLopStaff(TRON);
  assert.deepEqual(
    dangDung.map((c) => c.id),
    ["5", "8", "7", "4", "3", "9", "2"],
  );
  assert.deepEqual(
    luuTru.map((c) => c.id),
    ["1", "6"],
  );
});

const MA_LOP = /^K\d+$/;

test("danh sách lớp: lớp đang chạy đứng trên cùng; lớp lưu trữ gom sau dòng 'Đã lưu trữ (N lớp)' và chỉ hiện khi bấm 'Xem'", async () => {
  renderWithRouter(<StaffCohortList cohorts={TRON} basePath="/quan-tri" emptyTitle="Rỗng" emptyDescription="Không có lớp" />);
  const maLop = () => screen.getAllByText(MA_LOP).map((el) => el.textContent);
  assert.deepEqual(maLop(), ["K5", "K8", "K7", "K4", "K3", "K9", "K2"], "lớp lưu trữ (K1, K6) chưa hiện");

  assert.ok(screen.getByText("Đã lưu trữ (2 lớp)"));
  const xem = screen.getByRole("button", { name: "Xem" });
  assert.equal(xem.getAttribute("aria-expanded"), "false");
  await act(async () => { await userEvent.click(xem); });
  assert.equal(xem.getAttribute("aria-expanded"), "true");

  const nhom = screen.getByRole("region", { name: "Lớp đã lưu trữ" });
  assert.deepEqual(
    within(nhom).getAllByText(MA_LOP).map((el) => el.textContent),
    ["K1", "K6"],
  );
  assert.equal(within(nhom).queryAllByText("K5").length, 0);
  assert.deepEqual(maLop(), ["K5", "K8", "K7", "K4", "K3", "K9", "K2", "K1", "K6"]);
});

test("mỗi lớp là một link cả thẻ tới trang lớp theo basePath; eyebrow mã lớp, tên không cắt, chip trạng thái; không còn 'Vai của' và 'Xem lịch buổi'", () => {
  renderWithRouter(<StaffCohortList cohorts={[lop(5, "in_progress")]} basePath="/quan-tri" emptyTitle="Rỗng" emptyDescription="Không có lớp" />);
  const link = screen.getByRole("link", { name: /K5/ });
  assert.equal(link.getAttribute("href"), "/quan-tri/5");
  assert.equal(screen.getAllByRole("link").length, 1);
  assert.match(within(link).getByText("K5").className, /kieu-label-sm uppercase/);
  assert.equal(within(link).getByText("Lớp 5").classList.contains("truncate"), false);
  assert.ok(within(link).getByText("Đang học"));
  assert.ok(within(link).getByText("Bắt đầu T2, 14/09 · 1/30 học viên"));
  assert.equal(screen.queryAllByText(/Vai của/).length, 0);
  assert.equal(screen.queryAllByText(/Xem lịch buổi/).length, 0);
});

test("không có lớp lưu trữ ⇒ không có dòng 'Đã lưu trữ' và không có nút 'Xem'", () => {
  renderWithRouter(<StaffCohortList cohorts={[lop(1, "in_progress")]} basePath="/giang-vien" emptyTitle="Rỗng" emptyDescription="Không có lớp" />);
  assert.equal(screen.queryAllByText(/Đã lưu trữ/).length, 0);
  assert.equal(screen.queryAllByRole("button", { name: "Xem" }).length, 0);
});
