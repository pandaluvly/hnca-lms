import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { chunkVideoSegments, type TranscriptSegment } from "./video-chunker.js";

describe("chunkVideoSegments", () => {
  it("input rỗng trả về mảng rỗng", () => {
    assert.deepEqual(chunkVideoSegments([]), []);
  });

  it("tạo 1 cửa sổ khi transcript ngắn hơn windowSeconds", () => {
    const segments: TranscriptSegment[] = [
      { start: 0, end: 10, text: "Xin chào" },
      { start: 10, end: 20, text: "các bạn" },
    ];
    const chunks = chunkVideoSegments(segments, { windowSeconds: 90, overlapSeconds: 15 });
    assert.equal(chunks.length, 1);
    assert.equal(chunks[0].startSeconds, 0);
    assert.equal(chunks[0].content, "Xin chào các bạn");
  });

  it("tạo nhiều cửa sổ có overlap cho transcript dài", () => {
    // 200s transcript, window 90s, overlap 15s -> step 75s -> cửa sổ bắt đầu tại 0, 75, 150
    const segments: TranscriptSegment[] = [
      { start: 0, end: 50, text: "doan1" },
      { start: 50, end: 100, text: "doan2" },
      { start: 100, end: 150, text: "doan3" },
      { start: 150, end: 200, text: "doan4" },
    ];
    const chunks = chunkVideoSegments(segments, { windowSeconds: 90, overlapSeconds: 15 });
    assert.equal(chunks.length, 3);
    assert.equal(chunks[0].startSeconds, 0);
    assert.equal(chunks[1].startSeconds, 75);
    assert.equal(chunks[2].startSeconds, 150);
    // segment [50,100) nằm trong CẢ cửa sổ [0,90) VÀ [75,165) -> overlap thật
    assert.match(chunks[0].content, /doan2/);
    assert.match(chunks[1].content, /doan2/);
  });

  it("throw khi overlapSeconds >= windowSeconds", () => {
    const segments: TranscriptSegment[] = [{ start: 0, end: 10, text: "x" }];
    assert.throws(() => chunkVideoSegments(segments, { windowSeconds: 30, overlapSeconds: 30 }));
  });

  it("bỏ qua segment text rỗng, không sinh chunk rỗng", () => {
    const segments: TranscriptSegment[] = [{ start: 0, end: 5, text: "   " }];
    const chunks = chunkVideoSegments(segments, { windowSeconds: 90, overlapSeconds: 15 });
    assert.equal(chunks.length, 0);
  });
});
