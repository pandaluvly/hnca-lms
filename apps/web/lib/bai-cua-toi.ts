/**
 * Hàm thuần của trang "Bài của tôi" (`.ai/DC-thu-vien-pr5c-web-viet-bai.md` H11–H13): nhãn trạng thái, tab, thứ tự, dòng phụ.
 */

import { formatDate, formatTime, GIO_VIET_NAM } from "./format";
import type { StatusBadge } from "./status";
import type { BaiCuaToiItem } from "./tai-lieu-viet";

/**
 * Nhãn trạng thái bài, danh sách đóng (tên cố định, `.ai/DESIGN-TOKENS.md` §3.1). `tu_choi` luôn là "Cần sửa", không bao giờ "Bị từ chối".
 */
export function nhanTrangThaiBai(bai: Pick<BaiCuaToiItem, "trang_thai" | "co_ban_sua">): StatusBadge {
  switch (bai.trang_thai) {
    case "nhap":
      return { label: "Nháp", tone: "neutral" };
    case "cho_duyet":
      return { label: "Chờ duyệt", tone: "primary" };
    case "da_dang":
      return bai.co_ban_sua ? { label: "Đã đăng · bản sửa chờ duyệt", tone: "primary" } : { label: "Đã đăng", tone: "success" };
    case "tu_choi":
      return { label: "Cần sửa", tone: "warning" };
    case "go":
      return { label: "Đã gỡ", tone: "neutral" };
  }
}

/**
 * Chip loại thông báo của mục Tài liệu, danh sách đóng (`.ai/DESIGN-TOKENS.md` §3.2, frame 571:6712). Loại thông báo khác không có chip (`null`).
 */
export function nhanThongBaoThuVien(type: string): StatusBadge | null {
  switch (type) {
    case "thu_vien_bai_can_sua":
      return { label: "Cần sửa", tone: "warning" };
    case "thu_vien_binh_luan":
      return { label: "Bình luận", tone: "primary" };
    case "thu_vien_bai_moi":
      return { label: "Bài mới", tone: "primary" };
    case "thu_vien_bai_duyet":
      return { label: "Đã đăng", tone: "success" };
    case "thu_vien_bai_go":
      return { label: "Đã gỡ", tone: "neutral" };
    default:
      return null;
  }
}

export type KhoaTab = "tat-ca" | "nhap" | "cho_duyet" | "da_dang" | "tu_choi";

export const TAB_BAI_CUA_TOI: readonly { readonly khoa: KhoaTab; readonly nhan: string }[] = [
  { khoa: "tat-ca", nhan: "Tất cả" },
  { khoa: "nhap", nhan: "Nháp" },
  { khoa: "cho_duyet", nhan: "Chờ duyệt" },
  { khoa: "da_dang", nhan: "Đã đăng" },
  { khoa: "tu_choi", nhan: "Cần sửa" },
];

/** Tab từ `?trang_thai=`; giá trị lạ hoặc `go` (chỉ hiện ở "Tất cả") ⇒ "Tất cả". */
export function tabHopLe(giaTri: string | null | undefined): KhoaTab {
  return TAB_BAI_CUA_TOI.find((t) => t.khoa === giaTri)?.khoa ?? "tat-ca";
}

/** Bài thuộc tab nào: bài `go` chỉ ở "Tất cả". */
export function thuocTab(bai: Pick<BaiCuaToiItem, "trang_thai">, tab: KhoaTab): boolean {
  return tab === "tat-ca" || bai.trang_thai === tab;
}

export function demTheoTab(bai: readonly Pick<BaiCuaToiItem, "trang_thai">[]): Readonly<Record<KhoaTab, number>> {
  const dem: Record<KhoaTab, number> = { "tat-ca": bai.length, nhap: 0, cho_duyet: 0, da_dang: 0, tu_choi: 0 };
  for (const b of bai) if (b.trang_thai !== "go") dem[b.trang_thai] += 1;
  return dem;
}

function hangSapXep(bai: Pick<BaiCuaToiItem, "trang_thai" | "co_ban_sua">): number {
  switch (bai.trang_thai) {
    case "tu_choi":
      return 0;
    case "nhap":
      return 1;
    case "cho_duyet":
      return 2;
    case "da_dang":
      return bai.co_ban_sua ? 3 : 4;
    case "go":
      return 5;
  }
}

/** Cần sửa, Nháp, Chờ duyệt, Đã đăng có bản sửa, Đã đăng, Đã gỡ; trong nhóm mới sửa trước. */
export function sapXepBaiCuaToi<T extends BaiCuaToiItem>(bai: readonly T[]): T[] {
  return [...bai].sort((a, b) => hangSapXep(a) - hangSapXep(b) || Date.parse(b.sua_luc) - Date.parse(a.sua_luc));
}

/** "19:42, 09/12/2026" theo giờ Việt Nam. */
function gioNgay(iso: string): string {
  return `${formatTime(iso, GIO_VIET_NAM)}, ${formatDate(iso, GIO_VIET_NAM)}`;
}

/** Dòng phụ dưới tiêu đề theo trạng thái. */
export function dongPhuBai(bai: BaiCuaToiItem): string {
  switch (bai.trang_thai) {
    case "tu_choi":
      return `Bị từ chối lúc ${gioNgay(bai.sua_luc)}`;
    case "nhap":
      return `Sửa lúc ${gioNgay(bai.sua_luc)}`;
    case "cho_duyet":
      return `Gửi lúc ${gioNgay(bai.sua_luc)}`;
    case "da_dang":
      if (bai.co_ban_sua) return "Bản đang hiện vẫn là bản cũ tới khi được duyệt";
      return bai.dang_luc === null ? "Đã đăng" : `Đăng ${formatDate(bai.dang_luc, GIO_VIET_NAM)}`;
    case "go":
      return bai.dang_luc === null ? "Không còn hiện ở mục Tài liệu" : `Đăng ${formatDate(bai.dang_luc, GIO_VIET_NAM)}, nay không còn hiện`;
  }
}

/** Lý do hiện thành khối: bài Cần sửa, hoặc bài đã đăng mà bản sửa vừa bị từ chối. */
export function lyDoCanSua(bai: BaiCuaToiItem): { readonly tieuDe: string; readonly noiDung: string } | null {
  if (bai.ly_do_tu_choi === null || bai.ly_do_tu_choi.trim() === "") return null;
  if (bai.trang_thai === "tu_choi") return { tieuDe: "Lý do cần sửa", noiDung: bai.ly_do_tu_choi };
  if (bai.trang_thai === "da_dang" && !bai.co_ban_sua) return { tieuDe: "Bản sửa gần nhất chưa được duyệt", noiDung: bai.ly_do_tu_choi };
  return null;
}
