/**
 * Cấu hình schema + bộ khử node/mark ngoài tập con D24 cho ô soạn thảo TipTap (DR
 * `.ai/DR-web-hoc-vien-v1.md` §9 D26, Plan H task H3). Tách khỏi `SubmissionEditor.tsx` để dùng
 * được từ CẢ component React LẪN test thuần (không cần dựng DOM/React để kiểm sanitize).
 *
 * `Editor`/`getSchema`/`type JSONContent` import từ `@tiptap/react` (nó `export * from
 * "@tiptap/core"|"@tiptap/react.tsx:19`) chứ KHÔNG từ `@tiptap/core` trực tiếp — D26 chỉ duyệt
 * đúng bốn gói `@tiptap/react`, `@tiptap/pm`, `@tiptap/starter-kit`, `@tiptap/markdown`; thêm
 * `@tiptap/core` vào `package.json` sẽ là dependency ngoài danh sách (Forbidden scope).
 */

import { Editor, type JSONContent } from "@tiptap/react";
import { StarterKit } from "@tiptap/starter-kit";
import { Markdown } from "@tiptap/markdown";

/**
 * Tập con D24 áp cho SCHEMA của editor — KHÁC tập con D25 của `FormattedText` (hiển thị) ở đúng một
 * điểm: `FormattedText` còn nhận LIÊN KẾT (`http`/`https`/`mailto`, D24 "hiển thị thêm..."), ô soạn
 * thảo KHÔNG có nút chèn link (D26 thanh công cụ chỉ có Đậm/Nghiêng/hai loại danh sách) nên tắt hẳn
 * `link` — gõ tay một URL vẫn ra CHỮ THƯỜNG, không tự động thành thẻ `<a>`; `FormattedText` vẫn hiện
 * được link nếu ai gõ cú pháp `[chữ](url)` bằng tay (test H2 đã khoá hành vi đó, không phải việc của
 * component này).
 *
 * Tắt: `blockquote`, `code` (mark code trong dòng), `codeBlock`, `heading`, `horizontalRule`,
 * `strike`, `underline`, `link`, `trailingNode`. GIỮ mặc định (không khai ở đây): `document`, `text`,
 * `paragraph`, `hardBreak` (Enter/Shift+Enter, D26), `bold`, `italic`, `bulletList`/`orderedList`/
 * `listItem`/`listKeymap`, `dropcursor`/`gapcursor`/`undoRedo` (hạ tầng UX thuần, không sinh cú pháp
 * Markdown nào ngoài tập con).
 *
 * `trailingNode: false` — TẮT, KHÁC các extension UX thuần khác (`dropcursor`/`gapcursor`/`undoRedo`
 * vẫn giữ mặc định): `TrailingNode` tự chèn một đoạn văn RỖNG ngay sau danh sách/vài node block khác
 * (UX gốc: bấm bên dưới danh sách để thoát ra gõ chữ thường). Đo được lúc soạn task này: nó tạo ra
 * HAI đoạn văn rỗng cùng lúc (một trong `listItem` vừa bật, một do `TrailingNode` chèn ngay sau
 * `</ul>`) — mơ hồ đủ để việc gõ tiếp SAU KHI bật danh sách rơi vào SAI đoạn (ra ngoài danh sách thay
 * vì vào trong mục vừa tạo). Tắt hẳn để chỉ còn ĐÚNG MỘT đoạn văn rỗng sau mỗi lần bật danh sách —
 * không mất chức năng nào trong tập con D24 (danh sách vẫn thoát được bằng cách bấm nút Danh sách
 * chấm/số một lần nữa để tắt).
 */
export const SUBMISSION_EDITOR_EXTENSIONS = [
  StarterKit.configure({
    blockquote: false,
    code: false,
    codeBlock: false,
    heading: false,
    horizontalRule: false,
    strike: false,
    underline: false,
    link: false,
    trailingNode: false,
  }),
  Markdown,
];

/**
 * Một Editor KHÔNG GẮN VIEW, dùng làm "bộ dịch" Markdown ⇄ JSON dùng chung — KHÔNG phải editor
 * người dùng nhìn thấy (đó là `useEditor()` trong `SubmissionEditor.tsx`, view riêng, cùng
 * `SUBMISSION_EDITOR_EXTENSIONS` để hai bên cùng một schema). Tạo LƯỜI (module-level singleton,
 * dựng ở lần gọi đầu) — file này chỉ được nạp ở phía client (`SubmissionEditor.tsx` là
 * `next/dynamic(..., { ssr: false })`), nên `document` luôn có sẵn khi hàm dưới đây thật sự chạy.
 */
let codec: Editor | null = null;
function getCodec(): Editor {
  codec ??= new Editor({ extensions: SUBMISSION_EDITOR_EXTENSIONS, content: "" });
  return codec;
}

const ALLOWED_MARKS = new Set(["bold", "italic"]);

function keepMarks(marks: JSONContent["marks"]): JSONContent["marks"] | undefined {
  const kept = marks?.filter((m) => ALLOWED_MARKS.has(m.type));
  return kept !== undefined && kept.length > 0 ? kept : undefined;
}

