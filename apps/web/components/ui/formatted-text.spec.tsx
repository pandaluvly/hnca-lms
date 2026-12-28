/**
 * `FormattedText` (DR `.ai/DR-web-hoc-vien-v1.md` §9 D24/D25, Plan H task H2).
 *
 * Acceptance row H2 ("Không bao giờ hiển thị HTML thô / link `javascript:`" +
 * "Chữ thô giữ xuống dòng" + phần jsdom của "Đề bài + chữ đã nộp hiển thị có định dạng"):
 * `**a**` ⇒ `<strong>`; `- x`/`1. x` ⇒ `<li>`; hai dòng chữ thô ⇒ có `<br>`;
 * `<img src=x onerror=…>`/`<script>` ⇒ 0 phần tử `img`/`script` (chữ xung quanh vẫn hiện);
 * `[x](javascript:alert(1))` ⇒ không có `href` bắt đầu `javascript:` (nhưng `http`/`https`/`mailto`
 * VẪN đi qua); `# tiêu đề`/bảng ⇒ không sinh `h1`/`table`, chữ vẫn còn.
 *
 * Theo luật ở `.dely-dispatch/prompt-H2.md` ("Web tests"): chỉ `assert` trên SỐ hoặc CHUỖI
 * (`querySelectorAll(...).length`, `textContent`), KHÔNG BAO GIỜ so sánh một node/kết quả query
 * DOM với `null` — một assertion như vậy khi đỏ có thể làm `node:assert` cố in ra toàn bộ cây DOM
 * và treo máy (đã xảy ra thật trên repo này).
 */

import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, render } from "@testing-library/react";
import { FormattedText } from "./formatted-text.js";

function dungLen(text: string) {
  const { container } = render(<FormattedText text={text} />);
  return container;
}

test("**đậm** ⇒ <strong>, *nghiêng* ⇒ <em>", () => {
  const c = dungLen("**đậm** và *nghiêng*");
  try {
    assert.equal(c.querySelectorAll("strong").length, 1);
    assert.equal(c.querySelectorAll("em").length, 1);
    assert.match(c.textContent ?? "", /đậm/);
    assert.match(c.textContent ?? "", /nghiêng/);
  } finally {
    cleanup();
  }
});

test("danh sách chấm `- x` ⇒ <ul><li>, danh sách số `1. x` ⇒ <ol><li>", () => {
  const c = dungLen("- một\n- hai");
  try {
    assert.equal(c.querySelectorAll("ul").length, 1);
    assert.equal(c.querySelectorAll("ul li").length, 2);
  } finally {
    cleanup();
  }
  const c2 = dungLen("1. một\n2. hai");
  try {
    assert.equal(c2.querySelectorAll("ol").length, 1);
    assert.equal(c2.querySelectorAll("ol li").length, 2);
  } finally {
    cleanup();
  }
});

test("hai dòng chữ thô (xuống dòng đơn, KHÔNG dòng trống) ⇒ có <br> — remark-breaks", () => {
  const c = dungLen("dòng một\ndòng hai");
  try {
    assert.equal(c.querySelectorAll("br").length, 1);
    assert.match(c.textContent ?? "", /dòng một/);
    assert.match(c.textContent ?? "", /dòng hai/);
  } finally {
    cleanup();
  }
});

// Mutation quan sát được (ghi trong handoff): bỏ `remarkBreaks` khỏi `remarkPlugins` — chạy lại
// đúng test trên với plugin đã gỡ, `br` biến mất (Markdown chuẩn gộp xuống dòng đơn thành dấu cách).
// Không giữ bản mutant trong cây nguồn — chỉ ghi lại bằng chứng quan sát trong handoff.

test("HTML thô `<img onerror>` bị loại HOÀN TOÀN — 0 phần tử img, chữ xung quanh vẫn hiện", () => {
  const c = dungLen('trước <img src=x onerror=alert(1)> sau');
  try {
    assert.equal(c.querySelectorAll("img").length, 0);
    assert.match(c.textContent ?? "", /trước/);
    assert.match(c.textContent ?? "", /sau/);
  } finally {
    cleanup();
  }
});

