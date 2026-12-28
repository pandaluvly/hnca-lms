"use client";

/**
 * Ô soạn thảo kiểu Word cho form nộp bài (DR `.ai/DR-web-hoc-vien-v1.md` §9 D26, Plan H task H3) —
 * thay `<textarea>` chữ thô cũ ở `AssignmentSection.tsx`. TipTap v3 giới hạn đúng tập con D24 (đoạn
 * văn, xuống dòng, đậm, nghiêng, danh sách chấm/số — schema tắt bớt khai ở
 * `lib/submission-editor-doc.ts`), xuất/nhập MARKDOWN qua `@tiptap/markdown`, không bao giờ xuất
 * HTML ra ngoài (`onChangeMarkdown` luôn nhận `editor.getMarkdown()`, không có nhánh nào gọi
 * `getHTML()`).
 *
 * Component này KHÔNG tự gọi API nháp — `AssignmentSection` (chỗ gọi DUY NHẤT) sở hữu toàn bộ vòng
 * đời tải/lưu nháp (D27); ở đây chỉ có state của CHÍNH cái editor và một `onChangeMarkdown` báo lên
 * mỗi khi tài liệu đổi (cha dùng để: (1) tính "có nội dung chưa" cho nút Nộp, (2) hẹn giờ tự lưu 2s).
 *
 * `initialMarkdown` chỉ đọc LÚC DỰNG (`useState` lười, không phải `useEffect` đồng bộ lại) — CÙNG
 * KHUÔN "đổi `key` để reset" đã dùng cho `<input type="file">` ở `AssignmentSection.tsx`: sau khi
 * nộp bài thành công, cha đổi `key` của `<SubmissionEditor>` (kèm `initialMarkdown=""`) để buộc
 * React GỠ HẲN VÀ DỰNG LẠI editor rỗng — không có state React nào của TipTap sống sót được nếu
 * không remount hẳn (bản thân ProseMirror giữ state riêng ngoài React, `useEffect` cập nhật lại
 * `content` giữa chừng rất dễ đấu tranh với con trỏ người dùng đang gõ).
 *
 * Thanh công cụ (D26): Đậm/Nghiêng/hai loại danh sách, nút có nhãn + `aria-pressed` (đọc được bằng
 * trình đọc màn hình), phím tắt Ctrl/Cmd+B và Ctrl/Cmd+I do CHÍNH `@tiptap/extension-bold`/
 * `-italic` đăng ký sẵn (không cần code thêm). Enter/Shift+Enter (đoạn mới/xuống dòng) là hành vi
 * mặc định của `paragraph`/`hardBreak` — không cần cấu hình.
 *
 * Nút toolbar KHÔNG dùng chung `components/ui/button.tsx` — impact analysis (`mcp__gitnexus__impact`
 * trên `Button`) trả **CRITICAL** vì primitive đó có 14 nơi gọi trực tiếp/gián tiếp; sửa file dùng
 * chung chỉ để thêm một kích cỡ nút vuông 44×44 không đáng đổi lấy rủi ro đó khi component này có thể
 * tự vẽ nút bằng ĐÚNG token đã duyệt (`bg-secondary`/`text-secondary-foreground`/`hover:bg-accent`/
 * `--radius`) — cùng cách `AssignmentSection.tsx` đã tự vẽ nút "Chọn file" (label đóng vai nút) thay
 * vì ép `Button` phải hiểu một dạng control nó chưa hỗ trợ.
 */

import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import { Bold, Italic, List, ListOrdered } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { SUBMISSION_EDITOR_EXTENSIONS, markdownToSafeDoc } from "@/lib/submission-editor-doc";

