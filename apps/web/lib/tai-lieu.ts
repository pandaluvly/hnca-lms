/**
 * Mục Tài liệu — phần đọc (`.ai/DC-thu-vien-pr5a-web-doc.md`). Hằng số và hàm thuần dùng chung cho danh sách và trang đọc.
 */

import { formatDate, GIO_VIET_NAM } from "./format";

/** Nhóm bài, danh sách đóng của API (`.ai/DR-thu-vien-tai-lieu.md` §5) theo thứ tự hiện. */
const NHOM_BAI = [
  { slug: "lam-viec-voi-ai", label: "Làm việc với AI hằng ngày" },
  { slug: "noi-dung-thuong-hieu", label: "Viết nội dung và giọng thương hiệu" },
  { slug: "tai-lieu-tro-ly", label: "Tài liệu nội bộ và trợ lý AI" },
  { slug: "khach-hang", label: "Khách hàng và review" },
  { slug: "giao-viec", label: "Giao việc và bàn giao" },
  { slug: "van-hanh", label: "Vận hành và nhân sự" },
  { slug: "ky-thuat", label: "Case study kỹ thuật" },
  { slug: "nen-tang", label: "Kiến thức nền tảng" },
  { slug: "tra-cuu", label: "Tra cứu" },
  { slug: "chia-se", label: "Chia sẻ từ học viên" },
] as const;

/** Nhóm của video buổi mentor: bản đọc chưa có video nên không đặt thành chip lọc, nhưng bài thuộc nhóm này vẫn có nhãn. */
const NHOM_VIDEO = { slug: "buoi-mentor", label: "Buổi mentor" } as const;

export const NHOM_LOC: readonly { readonly slug: string; readonly label: string }[] = NHOM_BAI;

/** `slug` nhóm hợp lệ để lọc; giá trị lạ trong URL (`?nhom=`) ⇒ `null`, danh sách coi như "Tất cả". */
export function nhomHopLe(slug: string | null | undefined): string | null {
  return NHOM_BAI.find((n) => n.slug === slug)?.slug ?? null;
}

/** Nhãn nhóm theo slug; `null` khi bài chưa có nhóm hoặc nhóm lạ. */
export function nhomLabel(slug: string | null): string | null {
  if (slug === null) return null;
  return [...NHOM_BAI, NHOM_VIDEO].find((n) => n.slug === slug)?.label ?? null;
}

/** Số thứ tự màu `color/category/*` của bìa tự dựng theo nhóm. Không có `1` (amber: chữ trắng trên nền đó chỉ 3,37:1). */
export type MauBia = 2 | 3 | 4 | 5 | 6 | 7 | 8;

const MAU_BIA_THEO_NHOM: Readonly<Record<string, MauBia>> = {
  "lam-viec-voi-ai": 5,
  "noi-dung-thuong-hieu": 3,
  "tai-lieu-tro-ly": 6,
  "ky-thuat": 7,
  "giao-viec": 4,
  "van-hanh": 2,
};

/** Nhóm không có màu riêng (và bài không nhóm) dùng chung màu `8`. */
export function mauBia(nhom: string | null): MauBia {
  return (nhom === null ? undefined : MAU_BIA_THEO_NHOM[nhom]) ?? 8;
}

/** Mã bài hiển thị trên bìa: bỏ khoảng trắng hai đầu; rỗng hoặc `null`/`undefined` ⇒ `null` (bìa không vẽ mã). */
export function maBiaHopLe(ma: string | null | undefined): string | null {
  const gon = ma?.trim() ?? "";
  return gon === "" ? null : gon;
}

/** Ngày đăng "26/11/2026" theo giờ Việt Nam. */
export function ngayDang(iso: string): string {
  return formatDate(iso, GIO_VIET_NAM);
}

/** Hai chữ cái cho ảnh đại diện: chữ đầu của từ đầu và từ cuối ("Lê Hoàng Nam" ⇒ "LN"). */
export function chuCaiTen(hoTen: string): string {
  const tu = hoTen.trim().split(/\s+/).filter((t) => t !== "");
  if (tu.length === 0) return "";
  const dau = Array.from(tu[0]!)[0] ?? "";
  const cuoi = tu.length > 1 ? (Array.from(tu[tu.length - 1]!)[0] ?? "") : "";
  return `${dau}${cuoi}`.toLocaleUpperCase("vi-VN");
}