test("HTML thô `<script>` bị loại HOÀN TOÀN — 0 phần tử script, không chạy, chữ xung quanh vẫn hiện", () => {
  const c = dungLen("trước <script>window.__x = 1;</script> sau");
  try {
    assert.equal(c.querySelectorAll("script").length, 0);
    assert.match(c.textContent ?? "", /trước/);
    assert.match(c.textContent ?? "", /sau/);
    assert.equal((globalThis as { __x?: number }).__x, undefined);
  } finally {
    cleanup();
  }
});

test("HTML thô dùng ĐÚNG thẻ nằm trong allowedElements (`<strong>`, `<a>`, `<em>`) vẫn KHÔNG được thành phần tử/thuộc tính thật", () => {
  // Review độc lập (job 9f82b21493cb) trên commit trước — FAIL: hai test `<img>`/`<script>` ở trên
  // chỉ canh được HTML thô dùng thẻ NẰM NGOÀI `allowedElements`. Bật `rehype-raw` MỘT MÌNH (giữ
  // nguyên `allowedElements`) đã đo là KHÔNG làm hai test đó đỏ — `img`/`script` vẫn bị lọc, nhưng lý
  // do là `allowedElements` lọc THEO TÊN THẺ, không phân biệt thẻ đó tới từ cú pháp Markdown thật hay
  // từ HTML thô được `rehype-raw` PARSE THÀNH phần tử. Tức hai test đó không canh được đúng cổng thật
  // (không lắp `rehype-raw`) — chúng tình cờ xanh nhờ MỘT cổng khác đứng phía sau.
  //
  // Test này chọn ba thẻ NẰM TRONG `ALLOWED_ELEMENTS`, kèm một thuộc tính `data-x` không ai kiểm.
  // Không lắp `rehype-raw` (đúng như component): raw HTML luôn hoá thành CHỮ THÔ hiện nguyên văn
  // (`mdast-util-to-hast` giữ nguyên chuỗi nguồn, `react-markdown` tự chuyển node `raw` còn sót thành
  // text — xem `formatted-text.tsx` phần "Vì sao AN TOÀN") — KHÔNG BAO GIỜ sinh phần tử `<strong>`/
  // `<a>`/`<em>` THẬT từ raw HTML, dù thẻ đó có nằm trong allowedElements hay không. Bật `rehype-raw`
  // (đã đo thủ công, không giữ trong cây nguồn — xem handoff) làm raw HTML được PARSE THẬT thành phần
  // tử trước khi `allowedElements` chạy; vì cả ba thẻ đều "hợp lệ" theo TÊN, chúng sống sót cùng
  // `data-x` — đúng lỗ hổng review nêu.
  const c = dungLen(
    'trước <strong data-x="1">chào</strong> · <a href="javascript:alert(1)" data-x="1">bấm</a> · <em data-x="1">nghiêng</em> sau',
  );
  try {
    assert.equal(c.querySelectorAll("strong[data-x]").length, 0);
    assert.equal(c.querySelectorAll("a[data-x]").length, 0);
    assert.equal(c.querySelectorAll("em[data-x]").length, 0);
    // D24 "chữ giữ lại" — chữ xung quanh VÀ chữ bên trong các thẻ raw HTML đó vẫn hiện (thành chữ
    // thô, không bị nuốt mất), chỉ riêng CẤU TRÚC phần tử/thuộc tính là không được sinh ra.
    assert.match(c.textContent ?? "", /trước/);
    assert.match(c.textContent ?? "", /chào/);
    assert.match(c.textContent ?? "", /bấm/);
    assert.match(c.textContent ?? "", /nghiêng/);
    assert.match(c.textContent ?? "", /sau/);
  } finally {
    cleanup();
  }
});