function ToolbarButton({
  label,
  active,
  disabled,
  onClick,
  children,
}: {
  readonly label: string;
  readonly active: boolean;
  readonly disabled: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      // Đo được lúc soạn task này: bấm một `<button>` mặc định CƯỚP FOCUS khỏi vùng soạn thảo, và
      // `editor.chain().focus()` trong `onClick` KHÔNG khôi phục đúng vị trí con trỏ cũ khi trình
      // duyệt/jsdom phải "click lại để lấy focus" ở bước gõ TIẾP THEO (định vị theo toạ độ chuột —
      // jsdom không có layout thật nên định vị SAI VỊ TRÍ, gõ tiếp bị chèn nhầm chỗ). Chặn NGAY ở
      // `mousedown` (trước khi trình duyệt kịp đổi focus) là cách chuẩn của mọi thanh công cụ rich
      // text — focus không bao giờ rời khỏi ô soạn thảo, `onClick` chỉ còn việc toggle định dạng.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className="inline-flex size-11 items-center justify-center rounded-[var(--radius)] border border-input bg-secondary text-secondary-foreground hover:bg-accent aria-pressed:bg-accent aria-pressed:text-foreground disabled:cursor-not-allowed disabled:border-border-disabled disabled:bg-surface-disabled disabled:text-text-on-disabled disabled:aria-pressed:bg-surface-disabled disabled:aria-pressed:text-text-on-disabled"
    >
      {children}
    </button>
  );
}

