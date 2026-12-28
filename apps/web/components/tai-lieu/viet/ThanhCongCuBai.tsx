"use client";

/**
 * Thanh công cụ của trình soạn bài viết (`.ai/DC-thu-vien-pr5c-web-viet-bai.md` H2).
 * Nhóm `role="toolbar"`, đi bằng phím mũi tên (roving tabindex): Tab vào một lần, Tab tiếp ra khỏi thanh. Mỗi nút có `aria-label`
 * tiếng Việt; nút bật/tắt có `aria-pressed`. Bấm chuột không cướp con trỏ khỏi vùng soạn (`mousedown` bị chặn).
 * Từ `sm`: mọi nút trên một dải canh giữa, các nhóm cách nhau bằng vạch dọc mảnh. Dưới `sm`: một hàng nút ưu tiên cùng nút "Thêm";
 * bấm "Thêm" thì các nút còn lại hiện thành một hàng nổi ngay trên thanh, thanh không xuống hai hàng.
 */

import { Fragment, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { Editor } from "@tiptap/react";
import { useEditorState } from "@tiptap/react";
import {
  Bold,
  Ellipsis,
  Heading2,
  Heading3,
  Image as ImageIcon,
  Italic,
  Link as LinkIcon,
  List,
  ListOrdered,
  Minus,
  Quote,
  SquareCode,
  Strikethrough,
  Table as TableIcon,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useTuSm } from "@/lib/use-tu-sm";
import { laLienKetHopLe } from "@/lib/bai-viet-editor-doc";
import { cn } from "@/lib/utils";

interface NutCongCu {
  readonly khoa: string;
  readonly nhan: string;
  readonly Icon: LucideIcon;
  /** `undefined` ⇒ nút hành động, không có trạng thái bật. */
  readonly bat?: boolean;
  /** Hiện ngay ở điện thoại. */
  readonly uuTien: boolean;
  readonly nhomMoi?: boolean;
  readonly chay: () => void;
}

const TRANG_THAI_TRONG = { h2: false, h3: false, dam: false, nghieng: false, gach: false, link: false, trichDan: false, cham: false, so: false, code: false, bang: false };

/** Nút icon phẳng: không viền, không nền; đang bật thì nền nhạt + viền và icon màu primary. */
const NUT =
  "inline-flex size-11 shrink-0 items-center justify-center rounded-[var(--radius)] border border-transparent text-foreground hover:bg-accent " +
  "aria-pressed:border-primary aria-pressed:bg-accent aria-pressed:text-primary disabled:cursor-not-allowed disabled:text-text-disabled disabled:hover:bg-transparent";

/** Vạch dọc ngăn hai nhóm nút (chỉ từ `sm`). */
function VachNhom() {
  return <span aria-hidden="true" className="mx-1 h-6 w-px shrink-0 bg-border-separator" />;
}

export function ThanhCongCuBai({
  editor,
  tat,
  onChonAnh,
}: {
  readonly editor: Editor | null;
  readonly tat: boolean;
  readonly onChonAnh: () => void;
}) {
  const tuSm = useTuSm();
  const [moThem, setMoThem] = useState(false);
  const [moLink, setMoLink] = useState(false);
  const [viTri, setViTri] = useState(0);
  const thanhRef = useRef<HTMLDivElement>(null);

  const trangThai = useEditorState({
    editor,
    selector: (ctx) => {
      const e = ctx.editor;
      return {
        h2: e?.isActive("heading", { level: 2 }) ?? false,
        h3: e?.isActive("heading", { level: 3 }) ?? false,
        dam: e?.isActive("bold") ?? false,
        nghieng: e?.isActive("italic") ?? false,
        gach: e?.isActive("strike") ?? false,
        link: e?.isActive("link") ?? false,
        trichDan: e?.isActive("blockquote") ?? false,
        cham: e?.isActive("bulletList") ?? false,
        so: e?.isActive("orderedList") ?? false,
        code: e?.isActive("codeBlock") ?? false,
        bang: e?.isActive("table") ?? false,
      };
    },
  }) ?? TRANG_THAI_TRONG;

  const lenh = () => editor?.chain().focus();
  const tatCa: NutCongCu[] = [
    { khoa: "h2", nhan: "Tiêu đề mục (H2)", Icon: Heading2, bat: trangThai.h2, uuTien: true, chay: () => void lenh()?.toggleHeading({ level: 2 }).run() },
    { khoa: "h3", nhan: "Tiêu đề mục con (H3)", Icon: Heading3, bat: trangThai.h3, uuTien: false, chay: () => void lenh()?.toggleHeading({ level: 3 }).run() },
    { khoa: "dam", nhan: "Đậm", Icon: Bold, bat: trangThai.dam, uuTien: true, nhomMoi: true, chay: () => void lenh()?.toggleBold().run() },
    { khoa: "nghieng", nhan: "Nghiêng", Icon: Italic, bat: trangThai.nghieng, uuTien: true, chay: () => void lenh()?.toggleItalic().run() },
    { khoa: "gach", nhan: "Gạch ngang chữ", Icon: Strikethrough, bat: trangThai.gach, uuTien: false, chay: () => void lenh()?.toggleStrike().run() },
    { khoa: "link", nhan: "Link", Icon: LinkIcon, bat: trangThai.link || moLink, uuTien: true, nhomMoi: true, chay: () => setMoLink((m) => !m) },
    { khoa: "trich-dan", nhan: "Trích dẫn", Icon: Quote, bat: trangThai.trichDan, uuTien: true, chay: () => void lenh()?.toggleBlockquote().run() },
    { khoa: "cham", nhan: "Danh sách chấm", Icon: List, bat: trangThai.cham, uuTien: true, chay: () => void lenh()?.toggleBulletList().run() },
    { khoa: "so", nhan: "Danh sách số", Icon: ListOrdered, bat: trangThai.so, uuTien: false, chay: () => void lenh()?.toggleOrderedList().run() },
    { khoa: "code", nhan: "Khối code", Icon: SquareCode, bat: trangThai.code, uuTien: false, nhomMoi: true, chay: () => void lenh()?.toggleCodeBlock().run() },
    {
      khoa: "bang",
      nhan: trangThai.bang ? "Xoá bảng" : "Chèn bảng",
      Icon: TableIcon,
      uuTien: false,
      chay: () => void (trangThai.bang ? lenh()?.deleteTable().run() : lenh()?.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()),
    },
    { khoa: "duong-ke", nhan: "Đường kẻ ngang", Icon: Minus, uuTien: false, chay: () => void lenh()?.setHorizontalRule().run() },
    { khoa: "anh", nhan: "Chèn ảnh", Icon: ImageIcon, uuTien: true, nhomMoi: true, chay: onChonAnh },
  ];

  const hienNgay = tuSm ? tatCa : tatCa.filter((n) => n.uuTien);
  const hangPhu = tuSm ? [] : tatCa.filter((n) => !n.uuTien);
  const soNut = hienNgay.length + 1 * Number(!tuSm) + hangPhu.length * Number(moThem);

  useEffect(() => {
    if (tuSm) setMoThem(false);
  }, [tuSm]);

  function diChuyen(e: KeyboardEvent<HTMLDivElement>) {
    if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(e.key)) return;
    const cacNut = Array.from(thanhRef.current?.querySelectorAll<HTMLButtonElement>("button[data-nut-thanh]") ?? []).filter((b) => !b.disabled);
    const hienTai = cacNut.findIndex((b) => b === document.activeElement);
    if (hienTai < 0) return;
    const toi = e.key === "Home" ? 0 : e.key === "End" ? cacNut.length - 1 : (hienTai + (e.key === "ArrowRight" ? 1 : cacNut.length - 1)) % cacNut.length;
    e.preventDefault();
    cacNut[toi]?.focus();
  }

  // Chỉ số roving theo thứ tự DOM: nút ưu tiên, nút "Thêm", rồi các nút phụ. Đúng một nút mang `tabIndex=0`.
  const dangChon = Math.min(viTri, Math.max(soNut - 1, 0));
  let chiSo = -1;
  const layChiSo = (): number => {
    chiSo += 1;
    return chiSo;
  };
  const veNut = (n: NutCongCu): ReactNode => {
    const i = layChiSo();
    const nut = (
      <button
        key={n.khoa}
        type="button"
        data-nut-thanh=""
        aria-label={n.nhan}
        aria-pressed={n.bat}
        disabled={tat || editor === null}
        tabIndex={i === dangChon ? 0 : -1}
        onFocus={() => setViTri(i)}
        onMouseDown={(e) => e.preventDefault()}
        onClick={n.chay}
        className={NUT}
      >
        <n.Icon aria-hidden="true" className="size-5" strokeWidth={1.8} />
      </button>
    );
    if (!tuSm || n.nhomMoi !== true) return nut;
    return (
      <Fragment key={n.khoa}>
        <VachNhom />
        {nut}
      </Fragment>
    );
  };

  const nutNgay = hienNgay.map(veNut);
  const iThem = tuSm ? -1 : layChiSo();
  const nutPhu = moThem ? hangPhu.map(veNut) : null;

  return (
    <div className={cn("flex gap-2", tuSm ? "flex-col" : "flex-col-reverse")}>
      <div
        ref={thanhRef}
        role="toolbar"
        aria-label="Định dạng bài viết"
        aria-orientation="horizontal"
        onKeyDown={diChuyen}
        className={cn("relative flex flex-nowrap items-center", tuSm ? "justify-center gap-1" : "justify-between")}
      >
        {nutNgay}
        {tuSm ? null : (
          <button
            type="button"
            data-nut-thanh=""
            aria-label="Thêm định dạng"
            aria-expanded={moThem}
            disabled={tat || editor === null}
            tabIndex={iThem === dangChon ? 0 : -1}
            onFocus={() => setViTri(iThem)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setMoThem((m) => !m)}
            className={NUT}
          >
            <Ellipsis aria-hidden="true" className="size-5" strokeWidth={1.8} />
          </button>
        )}
        {nutPhu === null ? null : (
          <div className="absolute inset-x-0 bottom-full flex flex-nowrap items-center justify-start gap-1 border-t border-border bg-card py-1">{nutPhu}</div>
        )}
      </div>
      {moLink && editor !== null ? <HopLink editor={editor} dong={() => setMoLink(false)} /> : null}
    </div>
  );
}

