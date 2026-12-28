import assert from "node:assert/strict";
import { test } from "node:test";
import { apDungXungHo, xungHo } from "./xung-ho.js";

test("xungHo: anh ⇒ anh, chi ⇒ chị, chưa chọn ⇒ anh/chị", () => {
  assert.equal(xungHo("anh"), "anh");
  assert.equal(xungHo("chi"), "chị");
  assert.equal(xungHo(null), "anh/chị");
  assert.equal(xungHo(undefined), "anh/chị");
});

test("apDungXungHo thay cả chữ thường lẫn chữ hoa đầu câu; chưa chọn thì giữ nguyên", () => {
  const mau = "Anh/chị chưa nhắn Bé Thông. Bài tập của anh/chị đã được chấm.";
  assert.equal(apDungXungHo(mau, "anh"), "Anh chưa nhắn Bé Thông. Bài tập của anh đã được chấm.");
  assert.equal(apDungXungHo(mau, "chi"), "Chị chưa nhắn Bé Thông. Bài tập của chị đã được chấm.");
  assert.equal(apDungXungHo(mau, null), mau);
});
