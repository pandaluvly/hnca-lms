/**
 * `lib/session-media.ts` — test bảng (Direction Task 2: "hàm thuần ... có test bảng").
 *
 * Acceptance T2 "Recording chỉ hiện khi có, đã kết thúc thì nói rõ khi chưa có": counterexample nêu
 * đích danh "Ẩn cả khối khi `recording=null`" — bảng dưới PHẢI đi qua đúng ca đó (`recording: null`,
 * `daKetThuc: true`) và đòi `awaiting_recording`, không phải `none`.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { resolveRecordingDisplay, resolveVideoDisplay, type SessionMedia } from "./session-media.js";

const YT: SessionMedia = { provider: "youtube", video_id: "abc12345678" };
const STREAM: SessionMedia = { provider: "cloudflare_stream", video_id: "xyz" };

const NOW = new Date("2026-09-20T12:00:00.000Z");
const END_QUA_KHU = "2026-09-20T10:00:00.000Z"; // trước NOW → đã kết thúc
const END_TUONG_LAI = "2026-09-20T14:00:00.000Z"; // sau NOW → chưa kết thúc

test("resolveVideoDisplay — bảng", () => {
  const cases: [SessionMedia | null, ReturnType<typeof resolveVideoDisplay>["kind"]][] = [
    [null, "none"],
    [YT, "embed"],
    [STREAM, "cloudflare_stream_pending"],
  ];
  for (const [input, expected] of cases) {
    assert.equal(resolveVideoDisplay(input).kind, expected, `video=${JSON.stringify(input)}`);
  }
});

test("resolveVideoDisplay(YT) mang đúng media, không chỉ đúng kind", () => {
  const r = resolveVideoDisplay(YT);
  assert.deepEqual(r, { kind: "embed", media: YT });
});

// ── Bốn trạng thái của recording (T2) ───────────────────────────────────────

test("resolveRecordingDisplay — bảng bốn trạng thái", () => {
  const cases: {
    label: string;
    recording: SessionMedia | null;
    endTimeIso: string;
    expected: ReturnType<typeof resolveRecordingDisplay>["kind"];
  }[] = [
    { label: "chưa kết thúc, chưa có recording", recording: null, endTimeIso: END_TUONG_LAI, expected: "none" },
    {
      label: "đã kết thúc, chưa có recording — PHẢI nói ra, không ẩn",
      recording: null,
      endTimeIso: END_QUA_KHU,
      expected: "awaiting_recording",
    },
    {
      label: "đã kết thúc, có recording YouTube",
      recording: YT,
      endTimeIso: END_QUA_KHU,
      expected: "embed",
    },
    {
      label: "đã kết thúc, có recording Cloudflare Stream",
      recording: STREAM,
      endTimeIso: END_QUA_KHU,
      expected: "cloudflare_stream_pending",
    },
  ];

  for (const c of cases) {
    const got = resolveRecordingDisplay({ recording: c.recording, endTimeIso: c.endTimeIso, now: NOW });
    assert.equal(got.kind, c.expected, c.label);
  }
});

test("biên đúng end_time: now === end_time ĐƯỢC TÍNH là đã kết thúc (`<=`, không phải `<`)", () => {
  const got = resolveRecordingDisplay({ recording: null, endTimeIso: NOW.toISOString(), now: NOW });
  assert.equal(got.kind, "awaiting_recording");
});

test("provider LẠ (không phải youtube/cloudflare_stream) → unplayable, KHÔNG embed", () => {
  // ⚠️ Bản đầu (review độc lập B-T2 bắt) coi mọi provider khác `cloudflare_stream` là phát được,
  // dựa nhầm vào kỷ luật "giá trị lạ hiện nguyên văn" của `lib/status.ts`/`lib/format.ts` — kỷ luật
  // đó áp cho NHÃN HIỂN THỊ (một chữ không đúng không hại gì), không áp cho THAM SỐ DỰNG IFRAME
  // (một provider lạ không có cách nào biết dựng URL nhúng thế nào). Route DB chỉ cho phép đúng hai
  // giá trị (`youtube`/`cloudflare_stream`, CHECK constraint) nên provider lạ là dữ liệu HỎNG, phải
  // vào trạng thái an toàn — không phải "hiện nguyên văn".
  const laLung: SessionMedia = { provider: "vimeo", video_id: "abc12345678" };
  const got = resolveRecordingDisplay({ recording: laLung, endTimeIso: END_QUA_KHU, now: NOW });
  assert.deepEqual(got, { kind: "unplayable" });
});

// ── Hình dạng `video_id` của YouTube — review độc lập B-T2 (blocking) ───────

test("resolveVideoDisplay — bảng hình dạng video_id YouTube (11 ký tự [A-Za-z0-9_-])", () => {
  const cases: { label: string; videoId: string; expected: ReturnType<typeof resolveVideoDisplay>["kind"] }[] = [
    { label: "hợp lệ, đúng 11 ký tự", videoId: "abc12345678", expected: "embed" },
    { label: "10 ký tự — ngắn hơn 1", videoId: "abc1234567", expected: "unplayable" },
    { label: "12 ký tự — dài hơn 1", videoId: "abc123456789", expected: "unplayable" },
    { label: "chèn HTML/script", videoId: '"><script>', expected: "unplayable" },
    { label: "chứa dấu /", videoId: "abc1234567/", expected: "unplayable" },
    { label: "chứa dấu ?", videoId: "abc1234567?", expected: "unplayable" },
  ];
  for (const c of cases) {
    const media: SessionMedia = { provider: "youtube", video_id: c.videoId };
    assert.equal(resolveVideoDisplay(media).kind, c.expected, c.label);
  }
});

test("resolveRecordingDisplay — CÙNG bảng hình dạng video_id (một cổng dùng chung, không hai bản sao)", () => {
  const cases: { label: string; videoId: string; expected: ReturnType<typeof resolveRecordingDisplay>["kind"] }[] = [
    { label: "hợp lệ, đúng 11 ký tự", videoId: "rec12345678", expected: "embed" },
    { label: "10 ký tự", videoId: "rec1234567", expected: "unplayable" },
    { label: "12 ký tự", videoId: "rec123456789", expected: "unplayable" },
    { label: "chèn HTML/script", videoId: '"><script>', expected: "unplayable" },
    { label: "chứa dấu /", videoId: "rec1234567/", expected: "unplayable" },
    { label: "chứa dấu ?", videoId: "rec1234567?", expected: "unplayable" },
  ];
  for (const c of cases) {
    const media: SessionMedia = { provider: "youtube", video_id: c.videoId };
    const got = resolveRecordingDisplay({ recording: media, endTimeIso: END_QUA_KHU, now: NOW });
    assert.equal(got.kind, c.expected, c.label);
  }
});

test("cloudflare_stream KHÔNG bị kiểm hình dạng id YouTube — id trần trụi vẫn ra cloudflare_stream_pending", () => {
  // D3: "v1 chưa phát được, không giả vờ" — bất kể `video_id` là gì, luôn là câu chờ, không bao giờ
  // là `unplayable`. Hai nhánh này PHẢI phân biệt được: `unplayable` ngụ ý dữ liệu hỏng,
  // `cloudflare_stream_pending` là TÍNH NĂNG CHƯA LÀM — gộp chung sẽ nói sai với người xem.
  const media: SessionMedia = { provider: "cloudflare_stream", video_id: "khong-phai-id-youtube" };
  assert.equal(resolveVideoDisplay(media).kind, "cloudflare_stream_pending");
  assert.equal(
    resolveRecordingDisplay({ recording: media, endTimeIso: END_QUA_KHU, now: NOW }).kind,
    "cloudflare_stream_pending",
  );
});

// ── Nguồn khối ghi hình: bản R2 so với link giảng viên dán tay (T8) ───────────────

import { resolveRecordingSource } from "./session-media.js";

const R2_READY = { status: "ready" as const, parts: [{ part: 2, url: "https://r2.test/p2" }, { part: 1, url: "https://r2.test/p1" }] };

test("resolveRecordingSource — bản R2 ready thắng MỌI hiển thị cũ, kể cả link dán tay phát được; các phần xếp theo số phần", () => {
  for (const legacy of [
    resolveRecordingDisplay({ recording: YT, endTimeIso: END_QUA_KHU, now: NOW }),
    resolveRecordingDisplay({ recording: STREAM, endTimeIso: END_QUA_KHU, now: NOW }),
    resolveRecordingDisplay({ recording: null, endTimeIso: END_QUA_KHU, now: NOW }),
    resolveRecordingDisplay({ recording: { provider: "youtube", video_id: "hong" }, endTimeIso: END_QUA_KHU, now: NOW }),
  ]) {
    assert.deepEqual(resolveRecordingSource({ r2: R2_READY, legacy }), {
      kind: "r2",
      parts: [{ part: 1, url: "https://r2.test/p1" }, { part: 2, url: "https://r2.test/p2" }],
    });
  }
});

test("resolveRecordingSource — không có bản R2 thì giữ NGUYÊN kết quả resolveRecordingDisplay", () => {
  const legacies = [
    resolveRecordingDisplay({ recording: YT, endTimeIso: END_QUA_KHU, now: NOW }),
    resolveRecordingDisplay({ recording: null, endTimeIso: END_QUA_KHU, now: NOW }),
    resolveRecordingDisplay({ recording: null, endTimeIso: END_TUONG_LAI, now: NOW }),
  ];
  for (const legacy of legacies) {
    for (const r2 of [null, { status: "none" as const, parts: [] }, { status: "ready" as const, parts: [] }]) {
      assert.deepEqual(resolveRecordingSource({ r2, legacy }), { kind: "legacy", display: legacy });
    }
  }
});

test("resolveRecordingSource — processing chỉ thay câu chờ giảng viên; link dán tay phát được vẫn thắng lúc chờ", () => {
  const processing = { status: "processing" as const, parts: [] };
  const awaiting = resolveRecordingDisplay({ recording: null, endTimeIso: END_QUA_KHU, now: NOW });
  assert.deepEqual(resolveRecordingSource({ r2: processing, legacy: awaiting }), { kind: "r2_processing" });
  const embed = resolveRecordingDisplay({ recording: YT, endTimeIso: END_QUA_KHU, now: NOW });
  assert.deepEqual(resolveRecordingSource({ r2: processing, legacy: embed }), { kind: "legacy", display: embed });
});
