import assert from "node:assert/strict";
import test from "node:test";
import {
  RIENG_LOAI,
  isRiengKey,
  isRiengLoai,
  riengContentType,
  riengExtension,
  riengFolderOf,
  riengLoaiOfFolder,
  riengLoaiOfRecordingFile,
  riengObjectKey,
  riengTenHienThi,
} from "./zoom-recording-rieng";

test("loại file riêng theo file_type của Zoom: TIMELINE, CHAT, SUMMARY (hai bản); MP4/M4A/TRANSCRIPT/CC không phải file riêng", () => {
  assert.equal(riengLoaiOfRecordingFile("TIMELINE", "timeline"), "timeline");
  assert.equal(riengLoaiOfRecordingFile("chat", "chat_file"), "chat");
  assert.equal(riengLoaiOfRecordingFile("SUMMARY", "summary"), "summary");
  assert.equal(riengLoaiOfRecordingFile("SUMMARY", "summary_next_steps"), "summary_buoc_tiep");
  assert.equal(riengLoaiOfRecordingFile("SUMMARY", undefined), "summary");
  for (const fileType of ["MP4", "M4A", "TRANSCRIPT", "CC", "CSV", ""]) assert.equal(riengLoaiOfRecordingFile(fileType, null), null, fileType);
});

test("khoá R2 file riêng: có thư mục rieng/ và thư mục theo loại; isRiengKey nhận ra, không nhận khoá bản ghi chung", () => {
  const key = riengObjectKey({ cohortId: "7", cohortSessionId: "9", uuidHash: "0123456789abcdef", loai: "tieng_rieng", zoomFileId: "pa-1", extension: "m4a" });
  assert.equal(key, "zoom-recordings/7/9/0123456789abcdef/rieng/tieng-rieng/pa-1.m4a");
  assert.equal(isRiengKey(key!), true);
  assert.equal(isRiengKey("zoom-recordings/7/9/0123456789abcdef/abc.mp4"), false);
  assert.equal(isRiengKey("zoom-recordings/thu-vien/0123456789abcdef/abc.mp4"), false);
  for (const loai of RIENG_LOAI) {
    assert.equal(riengLoaiOfFolder(riengFolderOf(loai)), loai);
    assert.equal(isRiengLoai(loai), true);
  }
  assert.equal(riengLoaiOfFolder("mp4"), null);
  assert.equal(isRiengLoai("mp4"), false);
});

test("khoá R2 từ chối đầu vào lạ: id file có /, .., đuôi lạ, băm sai độ dài, id lớp/buổi không phải số", () => {
  const base = { cohortId: "7", cohortSessionId: "9", uuidHash: "0123456789abcdef", loai: "chat" as const, zoomFileId: "ok", extension: "txt" };
  assert.ok(riengObjectKey(base));
  for (const bad of [{ zoomFileId: "a/b" }, { zoomFileId: ".." }, { zoomFileId: "" }, { extension: "../x" }, { extension: "" }, { uuidHash: "xyz" }, { cohortId: "7/../8" }, { cohortSessionId: "" }]) {
    assert.equal(riengObjectKey({ ...base, ...bad }), null, JSON.stringify(bad));
  }
});

test("khoá R2 file riêng của bài video: zoom-recordings/thu-vien/<băm>/rieng/<thư mục loại>/<id>.<đuôi>; cùng luật từ chối đầu vào lạ", () => {
  const base = { thuVien: true as const, uuidHash: "b6b05fcbb24fce2e", loai: "summary_buoc_tiep" as const, zoomFileId: "bc628437-7147", extension: "json" };
  const key = riengObjectKey(base);
  assert.equal(key, "zoom-recordings/thu-vien/b6b05fcbb24fce2e/rieng/summary-buoc-tiep/bc628437-7147.json");
  assert.equal(isRiengKey(key!), true);
  assert.equal(riengObjectKey({ ...base, loai: "chat", extension: "txt" }), "zoom-recordings/thu-vien/b6b05fcbb24fce2e/rieng/chat/bc628437-7147.txt");
  for (const bad of [{ zoomFileId: "a/b" }, { zoomFileId: ".." }, { extension: "../x" }, { uuidHash: "xyz" }]) {
    assert.equal(riengObjectKey({ ...base, ...bad }), null, JSON.stringify(bad));
  }
});

test("đuôi và content-type: đuôi Zoom khai an toàn thì dùng, không thì mặc định của loại", () => {
  assert.equal(riengExtension("tieng_rieng", "M4A"), "m4a");
  assert.equal(riengExtension("tieng_rieng", ".m4a"), "m4a");
  assert.equal(riengExtension("tieng_rieng", "../x"), "m4a");
  assert.equal(riengExtension("chat", undefined), "txt");
  assert.equal(riengExtension("summary", null), "json");
  assert.equal(riengContentType("m4a"), "audio/mp4");
  assert.equal(riengContentType("json"), "application/json");
  assert.equal(riengContentType("exe"), "application/octet-stream");
});

test("tên hiển thị của tiếng riêng: bỏ phần đầu Audio only của Zoom, giữ nguyên tên", () => {
  assert.equal(riengTenHienThi("Audio only - Trần Thị Mai"), "Trần Thị Mai");
  assert.equal(riengTenHienThi("Audio only (Shared Content) - Văn Bình"), "Văn Bình");
  assert.equal(riengTenHienThi("  audio only - Học viên A  "), "Học viên A");
  assert.equal(riengTenHienThi("Học viên - Nhóm 2"), "Học viên - Nhóm 2");
  assert.equal(riengTenHienThi("Audio only - "), null);
  assert.equal(riengTenHienThi("   "), null);
  assert.equal(riengTenHienThi(undefined), null);
  assert.equal(riengTenHienThi(42), null);
  const dai = riengTenHienThi("Audio only - " + "😀".repeat(250));
  assert.equal(Array.from(dai!).length, 200);
  assert.equal(dai!.endsWith("\uD83D"), false);
});
