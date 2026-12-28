import assert from "node:assert/strict";
import test from "node:test";
import { MAX_MOC_GIAY, chuongDangPhat, parseMocThoiGian } from "./video-chapters.js";

test("parseMocThoiGian: mm:ss (phút quá 59 được), h:mm:ss, khoảng trắng hai đầu", () => {
  assert.equal(parseMocThoiGian("24:00"), 1440);
  assert.equal(parseMocThoiGian("0:05"), 5);
  assert.equal(parseMocThoiGian("75:20"), 4520);
  assert.equal(parseMocThoiGian("1:05:30"), 3930);
  assert.equal(parseMocThoiGian(" 36:06 "), 2166);
  assert.equal(parseMocThoiGian("23:59:59"), MAX_MOC_GIAY);
});

test("parseMocThoiGian: sai dạng hoặc vượt trần ⇒ null", () => {
  for (const sai of ["", "24", "24:6", "24:60", "1:60:00", "abc", "-1:00", "1:2:3:4", "24:00:00", "1440:00"]) {
    assert.equal(parseMocThoiGian(sai), null, sai);
  }
});

test("chuongDangPhat: chương cuối đã bắt đầu; trước chương đầu ⇒ -1", () => {
  const chuong = [{ start_sec: 60 }, { start_sec: 1440 }, { start_sec: 2400 }];
  assert.equal(chuongDangPhat(chuong, 0), -1);
  assert.equal(chuongDangPhat(chuong, 60), 0);
  assert.equal(chuongDangPhat(chuong, 1439.9), 0);
  assert.equal(chuongDangPhat(chuong, 1440), 1);
  assert.equal(chuongDangPhat(chuong, 9999), 2);
  assert.equal(chuongDangPhat([], 10), -1);
});