/** Ô nhập link (thay `window.prompt`): chỉ nhận `https://`. */
function HopLink({ editor, dong }: { readonly editor: Editor; readonly dong: () => void }) {
  const hienCo = (editor.getAttributes("link") as { href?: string }).href ?? "";
  const [href, setHref] = useState(hienCo);
  const [loi, setLoi] = useState<string | null>(null);
  const oNhap = useRef<HTMLInputElement>(null);
  useEffect(() => oNhap.current?.focus(), []);

  function chen() {
    const gon = href.trim();
    if (!laLienKetHopLe(gon)) {
      setLoi("Link chỉ nhận địa chỉ bắt đầu bằng https://");
      return;
    }
    const chuoi = editor.chain().focus();
    if (editor.state.selection.empty && !editor.isActive("link")) {
      chuoi.insertContent({ type: "text", text: gon, marks: [{ type: "link", attrs: { href: gon } }] }).run();
    } else {
      chuoi.extendMarkRange("link").setLink({ href: gon }).run();
    }
    dong();
  }

  return (
    <div role="group" aria-label="Chèn link" className="flex flex-col gap-2 rounded-[var(--radius)] border border-border bg-card p-3 sm:flex-row sm:items-end">
      <Input
        label="Địa chỉ link"
        hint="Bắt đầu bằng https://"
        error={loi ?? undefined}
        value={href}
        inputMode="url"
        ref={oNhap}
        className="flex-1"
        onChange={(e) => {
          setHref(e.target.value);
          setLoi(null);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            chen();
          }
          if (e.key === "Escape") {
            e.stopPropagation();
            dong();
          }
        }}
      />
      <div className="flex gap-2">
        <Button variant="primary" size="md" onClick={chen}>Chèn link</Button>
        {hienCo === "" ? null : (
          <Button
            variant="secondary"
            onClick={() => {
              editor.chain().focus().extendMarkRange("link").unsetLink().run();
              dong();
            }}
          >
            Gỡ link
          </Button>
        )}
        <Button variant="ghost" onClick={dong}>Đóng</Button>
      </div>
    </div>
  );
}
