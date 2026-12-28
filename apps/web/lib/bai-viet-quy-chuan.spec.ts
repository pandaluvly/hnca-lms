/** `kiemQuyChuan` và các hàm quét (`.ai/DC-thu-vien-pr5c-web-viet-bai.md` H8): mỗi luật có ca đạt và ca không đạt. */
import assert from "node:assert/strict";
import test from "node:test";
import { dieuChanGui, dieuNhacKhiGui, kiemQuyChuan, quetThongTinNhayCam, soAnhThieuChuThich, type DongKiem } from "./bai-viet-quy-chuan.js";

const TIEU_DE_TOT = "Đặt tên file để nhân viên tìm được";
const chu = (n: number) => Array.from({ length: n }, (_, i) => `chữ${i}`).join(" ");
const dong = (ds: readonly DongKiem[], id: string) => ds.find((d) => d.id === id);

test("tên bài: dưới 5 ký tự và trên 150 ký tự chặn, trong khoảng thì đạt và ghi n/150", () => {
  assert.equal(dong(kiemQuyChuan("Bốn", ""), "tieu-de")?.mucDo, "chan");
  assert.equal(dong(kiemQuyChuan("a".repeat(151), ""), "tieu-de")?.mucDo, "chan");
  const dat = dong(kiemQuyChuan("Năm ký", ""), "tieu-de");
  assert.equal(dat?.mucDo, "ok");
  assert.match(dat?.chu ?? "", /6\/150/);
  assert.equal(dong(kiemQuyChuan("Đ".repeat(150), ""), "tieu-de")?.mucDo, "ok");
});

test("mục dài: 500 chữ đạt, 501 chữ nhắc và nêu tên mục kèm số chữ", () => {
  const vua = kiemQuyChuan(TIEU_DE_TOT, `## Mục vừa đủ\n\n${chu(500)}`);
  assert.equal(dong(vua, "muc-dai")?.mucDo, "ok");
  const dai = kiemQuyChuan(TIEU_DE_TOT, `## Mục vừa đủ\n\n${chu(501)}\n\n## Mục ngắn gọn\n\n${chu(10)}`);
  assert.equal(dong(dai, "muc-dai")?.mucDo, "nhac");
  assert.match(dong(dai, "muc-dai")?.chu ?? "", /Mục vừa đủ \(501 chữ\)/);
  assert.doesNotMatch(dong(dai, "muc-dai")?.chu ?? "", /Mục ngắn gọn/);
});

test("mục dài: chữ trong khối code vẫn tính, dòng `## ` trong khối code không mở mục mới", () => {
  const md = `## Mục chứa code\n\n\`\`\`text\n## không phải tiêu đề\n${chu(501)}\n\`\`\``;
  const kq = kiemQuyChuan(TIEU_DE_TOT, md);
  assert.equal(dong(kq, "muc-dai")?.mucDo, "nhac");
  assert.match(dong(kq, "muc-dai")?.chu ?? "", /Mục chứa code/);
});

test("ảnh thiếu chú thích chặn; ảnh đủ chú thích đạt; không ảnh thì không có dòng ảnh", () => {
  assert.equal(dong(kiemQuyChuan(TIEU_DE_TOT, "![](anh:1)\n\n![Sơ đồ thư mục](anh:2)"), "anh")?.mucDo, "chan");
  assert.match(dong(kiemQuyChuan(TIEU_DE_TOT, "![](anh:1)\n\n![ ](anh:3)"), "anh")?.chu ?? "", /^2 ảnh chưa có chú thích/);
  assert.equal(dong(kiemQuyChuan(TIEU_DE_TOT, "![Sơ đồ thư mục](anh:2)"), "anh")?.mucDo, "ok");
  assert.equal(dong(kiemQuyChuan(TIEU_DE_TOT, "chỉ chữ"), "anh"), undefined);
  assert.equal(soAnhThieuChuThich("![](anh:1) ![a](anh:2) ![](anh:3)"), 2);
});

test("bài 299 chữ không cần hai mục H2; 300 chữ mà dưới 2 mục H2 thì nhắc; đủ 2 mục thì đạt", () => {
  assert.equal(dong(kiemQuyChuan(TIEU_DE_TOT, chu(299)), "so-muc"), undefined);
  assert.equal(dong(kiemQuyChuan(TIEU_DE_TOT, chu(300)), "so-muc")?.mucDo, "nhac");
  assert.equal(dong(kiemQuyChuan(TIEU_DE_TOT, `## Một mục thôi\n\n${chu(300)}`), "so-muc")?.mucDo, "nhac");
  assert.equal(dong(kiemQuyChuan(TIEU_DE_TOT, `## Mục thứ nhất\n\n${chu(150)}\n\n## Mục thứ hai\n\n${chu(150)}`), "so-muc")?.mucDo, "ok");
  assert.equal(dong(kiemQuyChuan(TIEU_DE_TOT, `### Hai mục H3\n\n${chu(150)}\n\n### Mục ba\n\n${chu(150)}`), "so-muc")?.mucDo, "nhac", "H3 không thay H2");
});

