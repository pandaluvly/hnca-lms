import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { extractRepoTitle } from "./repo-sync.js";
import { extractHoiBeThongPrompt } from "./repo-bai-viet-sync.js";

describe("extractRepoTitle", () => {
  it("lấy dòng '# ' đầu tiên, bỏ khoảng trắng và \\r, cắt ở 200 ký tự", () => {
    assert.equal(extractRepoTitle("Mở đầu\r\n# Tiêu đề bài \r\n## Mục\r\n# Dòng sau"), "Tiêu đề bài");
    assert.equal([...extractRepoTitle(`# ${"ê".repeat(250)}\n`)!].length, 200);
  });

  it("không có dòng '# ' hoặc dòng '# ' rỗng ⇒ null (## và #không-cách không tính)", () => {
    assert.equal(extractRepoTitle("## Mục hai\n#khong-cach\nChữ"), null);
    assert.equal(extractRepoTitle("# \n"), null);
    assert.equal(extractRepoTitle(""), null);
  });
});

describe("extractHoiBeThongPrompt", () => {
  it("lấy gạch đầu dòng đầu tiên trong mục Hỏi Bé Thông, bỏ ngoặc kép; thiếu, rỗng hoặc quá 300 ký tự ⇒ null", () => {
    assert.equal(
      extractHoiBeThongPrompt("# Bài\n\n## Hỏi Bé Thông khi bị kẹt\nDẫn nhập.\n- “Câu đầu tiên?”\n- “Câu sau?”\n"),
      "Câu đầu tiên?",
    );
    assert.equal(extractHoiBeThongPrompt("# Bài\n\n## Hỏi Bé Thông khi bị kẹt\n\n"), null);
    assert.equal(extractHoiBeThongPrompt("# Bài\n\n## Hỏi Bé Thông khi bị kẹt\n- \n"), null);
    assert.equal(extractHoiBeThongPrompt(`# Bài\n\n## Hỏi Bé Thông khi bị kẹt\n- “${"a".repeat(301)}”\n`), null);
  });
});
