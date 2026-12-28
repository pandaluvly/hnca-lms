import assert from "node:assert/strict";
import test from "node:test";
import { boNguCanhBai, cauHoiVeBai, kemNguCanhBai, tranCauHoi } from "./hoi-be-thong.js";

const BAI = { slug: "ban-giao", tieuDe: 'Bàn giao "việc" [A1]' };

test("câu của ô cuối bài: câu riêng của bài; null, vắng hoặc toàn khoảng trắng thì câu chung theo cách gọi", () => {
  assert.equal(cauHoiVeBai("Câu riêng", "anh Nam"), "Câu riêng");
  for (const v of [null, undefined, "   "]) assert.equal(cauHoiVeBai(v, "anh Nam"), "Hỏi Bé Thông cách áp dụng bài này vào việc của anh Nam.");
});

test("ngữ cảnh bài: nối vào cuối câu rồi bỏ ra được nguyên chữ đã gõ", () => {
  const gui = kemNguCanhBai("Câu của mình [dán]", BAI);
  assert.ok(gui.startsWith("Câu của mình [dán]\n\n"));
  assert.ok(gui.includes(BAI.tieuDe) && gui.includes(BAI.slug));
  assert.equal(boNguCanhBai(gui), "Câu của mình [dán]");
});

test("ngữ cảnh bài luôn đi kèm; trần câu hỏi chừa đúng chỗ cho nó trong 2000 ký tự của API", () => {
  const vuaTran = kemNguCanhBai("a".repeat(tranCauHoi(BAI)), BAI);
  assert.equal(vuaTran.length, 2000);
  assert.ok(vuaTran.includes(BAI.slug));
  assert.ok(kemNguCanhBai("a".repeat(1990), BAI).includes(BAI.slug));
  assert.equal(boNguCanhBai(kemNguCanhBai("", BAI).trim()), "");
});

test("bản xem trước của danh sách phiên (gộp khoảng trắng, cắt 80 ký tự) không lộ phần ngữ cảnh", () => {
  const xemTruoc = (chu: string) => {
    const gon = Array.from(chu.replace(/\s+/g, " ").trim());
    return gon.length <= 80 ? gon.join("") : `${gon.slice(0, 79).join("")}…`;
  };
  for (let n = 1; n <= 75; n += 1) {
    const cau = "h".repeat(n);
    const hien = boNguCanhBai(xemTruoc(kemNguCanhBai(cau, BAI)));
    assert.equal(hien.replace(/…$/, ""), cau, `câu ${n} ký tự: ${hien}`);
  }
});

test("chữ thường có ngoặc vuông không bị cắt", () => {
  for (const chu of ["Điền [tên việc] giúp em", "Xem [1]", "Câu bị cắt [dá…", "Câu dài…"]) assert.equal(boNguCanhBai(chu), chu);
});
