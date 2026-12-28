/**
 * `markdownToSafeDoc` (DR `.ai/DR-web-hoc-vien-v1.md` §9 D24/D26, Plan H task H3) — không cần DOM
 * (không import `@testing-library/react`), chỉ cần một `Editor` (`@tiptap/react` re-export
 * `@tiptap/core`) không gắn view để `.markdown.parse()`/`.commands.setContent()` chạy được.
 *
 * ── Bug đã đo lúc soạn task này (không phải giả định) ──
 * `editor.markdown.parse()` dịch Markdown sang JSON THEO BẢNG TOKEN CỦA `marked`, KHÔNG kiểm lại với
 * schema thật của editor. Một dòng "# ghi chú" gõ như CHỮ THƯỜNG (heading đã tắt khỏi
 * `SUBMISSION_EDITOR_EXTENSIONS`, không ai cố ý tạo tiêu đề) vẫn được `marked` dịch thành node
 * `heading` thật; nạp thẳng JSON đó vào `setContent` mà không qua `markdownToSafeDoc` thì
 * `createNodeFromContent` (`@tiptap/core`) tra schema, KHÔNG thấy `heading`, NÉM LỖI rồi ÂM THẦM trả
 * về TÀI LIỆU RỖNG (`createNodeFromContent.ts`: nhánh `catch` gọi lại chính nó với `content: ""`) —
 * MẤT TRẮNG cả nháp, không chỉ mất định dạng. Test "nội dung giống tiêu đề" dưới đây khoá đúng ca đó.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { Editor } from "@tiptap/react";
import { SUBMISSION_EDITOR_EXTENSIONS, markdownToSafeDoc } from "./submission-editor-doc.js";

function makeEditor(): Editor {
  return new Editor({ extensions: SUBMISSION_EDITOR_EXTENSIONS, content: "" });
}

test("markdown thường (đậm/danh sách chấm/số) khứ hồi đúng, không mất chữ", () => {
  const editor = makeEditor();
  try {
    const md = "Xin **chào**\n\n- a\n- b\n\n1. x\n2. y";
    editor.commands.setContent(markdownToSafeDoc(md));
    const out = editor.getMarkdown();
    assert.ok(out.includes("**chào**"), `thiếu đậm trong: ${out}`);
    assert.match(out, /^- a$/m, `thiếu danh sách chấm trong: ${out}`);
    assert.match(out, /^1\. x$/m, `thiếu danh sách số trong: ${out}`);
  } finally {
    editor.destroy();
  }
});

// Review remediation HINT (Minor) — D26 "phím tắt Ctrl/Cmd+B, Ctrl/Cmd+I do CHÍNH
// `@tiptap/extension-bold`/`-italic` đăng ký sẵn" chưa có test nào canh (xem docstring dài ở
// `SubmissionEditor.spec.tsx` giải thích vì sao mô phỏng PHÍM VẬT LÝ không đặt Ở ĐÓ được — jsdom
// không dịch được `KeyboardEvent` Ctrl+B qua tầng `handleKeyDown` của `EditorView` một cách ổn định).
// Test dưới đây dùng `Editor` KHÔNG GẮN VIEW (không cần bàn phím/DOM) để canh ĐÚNG PHẦN thuộc trách
// nhiệm của cấu hình editor NÀY: lệnh mà hai phím tắt đó gọi tới (`toggleBold`/`toggleItalic`) phải
// CÓ MẶT và DÙNG ĐƯỢC trên CHÍNH `SUBMISSION_EDITOR_EXTENSIONS` — tắt bold/italic trong
// `StarterKit.configure(...)` (cùng cách các node/mark khác trong file đó đã bị tắt, vd `strike`/
// `underline`) làm test này đỏ ngay ở `can()`.
test("lệnh `toggleBold`/`toggleItalic` (mà Ctrl/Cmd+B, Ctrl/Cmd+I của StarterKit gọi tới) có mặt và dùng được trên SUBMISSION_EDITOR_EXTENSIONS", () => {
  const editor = makeEditor();
  try {
    assert.equal(
      editor.can().toggleBold(),
      true,
      "toggleBold phải dùng được — Bold không bị tắt trong StarterKit.configure(...)",
    );
    assert.equal(
      editor.can().toggleItalic(),
      true,
      "toggleItalic phải dùng được — Italic không bị tắt trong StarterKit.configure(...)",
    );
    editor.commands.setContent(markdownToSafeDoc("chữ"));
    editor.commands.selectAll();
    editor.commands.toggleBold();
    assert.ok(editor.getMarkdown().includes("**chữ**"), `toggleBold phải sinh **…**: ${editor.getMarkdown()}`);
    editor.commands.toggleBold(); // tắt lại trước khi bật nghiêng, tránh lẫn ***…***
    editor.commands.toggleItalic();
    assert.ok(editor.getMarkdown().includes("*chữ*"), `toggleItalic phải sinh *…*: ${editor.getMarkdown()}`);
  } finally {
    editor.destroy();
  }
});

test("nội dung GIỐNG tiêu đề Markdown ('# ...') không làm MẤT TRẮNG tài liệu — giữ chữ, giữ đoạn kế", () => {
  const editor = makeEditor();
  try {
    editor.commands.setContent(markdownToSafeDoc("# ghi chú quan trọng\n\nđoạn kế tiếp vẫn còn"));
    const text = editor.getText();
    // KHẲNG ĐỊNH CÓ SỨC PHÂN BIỆT — mutant "dùng thẳng `editor.markdown.parse()`, bỏ qua
    // `markdownToSafeDoc`" cho `text` RỖNG HOÀN TOÀN ở đây (đã đo, xem docstring đầu file).
    assert.match(text, /ghi chú quan trọng/);
    assert.match(text, /đoạn kế tiếp vẫn còn/);
    // Markdown xuất ra không còn dấu `#` (không có node `heading` nào tồn tại trong schema).
    assert.equal(editor.getMarkdown().includes("#"), false);
  } finally {
    editor.destroy();
  }
});

test("HTML thô (vd <script>) bị bỏ, chữ bên cạnh vẫn giữ, không văng lỗi", () => {
  const editor = makeEditor();
  try {
    editor.commands.setContent(markdownToSafeDoc("<script>alert(1)</script>\n\nchữ giữ lại"));
    assert.match(editor.getText(), /chữ giữ lại/);
    assert.equal(editor.getHTML().includes("<script"), false);
  } finally {
    editor.destroy();
  }
});

test("cả tài liệu chỉ toàn cú pháp không có chữ (vd '---') → vẫn ra MỘT đoạn văn rỗng, không phải doc rỗng làm setContent vỡ", () => {
  const editor = makeEditor();
  try {
    // Không được ném lỗi — `doc` với `content: []` KHÔNG hợp lệ với schema `Document` (yêu cầu
    // `block+`); `markdownToSafeDoc` phải tự chèn một `paragraph` rỗng khi khử hết mọi node.
    assert.doesNotThrow(() => editor.commands.setContent(markdownToSafeDoc("---")));
    assert.equal(editor.getText(), "");
  } finally {
    editor.destroy();
  }
});