export function SubmissionEditor({
  initialMarkdown,
  disabled,
  onChangeMarkdown,
}: {
  /** Markdown nạp SẴN lúc dựng (nháp đã tải, D27 "mở trang ⇒ nạp vào ô soạn") — `""` khi chưa có
   * nháp. Đi qua `markdownToSafeDoc` TRƯỚC khi thành `content` của editor — không bao giờ nạp thẳng
   * chuỗi markdown qua `contentType: "markdown"` (xem lý do ở `lib/submission-editor-doc.ts`: node
   * lạ trong JSON thô có thể làm TOÀN BỘ tài liệu bị nạp thành RỖNG). */
  readonly initialMarkdown: string;
  readonly disabled: boolean;
  /** Gọi mỗi khi tài liệu đổi, với Markdown ĐÃ TRIM — không bao giờ với HTML. */
  readonly onChangeMarkdown: (markdown: string) => void;
}) {
  const [initialDoc] = useState(() => markdownToSafeDoc(initialMarkdown));

  const editor = useEditor({
    // Component này CHỈ mount ở phía client (`AssignmentSection.tsx` nạp nó qua
    // `next/dynamic(..., { ssr: false })`, D26 "tách gói") — không có rủi ro lệch hydrate SSR/CSR
    // mà giá trị mặc định của `useEditor` (né bằng cách trì hoãn dựng) phải phòng.
    immediatelyRender: true,
    extensions: SUBMISSION_EDITOR_EXTENSIONS,
    content: initialDoc,
    editable: !disabled,
    editorProps: {
      attributes: {
        "aria-label": "Nội dung bài làm",
        // D30 (`.ai/DR-web-hoc-vien-v1.md` §10) — đo được 12/09 tối: cây a11y KHÔNG thấy
        // `contenteditable` này là một ô nhập (thiếu role). ProseMirror không tự gắn hai thuộc tính
        // này — khai TƯỜNG MINH, không trông cậy hành vi mặc định của `contenteditable`.
        role: "textbox",
        "aria-multiline": "true",
        // KHÔNG `focus:outline-none` — DESIGN-TOKENS §5 cấm bỏ outline focus mà không thay bằng
        // vòng khác; vòng `:focus-visible` toàn cục (`globals.css`) đã tự áp cho MỌI phần tử focus
        // được, kể cả `contenteditable`, không cần khai riêng ở đây.
        class:
          "min-h-24 w-full rounded-[var(--radius)] border border-input bg-card px-3 py-2 kieu-than text-foreground max-md:text-base [&_p]:my-1 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5",
      },
    },
    onUpdate: ({ editor: e }) => onChangeMarkdown(e.getMarkdown().trim()),
  });

  // `disabled` đổi SAU khi editor đã dựng (vd đang gửi bài, D26/D27 "lưu lỗi không chặn nộp" nhưng
  // NỘP thì phải khoá ô soạn như mọi input khác của form) — đặt tường minh thay vì trông cậy
  // `useEditor` tự đồng bộ lại `editable` mỗi lần re-render (chỉ `content`/`extensions` chắc chắn
  // CHỈ áp dụng lúc dựng; `editable` không nằm trong tài liệu "áp dụng lại mỗi lần" của bản này).
  //
  // Review remediation H5 (Blocking, `.ai/DR-web-hoc-vien-v1.md` §10 D30) — `setEditable(editable,
  // emitUpdate)` NHẬN THAM SỐ THỨ HAI, mặc định `true`: `@tiptap/core` (`Editor.ts`) phát sự kiện
  // `update` khi đổi `editable` TRỪ KHI gọi tường minh với `false`. Bản trước gọi
  // `editor.setEditable(!disabled)` (không tham số hai) ⇒ MỖI LẦN `disabled` đổi (đặc biệt lúc bấm
  // "Nộp bài": `dangGui=true` ⇒ `chanThaoTac=true` ⇒ editor bị khoá) đều bắn `onUpdate` ⇒
  // `onChangeMarkdown` ⇒ `AssignmentSection.tsx::scheduleAutosave` ĐẶT LẠI một hẹn giờ tự lưu 2 giây
  // MỚI ngay giữa lúc `guiBai` đang nộp bài — đúng lúc `guiBai` vừa huỷ hẹn giờ cũ và xoá
  // `pendingLatestRef` (D30 "huỷ hẹn giờ tự lưu, bỏ bản chờ gửi"). Hẹn giờ "sống lại" này có thể bắn
  // một `PUT` nháp SAU khi `POST` nộp bài đã xong (đúng dạng "nháp ma" mà D29/D30 phải chặn) — đo
  // được ở review độc lập (probe jsdom): `PUT | POST | PUT` khi có PUT khác đang bay lúc bấm nộp,
  // hoặc `POST | PUT` khi `POST` chạy chậm (> 2 giây). Đổi `editable` KHÔNG BAO GIỜ tự nó làm nội
  // dung tài liệu đổi (chỉ khoá/mở khả năng gõ) — không có lý do gì để nó phát `update`. Truyền
  // THẲNG `false` chặn đứng nguồn phát sinh này tại gốc.
  useEffect(() => {
    if (editor && editor.isEditable === disabled) editor.setEditable(!disabled, false);
  }, [editor, disabled]);

  const toolbarState = useEditorState({
    editor,
    selector: (ctx) =>
      ctx.editor
        ? {
            bold: ctx.editor.isActive("bold"),
            italic: ctx.editor.isActive("italic"),
            bulletList: ctx.editor.isActive("bulletList"),
            orderedList: ctx.editor.isActive("orderedList"),
          }
        : { bold: false, italic: false, bulletList: false, orderedList: false },
  });

  return (
    <div className="space-y-1.5">
      <div role="toolbar" aria-label="Định dạng bài làm" className="flex flex-wrap gap-1.5">
        <ToolbarButton
          label="Đậm"
          active={toolbarState.bold}
          disabled={disabled}
          onClick={() => editor?.chain().focus().toggleBold().run()}
        >
          <Bold aria-hidden="true" className="size-4" />
        </ToolbarButton>
        <ToolbarButton
          label="Nghiêng"
          active={toolbarState.italic}
          disabled={disabled}
          onClick={() => editor?.chain().focus().toggleItalic().run()}
        >
          <Italic aria-hidden="true" className="size-4" />
        </ToolbarButton>
        <ToolbarButton
          label="Danh sách chấm"
          active={toolbarState.bulletList}
          disabled={disabled}
          onClick={() => editor?.chain().focus().toggleBulletList().run()}
        >
          <List aria-hidden="true" className="size-4" />
        </ToolbarButton>
        <ToolbarButton
          label="Danh sách số"
          active={toolbarState.orderedList}
          disabled={disabled}
          onClick={() => editor?.chain().focus().toggleOrderedList().run()}
        >
          <ListOrdered aria-hidden="true" className="size-4" />
        </ToolbarButton>
      </div>
      <EditorContent editor={editor} />
    </div>
  );
}
