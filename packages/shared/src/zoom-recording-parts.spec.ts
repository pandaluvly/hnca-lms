import assert from "node:assert/strict";
import test from "node:test";
import { normalizeRecordingType, recordingPartKey, recordingPartKeyResolver, selectRecordingParts, type RecordingFileCandidate } from "./zoom-recording-parts";

function file(id: string, meetingUuid: string, recordingType: string | null, start: string | null): RecordingFileCandidate {
  return { id, meetingUuid, recordingType, recordingStart: start === null ? null : new Date(start), r2Key: `k/${id}` };
}

test("một phần nhiều loại hình: lấy đúng loại ưu tiên theo thứ tự hợp đồng (viết lại nguyên văn, không lấy từ hằng số)", () => {
  const contract = ["shared_screen_with_speaker_view", "shared_screen_with_gallery_view", "speaker_view", "active_speaker", "gallery_view", "shared_screen"];
  for (let i = 0; i < contract.length; i += 1) {
    const remaining = contract.slice(i);
    const input = [...remaining].reverse().map((type) => file(type, "u1", type, "2026-10-20T01:00:00Z"));
    const parts = selectRecordingParts(input);
    assert.equal(parts.length, 1);
    assert.equal(parts[0]!.r2Key, `k/${contract[i]}`, `tập còn ${remaining.length} loại`);
  }
});

test("loại lạ xếp sau mọi loại có tên; chỉ có loại lạ vẫn được chọn", () => {
  const parts = selectRecordingParts([file("1", "u1", "something_new", "2026-10-20T01:00:00Z"), file("2", "u1", "gallery_view", "2026-10-20T01:00:00Z")]);
  assert.equal(parts[0]!.r2Key, "k/2");
  assert.equal(selectRecordingParts([file("1", "u1", "something_new", null)])[0]!.r2Key, "k/1");
  assert.equal(selectRecordingParts([file("1", "u1", null, null)])[0]!.r2Key, "k/1");
});

test("hai lượt họp: hai phần xếp theo recording_start dù thứ tự đầu vào đảo", () => {
  const parts = selectRecordingParts([
    file("9", "late", "speaker_view", "2026-10-20T03:00:00Z"),
    file("1", "early", "speaker_view", "2026-10-20T01:00:00Z"),
  ]);
  assert.deepEqual(parts.map((p) => [p.part, p.meetingUuid]), [[1, "early"], [2, "late"]]);
});

test("một lượt họp ghi hai đoạn (dừng rồi ghi lại): hai phần theo recording_start, mỗi đoạn lấy bản ưu tiên của nó", () => {
  // Dạng thật của Buổi 4 NC-K01 (10/12/2026): cùng meeting_uuid, hai mốc 12:22:17 và 14:48:41, mỗi mốc 3 bản MP4.
  const parts = selectRecordingParts([
    file("31", "m", "shared_screen", "2026-12-10T12:22:17Z"),
    file("28", "m", "active_speaker", "2026-12-10T12:22:17Z"),
    file("27", "m", "shared_screen_with_speaker_view", "2026-12-10T12:22:17Z"),
    file("35", "m", "active_speaker", "2026-12-10T14:48:41Z"),
    file("34", "m", "shared_screen", "2026-12-10T14:48:41Z"),
    file("30", "m", "shared_screen_with_speaker_view", "2026-12-10T14:48:41Z"),
  ]);
  assert.deepEqual(parts.map((p) => [p.part, p.r2Key]), [[1, "k/27"], [2, "k/30"]]);
  assert.notEqual(parts[0]!.partKey, parts[1]!.partKey);
  assert.equal(parts[0]!.partKey, recordingPartKey("m", new Date("2026-12-10T12:22:17Z")));
});

test("mốc lệch nhau vài giây trong một lượt họp vẫn là một đoạn; lệch quá 60 giây là đoạn mới; file không mốc về đoạn sớm nhất", () => {
  const parts = selectRecordingParts([
    file("1", "m", "gallery_view", "2035-01-01T10:00:00Z"),
    file("2", "m", "shared_screen_with_speaker_view", "2035-01-01T10:00:05Z"),
    file("3", "m", "speaker_view", "2035-01-01T10:00:02Z"),
    file("4", "m", "active_speaker", null),
    file("5", "m", "active_speaker", "2035-01-01T10:01:01Z"),
  ]);
  assert.deepEqual(parts.map((p) => [p.part, p.r2Key]), [[1, "k/2"], [2, "k/5"]]);
  const keyOf = recordingPartKeyResolver([{ meetingUuid: "m", recordingStart: new Date("2035-01-01T10:00:00Z") }]);
  assert.equal(keyOf("m", null), keyOf("m", new Date("2035-01-01T10:00:30Z")));
  assert.equal(keyOf("x", null), recordingPartKey("x", null));
});