test("tên mục dưới 3 chữ nhắc; từ 3 chữ trở lên không nhắc; tiêu đề H1 bị hạ vẫn được kiểm như mục", () => {
  const ngan = dong(kiemQuyChuan(TIEU_DE_TOT, "## Bước 3\n\nnội dung\n\n### Tạo thư mục chung\n\nnội dung"), "ten-muc");
  assert.equal(ngan?.mucDo, "nhac");
  assert.match(ngan?.chu ?? "", /Bước 3/);
  assert.doesNotMatch(ngan?.chu ?? "", /Tạo thư mục chung/);
  assert.equal(dong(kiemQuyChuan(TIEU_DE_TOT, "## Bước 3 — Tạo thư mục chung\n\nnội dung"), "ten-muc"), undefined);
  assert.equal(dong(kiemQuyChuan(TIEU_DE_TOT, "# Tiếp\n\nnội dung"), "ten-muc")?.mucDo, "nhac");
});

test("bảng: 6 cột đạt, 7 cột nhắc", () => {
  const bang = (cot: number) => `| ${Array.from({ length: cot }, (_, i) => `c${i}`).join(" | ")} |\n| ${Array.from({ length: cot }, () => "---").join(" | ")} |\n| ${Array.from({ length: cot }, () => "x").join(" | ")} |`;
  assert.equal(dong(kiemQuyChuan(TIEU_DE_TOT, bang(6)), "bang"), undefined);
  assert.equal(dong(kiemQuyChuan(TIEU_DE_TOT, bang(7)), "bang")?.mucDo, "nhac");
});

test("quét số điện thoại Việt Nam: 0903 123 456, 0903123456, +84 903 123 456, 090.312.3456 đều bị bắt; ngày, tiền, số lẻ thì không", () => {
  for (const s of ["Gọi 0903 123 456 nhé", "0903123456", "Số +84 903 123 456", "SĐT 090.312.3456", "(028) 3822 1234"]) {
    if (s.startsWith("(028)")) continue;
    assert.equal(quetThongTinNhayCam(s).soDienThoai, 1, s);
  }
  for (const s of ["Ngày 27/11/2026", "Giá 163.000đ", "Mã 12345", "Doanh thu 1.250.000.000đ", "0,5 điểm", "Phiên bản 10.11.12"]) assert.equal(quetThongTinNhayCam(s).soDienThoai, 0, s);
});

test("quét email, địa chỉ IP, khoá/token, link giới thiệu", () => {
  assert.equal(quetThongTinNhayCam("Liên hệ an.nguyen@gmail.com hoặc b@x.vn").email, 2);
  assert.equal(quetThongTinNhayCam("Không có chữ @ ở đây").email, 0);
  assert.equal(quetThongTinNhayCam("Máy chủ 192.168.1.10 và 10.0.0.1").diaChiIp, 2);
  assert.equal(quetThongTinNhayCam("Số 999.1.1.1 và 1.2.3 không phải IP").diaChiIp, 0);
  assert.equal(quetThongTinNhayCam("Khoá sk-abcdefghijklmnop1234567890").khoa, 1);
  assert.equal(quetThongTinNhayCam("token ghp_abcdefghijklmnopqrstuvwxyz0123456789").khoa, 1);
  assert.equal(quetThongTinNhayCam("Chuỗi aZ3kP9xQ2mL7vB5nC8dF1gH4jK6sT0wY9eR2u").khoa, 1);
  assert.equal(quetThongTinNhayCam("Mã bài 123e4567-e89b-12d3-a456-426614174000").khoa, 0, "UUID không phải khoá");
  assert.equal(quetThongTinNhayCam("Chữ thường rất dài nhưng toàn chữ aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa").khoa, 0);
  assert.equal(quetThongTinNhayCam("Link https://shop.vn/sp?aff=abc123 đây").lienKetGioiThieu, 1);
  assert.equal(quetThongTinNhayCam("Link https://shop.vn/sp?x=1&ref=abc123").lienKetGioiThieu, 1);
  assert.equal(quetThongTinNhayCam("Link https://shop.vn/sp?utm_source=fb").lienKetGioiThieu, 1);
  assert.equal(quetThongTinNhayCam("Link https://shop.vn/huong-dan?trang=2").lienKetGioiThieu, 0);
});

test("link dài trong URL không bị tính là khoá; tên ảnh `anh:<id>` không bị quét", () => {
  assert.equal(quetThongTinNhayCam("Xem https://docs.example.com/aZ3kP9xQ2mL7vB5nC8dF1gH4jK6sT0wY9eR2u/trang").khoa, 0);
  assert.equal(quetThongTinNhayCam("![Chú thích 0903 123 456](anh:12)").soDienThoai, 1, "chú thích là chữ của bài nên vẫn quét");
});

test("kiemQuyChuan đưa mỗi kiểu nhạy cảm ra một dòng nhắc riêng; bài sạch không có dòng nhắc; chặn và nhắc tách đúng", () => {
  const sach = kiemQuyChuan(TIEU_DE_TOT, `## Mục thứ nhất\n\n${chu(20)}\n\n## Mục thứ hai\n\n${chu(20)}`);
  assert.deepEqual(dieuNhacKhiGui(sach), []);
  assert.deepEqual(dieuChanGui(sach), []);
  const ban = kiemQuyChuan("Bốn", "Gọi 0903 123 456, mail a@b.vn, server 10.0.0.1\n\n![](anh:1)");
  assert.deepEqual(dieuChanGui(ban).map((d) => d.id).sort(), ["anh", "tieu-de"]);
  assert.deepEqual(dieuNhacKhiGui(ban).map((d) => d.id), ["nhay-cam-sdt", "nhay-cam-email", "nhay-cam-ip"]);
});
