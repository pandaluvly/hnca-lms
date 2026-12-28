import { formatCitation } from "./citation-generator.util";
import type { RagChunkSearchResult } from "./rag.types";

function makeChunk(overrides: Partial<RagChunkSearchResult> = {}): RagChunkSearchResult {
  return {
    chunkId: "chunk-1",
    curriculumVersionId: 70n,
    lessonId: 301n,
    lessonTitle: "Buổi 3: Prompt Engineering",
    sessionNumber: 3,
    resourceId: 10n,
    resourceType: "video_transcript",
    sectionTitle: "Phút 05:00 – 06:30",
    contentChunk: "...",
    pageNumber: null,
    videoTimestampSeconds: null,
    similarityScore: 0.8,
    ...overrides,
  };
}

describe("formatCitation (§7 SPEC-rag — 2 template đã freeze SPEC-bot.md §9.3)", () => {
  it("video_transcript có videoTimestampSeconds -> template Phút MM:SS, ưu tiên trước pageNumber", () => {
    const chunk = makeChunk({ videoTimestampSeconds: 65, pageNumber: 4 });
    expect(formatCitation(chunk)).toBe("[Bài 3: Buổi 3: Prompt Engineering - Phút 01:05]");
  });

  it("MM:SS pad 2 chữ số cả 2 phía (vd 5 phút 0 giây -> 05:00)", () => {
    const chunk = makeChunk({ videoTimestampSeconds: 300 });
    expect(formatCitation(chunk)).toBe("[Bài 3: Buổi 3: Prompt Engineering - Phút 05:00]");
  });

  it("slide_pdf có pageNumber (không timestamp) -> template Slide Bài X, Trang Y", () => {
    const chunk = makeChunk({
      resourceType: "slide_pdf",
      videoTimestampSeconds: null,
      pageNumber: 4,
    });
    expect(formatCitation(chunk)).toBe("[Slide Bài 3, Trang 4]");
  });

  it("không timestamp lẫn pageNumber -> fallback an toàn [Bài X: Title] (safety net, không throw)", () => {
    const chunk = makeChunk({
      resourceType: "template_file",
      videoTimestampSeconds: null,
      pageNumber: null,
    });
    expect(formatCitation(chunk)).toBe("[Bài 3: Buổi 3: Prompt Engineering]");
  });
});