test("các đoạn của nhiều lượt họp xếp chung theo mốc bắt đầu", () => {
  const parts = selectRecordingParts([
    file("1", "a", "gallery_view", "2026-10-20T01:00:00Z"),
    file("2", "a", "shared_screen_with_speaker_view", "2026-10-20T05:00:00Z"),
    file("3", "b", "speaker_view", "2026-10-20T02:00:00Z"),
  ]);
  assert.deepEqual(parts.map((p) => [p.meetingUuid, p.r2Key]), [["a", "k/1"], ["b", "k/3"], ["a", "k/2"]]);
});

test("normalizeRecordingType: bỏ hậu tố (CC) Zoom thêm khi có phụ đề, giữ loại hợp lệ, còn lại null", () => {
  assert.equal(normalizeRecordingType("shared_screen_with_speaker_view(CC)"), "shared_screen_with_speaker_view");
  assert.equal(normalizeRecordingType("shared_screen_with_gallery_view (cc)"), "shared_screen_with_gallery_view");
  assert.equal(normalizeRecordingType("active_speaker"), "active_speaker");
  assert.equal(normalizeRecordingType("audio_only"), "audio_only");
  assert.equal(normalizeRecordingType("(CC)"), null);
  assert.equal(normalizeRecordingType("Shared Screen"), null);
  assert.equal(normalizeRecordingType("a".repeat(65)), null);
  assert.equal(normalizeRecordingType(undefined), null);
  assert.equal(normalizeRecordingType(42), null);
});

test("bản (CC) đã chuẩn hoá thắng active_speaker: không còn phát nhầm khung người nói 360p", () => {
  const parts = selectRecordingParts([
    file("28", "m", normalizeRecordingType("active_speaker"), "2026-12-10T12:22:17Z"),
    file("27", "m", normalizeRecordingType("shared_screen_with_speaker_view(CC)"), "2026-12-10T12:22:17Z"),
  ]);
  assert.equal(parts[0]!.r2Key, "k/27");
});

test("không có mốc thì xếp sau; hoà mốc thì theo id nhỏ; không có file thì rỗng", () => {
  const parts = selectRecordingParts([file("5", "none", "speaker_view", null), file("20", "tie2", "speaker_view", "2026-10-20T01:00:00Z"), file("3", "tie1", "speaker_view", "2026-10-20T01:00:00Z")]);
  assert.deepEqual(parts.map((p) => p.meetingUuid), ["tie1", "tie2", "none"]);
  assert.deepEqual(selectRecordingParts([]), []);
});

test("khoá R2 trong thư mục rieng/ (tiếng từng người, chat...) KHÔNG BAO GIỜ được chọn làm phần, kể cả khi là file duy nhất hay có loại hình ưu tiên nhất", () => {
  const riengKey = "zoom-recordings/7/9/0123456789abcdef/rieng/tieng-rieng/pa-1.m4a";
  const poisoned: RecordingFileCandidate = { id: "1", meetingUuid: "u1", recordingType: "shared_screen_with_speaker_view", recordingStart: new Date("2026-10-20T01:00:00Z"), r2Key: riengKey };
  assert.deepEqual(selectRecordingParts([poisoned]), [], "chỉ có file riêng ⇒ không phần nào");
  const parts = selectRecordingParts([poisoned, file("2", "u1", "gallery_view", "2026-10-20T01:00:00Z")]);
  assert.deepEqual(parts.map((p) => p.r2Key), ["k/2"], "file thường thắng dù loại hình thấp hơn");
  assert.deepEqual(selectRecordingParts([{ ...poisoned, meetingUuid: "u2" }, file("3", "u1", "speaker_view", null)]).map((p) => p.meetingUuid), ["u1"], "lượt họp chỉ có file riêng không thành phần");
});
