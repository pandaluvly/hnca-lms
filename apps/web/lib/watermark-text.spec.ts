/**
 * `buildWatermarkText`: tên + ` · ` + 4 số cuối SĐT (QĐ8). Chỉ lấy CHỮ SỐ — chuỗi thô có dấu cách/`+` thì 4 ký tự cuối
 * không phải 4 số cuối.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { buildWatermarkText } from "./watermark-text.js";

const EMAIL = "hocvien@example.test";

test("tên + 4 số cuối SĐT", () => {
  assert.equal(buildWatermarkText({ email: EMAIL, ho_ten: "Nguyễn An", sdt: "0912345678" }), "Nguyễn An · 5678");
});

test("ho_ten null hoặc chỉ khoảng trắng ⇒ dùng email", () => {
  assert.equal(buildWatermarkText({ email: EMAIL, ho_ten: null, sdt: "0912345678" }), `${EMAIL} · 5678`);
  assert.equal(buildWatermarkText({ email: EMAIL, ho_ten: "   ", sdt: "0912345678" }), `${EMAIL} · 5678`);
});

test("sdt null hoặc rỗng ⇒ không có phần ' · '", () => {
  assert.equal(buildWatermarkText({ email: EMAIL, ho_ten: "Nguyễn An", sdt: null }), "Nguyễn An");
  assert.equal(buildWatermarkText({ email: EMAIL, ho_ten: "Nguyễn An", sdt: "" }), "Nguyễn An");
});

test("sdt có dấu cách và mã nước ⇒ vẫn là 4 chữ số cuối", () => {
  assert.equal(buildWatermarkText({ email: EMAIL, ho_ten: "Nguyễn An", sdt: "+84 912 345 678" }), "Nguyễn An · 5678");
  assert.equal(buildWatermarkText({ email: EMAIL, ho_ten: "Nguyễn An", sdt: "0912.345.678 " }), "Nguyễn An · 5678");
});

test("sdt không đủ 4 chữ số ⇒ bỏ phần SĐT, không in số thiếu", () => {
  assert.equal(buildWatermarkText({ email: EMAIL, ho_ten: "Nguyễn An", sdt: "12" }), "Nguyễn An");
  assert.equal(buildWatermarkText({ email: EMAIL, ho_ten: "Nguyễn An", sdt: "abc" }), "Nguyễn An");
});

test("tên có khoảng trắng đầu/cuối được cắt", () => {
  assert.equal(buildWatermarkText({ email: EMAIL, ho_ten: "  Nguyễn An ", sdt: "0912345678" }), "Nguyễn An · 5678");
});
