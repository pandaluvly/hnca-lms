import assert from "node:assert/strict";
import { test } from "node:test";
import type { StaffCohortSession } from "./schemas";
import { buoiChuaHuy, cauThieuNhanSu, tieuDeBuoi } from "./staff-session.js";

test("tieuDeBuoi: title đã mở đầu bằng 'Buổi N'/'Bài N' (không phân biệt hoa thường, bỏ khoảng trắng đầu) ⇒ giữ nguyên", () => {
  assert.equal(tieuDeBuoi("Buổi", 1, "Buổi 1: Làm quen"), "Buổi 1: Làm quen");
  assert.equal(tieuDeBuoi("Buổi", 1, "  buổi 1 - Làm quen"), "  buổi 1 - Làm quen");
  assert.equal(tieuDeBuoi("Bài", 2, "BÀI 2"), "BÀI 2");
  assert.equal(tieuDeBuoi("Buổi", 1, "Buổi 1"), "Buổi 1", "dạng Unicode tách dấu vẫn nhận ra");
});

test("tieuDeBuoi: title không có số buổi ⇒ thêm tiền tố theo order_index", () => {
  assert.equal(tieuDeBuoi("Buổi", 1, "Làm quen với AI"), "Buổi 1 · Làm quen với AI");
  assert.equal(tieuDeBuoi("Bài", 3, "Bài tập về nhà"), "Bài 3 · Bài tập về nhà");
  assert.equal(tieuDeBuoi("Bài", 1, "Bài một"), "Bài 1 · Bài một");
});

function buoiThieu(missingLead: boolean, missingAssistant: boolean, status = "scheduled"): StaffCohortSession {
  return { status, staffing: { lead: null, assistant: null, technician: null, missingLead, missingAssistant } } as unknown as StaffCohortSession;
}

test("cauThieuNhanSu: không buổi nào thiếu (hoặc không có buổi) ⇒ null, không có khối", () => {
  assert.equal(cauThieuNhanSu([]), null);
  assert.equal(cauThieuNhanSu([buoiThieu(false, false), buoiThieu(false, false)]), null);
});

test("cauThieuNhanSu: mọi buổi thiếu cùng một thứ ⇒ 'Cả N buổi chưa có …'", () => {
  const chin = Array.from({ length: 9 }, () => buoiThieu(true, true));
  assert.equal(cauThieuNhanSu(chin), "Cả 9 buổi chưa có Giảng viên chính và Trợ giảng.");
  assert.equal(cauThieuNhanSu([buoiThieu(true, false), buoiThieu(true, false)]), "Cả 2 buổi chưa có Giảng viên chính.");
  assert.equal(cauThieuNhanSu([buoiThieu(false, true), buoiThieu(false, true)]), "Cả 2 buổi chưa có Trợ giảng.");
  assert.equal(cauThieuNhanSu([buoiThieu(true, true)]), "Buổi học này chưa có Giảng viên chính và Trợ giảng.");
});

test("cauThieuNhanSu: chỉ một số buổi thiếu ⇒ 'K trong N buổi …', đếm theo dữ liệu thật", () => {
  const ds = [buoiThieu(true, true), buoiThieu(true, true), buoiThieu(false, false)];
  assert.equal(cauThieuNhanSu(ds), "2 trong 3 buổi chưa có Giảng viên chính và Trợ giảng.");
  assert.equal(cauThieuNhanSu([buoiThieu(false, true), buoiThieu(false, false), buoiThieu(false, false), buoiThieu(false, true)]), "2 trong 4 buổi chưa có Trợ giảng.");
});

test("cauThieuNhanSu: hai vai thiếu ở hai tập buổi khác nhau ⇒ đếm riêng từng vai", () => {
  assert.equal(
    cauThieuNhanSu([buoiThieu(true, false), buoiThieu(false, true), buoiThieu(false, false)]),
    "1 buổi chưa có Giảng viên chính, 1 buổi chưa có Trợ giảng.",
  );
});

test("cauThieuNhanSu: buổi đã huỷ không vào tử số lẫn tổng — 1 huỷ (thiếu cả hai) + 3 chưa huỷ (2 thiếu Trợ giảng) ⇒ '2 trong 3 buổi chưa có Trợ giảng.'", () => {
  const ds = [
    buoiThieu(true, true, "cancelled"),
    buoiThieu(false, true), buoiThieu(false, true), buoiThieu(false, false),
  ];
  assert.equal(cauThieuNhanSu(ds), "2 trong 3 buổi chưa có Trợ giảng.");
  assert.equal(buoiChuaHuy(ds).length, 3);
});

test("cauThieuNhanSu: buổi huỷ không làm 'Cả N buổi' đổi thành 'K trong N buổi'", () => {
  const ds = [buoiThieu(false, true), buoiThieu(false, true), buoiThieu(true, true, "cancelled")];
  assert.equal(cauThieuNhanSu(ds), "Cả 2 buổi chưa có Trợ giảng.");
});

test("cauThieuNhanSu: mọi buổi đều huỷ ⇒ null, không có khối", () => {
  assert.equal(cauThieuNhanSu([buoiThieu(true, true, "cancelled"), buoiThieu(true, true, "cancelled")]), null);
});