/** Mọi phần tử là NỘI DUNG DÒNG (text/hardBreak) — quyết định một node lạ nên bọc lại thành một
 * đoạn văn (nội dung của nó vốn là chữ, vd `heading`/`codeBlock`) hay nối thẳng vào danh sách cha
 * (nội dung của nó đã là block, vd `blockquote` chứa các `paragraph` con). */
function isInlineContent(nodes: JSONContent[]): boolean {
  return nodes.every((n) => n.type === "text" || n.type === "hardBreak");
}

function sanitizeInline(nodes: JSONContent[] | undefined): JSONContent[] {
  const result: JSONContent[] = [];
  for (const node of nodes ?? []) {
    if (node.type === "text") {
      result.push({ ...node, marks: keepMarks(node.marks) });
      continue;
    }
    if (node.type === "hardBreak") {
      result.push(node);
      continue;
    }
    // Mark/node dòng lạ (vd `code` — mark code trong dòng đã tắt khỏi schema nhưng `marked` vẫn có
    // thể sinh token cho nó) — GIỮ CHỮ bên trong, bỏ thẻ bọc ngoài. Cùng nguyên tắc `unwrapDisallowed`
    // của `FormattedText` (`components/ui/formatted-text.tsx`), áp cho chiều NẠP thay vì HIỂN THỊ.
    if (Array.isArray(node.content)) result.push(...sanitizeInline(node.content));
  }
  return result;
}

function sanitizeListItem(item: JSONContent): JSONContent {
  return { ...item, content: sanitizeBlocks(item.content) };
}

/**
 * Khử một danh sách node CÙNG CẤP BLOCK (nội dung của `doc`/`listItem`) về đúng tập con D24.
 *
 * VÌ SAO CẦN HÀM NÀY, KHÔNG DÙNG THẲNG `editor.markdown.parse()`: `@tiptap/markdown` chỉ dịch cú
 * pháp Markdown sang JSON theo bảng token của `marked`, KHÔNG kiểm lại JSON đó với schema thật của
 * editor. Một dòng "# ghi chú" người dùng gõ NHƯ CHỮ THƯỜNG (nút `heading` đã tắt khỏi thanh công cụ,
 * không ai cố ý tạo tiêu đề) vẫn được `marked` dịch thành node `heading` thật; lúc NẠP LẠI JSON đó
 * vào editor, `createNodeFromContent` (`@tiptap/core`) tra schema, KHÔNG thấy node `heading` (đã tắt
 * ở `SUBMISSION_EDITOR_EXTENSIONS`), NÉM LỖI rồi **ÂM THẦM trả về TÀI LIỆU RỖNG** — không chỉ mất
 * định dạng, MẤT TRẮNG cả nháp/bài đang gõ dở. Đo được lúc soạn task này (mở lại trang với nháp bắt
 * đầu bằng "#" ⇒ ô soạn trống trơn). Hàm này khử TRƯỚC khi JSON chạm `setContent`, nên không bao giờ
 * đi tới nhánh ném lỗi đó: node lạ CÓ chữ bên trong thì giữ chữ (bọc paragraph nếu cần), node lạ
 * KHÔNG có chữ (vd `horizontalRule`) thì bỏ hẳn — không có gì để giữ.
 */
function sanitizeBlocks(nodes: JSONContent[] | undefined): JSONContent[] {
  const result: JSONContent[] = [];
  for (const node of nodes ?? []) {
    if (node.type === "paragraph") {
      result.push({ type: "paragraph", content: sanitizeInline(node.content) });
      continue;
    }
    if (node.type === "bulletList" || node.type === "orderedList") {
      result.push({ type: node.type, attrs: node.attrs, content: (node.content ?? []).map(sanitizeListItem) });
      continue;
    }
    // Node block lạ (heading/blockquote/codeBlock/horizontalRule/table/…) — UNWRAP.
    const content = node.content ?? [];
    if (content.length === 0) continue; // Không có chữ để giữ (vd horizontalRule) — bỏ hẳn.
    if (isInlineContent(content)) result.push({ type: "paragraph", content: sanitizeInline(content) });
    else result.push(...sanitizeBlocks(content));
  }
  return result;
}

/**
 * Điểm vào DUY NHẤT để nạp một chuỗi Markdown (nháp đọc từ server, D27) vào editor an toàn —
 * `SubmissionEditor.tsx` gọi hàm này thay vì tự `editor.commands.setContent(md, {contentType:
 * "markdown"})`. Tài liệu rỗng sau khi khử (mọi node đều bị bỏ, vd chuỗi toàn `---`) vẫn trả về MỘT
 * `paragraph` rỗng — `doc` không có `content` rỗng hoàn toàn là JSON không hợp lệ với schema
 * `Document` yêu cầu `block+`.
 */
export function markdownToSafeDoc(markdown: string): JSONContent {
  const parsed = getCodec().markdown!.parse(markdown) as JSONContent;
  const blocks = sanitizeBlocks(parsed.content);
  return { type: "doc", content: blocks.length > 0 ? blocks : [{ type: "paragraph" }] };
}
