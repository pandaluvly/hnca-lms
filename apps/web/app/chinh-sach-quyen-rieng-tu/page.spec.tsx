import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, render, screen, within } from "@testing-library/react";
import ChinhSachQuyenRiengTuPage from "./page.js";
import { NoiDungChinhSach } from "./noi-dung.js";
import { CHINH_SACH_CONG_BO } from "./cong-bo.js";
import { LINK_CHINH_SACH_GHI_HINH } from "../../lib/chinh-sach.js";

/** Câu Panda chốt cho "AI đọc giúp" (`.dely-dispatch/BRIEF.md` T4) — phải có nguyên văn. */
const CAU_AI_DOC_GIUP = "Bài nộp và tệp đính kèm có thể được công cụ AI đọc để hỗ trợ giảng viên xem bài. AI không chấm điểm; giảng viên quyết định kết quả.";

test("trang chính sách render h1 và đủ các mục dữ liệu hệ thống đang thu", () => {
  render(<NoiDungChinhSach />);
  try {
    const h1 = screen.getByRole("heading", { level: 1, name: "Chính sách quyền riêng tư" });
    assert.equal(h1.querySelectorAll("svg").length, 0, "Thẻ đầu trang không icon cạnh tiêu đề");
    assert.equal(h1.closest("[data-variant]")?.getAttribute("data-variant"), "thuong");
    assert.ok(screen.getByRole("heading", { level: 2, name: "Liên hệ" }).closest("[data-variant]") !== null, "mỗi mục là một thẻ");
    const sections = screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent);
    assert.deepEqual(sections, [
      "Tài khoản và hồ sơ",
      "Bài nộp và tệp",
      "Điểm danh",
      "Ghi hình buổi học và phụ đề",
      "Trợ lý Bé Thông",
      "AI đọc giúp giảng viên",
      "Thời gian lưu và quyền của anh/chị",
      "Liên hệ",
    ]);
  } finally {
    cleanup();
  }
});

test("trang chính sách có nguyên văn câu về AI đọc giúp", () => {
  render(<NoiDungChinhSach />);
  try {
    assert.ok(screen.getByText(CAU_AI_DOC_GIUP));
  } finally {
    cleanup();
  }
});

test("có đơn vị chịu trách nhiệm và email liên hệ, không còn chỗ [CẦN PANDA ĐIỀN]", () => {
  render(<NoiDungChinhSach />);
  try {
    const main = screen.getByRole("main");
    const text = main.textContent ?? "";
    assert.ok(text.includes("Cập nhật lần cuối: 21/10/2026"), "ngày cập nhật gần nhất");
    assert.ok(text.includes("Đơn vị chịu trách nhiệm về dữ liệu: HKD Otanic."));
    assert.doesNotMatch(text, /CẦN PANDA ĐIỀN/);
    const links = Array.from(main.querySelectorAll('a[href^="mailto:"]')).map((a) => a.getAttribute("href"));
    assert.deepEqual(links, ["mailto:support@hungnghiepcungai.com", "mailto:support@hungnghiepcungai.com"]);
  } finally {
    cleanup();
  }
});

test("không hứa thay bên thứ ba: khối nào nhắc nhà cung cấp AI hay Zalo nhận nội dung đều nói họ xử lý theo điều khoản của họ", () => {
  render(<NoiDungChinhSach />);
  try {
    const main = screen.getByRole("main");
    // "không được lưu" (bị động, không chủ ngữ) đọc như hứa cả nhà cung cấp cũng không lưu.
    assert.doesNotMatch(main.textContent ?? "", /không được lưu/i);
    const blocks = Array.from(main.querySelectorAll("li, p")).map((el) => el.textContent ?? "");
    const aiBlocks = blocks.filter((text) => text.includes("Anthropic"));
    assert.equal(aiBlocks.length, 3, "Bé Thông, AI đọc giúp và sửa chữ phụ đề");
    for (const text of aiBlocks) assert.match(text, /theo điều khoản của nhà cung cấp đó/, text);
    const sttBlocks = blocks.filter((text) => text.includes("OpenAI"));
    assert.equal(sttBlocks.length, 1, "chuyển tiếng buổi học thành chữ");
    const [sttBlock] = sttBlocks;
    assert.ok(sttBlock);
    assert.match(sttBlock, /theo điều khoản của nhà cung cấp đó/);
    assert.match(
      sttBlock,
      /có thể gửi chữ của phụ đề \(không gửi tiếng\) tới một nhà cung cấp AI bên ngoài, Google, OpenAI hoặc Anthropic, để sửa lỗi chính tả và dấu câu/,
      "apps/stt gửi chữ bản chép tới nhà cung cấp của STT_CLEANUP_PROVIDER (gemini, openai hoặc anthropic)",
    );
    for (const nha of ["Google", "OpenAI", "Anthropic"]) assert.ok(sttBlock.includes(nha), `khối phụ đề nêu ${nha}`);
    assert.doesNotMatch(sttBlock, /luôn|không bao giờ|đã xoá/i, "bước sửa chữ có thể tắt, không hứa ngoài những gì chứng minh được");
    const zaloBlock = blocks.find((text) => text.includes("qua Zalo"));
    assert.ok(zaloBlock, "có khối tin nhắn Zalo");
    assert.match(zaloBlock, /theo điều khoản của Zalo/);
  } finally {
    cleanup();
  }
});

test("mục AI đọc giúp kể đủ dữ liệu gửi cho AI: đề, chữ, tệp, lần nộp, nộp muộn, cờ link ngoài", () => {
  render(<NoiDungChinhSach />);
  try {
    const muc = screen.getByRole("heading", { level: 2, name: "AI đọc giúp giảng viên" }).closest("section");
    const text = muc?.textContent ?? "";
    for (const y of ["đề bài", "phần chữ", "tệp", "lần nộp thứ mấy", "nộp muộn", "link ngoài"]) {
      assert.ok(text.includes(y), `thiếu "${y}" trong mục AI đọc giúp`);
    }
  } finally {
    cleanup();
  }
});

test("đã công bố ⇒ route /chinh-sach-quyen-rieng-tu hiện trang, không 404", () => {
  assert.equal(CHINH_SACH_CONG_BO, true);
  render(ChinhSachQuyenRiengTuPage());
  try {
    assert.ok(screen.getByRole("main"));
  } finally {
    cleanup();
  }
});

test("link từ trang buổi học (#ghi-hinh) trỏ đúng vào mục 'Ghi hình buổi học và phụ đề', có scroll-margin để không dính mép trên", () => {
  assert.equal(LINK_CHINH_SACH_GHI_HINH, "/chinh-sach-quyen-rieng-tu#ghi-hinh");
  render(<NoiDungChinhSach />);
  try {
    const dich = document.getElementById(new URL(LINK_CHINH_SACH_GHI_HINH, "http://x.test").hash.slice(1));
    assert.ok(dich !== null, "không có phần tử nào mang id của neo");
    assert.ok(within(dich).getByRole("heading", { level: 2, name: "Ghi hình buổi học và phụ đề" }));
    assert.match(dich.className, /\bscroll-mt-\d+\b/);
    assert.equal(document.querySelectorAll('[id="ghi-hinh"]').length, 1, "neo duy nhất");
  } finally {
    cleanup();
  }
});
