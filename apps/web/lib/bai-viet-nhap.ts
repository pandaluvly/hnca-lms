/**
 * Bản nháp giữ trên máy khi chưa lưu được lên server (`.ai/DC-thu-vien-pr5c-web-viet-bai.md` H6). Khoá theo bài:
 * `hnca.baiviet.nhap.<id>` hoặc `hnca.baiviet.nhap.moi` cho bài chưa có id. Không lưu ảnh, chỉ chữ và mốc giờ.
 */

export interface NhapCucBo {
  readonly tieu_de: string;
  readonly phu_de: string;
  readonly noi_dung_md: string;
  readonly nhom: string | null;
  readonly goi_y_hoi_be_thong: string;
  /** Mốc giờ (ms từ epoch) của lần sửa cuối trên máy này. */
  readonly luc: number;
}

function khoaNhap(id: string | null): string {
  return `hnca.baiviet.nhap.${id ?? "moi"}`;
}

function laNhap(v: unknown): v is NhapCucBo {
  if (typeof v !== "object" || v === null) return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.tieu_de === "string" &&
    typeof o.phu_de === "string" &&
    typeof o.noi_dung_md === "string" &&
    (o.nhom === null || typeof o.nhom === "string") &&
    typeof o.goi_y_hoi_be_thong === "string" &&
    typeof o.luc === "number" &&
    Number.isFinite(o.luc)
  );
}

/** Kho cục bộ của trình duyệt, hoặc `null` khi bị chặn (chế độ riêng tư, tắt lưu trữ). */
export function khoCucBo(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function docNhap(kho: Storage | null, id: string | null): NhapCucBo | null {
  if (kho === null) return null;
  try {
    const tho = kho.getItem(khoaNhap(id));
    if (tho === null) return null;
    const v: unknown = JSON.parse(tho);
    return laNhap(v) ? v : null;
  } catch {
    return null;
  }
}

/** Ghi nháp; kho đầy hoặc bị chặn thì bỏ qua, trả `false`. */
export function ghiNhap(kho: Storage | null, id: string | null, nhap: NhapCucBo): boolean {
  if (kho === null) return false;
  try {
    kho.setItem(khoaNhap(id), JSON.stringify(nhap));
    return true;
  } catch {
    return false;
  }
}

export function xoaNhapCucBo(kho: Storage | null, id: string | null): void {
  try {
    kho?.removeItem(khoaNhap(id));
  } catch {
    // Kho bị chặn thì không có gì để xoá.
  }
}
