/**
 * Bộ mở rộng Tiptap và hàm lọc markdown cho trình soạn bài viết của mục Tài liệu (`.ai/DC-thu-vien-pr5c-web-viet-bai.md` H1).
 * Tách khỏi component để dùng được cả ở test thuần (không cần dựng DOM) và ở trình soạn.
 *
 * Schema theo quy chuẩn bài viết (`.ai/QUY-CHUAN-BAI-VIET.md` §1): tiêu đề chỉ H2 và H3, danh sách, trích dẫn, khối code, bảng,
 * đường kẻ, ảnh, link `https://`. Không có nút tạo sơ đồ mermaid; khối `mermaid` đọc vào vẫn giữ nguyên dạng khối code.
 *
 * Markdown nạp vào editor đi qua `markdownToBaiDoc`, không nạp thẳng: `@tiptap/markdown` dịch theo bảng token của `marked`
 * mà không kiểm với schema, nên một node ngoài schema (tiêu đề H1, HTML thô) làm `setContent` âm thầm trả về tài liệu rỗng.
 */

import { Editor, type AnyExtension, type JSONContent } from "@tiptap/react";
import { StarterKit } from "@tiptap/starter-kit";
import { Markdown } from "@tiptap/markdown";
import { Image } from "@tiptap/extension-image";
import { Table, TableCell, TableHeader, TableRow } from "@tiptap/extension-table";

/** Địa chỉ link hợp lệ trong thân bài: chỉ `https://` (quy chuẩn 1.14). */
export function laLienKetHopLe(url: string): boolean {
  return /^https:\/\/\S+$/i.test(url.trim());
}

/** Ảnh trong thân bài trỏ `anh:<id>` tới ảnh của chính bài. */
const ANH_BAI = /^anh:\d{1,19}$/;

/** Ảnh có node block riêng; nội dung ngoài `anh:<id>` bị bỏ khi lọc. */
export const AnhBaiViet = Image.configure({ inline: false, allowBase64: false });

/** Bộ mở rộng dùng chung cho editor có view và bộ dịch markdown. Editor có view thêm node view của ảnh bằng `AnhBaiViet.extend`. */
export function boMoRongBaiViet(anh: AnyExtension = AnhBaiViet) {
  return [
    StarterKit.configure({
      heading: { levels: [2, 3] },
      underline: false,
      trailingNode: false,
      link: { openOnClick: false, autolink: false, linkOnPaste: false, isAllowedUri: (url: string) => laLienKetHopLe(url) },
    }),
    Table.configure({ resizable: false }),
    TableRow,
    TableHeader,
    TableCell,
    anh,
    Markdown,
  ];
}

let bo: Editor | null = null;
/** Editor không gắn view, làm "bộ dịch" markdown ⇄ JSON dùng chung; dựng lười ở lần gọi đầu. */
function boDich(): Editor {
  bo ??= new Editor({ extensions: boMoRongBaiViet(), content: "" });
  return bo;
}

const DAU_CHO_PHEP = new Set(["bold", "italic", "strike", "code", "link"]);

function giuDau(dau: JSONContent["marks"]): JSONContent["marks"] | undefined {
  const giu: NonNullable<JSONContent["marks"]> = [];
  for (const d of dau ?? []) {
    if (!DAU_CHO_PHEP.has(d.type)) continue;
    if (d.type === "link") {
      const href = typeof d.attrs?.href === "string" ? d.attrs.href : "";
      if (!laLienKetHopLe(href)) continue;
      giu.push({ type: "link", attrs: { href } });
      continue;
    }
    giu.push({ type: d.type });
  }
  return giu.length > 0 ? giu : undefined;
}

function laNoiDungDong(nut: readonly JSONContent[]): boolean {
  return nut.every((n) => n.type === "text" || n.type === "hardBreak");
}

function loiDong(nut: readonly JSONContent[] | undefined, themDam: boolean): JSONContent[] {
  const ra: JSONContent[] = [];
  for (const n of nut ?? []) {
    if (n.type === "text") {
      if (n.text === undefined || n.text === "") continue;
      const dau = giuDau(n.marks) ?? [];
      const tatCa = themDam && !dau.some((d) => d.type === "bold") ? [...dau, { type: "bold" }] : dau;
      ra.push({ type: "text", text: n.text, ...(tatCa.length > 0 ? { marks: tatCa } : {}) });
    } else if (n.type === "hardBreak") {
      ra.push({ type: "hardBreak" });
    } else if (Array.isArray(n.content)) {
      ra.push(...loiDong(n.content, themDam));
    }
  }
  return ra;
}

/** Chữ thuần của một node (gộp mọi chữ bên trong), dùng cho node lạ không có chỗ trong schema. */
function chuCuaNut(n: JSONContent): string {
  if (n.type === "text") return n.text ?? "";
  return (n.content ?? []).map(chuCuaNut).join(n.type === "paragraph" ? "" : " ");
}

function doanChu(chu: string): JSONContent[] {
  const gon = chu.trim();
  return gon === "" ? [] : [{ type: "paragraph", content: [{ type: "text", text: gon }] }];
}

