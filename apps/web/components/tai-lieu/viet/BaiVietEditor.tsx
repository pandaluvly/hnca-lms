"use client";

/**
 * Vùng soạn thân bài (`.ai/DC-thu-vien-pr5c-web-viet-bai.md` H1–H4): Tiptap v3, nhập và xuất markdown, không bao giờ xuất HTML.
 * Component không gọi API; ảnh dán, thả hay chọn được báo lên `onChonAnh`, cha tải rồi gọi `chenAnh` qua tay cầm.
 * `markdownBanDau` chỉ đọc lúc dựng, như `SubmissionEditor`: đổi bài thì cha đổi `key`.
 *
 * Thanh công cụ: cha truyền `noiThanhCongCu` ⇒ từ `sm` thanh dựng vào chỗ đó (dải dính dưới đầu trang trình soạn), dưới `sm` thanh dính
 * đáy màn hình, nằm trên tab dưới và bám mép trên bàn phím ảo. Không truyền ⇒ thanh dính ngay trên vùng soạn.
 */

import { useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { createPortal } from "react-dom";
import type { ImageOptions } from "@tiptap/extension-image";
import { EditorContent, ReactNodeViewRenderer, useEditor } from "@tiptap/react";
import { AnhBaiViet, boMoRongBaiViet, markdownToBaiDoc } from "@/lib/bai-viet-editor-doc";
import { useTuSm } from "@/lib/use-tu-sm";
import { AnhTrongBai } from "./AnhTrongBai";
import { ThanhCongCuBai } from "./ThanhCongCuBai";

export interface TayCamEditor {
  /** Đưa con trỏ vào ô chú thích của ảnh đầu tiên chưa có chú thích; `false` khi không còn ảnh nào thiếu. */
  focusAnhThieu(): boolean;
  focusDau(): void;
  chenAnh(anh: { readonly id: string }): void;
}

/** Thân bài như trang giấy: không khung viền, không nền riêng. */
const DINH_DANG_THAN =
  "min-h-64 w-full py-1 kieu-reading-body text-foreground " +
  "[&_p]:my-3 [&_h2]:mt-6 [&_h2]:mb-3 [&_h2]:kieu-reading-h2 [&_h3]:mt-5 [&_h3]:mb-2 [&_h3]:kieu-reading-h3 " +
  "[&_ul]:my-3 [&_ul]:list-disc [&_ul]:pl-6 [&_ol]:my-3 [&_ol]:list-decimal [&_ol]:pl-6 [&_li]:my-1 " +
  "[&_blockquote]:my-3 [&_blockquote]:border-l-4 [&_blockquote]:border-border-separator [&_blockquote]:pl-4 [&_blockquote]:text-text-secondary " +
  "[&_pre]:my-4 [&_pre]:overflow-x-auto [&_pre]:rounded-[var(--radius)] [&_pre]:bg-surface-sunken [&_pre]:p-4 [&_pre]:kieu-body-admin " +
  "[&_hr]:my-6 [&_hr]:border-0 [&_hr]:border-t [&_hr]:border-border-separator " +
  "[&_a]:text-primary [&_a]:underline [&_code]:rounded-[var(--hnca-radius-menu-item)] [&_code]:bg-surface-sunken [&_code]:px-1 " +
  "[&_table]:my-4 [&_table]:w-full [&_table]:border-collapse [&_th]:border [&_th]:border-border-separator [&_th]:bg-surface-sunken [&_th]:px-3 [&_th]:py-2 [&_th]:text-left " +
  "[&_td]:border [&_td]:border-border-separator [&_td]:px-3 [&_td]:py-2 [&_.selectedCell]:bg-surface-selected";

/** Khoảng che đáy (px) của bàn phím ảo theo `visualViewport`; `null` khi bàn phím đóng hoặc trình duyệt không có `visualViewport`. */
function useBanPhimChe(): number | null {
  const [che, setChe] = useState<number | null>(null);
  useEffect(() => {
    const vv = window.visualViewport;
    if (vv === null || vv === undefined) return;
    const doChe = () => {
      const phan = Math.round(window.innerHeight - (vv.height + vv.offsetTop));
      setChe(phan > 0 ? phan : null);
    };
    doChe();
    vv.addEventListener("resize", doChe);
    vv.addEventListener("scroll", doChe);
    return () => {
      vv.removeEventListener("resize", doChe);
      vv.removeEventListener("scroll", doChe);
    };
  }, []);
  return che;
}

/** Thanh công cụ của điện thoại: dính đáy, trên tab dưới; bàn phím mở thì bám ngay mép trên bàn phím. */
function ThanhDay({ children }: { readonly children: ReactNode }) {
  const che = useBanPhimChe();
  return (
    <div
      data-thanh-day=""
      className="fixed inset-x-0 bottom-[calc(var(--bottom-nav-height)+env(safe-area-inset-bottom))] z-[var(--z-sticky)] border-t border-border bg-card px-2 py-1"
      style={che === null ? undefined : { bottom: `${che}px` }}
    >
      {children}
    </div>
  );
}

export function BaiVietEditor({
  ref,
  noiThanhCongCu,
  markdownBanDau,
  chiDoc,
  layUrlAnh,
  onDoiMarkdown,
  onChonAnh,
}: {
  readonly ref?: Ref<TayCamEditor>;
  /** Chỗ dựng thanh công cụ từ `sm`; `null` ⇒ chỗ chưa gắn vào DOM, chưa dựng thanh. */
  readonly noiThanhCongCu?: HTMLElement | null;
  readonly markdownBanDau: string;
  readonly chiDoc: boolean;
  readonly layUrlAnh: (src: string) => string | null;
  readonly onDoiMarkdown: (markdown: string) => void;
  readonly onChonAnh: (tep: File) => void;
}) {
  const [docBanDau] = useState(() => markdownToBaiDoc(markdownBanDau));
  const layUrlRef = useRef(layUrlAnh);
  layUrlRef.current = layUrlAnh;
  const onChonAnhRef = useRef(onChonAnh);
  onChonAnhRef.current = onChonAnh;
  const onDoiRef = useRef(onDoiMarkdown);
  onDoiRef.current = onDoiMarkdown;
  const oChonTep = useRef<HTMLInputElement>(null);
  const khungRef = useRef<HTMLDivElement>(null);
  const tuSm = useTuSm();

  const boMoRong = useMemo(() => {
    const anh = AnhBaiViet.extend({
      addOptions() {
        return { ...(this.parent?.() as ImageOptions), layUrl: (src: string) => layUrlRef.current(src) };
      },
      addNodeView() {
        return ReactNodeViewRenderer(AnhTrongBai);
      },
    });
    return boMoRongBaiViet(anh);
  }, []);

  const editor = useEditor({
    immediatelyRender: true,
    extensions: boMoRong,
    content: docBanDau,
    editable: !chiDoc,
    editorProps: {
      attributes: {
        "aria-label": "Nội dung bài viết",
        role: "textbox",
        "aria-multiline": "true",
        class: DINH_DANG_THAN,
      },
      handlePaste: (_view, event) => {
        const tep = Array.from(event.clipboardData?.files ?? []).find((f) => f.type.startsWith("image/"));
        if (tep === undefined) return false;
        event.preventDefault();
        onChonAnhRef.current(tep);
        return true;
      },
      handleDrop: (_view, event, _slice, daDiChuyen) => {
        if (daDiChuyen) return false;
        const tep = Array.from(event.dataTransfer?.files ?? []).find((f) => f.type.startsWith("image/"));
        if (tep === undefined) return false;
        event.preventDefault();
        onChonAnhRef.current(tep);
        return true;
      },
    },
    onUpdate: ({ editor: e }) => onDoiRef.current(e.getMarkdown().trim()),
  });

  // `emitUpdate = false`: đổi chế độ chỉ-đọc không được tính là người viết vừa sửa chữ (sẽ kích tự lưu).
  useEffect(() => {
    if (editor && editor.isEditable === chiDoc) editor.setEditable(!chiDoc, false);
  }, [editor, chiDoc]);

  useImperativeHandle(
    ref,
    () => ({
      focusAnhThieu: () => {
        const o = khungRef.current?.querySelector<HTMLInputElement>("[data-thieu-chu-thich] input[data-chu-thich-anh]");
        if (o === null || o === undefined) return false;
        o.scrollIntoView?.({ block: "center" });
        o.focus();
        return true;
      },
      focusDau: () => void editor?.chain().focus("start").run(),
      chenAnh: (anh) => void editor?.chain().focus().insertContent({ type: "image", attrs: { src: `anh:${anh.id}`, alt: "" } }).run(),
    }),
    [editor],
  );

  const thanh = <ThanhCongCuBai editor={editor} tat={chiDoc} onChonAnh={() => oChonTep.current?.click()} />;
  let vungThanh: ReactNode;
  if (noiThanhCongCu === undefined) {
    vungThanh = <div className="sticky z-[var(--z-sticky)] bg-background py-2 max-sm:bottom-0 sm:top-0 max-sm:order-last">{thanh}</div>;
  } else if (!tuSm) {
    vungThanh = <ThanhDay>{thanh}</ThanhDay>;
  } else {
    vungThanh = noiThanhCongCu === null ? null : createPortal(thanh, noiThanhCongCu);
  }

  return (
    <div ref={khungRef} className="flex flex-col gap-3">
      {vungThanh}
      <input
        ref={oChonTep}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/gif"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          const tep = e.target.files?.[0];
          e.target.value = "";
          if (tep !== undefined) onChonAnhRef.current(tep);
        }}
      />
      <EditorContent editor={editor} />
    </div>
  );
}
