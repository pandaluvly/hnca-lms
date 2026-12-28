/**
 * `parseVtt`, `activeCueIndex`, `formatCueTime` — đọc transcript WebVTT của buổi học.
 * Hàm thuần, không DOM.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { activeCueIndex, formatCueTime, parseVtt, type VttCue } from "./vtt.js";

test("cue có <v Tên>: tách tên người nói khỏi chữ, mốc ra giây", () => {
  const cues = parseVtt("WEBVTT\n\n00:00:01.500 --> 00:00:04.250\n<v Nguyễn Văn An>Chào cả lớp.\n");
  assert.deepEqual(cues, [{ start: 1.5, end: 4.25, speaker: "Nguyễn Văn An", text: "Chào cả lớp." }]);
});

test("cue không có <v>: speaker là null", () => {
  const cues = parseVtt("WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nKhông ai nói tên\n");
  assert.equal(cues.length, 1);
  assert.equal(cues[0]?.speaker, null);
  assert.equal(cues[0]?.text, "Không ai nói tên");
});

test("</v> đóng, thẻ định dạng <i>/<c.x> và mốc nội dòng bị bỏ; thực thể được giải mã một lần", () => {
  const cues = parseVtt(
    "WEBVTT\n\n00:00:00.000 --> 00:00:03.000\n<v Lan><i>React</i> &amp; <c.yellow>Next</c> <00:00:01.000>hay&amp;lt;</v>\n",
  );
  assert.equal(cues[0]?.text, "React & Next hay&lt;");
  assert.equal(cues[0]?.speaker, "Lan");
});

test("chữ nhiều dòng gộp thành một dòng, cách bằng một dấu cách", () => {
  const cues = parseVtt("WEBVTT\n\n00:00:00.000 --> 00:00:05.000\n<v Minh>dòng một\ndòng hai\n   dòng ba\n");
  assert.equal(cues[0]?.text, "dòng một dòng hai dòng ba");
});

test("mốc HH:MM:SS.mmm và MM:SS.mmm đều đúng số giây", () => {
  const cues = parseVtt(
    "WEBVTT\n\n02:03.500 --> 02:04.000\nhai phút\n\n01:02:03.004 --> 01:02:05.000\nmột giờ\n",
  );
  assert.equal(cues[0]?.start, 123.5);
  assert.equal(cues[0]?.end, 124);
  assert.equal(cues[1]?.start, 3723.004);
  assert.equal(cues[1]?.end, 3725);
});

test("BOM đầu file và CRLF không làm hỏng cue đầu", () => {
  const cues = parseVtt("\uFEFFWEBVTT\r\n\r\n00:00:01.000 --> 00:00:02.000\r\n<v A>một\r\n\r\n00:00:03.000 --> 00:00:04.000\r\nhai\r\n");
  assert.equal(cues.length, 2);
  assert.equal(cues[0]?.text, "một");
  assert.equal(cues[1]?.text, "hai");
  assert.equal(parseVtt("\uFEFF00:00:01.000 --> 00:00:02.000\nkhông có dòng tiêu đề\n").length, 1, "BOM dính ngay vào dòng mốc đầu");
});

test("cue rỗng (chỉ thẻ hoặc trắng) bị bỏ, cue kế vẫn đọc được", () => {
  const cues = parseVtt(
    "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n<v A></v>\n\n00:00:01.000 --> 00:00:02.000\n   \n\n00:00:02.000 --> 00:00:03.000\ncòn lại\n",
  );
  assert.equal(cues.length, 1);
  assert.equal(cues[0]?.text, "còn lại");
});

test("định danh cue, tuỳ chọn sau mốc cuối, khối NOTE/STYLE đều không lẫn vào chữ", () => {
  const cues = parseVtt(
    "WEBVTT - tiêu đề\n\nNOTE ghi chú\n00:00:09.000 --> 00:00:10.000 nằm trong NOTE\n\nSTYLE\n::cue { color: red }\n\ncue-7\n00:00:05.000 --> 00:00:06.000 align:start position:10%\n<v B>có định danh\n",
  );
  assert.deepEqual(cues, [{ start: 5, end: 6, speaker: "B", text: "có định danh" }]);
});

test("cue lệch thứ tự được xếp theo start; file không phải VTT cho danh sách rỗng", () => {
  const cues = parseVtt("WEBVTT\n\n00:00:09.000 --> 00:00:10.000\nsau\n\n00:00:01.000 --> 00:00:02.000\ntrước\n");
  assert.deepEqual(cues.map((c) => c.text), ["trước", "sau"]);
  assert.equal(parseVtt("<html>502 Bad Gateway</html>").length, 0);
  assert.equal(parseVtt("").length, 0);
});

const CUES: readonly VttCue[] = [
  { start: 0, end: 4, speaker: null, text: "a" },
  { start: 5, end: 9, speaker: null, text: "b" },
  { start: 12, end: 15, speaker: null, text: "c" },
];

test("activeCueIndex: giữa cue ⇒ đúng cue đó; đúng mốc start ⇒ cue đó; giữa hai cue ⇒ giữ cue trước", () => {
  assert.equal(activeCueIndex(CUES, 0), 0);
  assert.equal(activeCueIndex(CUES, 2.5), 0);
  assert.equal(activeCueIndex(CUES, 5), 1);
  assert.equal(activeCueIndex(CUES, 7), 1);
  assert.equal(activeCueIndex(CUES, 10), 1);
  assert.equal(activeCueIndex(CUES, 12), 2);
  assert.equal(activeCueIndex(CUES, 999), 2);
});

test("activeCueIndex: trước cue đầu hoặc danh sách rỗng ⇒ -1", () => {
  assert.equal(activeCueIndex([{ start: 3, end: 4, speaker: null, text: "x" }], 1), -1);
  assert.equal(activeCueIndex([], 5), -1);
});

test("formatCueTime: mm:ss, phút không giới hạn ở 59, làm tròn xuống", () => {
  assert.equal(formatCueTime(0), "00:00");
  assert.equal(formatCueTime(75.9), "01:15");
  assert.equal(formatCueTime(3723), "62:03");
  assert.equal(formatCueTime(-3), "00:00");
});
