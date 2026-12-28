/**
 * Luật "vai nào vào màn staff nào" (`SPEC-web-ui-staff §4.1c`, S-17a…S-17d).
 *
 * BẤT BIẾN CHÍNH: quyết định theo TẬP HỢP, không theo phần tử đầu mảng. Thứ tự
 * phần tử trong `roles` do server quyết và KHÔNG phải hợp đồng — một cài đặt
 * `roles[0] === "..."` chạy đúng hôm nay và sai vào hôm ai đó thêm `ORDER BY`
 * vào câu SQL lấy vai.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { laGiangVien, laQuanTri, staffLanding } from "./roles.js";

test("S-17a: academic_admin (+ student) → 'Quản trị' → /quan-tri", () => {
  assert.deepEqual(staffLanding(["student", "academic_admin"]), {
    href: "/quan-tri",
    label: "Quản trị",
  });
});

test("S-17b: trainer / mentor (+ student) → 'Lớp tôi dạy' → /giang-vien", () => {
  assert.equal(staffLanding(["student", "trainer"])?.href, "/giang-vien");
  assert.equal(staffLanding(["student", "mentor"])?.href, "/giang-vien");
  assert.equal(staffLanding(["mentor"])?.label, "Lớp tôi dạy");
});

test("S-17c: trainer + academic_admin (+ student) → ĐÚNG MỘT liên kết, và là 'Quản trị'", () => {
  const r = staffLanding(["trainer", "academic_admin", "student"]);
  assert.equal(r?.href, "/quan-tri");
  // Admin là TẬP TRÊN: không hiện thêm liên kết giảng viên bên cạnh.
  assert.notEqual(r?.href, "/giang-vien");
});

test("S-17d: super_admin + trainer → KHÔNG phụ thuộc thứ tự phần tử trong mảng", () => {
  const xuoi = staffLanding(["super_admin", "trainer", "student"]);
  const nguoc = staffLanding(["trainer", "super_admin", "student"]);
  // Hai mảng CÙNG tập hợp, khác thứ tự ⇒ PHẢI cùng kết quả. Cài đặt đọc
  // `roles[0]` cho `xuoi` đúng và `nguoc` sai, nên dòng dưới là chỗ bắt.
  assert.deepEqual(xuoi, nguoc);
  assert.equal(nguoc?.href, "/quan-tri");
});

test("không vai staff nào → null (không hiện gì), kể cả mảng rỗng", () => {
  assert.equal(staffLanding(["student"]), null);
  assert.equal(staffLanding([]), null);
  // Vai lạ KHÔNG được đoán thành vai staff.
  assert.equal(staffLanding(["ke_toan", "admin"]), null);
});

test("laQuanTri: đúng hai vai, không nới ra trainer/mentor", () => {
  assert.equal(laQuanTri(["academic_admin"]), true);
  assert.equal(laQuanTri(["super_admin"]), true);
  // Cổng vai §5.2 mục 0 dựa vào đây — nới nhầm ở đây là hiện nút mở buổi cho
  // giảng viên, đúng ca S-29.
  assert.equal(laQuanTri(["trainer", "mentor", "student"]), false);
  assert.equal(laQuanTri([]), false);
});

test("laGiangVien: trainer hoặc mentor, không tự nới admin/student", () => {
  assert.equal(laGiangVien(["trainer"]), true);
  assert.equal(laGiangVien(["mentor", "student"]), true);
  assert.equal(laGiangVien(["academic_admin", "student"]), false);
});
