/**
 * `markdownToBaiDoc` và bộ mở rộng bài viết (`.ai/DC-thu-vien-pr5c-web-viet-bai.md` H1): markdown vào editor đi qua hàm lọc,
 * node ngoài schema không làm mất cả bài.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { Editor, type JSONContent } from "@tiptap/react";
import { boMoRongBaiViet, chuanHoaMarkdown, laLienKetHopLe, markdownToBaiDoc } from "./bai-viet-editor-doc.js";

const loai = (doc: JSONContent) => (doc.content ?? []).map((n) => n.type);
const toanBoNut = (n: JSONContent): JSONContent[] => [n, ...(n.content ?? []).flatMap(toanBoNut)];

test("H1 hạ thành H2; H2 và H3 giữ nguyên; H4 trở xuống thành đoạn chữ đậm", () => {
  const doc = markdownToBaiDoc("# Một\n\n## Hai\n\n### Ba\n\n#### Bốn\n\n##### Năm");
  const [h1, h2, h3, h4, h5] = doc.content ?? [];
  assert.deepEqual([h1?.type, h1?.attrs?.level], ["heading", 2]);
  assert.deepEqual([h2?.type, h2?.attrs?.level], ["heading", 2]);
  assert.deepEqual([h3?.type, h3?.attrs?.level], ["heading", 3]);
  for (const h of [h4, h5]) {
    assert.equal(h?.type, "paragraph");
    assert.deepEqual(h?.content?.[0]?.marks, [{ type: "bold" }]);
  }
  assert.equal(h4?.content?.[0]?.text, "Bốn");
});

test("HTML thô không thành phần tử: `<script>` và `<img onerror>` không còn trong tài liệu, chữ thường bên cạnh còn nguyên", () => {
  const doc = markdownToBaiDoc("<script>alert(1)</script>\n\nSau đó\n\n<img src=x onerror=alert(1)>\n\n<iframe src=\"https://x\"></iframe>");
  const json = JSON.stringify(doc);
  assert.doesNotMatch(json, /script|onerror|iframe|alert/);
  assert.match(json, /Sau đó/);
  assert.ok(toanBoNut(doc).every((n) => ["doc", "paragraph", "text"].includes(n.type ?? "")), `chỉ còn đoạn chữ: ${json}`);
});

test("link: https giữ; javascript:, data:, http thường và mailto bị bỏ thẻ link nhưng giữ chữ", () => {
  const doc = markdownToBaiDoc("[a](https://a.vn) [b](javascript:alert(1)) [c](data:text/html,x) [d](http://d.vn) [e](mailto:x@y.vn)");
  const nut = toanBoNut(doc).filter((n) => n.type === "text");
  const coLink = nut.filter((n) => n.marks?.some((m) => m.type === "link"));
  assert.deepEqual(coLink.map((n) => [n.text, n.marks?.[0]?.attrs?.href]), [["a", "https://a.vn"]]);
  assert.deepEqual(nut.map((n) => n.text), ["a", " ", "b", " ", "c", " ", "d", " ", "e"]);
  assert.equal(laLienKetHopLe("https://a.vn"), true);
  for (const s of ["javascript:alert(1)", "http://a.vn", "data:text/html,x", "https://", "//a.vn"]) assert.equal(laLienKetHopLe(s), false, s);
});

test("ảnh: chỉ `anh:<id>` giữ (kèm chú thích); ảnh địa chỉ ngoài thành đoạn chữ của chú thích", () => {
  const doc = markdownToBaiDoc("![Sơ đồ thư mục](anh:12)\n\n![](anh:13)\n\n![Ảnh ngoài](https://evil.example/x.png)");
  const [a, b, c] = doc.content ?? [];
  assert.deepEqual([a?.type, a?.attrs?.src, a?.attrs?.alt], ["image", "anh:12", "Sơ đồ thư mục"]);
  assert.deepEqual([b?.type, b?.attrs?.src, b?.attrs?.alt], ["image", "anh:13", ""]);
  assert.equal(c?.type, "paragraph");
  assert.equal(c?.content?.[0]?.text, "Ảnh ngoài");
});

test("khối `mermaid` giữ nguyên dạng khối code, không thành sơ đồ", () => {
  const doc = markdownToBaiDoc("```mermaid\ngraph TD; A-->B\n```");
  assert.equal(doc.content?.[0]?.type, "codeBlock");
  assert.equal(doc.content?.[0]?.attrs?.language, "mermaid");
  assert.match(chuanHoaMarkdown("```mermaid\ngraph TD; A-->B\n```"), /^```mermaid\ngraph TD; A-->B\n```$/);
});

test("markdown rỗng hoặc toàn thứ bị lọc vẫn ra một tài liệu hợp lệ có ít nhất một khối", () => {
  assert.deepEqual(loai(markdownToBaiDoc("")), ["paragraph"]);
  assert.ok((markdownToBaiDoc("![x](https://a/b.png)").content?.length ?? 0) >= 1);
});

test("khứ hồi markdown → doc → markdown giữ bảng, khối code, trích dẫn, đường kẻ, danh sách, ảnh `anh:<id>` kèm chú thích", () => {
  const md = [
    "## Mục thứ nhất",
    "",
    "Chữ **đậm**, *nghiêng*, ~~gạch~~ và [link](https://a.vn).",
    "",
    "| Cột A | Cột B |",
    "| --- | --- |",
    "| 1 | 2 |",
    "",
    "```text",
    "mẫu cho chép",
    "```",
    "",
    "> trích dẫn",
    "",
    "---",
    "",
    "- chấm một",
    "- chấm hai",
    "",
    "1. số một",
    "2. số hai",
    "",
    "![Sơ đồ thư mục chung](anh:12)",
  ].join("\n");
  const ra = chuanHoaMarkdown(md);
  for (const mau of [/^## Mục thứ nhất$/m, /\*\*đậm\*\*/, /\*nghiêng\*|_nghiêng_/, /~~gạch~~/, /\[link\]\(https:\/\/a\.vn\)/, /\| Cột A\s+\| Cột B\s+\|/, /\| 1\s+\| 2\s+\|/, /^```text\nmẫu cho chép\n```$/m, /^> trích dẫn$/m, /^---$/m, /^- chấm một$/m, /^1\. số một$/m, /^!\[Sơ đồ thư mục chung\]\(anh:12\)$/m]) {
    assert.match(ra, mau, `thiếu ${mau} trong:\n${ra}`);
  }
  assert.equal(chuanHoaMarkdown(ra), ra, "chuẩn hoá lần hai không đổi");
});

test("trình soạn: schema chặn H1 (không có nút, không tạo bằng lệnh) và chỉ nhận H2, H3", () => {
  const e = new Editor({ extensions: boMoRongBaiViet(), content: markdownToBaiDoc("Chữ") });
  try {
    assert.equal(e.can().toggleHeading({ level: 2 }), true);
    assert.equal(e.can().toggleHeading({ level: 3 }), true);
    assert.equal(e.can().toggleHeading({ level: 1 as 2 }), false);
    assert.equal(e.can().toggleHeading({ level: 4 as 2 }), false);
  } finally {
    e.destroy();
  }
});