const TU_MOI_PHUT = 200;

/** Số phút đọc ước tính theo số từ của thân bài (không đếm mã trong khối code), tối thiểu 1. */
export function soPhutDoc(markdown: string): number {
  const chu = markdown.replace(/```[\s\S]*?```/g, " ").replace(/[#>*_`|~-]/g, " ");
  const soTu = chu.split(/\s+/).filter((t) => t !== "").length;
  return Math.max(1, Math.round(soTu / TU_MOI_PHUT));
}

export interface MucLuc {
  readonly id: string;
  readonly tieu_de: string;
}

/** Bỏ dấu, chữ thường, nối bằng "-" — dùng làm `id` của tiêu đề. */
function slugMuc(tieuDe: string): string {
  return tieuDe
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/đ/gi, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Chữ thuần của một dòng tiêu đề markdown: bỏ đậm/nghiêng/code/link. */
function chuThuan(dong: string): string {
  return dong
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`~]/g, "")
    .trim();
}

/** `id` cho một tiêu đề: `slugMuc` của chữ, trùng với `id` đã cấp thì thêm `-2`, `-3`…; ghi `id` mới vào `daCap`. */
function capIdMuc(tieuDe: string, daCap: Set<string>): string {
  const goc = slugMuc(tieuDe);
  if (goc === "") return "";
  let id = goc;
  for (let n = 2; daCap.has(id); n += 1) id = `${goc}-${n}`;
  daCap.add(id);
  return id;
}

/** Các dòng tiêu đề `#` và `##` theo thứ tự trong bài (bỏ qua dòng nằm trong khối code); trang đọc vẽ cả hai thành `h2` có `id`. */
function dongTieuDe(markdown: string): { readonly soDong: number; readonly cap: number; readonly chu: string }[] {
  const ket: { soDong: number; cap: number; chu: string }[] = [];
  let trongKhoiCode = false;
  for (const [i, dong] of markdown.split(/\r?\n/).entries()) {
    if (/^\s*(```|~~~)/.test(dong)) {
      trongKhoiCode = !trongKhoiCode;
      continue;
    }
    if (trongKhoiCode) continue;
    const m = /^(#{1,2})\s+(.+?)\s*#*\s*$/.exec(dong);
    if (m !== null) ket.push({ soDong: i + 1, cap: m[1]!.length, chu: chuThuan(m[2]!) });
  }
  return ket;
}

/**
 * `id` của từng tiêu đề trong một đoạn markdown, theo số dòng (đếm từ 1) — chữ tiêu đề lấy cùng một cách với mục lục.
 * Các `id` này được ghi vào `daCap` để đoạn đứng sau cấp tiếp, không trùng.
 */
export function idTieuDeTheoDong(markdown: string, daCap: Set<string>): ReadonlyMap<number, string> {
  const ket = new Map<number, string>();
  for (const { soDong, chu } of dongTieuDe(markdown)) {
    const id = capIdMuc(chu, daCap);
    if (id !== "") ket.set(soDong, id);
  }
  return ket;
}

/** Danh sách mục `##` của bài, `id` khớp `id` của tiêu đề trên trang đọc. */
export function mucLucTuMarkdown(markdown: string): MucLuc[] {
  const ket: MucLuc[] = [];
  const daCap = new Set<string>();
  for (const { cap, chu } of dongTieuDe(markdown)) {
    const id = capIdMuc(chu, daCap);
    if (cap === 2 && id !== "") ket.push({ id, tieu_de: chu });
  }
  return ket;
}

const ANH_REF = /^anh:(\d{1,19})$/;

/**
 * Địa chỉ ảnh cho `src` của markdown. Chỉ `anh:<id>` có trong mảng `anh` của CHÍNH bài này mới ra URL; mọi giá trị khác
 * (ảnh của bài khác, địa chỉ ngoài, giao thức lạ) ⇒ `null`, nơi vẽ hiện chú thích chữ.
 */
export function urlAnhCuaBai(src: string, anh: readonly { readonly id: string; readonly url: string }[]): string | null {
  const m = ANH_REF.exec(src);
  if (m === null) return null;
  return anh.find((a) => a.id === m[1])?.url ?? null;
}

const LIEN_KET_AN_TOAN = /^(?:https?|mailto):/i;

/** Liên kết cho `href`: chỉ `http`, `https`, `mailto`; còn lại ⇒ chuỗi rỗng. */
export function hrefAnToan(url: string): string {
  return LIEN_KET_AN_TOAN.test(url) ? url : "";
}

/** Một đoạn thân bài: markdown thường, hoặc khối lời kể có tên người kể. */
export type DoanBai =
  | { readonly loai: "md"; readonly md: string }
  | { readonly loai: "ke"; readonly nguoi: string; readonly md: string };

const MO_LOI_KE = /^([^\n:.!?,;]{2,60}?) kể:(?:[ \t]+([\s\S]*))?$/;
const DONG_LOI_KE = /^Hết phần [^\n]{1,60} kể\.?$/;

/** Cắt thân bài thành các "đơn vị" cách nhau bởi dòng trống; khối code rào ``` hoặc ~~~ luôn là một đơn vị, dòng trống trong đó không cắt. */
function donViMarkdown(markdown: string): string[] {
  const ra: string[] = [];
  let dem: string[] = [];
  let trongRao = false;
  const chot = () => {
    if (dem.length > 0) ra.push(dem.join("\n"));
    dem = [];
  };
  for (const dong of markdown.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(dong)) trongRao = !trongRao;
    if (!trongRao && dong.trim() === "") {
      chot();
      continue;
    }
    dem.push(dong);
  }
  chot();
  return ra;
}

/**
 * Tách khối lời kể theo quy ước của bộ bài: đoạn mở "<Tên> kể:" (chữ kể có thể nằm cùng dòng) và đoạn đóng "Hết phần <tên> kể.".
 * Chỉ có đoạn mở mà không có đoạn đóng phía sau thì KHÔNG thành khối (giữ nguyên là đoạn thường). Đoạn mở nằm trong khối code
 * hay có dấu câu trước chữ "kể:" (câu văn, không phải tên) không tính. Trong khối, đoạn nào cũng mở đầu bằng cùng "<Tên> kể:" thì bỏ phần đó.
 */
export function tachLoiKe(markdown: string): DoanBai[] {
  const dv = donViMarkdown(markdown);
  const ra: DoanBai[] = [];
  let thuong: string[] = [];
  const xaThuong = () => {
    if (thuong.length > 0) ra.push({ loai: "md", md: thuong.join("\n\n") });
    thuong = [];
  };
  let i = 0;
  while (i < dv.length) {
    const m = MO_LOI_KE.exec(dv[i]!.trim());
    const dong = m === null ? -1 : dv.findIndex((u, j) => j > i && DONG_LOI_KE.test(u.trim()));
    if (m === null || dong === -1) {
      thuong.push(dv[i]!);
      i += 1;
      continue;
    }
    const nguoi = m[1]!.trim();
    const dauKe = `${nguoi} kể:`;
    const noiDung = [(m[2] ?? "").trim(), ...dv.slice(i + 1, dong).map((u) => (u.trim().startsWith(dauKe) ? u.trim().slice(dauKe.length).trim() : u))].filter((u) => u !== "");
    xaThuong();
    ra.push({ loai: "ke", nguoi, md: noiDung.join("\n\n") });
    i = dong + 1;
  }
  xaThuong();
  return ra;
}

/** Tác giả để gợi ý theo dõi: bỏ chính mình và người đã theo dõi. */
export function goiYTheoDoi<T extends { readonly id: string; readonly dang_theo_doi: boolean }>(tacGia: readonly T[], meId: number | null): T[] {
  return tacGia.filter((t) => !t.dang_theo_doi && (meId === null || String(meId) !== t.id));
}

/** Dòng phụ của tab Đang theo dõi; chưa biết số người đang theo dõi thì không ghi số. */
export function dongPhuDangTheoDoi(soDangTheoDoi: number): string {
  return soDangTheoDoi > 0 ? `Bài mới của ${soDangTheoDoi} người anh/chị theo dõi · mới nhất trước` : "Bài mới của những người anh/chị theo dõi · mới nhất trước";
}
