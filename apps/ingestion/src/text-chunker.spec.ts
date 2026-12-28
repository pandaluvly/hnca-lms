import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { chunkPdfPages, type PageText } from "./text-chunker.js";

function words(n: number, prefix = "w"): string {
  return Array.from({ length: n }, (_, i) => `${prefix}${i}`).join(" ");
}

describe("chunkPdfPages", () => {
  it("giữ nguyên 1 trang thành 1 chunk khi đủ minWords", () => {
    const pages: PageText[] = [{ pageNumber: 1, text: words(300) }];
    const chunks = chunkPdfPages(pages);
    assert.equal(chunks.length, 1);
    assert.equal(chunks[0].pageNumber, 1);
    assert.equal(chunks[0].sectionTitle, "Trang 1");
  });

  it("gộp các trang liền kề ngắn (< minWords) thành 1 chunk", () => {
    const pages: PageText[] = [
      { pageNumber: 1, text: words(50) },
      { pageNumber: 2, text: words(60) },
      { pageNumber: 3, text: words(100) }, // tổng 210 >= 200 -> flush ở đây
    ];
    const chunks = chunkPdfPages(pages);
    assert.equal(chunks.length, 1);
    assert.equal(chunks[0].pageNumber, 1);
    assert.equal(chunks[0].sectionTitle, "Trang 1–3");
  });

  it("cắt trang quá dài (> maxWords) thành nhiều mảnh", () => {
    const pages: PageText[] = [{ pageNumber: 1, text: words(1200) }];
    const chunks = chunkPdfPages(pages);
    assert.equal(chunks.length, 3); // 1200 / 500 = 3 mảnh (500, 500, 200)
    for (const chunk of chunks) {
      assert.equal(chunk.pageNumber, 1);
    }
  });

  it("flush buffer còn sót lại ở cuối dù chưa đạt minWords", () => {
    const pages: PageText[] = [
      { pageNumber: 1, text: words(300) }, // flush ngay -> chunk riêng
      { pageNumber: 2, text: words(50) }, // buffer còn sót, không có trang sau để gộp
    ];
    const chunks = chunkPdfPages(pages);
    assert.equal(chunks.length, 2);
    assert.equal(chunks[1].pageNumber, 2);
    assert.equal(chunks[1].sectionTitle, "Trang 2");
  });

  it("bỏ qua trang rỗng hoàn toàn, không sinh chunk rỗng", () => {
    const pages: PageText[] = [{ pageNumber: 1, text: "   " }];
    const chunks = chunkPdfPages(pages);
    assert.equal(chunks.length, 0);
  });

  it("input rỗng trả về mảng rỗng", () => {
    assert.deepEqual(chunkPdfPages([]), []);
  });
});
