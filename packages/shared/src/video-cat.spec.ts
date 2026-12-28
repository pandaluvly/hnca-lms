import assert from "node:assert/strict";
import test from "node:test";
import {
  clipVtt,
  dichGiayChuong,
  formatVttTimestamp,
  giayRaGioPhutGiay,
  loiThoaiTrongKhung,
  parseVttCues,
  parseVttTimestamp,
  xetMocRo,
} from "./video-cat";

// Dạng thật của VTT Zoom `audio_transcript`: số thứ tự cue, mốc HH:MM:SS.mmm, "Tên: chữ".
const ZOOM_VTT = [
  "WEBVTT",
  "",
  "1",
  "00:00:05.000 --> 00:00:09.500",
  "Người A: chuyện riêng trước giờ học",
  "",
  "2",
  "00:09:58.000 --> 00:10:03.000",
  "Người B: câu vắt qua mốc đầu",
  "",
  "3",
  "00:10:10.000 --> 00:10:12.000",
  "<v Người B>Chào các bạn, mình bắt đầu buổi học</v>",
  "",
  "NOTE ghi chú không phải cue",
  "",
  "4",
  "02:59:58.000 --> 03:00:04.000",
  "Người B: câu vắt qua mốc cuối",
  "",
  "5",
  "03:05:00.000 --> 03:05:02.000",
  "Người A: chuyện riêng sau giờ học",
  "",
].join("\n");

test("mốc VTT: đọc cả dạng có giờ và không giờ; dạng sai ⇒ null", () => {
  assert.equal(parseVttTimestamp("01:02:03.004"), 3723.004);
  assert.equal(parseVttTimestamp("02:03.500"), 123.5);
  assert.equal(parseVttTimestamp("1:2:3.4"), null);
  assert.equal(parseVttTimestamp("00:61:00.000"), null);
  assert.equal(formatVttTimestamp(3723.004), "01:02:03.004");
  assert.equal(formatVttTimestamp(-1), "00:00:00.000");
});

test("clipVtt: bỏ cue nằm hẳn ngoài khung, kẹp cue vắt mép, dời về 0, giữ nguyên chữ", () => {
  const out = clipVtt(ZOOM_VTT, { tuGiay: 600, denGiay: 10_800 });
  const cues = parseVttCues(out);
  assert.equal(out.startsWith("WEBVTT\n"), true);
  assert.deepEqual(
    cues.map((c) => [c.startSec, c.endSec, c.lines.join("|")]),
    [
      [0, 3, "Người B: câu vắt qua mốc đầu"],
      [10, 12, "<v Người B>Chào các bạn, mình bắt đầu buổi học</v>"],
      [10_798 - 600, 10_800 - 600, "Người B: câu vắt qua mốc cuối"],
    ],
  );
  assert.equal(out.includes("chuyện riêng"), false, "chữ của đoạn bị cắt không được lọt ra");
});

test("clipVtt: cue chạm đúng mép (kết thúc = mốc đầu, bắt đầu = mốc cuối) bị bỏ; denGiay null giữ tới hết", () => {
  const vtt = "WEBVTT\n\n00:00:00.000 --> 00:00:10.000\nA\n\n00:00:10.000 --> 00:00:20.000\nB\n\n00:00:20.000 --> 00:00:30.000\nC\n";
  assert.deepEqual(parseVttCues(clipVtt(vtt, { tuGiay: 10, denGiay: 20 })).map((c) => c.lines[0]), ["B"]);
  assert.deepEqual(parseVttCues(clipVtt(vtt, { tuGiay: 10, denGiay: null })).map((c) => [c.lines[0], c.startSec]), [["B", 0], ["C", 10]]);
});

test("chương: dời theo mốc đầu, chương trước mốc về 0", () => {
  assert.equal(dichGiayChuong(900, 612.4), 288);
  assert.equal(dichGiayChuong(100, 612.4), 0);
});

test("lời thoại trong khung cho AI: bỏ thẻ giọng, kèm giây bắt đầu", () => {
  const text = loiThoaiTrongKhung(parseVttCues(ZOOM_VTT), 0, 1200);
  assert.equal(text.split("\n").length, 3);
  assert.equal(text.split("\n")[2], "[610] Chào các bạn, mình bắt đầu buổi học");
});

const RO = { soDoanGhi: 1, thoiLuongGiay: 11_400, dau: { giay: 600, chacChan: "cao" as const }, cuoi: { giay: 10_800, chacChan: "cao" as const } };

test("xetMocRo: đủ điều kiện ⇒ rõ (mảng rỗng)", () => {
  assert.deepEqual(xetMocRo(RO), []);
});

test("xetMocRo: từng điều kiện hỏng riêng ⇒ đúng một lý do", () => {
  assert.deepEqual(xetMocRo({ ...RO, soDoanGhi: 2 }), ["nhieu_doan_ghi"]);
  assert.deepEqual(xetMocRo({ ...RO, dau: { giay: null, chacChan: "cao" } }), ["khong_thay_moc_dau"]);
  assert.deepEqual(xetMocRo({ ...RO, cuoi: { giay: null, chacChan: "cao" } }), ["khong_thay_moc_cuoi"]);
  assert.deepEqual(xetMocRo({ ...RO, dau: { giay: 600, chacChan: "trung_binh" } }), ["ai_khong_chac_dau"]);
  assert.deepEqual(xetMocRo({ ...RO, cuoi: { giay: 10_800, chacChan: "thap" } }), ["ai_khong_chac_cuoi"]);
  assert.deepEqual(xetMocRo({ ...RO, dau: { giay: 901, chacChan: "cao" } }), ["cat_dau_qua_dai"]);
  assert.deepEqual(xetMocRo({ ...RO, dau: { giay: 900, chacChan: "cao" } }), [], "đúng 15 phút vẫn rõ");
  assert.deepEqual(xetMocRo({ ...RO, cuoi: { giay: 11_400 - 901, chacChan: "cao" } }), ["cat_cuoi_qua_dai"]);
  assert.deepEqual(xetMocRo({ ...RO, thoiLuongGiay: 2_000, dau: { giay: 10, chacChan: "cao" }, cuoi: { giay: 1_500, chacChan: "cao" } }), ["con_lai_qua_ngan"]);
  assert.deepEqual(xetMocRo({ ...RO, thoiLuongGiay: 1_000, dau: { giay: 500, chacChan: "cao" }, cuoi: { giay: 400, chacChan: "cao" } }), ["moc_sai_thu_tu"]);
});

test("giayRaGioPhutGiay: làm tròn xuống, đủ hai chữ số", () => {
  assert.equal(giayRaGioPhutGiay(760.9), "00:12:40");
  assert.equal(giayRaGioPhutGiay(10_930), "03:02:10");
  assert.equal(giayRaGioPhutGiay(-3), "00:00:00");
});
