import assert from "node:assert/strict";
import { test } from "node:test";
import type { StaffCohort } from "./schemas";
import { demLopTheoTrangThai } from "./staff-cohort-order.js";

function lop(id: number, status: string): StaffCohort {
  return { id: String(id), code: `K${id}`, title: `Lớp ${id}`, status } as unknown as StaffCohort;
}

test("demLopTheoTrangThai: đếm theo trạng thái, nhóm đang chạy đứng trước; lớp lưu trữ không tính", () => {
  const ds = [lop(1, "enrollment_open"), lop(2, "enrollment_open"), lop(3, "in_progress"), lop(4, "archived")];
  assert.equal(demLopTheoTrangThai(ds), "1 lớp đang học · 2 lớp đang mở đăng ký");
  assert.equal(demLopTheoTrangThai([lop(1, "enrollment_open"), lop(2, "enrollment_open")]), "2 lớp đang mở đăng ký");
});

test("demLopTheoTrangThai: không có lớp đang dùng ⇒ undefined; trạng thái lạ hiện nguyên văn", () => {
  assert.equal(demLopTheoTrangThai([]), undefined);
  assert.equal(demLopTheoTrangThai([lop(1, "archived")]), undefined);
  assert.equal(demLopTheoTrangThai([lop(1, "trang_thai_la")]), "1 lớp trang_thai_la");
});
