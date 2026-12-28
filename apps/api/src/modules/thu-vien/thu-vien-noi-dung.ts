import { fromMarkdown } from "mdast-util-from-markdown";
import type { Nodes } from "mdast";

/**
 * Kiểm nội dung markdown của bài khi lưu (`.ai/DC-thu-vien-pr2-viet-duyet.md` H8). Dùng đúng họ parser mà trang đọc dùng
 * (`react-markdown` ⇒ `remark-parse` ⇒ `mdast-util-from-markdown`), nên thứ được coi là "thẻ HTML" hay "liên kết" ở đây
 * chính là thứ trang đọc thấy; mã nằm trong khối code hoặc code dòng không bị tính.
 */

export type LoaiLoiNoiDung = "html_tho" | "lien_ket_nguy_hiem" | "anh_nguy_hiem" | "anh_khong_hop_le";

export interface LoiNoiDung {
  /** Dòng (từ 1) trong `noi_dung_md` của chỗ sai. */
  dong: number;
  loai: LoaiLoiNoiDung;
}

export interface NguCanhAnh {
  baiId: bigint;
  /** Id (chuỗi số) các ảnh của CHÍNH bài này (`bai_viet_anh.id`). */
  anhIds: ReadonlySet<string>;
  /** Miền công khai của R2 (`https://…`, không có `/` cuối); `null` khi chưa cấu hình ⇒ chỉ nhận `anh:<id>`. */
  r2PublicBaseUrl: string | null;
}

export const TOI_DA_LOI_NOI_DUNG = 50;

const SCHEME_NGUY_HIEM = /^(javascript|data|vbscript):/i;
const HTML_THE_NGUY_HIEM = /<\s*\/?\s*(script|iframe|style)\b/i;
const HTML_SU_KIEN = /[\s"'/]on[a-z]+\s*=/i;
const ANH_TRONG_BAI = /^anh:([1-9][0-9]*)$/;
// Trình duyệt bỏ tab, xuống dòng và ký tự điều khiển trong scheme (`java\tscript:`): bỏ hết trước khi so.
// eslint-disable-next-line no-control-regex
const KY_TU_BO_QUA = /[\u0000- \u007f-\u009f\u200b-\u200d\u2060\ufeff]/g;

function coSchemeNguyHiem(url: string): boolean {
  return SCHEME_NGUY_HIEM.test(url.replace(KY_TU_BO_QUA, ""));
}

function dongCuaViTri(value: string, index: number, dongDau: number): number {
  let dem = 0;
  for (let i = 0; i < index; i += 1) if (value.charCodeAt(i) === 10) dem += 1;
  return dongDau + dem;
}

function anhThuocBai(url: string, ctx: NguCanhAnh): boolean {
  const trongBai = ANH_TRONG_BAI.exec(url);
  if (trongBai !== null) return ctx.anhIds.has(trongBai[1]!);
  if (ctx.r2PublicBaseUrl === null) return false;
  const tienTo = `${ctx.r2PublicBaseUrl}/thu-vien/anh/${ctx.baiId.toString()}/`;
  if (!url.startsWith(tienTo)) return false;
  const duoi = url.slice(tienTo.length);
  return duoi.length > 0 && !duoi.includes("/") && !duoi.includes("..") && !/[?#]/.test(duoi);
}

/** Trả danh sách chỗ sai (tối đa `TOI_DA_LOI_NOI_DUNG`), theo thứ tự dòng; rỗng = hợp lệ. */
export function kiemTraNoiDungMd(noiDungMd: string, ctx: NguCanhAnh): LoiNoiDung[] {
  const loi: LoiNoiDung[] = [];
  const cho = (dong: number, loai: LoaiLoiNoiDung) => {
    if (loi.length >= TOI_DA_LOI_NOI_DUNG) return;
    if (loi.some((x) => x.dong === dong && x.loai === loai)) return;
    loi.push({ dong, loai });
  };

  const goc = fromMarkdown(noiDungMd);
  const dinhNghia = new Map<string, string>();
  const duyetDinhNghia = (node: Nodes) => {
    if (node.type === "definition" && !dinhNghia.has(node.identifier)) dinhNghia.set(node.identifier, node.url);
    if ("children" in node) for (const con of node.children) duyetDinhNghia(con);
  };
  duyetDinhNghia(goc);

  const kiemAnh = (url: string, dong: number) => {
    if (coSchemeNguyHiem(url)) cho(dong, "anh_nguy_hiem");
    else if (!anhThuocBai(url, ctx)) cho(dong, "anh_khong_hop_le");
  };

  const duyet = (node: Nodes) => {
    const dong = node.position?.start.line ?? 1;
    switch (node.type) {
      case "html": {
        const the = HTML_THE_NGUY_HIEM.exec(node.value);
        if (the !== null) cho(dongCuaViTri(node.value, the.index, dong), "html_tho");
        else {
          const suKien = HTML_SU_KIEN.exec(node.value);
          if (suKien !== null) cho(dongCuaViTri(node.value, suKien.index, dong), "html_tho");
        }
        break;
      }
      case "link":
        if (coSchemeNguyHiem(node.url)) cho(dong, "lien_ket_nguy_hiem");
        break;
      case "definition":
        if (coSchemeNguyHiem(node.url)) cho(dong, "lien_ket_nguy_hiem");
        break;
      case "image":
        kiemAnh(node.url, dong);
        break;
      case "imageReference": {
        const url = dinhNghia.get(node.identifier);
        if (url !== undefined) kiemAnh(url, dong);
        break;
      }
      default:
        break;
    }
    if ("children" in node) for (const con of node.children) duyet(con);
  };
  duyet(goc);

  return loi.sort((a, b) => a.dong - b.dong);
}

const DAU_TIENG_VIET = /\p{M}/gu;

/** Slug không dấu từ tiêu đề; luôn khớp CHECK `chk_bai_viet_slug` (chữ thường, số, gạch nối giữa, ≤ 200). */
export function taoSlug(tieuDe: string): string {
  const slug = tieuDe
    .normalize("NFD")
    .replace(DAU_TIENG_VIET, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120)
    .replace(/-+$/g, "");
  return slug === "" ? "bai-viet" : slug;
}