function loiO(o: JSONContent): JSONContent {
  const khoi = loiKhoi(o.content, false);
  return { type: o.type, attrs: o.attrs?.align ? { align: o.attrs.align } : undefined, content: khoi.length > 0 ? khoi : [{ type: "paragraph" }] };
}

function loiBang(b: JSONContent): JSONContent[] {
  const hang = (b.content ?? [])
    .filter((h) => h.type === "tableRow")
    .map((h) => ({ type: "tableRow", content: (h.content ?? []).filter((o) => o.type === "tableCell" || o.type === "tableHeader").map(loiO) }))
    .filter((h) => h.content.length > 0);
  return hang.length === 0 ? [] : [{ type: "table", content: hang }];
}

/**
 * Lọc một danh sách node cùng cấp khối về schema bài viết. Node lạ có chữ ⇒ giữ chữ (bọc đoạn nếu cần); không có chữ ⇒ bỏ.
 * `trongDanhSach` giữ nguyên cấu trúc `listItem`; H1 ⇒ H2, H4 trở xuống ⇒ đoạn chữ đậm (quy chuẩn 1.3).
 */
function loiKhoi(nut: readonly JSONContent[] | undefined, trongDanhSach: boolean): JSONContent[] {
  const ra: JSONContent[] = [];
  for (const n of nut ?? []) {
    switch (n.type) {
      case "paragraph":
        ra.push({ type: "paragraph", content: loiDong(n.content, false) });
        break;
      case "heading": {
        const cap = typeof n.attrs?.level === "number" ? n.attrs.level : 2;
        if (cap <= 3) ra.push({ type: "heading", attrs: { level: cap <= 1 ? 2 : cap }, content: loiDong(n.content, false) });
        else ra.push({ type: "paragraph", content: loiDong(n.content, true) });
        break;
      }
      case "bulletList":
      case "orderedList":
        ra.push({
          type: n.type,
          ...(n.type === "orderedList" && typeof n.attrs?.start === "number" ? { attrs: { start: n.attrs.start } } : {}),
          content: (n.content ?? []).map((m) => ({ type: "listItem", content: loiKhoi(m.content, true) })).map((m) => (m.content.length > 0 ? m : { type: "listItem", content: [{ type: "paragraph" }] })),
        });
        break;
      case "blockquote": {
        const trong = loiKhoi(n.content, false);
        ra.push({ type: "blockquote", content: trong.length > 0 ? trong : [{ type: "paragraph" }] });
        break;
      }
      case "codeBlock": {
        const ngonNgu = typeof n.attrs?.language === "string" && /^[\w-]{1,30}$/.test(n.attrs.language) ? n.attrs.language : null;
        const chu = chuCuaNut(n);
        ra.push({ type: "codeBlock", attrs: { language: ngonNgu }, ...(chu === "" ? {} : { content: [{ type: "text", text: chu }] }) });
        break;
      }
      case "horizontalRule":
        ra.push({ type: "horizontalRule" });
        break;
      case "table":
        ra.push(...loiBang(n));
        break;
      case "image": {
        const src = typeof n.attrs?.src === "string" ? n.attrs.src : "";
        const alt = typeof n.attrs?.alt === "string" ? n.attrs.alt : "";
        if (!ANH_BAI.test(src)) {
          ra.push(...doanChu(alt));
          break;
        }
        ra.push({ type: "image", attrs: { src, alt, title: null } });
        break;
      }
      default: {
        const trong = n.content ?? [];
        if (trong.length === 0) {
          // Node lá lạ (vd HTML thô) mang chữ ở `text` hoặc `attrs`: giữ chữ để người viết thấy và sửa.
          const chu = typeof n.text === "string" ? n.text : typeof n.attrs?.html === "string" ? n.attrs.html : "";
          ra.push(...doanChu(chu));
        } else if (laNoiDungDong(trong)) ra.push({ type: "paragraph", content: loiDong(trong, false) });
        else ra.push(...loiKhoi(trong, trongDanhSach));
      }
    }
  }
  return ra;
}

/**
 * Đường vào duy nhất để nạp markdown vào editor bài viết. Tài liệu rỗng sau khi lọc vẫn trả một đoạn rỗng
 * (`doc` cần ít nhất một khối).
 */
export function markdownToBaiDoc(markdown: string): JSONContent {
  const phanTich = boDich().markdown!.parse(markdown) as JSONContent;
  const khoi = loiKhoi(phanTich.content, false);
  return { type: "doc", content: khoi.length > 0 ? khoi : [{ type: "paragraph" }] };
}

/** Markdown của một tài liệu đã lọc (dùng ở test khứ hồi và chỗ cần chuẩn hoá một chuỗi). */
export function chuanHoaMarkdown(markdown: string): string {
  const e = new Editor({ extensions: boMoRongBaiViet(), content: markdownToBaiDoc(markdown) });
  try {
    return e.getMarkdown().trim();
  } finally {
    e.destroy();
  }
}