// Mutation quan sát được (ghi trong handoff, KHÔNG giữ trong cây nguồn): lắp `rehypePlugins={[rehypeRaw]}`
// MỘT MÌNH (giữ nguyên `allowedElements`) — reddens ĐÚNG test trên (cả 3 assertion querySelectorAll,
// `strong[data-x]`/`a[data-x]`/`em[data-x]` đều thành 1), KHÔNG làm đỏ hai test `<img>`/`<script>` ở
// trên (đúng như review nêu — hai test đó không phân biệt được mutation này).

test("link `javascript:` ⇒ href KHÔNG bắt đầu bằng `javascript:`", () => {
  const c = dungLen("[bấm vào đây](javascript:alert(1))");
  try {
    const links = c.querySelectorAll("a");
    assert.equal(links.length, 1);
    const href = links[0]?.getAttribute("href") ?? "";
    assert.equal(href.toLowerCase().startsWith("javascript:"), false);
  } finally {
    cleanup();
  }
});

// Mutation quan sát được (ghi trong handoff): thay `urlTransform={safeUrlTransform}` bằng KHÔNG
// truyền gì (dùng `defaultUrlTransform` mặc định của react-markdown) — test trên KHÔNG đỏ (vì
// `javascript:` vẫn nằm ngoài `safeProtocol` mặc định), nhưng test "chỉ cho http/https/mailto" dưới
// đây thì KHÔNG PHÂN BIỆT được — cổng thật là ba test dưới xác nhận CHỈ đúng ba giao thức đi qua.

test("link http/https/mailto ĐI QUA NGUYÊN VẸN (không bị chặn nhầm)", () => {
  const c = dungLen("[trang](https://example.test/x) · [gọi](http://example.test) · [mail](mailto:a@vi.test)");
  try {
    const hrefs = Array.from(c.querySelectorAll("a")).map((a) => a.getAttribute("href"));
    assert.deepEqual(hrefs, ["https://example.test/x", "http://example.test", "mailto:a@vi.test"]);
  } finally {
    cleanup();
  }
});

// Review remediation HINT (Minor) — D25 "mở tab mới với rel=\"noopener noreferrer nofollow\"" có
// CODE (`components.a` ở formatted-text.tsx) nhưng chưa có test nào canh: test "http/https/mailto đi
// qua" ở trên chỉ kiểm `href`, không kiểm `target`/`rel` — gỡ hẳn override `components.a` (quay về
// `<a>` mặc định của react-markdown, không `target`/`rel`) vẫn để MỌI test khác trong file này xanh.
test("link render qua ĐÚNG `target=\"_blank\"` và `rel=\"noopener noreferrer nofollow\"` (D25 chống lộ `document.referrer`/`window.opener`)", () => {
  const c = dungLen("[trang](https://example.test/x)");
  try {
    const links = c.querySelectorAll("a");
    assert.equal(links.length, 1);
    assert.equal(links[0]?.getAttribute("target"), "_blank");
    assert.equal(links[0]?.getAttribute("rel"), "noopener noreferrer nofollow");
  } finally {
    cleanup();
  }
});

test("giao thức KHÔNG nằm trong D25 (vd `data:`) cũng bị chặn — không chỉ riêng `javascript:`", () => {
  const c = dungLen("[x](data:text/html,<script>alert(1)</script>)");
  try {
    const links = c.querySelectorAll("a");
    assert.equal(links.length, 1);
    assert.equal(links[0]?.getAttribute("href"), "");
  } finally {
    cleanup();
  }
});

test("`# tiêu đề` ⇒ KHÔNG sinh <h1>, chữ 'tiêu đề' vẫn còn", () => {
  const c = dungLen("# Tiêu đề\n\nchữ dưới");
  try {
    assert.equal(c.querySelectorAll("h1, h2, h3, h4, h5, h6").length, 0);
    assert.match(c.textContent ?? "", /Tiêu đề/);
    assert.match(c.textContent ?? "", /chữ dưới/);
  } finally {
    cleanup();
  }
});

test("cú pháp bảng Markdown ⇒ KHÔNG sinh <table>", () => {
  const c = dungLen("| a | b |\n| --- | --- |\n| 1 | 2 |");
  try {
    assert.equal(c.querySelectorAll("table").length, 0);
  } finally {
    cleanup();
  }
});
