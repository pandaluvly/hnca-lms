/**
 * Chunking cho nguồn slide/PDF/template_file (`docs/spec/07. SPEC-rag.md` §4 mục 1):
 * "1 chunk ≈ 1 trang hoặc gộp trang liền kề nếu quá ngắn (< 200 từ)".
 * Giới hạn chunk PROPOSED 200–500 từ/chunk (§4 "Giới hạn chunk").
 */

export interface PageText {
  pageNumber: number;
  text: string;
}

export interface PdfChunk {
  /** Trang đại diện — nếu chunk gộp nhiều trang, lấy trang ĐẦU TIÊN trong nhóm (PROPOSED, đơn giản hơn range 2 số cho citation `[Slide Bài X, Trang Y]` vốn chỉ nhận 1 số — xem `citation-generator.util.ts` phía `apps/api`). */
  pageNumber: number;
  sectionTitle: string;
  content: string;
}

export interface ChunkWordLimits {
  minWords: number;
  maxWords: number;
}

export const DEFAULT_CHUNK_WORD_LIMITS: ChunkWordLimits = {
  minWords: 200,
  maxWords: 500,
};

function wordCount(text: string): number {
  const trimmed = text.trim();
  if (trimmed.length === 0) return 0;
  return trimmed.split(/\s+/).length;
}

/** Chunk quá dài (1 trang/nhóm trang vượt `maxWords`) bị cắt tiếp thành nhiều mảnh `maxWords` từ — spec không nói rõ case này nhưng "Giới hạn chunk 200-500 từ" áp dụng đồng nhất, không để 1 chunk 2000 từ lọt qua. */
function splitLongText(text: string, maxWords: number): string[] {
  const words = text.trim().split(/\s+/).filter((w) => w.length > 0);
  if (words.length <= maxWords) return [text.trim()];
  const pieces: string[] = [];
  for (let i = 0; i < words.length; i += maxWords) {
    pieces.push(words.slice(i, i + maxWords).join(" "));
  }
  return pieces;
}

/**
 * Gộp các trang liền kề ngắn (< `minWords`) vào cùng 1 chunk cho tới khi đạt
 * ngưỡng tối thiểu, rồi flush. Trang/nhóm trang dài hơn `maxWords` bị cắt
 * tiếp. Buffer còn sót lại cuối cùng (không đủ trang sau để gộp thêm) vẫn
 * được flush dù < `minWords` — không có gì để gộp thêm, giữ nguyên còn hơn
 * bỏ mất nội dung. Trang rỗng hoàn toàn (text toàn khoảng trắng) bị bỏ qua
 * khỏi output nhưng KHÔNG bị bỏ khỏi việc gộp batch (vẫn tính vào nhóm trang
 * liền kề để không làm lệch `sectionTitle` range).
 */
export function chunkPdfPages(
  pages: PageText[],
  limits: ChunkWordLimits = DEFAULT_CHUNK_WORD_LIMITS,
): PdfChunk[] {
  const result: PdfChunk[] = [];
  let batch: PageText[] = [];
  let batchWords = 0;

  const flushBatch = () => {
    if (batch.length === 0) return;
    const combined = batch
      .map((p) => p.text.trim())
      .filter((t) => t.length > 0)
      .join("\n\n");
    const firstPageNumber = batch[0].pageNumber;
    const lastPageNumber = batch[batch.length - 1].pageNumber;
    batch = [];
    batchWords = 0;
    if (combined.length === 0) return;
    const sectionTitle =
      firstPageNumber === lastPageNumber
        ? `Trang ${firstPageNumber}`
        : `Trang ${firstPageNumber}–${lastPageNumber}`;
    for (const piece of splitLongText(combined, limits.maxWords)) {
      result.push({ pageNumber: firstPageNumber, sectionTitle, content: piece });
    }
  };

  for (const page of pages) {
    batch.push(page);
    batchWords += wordCount(page.text);
    if (batchWords >= limits.minWords) {
      flushBatch();
    }
  }
  flushBatch();

  return result;
}
