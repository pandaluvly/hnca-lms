import assert from "node:assert/strict";
import test from "node:test";
import { ZoomApiError, type MeetingRecordings } from "@hnca/zoom-client";
import { ZOOM_RECORDING_COPY_JOB } from "../../config/constants.js";
import { isZoomRecordingGone, nextQuetAt, riengFilesOfListing } from "./zoom-recording-quet.service.js";

const H = 3_600_000;
const moc = new Date("2026-12-15T12:00:00Z");
const at = (ms: number): Date => new Date(moc.getTime() + ms);

test("nextQuetAt: mốc đầu còn ở tương lai sau `after`; bỏ qua mốc đã trôi; hết mốc ⇒ null", () => {
  const sau = ZOOM_RECORDING_COPY_JOB.quetSauMs;
  assert.deepEqual(sau, [H, 6 * H, 24 * H, 72 * H, 168 * H]);
  assert.deepEqual(nextQuetAt(moc, at(0), sau), at(H));
  assert.deepEqual(nextQuetAt(moc, at(H), sau), at(6 * H), "đúng bằng mốc thì mốc đó đã dùng");
  assert.deepEqual(nextQuetAt(moc, at(2 * H), sau), at(6 * H));
  assert.deepEqual(nextQuetAt(moc, at(30 * H), sau), at(72 * H));
  assert.equal(nextQuetAt(moc, at(168 * H), sau), null);
  assert.equal(nextQuetAt(moc, at(10 * 24 * H), sau), null);
  assert.equal(nextQuetAt(moc, at(0), []), null);
});

test("isZoomRecordingGone: 404, 410, mã Zoom 3301 ⇒ đã xoá; 429, 5xx, 400 khác, lỗi lạ ⇒ không", () => {
  assert.equal(isZoomRecordingGone(new ZoomApiError({ kind: "terminal", reason: "http", status: 404 })), true);
  assert.equal(isZoomRecordingGone(new ZoomApiError({ kind: "terminal", reason: "http", status: 410 })), true);
  assert.equal(isZoomRecordingGone(new ZoomApiError({ kind: "terminal", reason: "http", status: 400, zoomCode: 3301 })), true);
  assert.equal(isZoomRecordingGone(new ZoomApiError({ kind: "terminal", reason: "http", status: 400, zoomCode: 300 })), false);
  assert.equal(isZoomRecordingGone(new ZoomApiError({ kind: "rate_limited", reason: "http", status: 429 })), false);
  assert.equal(isZoomRecordingGone(new ZoomApiError({ kind: "transient", reason: "http", status: 503 })), false);
  assert.equal(isZoomRecordingGone(new Error("x")), false);
});

test("riengFilesOfListing: chỉ TIMELINE/CHAT/SUMMARY và tiếng từng người, gắn đúng chủ; MP4/M4A/TRANSCRIPT/CC/loại lạ bị bỏ", () => {
  const file = (id: string, fileType: string, recordingType?: string) => ({
    id,
    fileType,
    fileSize: 10,
    recordingType,
    recordingStart: "2026-12-15T12:00:00Z",
    recordingEnd: "bad",
    fileExtension: "json",
    downloadUrl: "https://example.invalid/x",
  });
  const listing: MeetingRecordings = {
    downloadAccessToken: "t",
    files: [
      file("mp4", "MP4", "shared_screen_with_speaker_view"),
      file("m4a", "M4A", "audio_only"),
      file("tr", "TRANSCRIPT", "audio_transcript"),
      file("cc", "CC", "closed_caption"),
      file("csv", "CSV"),
      file("tl", "TIMELINE", "timeline"),
      file("chat", "CHAT", "chat_file"),
      file("sum", "SUMMARY", "summary"),
      file("next", "SUMMARY", "summary_next_steps"),
    ],
    participantAudioFiles: [
      { id: "pa", fileName: "Audio only - Học viên Hoa", fileSize: 5, recordingStart: undefined, recordingEnd: undefined, fileExtension: "m4a", downloadUrl: undefined },
    ],
  };
  const out = riengFilesOfListing({ meetingUuid: "u", cohortSessionId: null, baiVietId: "64" }, listing);
  assert.deepEqual(
    out.map((f) => [f.zoomFileId, f.loai]),
    [["tl", "timeline"], ["chat", "chat"], ["sum", "summary"], ["next", "summary_buoc_tiep"], ["pa", "tieng_rieng"]],
  );
  for (const f of out) assert.deepEqual([f.cohortSessionId, f.baiVietId, f.meetingUuid], [null, "64", "u"]);
  assert.equal(out[4]!.tenHienThi, "Học viên Hoa");
  assert.equal(out[0]!.recordingEnd, null, "mốc giờ không parse được ⇒ null");
  assert.deepEqual(out[0]!.recordingStart, new Date("2026-12-15T12:00:00Z"));
});
