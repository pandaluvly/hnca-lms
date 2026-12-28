/**
 * Client API viết bài của mục Tài liệu (`.ai/DC-thu-vien-pr5c-web-viet-bai.md` H16). Kiểu khớp
 * `apps/api/src/modules/thu-vien/thu-vien-viet.types.ts` (ngày giờ đi qua JSON thành chuỗi ISO).
 */

import { z } from "zod";
import { ApiError, isAbortError, requestJson } from "./api";

const TRANG_THAI_BAI = ["nhap", "cho_duyet", "da_dang", "tu_choi", "go"] as const;

const baiCuaToiItemSchema = z.object({
  id: z.string(),
  slug: z.string(),
  tieu_de: z.string(),
  phu_de: z.string().nullable(),
  nhom: z.string().nullable(),
  trang_thai: z.enum(TRANG_THAI_BAI),
  co_ban_sua: z.boolean(),
  ly_do_tu_choi: z.string().nullable(),
  ly_do_go: z.string().nullable(),
  la_bai_doi: z.boolean(),
  dang_luc: z.string().nullable(),
  sua_luc: z.string(),
});
export type BaiCuaToiItem = z.infer<typeof baiCuaToiItemSchema>;

/** Một dòng của `GET /v1/thu-vien/cua-toi`: item kèm số thích và số bình luận chưa xoá. */
const baiCuaToiDongSchema = baiCuaToiItemSchema.extend({ so_thich: z.number().int().optional(), so_binh_luan: z.number().int().optional() });
export type BaiCuaToiDong = z.infer<typeof baiCuaToiDongSchema>;

const baiCuaToiDetailSchema = baiCuaToiItemSchema.extend({
  noi_dung_md: z.string(),
  goi_y_hoi_be_thong: z.string().nullable(),
  ban_sua: z.object({ tieu_de: z.string().nullable(), phu_de: z.string().nullable(), noi_dung_md: z.string().nullable() }).nullable(),
  anh: z.array(z.object({ id: z.string(), url: z.string() })),
  anh_bia: z.object({ id: z.string(), url: z.string() }).nullable(),
});
export type BaiCuaToiDetail = z.infer<typeof baiCuaToiDetailSchema>;

const danhSachSchema = z.object({ success: z.literal(true), data: z.array(baiCuaToiDongSchema) });
const chiTietSchema = z.object({ success: z.literal(true), data: baiCuaToiDetailSchema });
const xoaSchema = z.object({ success: z.literal(true), data: z.object({ id: z.string() }) });
const urlAnhSchema = z.object({
  success: z.literal(true),
  data: z.object({ anh_id: z.string(), upload_url: z.string(), content_type: z.string(), expires_at: z.string(), max_size_bytes: z.number() }),
});
const anhDaTaiSchema = z.object({ success: z.literal(true), data: z.object({ id: z.string(), url: z.string() }) });

const GOC = "/v1/thu-vien";

/** Trường gửi lên khi tạo hoặc sửa; chỉ gửi trường đã đổi (bài đã đăng của học viên không được gửi `nhom`, `goi_y_hoi_be_thong`). */
export interface TruongBai {
  tieu_de?: string;
  phu_de?: string | null;
  nhom?: string | null;
  noi_dung_md?: string;
  goi_y_hoi_be_thong?: string | null;
  /** Id ảnh của bài làm ảnh bìa; `null` bỏ ảnh bìa. */
  anh_bia_id?: string | null;
}

export async function getBaiCuaToi(): Promise<BaiCuaToiDong[]> {
  return (await requestJson(`${GOC}/cua-toi`, "GET", danhSachSchema)).data;
}

export async function getBanCuaToi(id: string): Promise<BaiCuaToiDetail> {
  return (await requestJson(`${GOC}/bai/${encodeURIComponent(id)}/ban-cua-toi`, "GET", chiTietSchema)).data;
}

export async function taoNhapBai(truong: TruongBai & { tieu_de: string }): Promise<BaiCuaToiDetail> {
  return (await requestJson(`${GOC}/bai`, "POST", chiTietSchema, { ...truong })).data;
}

export async function suaBai(id: string, truong: TruongBai): Promise<BaiCuaToiDetail> {
  return (await requestJson(`${GOC}/bai/${encodeURIComponent(id)}`, "PATCH", chiTietSchema, { ...truong })).data;
}

export async function guiBai(id: string): Promise<BaiCuaToiDetail> {
  return (await requestJson(`${GOC}/bai/${encodeURIComponent(id)}/gui`, "POST", chiTietSchema)).data;
}

export async function xoaNhapBai(id: string): Promise<void> {
  await requestJson(`${GOC}/bai/${encodeURIComponent(id)}`, "DELETE", xoaSchema);
}

// --- Ảnh --------------------------------------------------------------------------------------

/** Ảnh học viên được tải: jpg, png, webp, gif, tối đa 5 MB (quy chuẩn 1.15; API vẫn là chốt). */
const ANH_MIME_HOC_VIEN = ["image/jpeg", "image/png", "image/webp", "image/gif"] as const;
const ANH_TOI_DA_BYTE = 5 * 1024 * 1024;

/** Lý do một tệp không tải lên được (kiểm ở máy trước khi gọi API), hoặc `null` khi hợp lệ. */
export function lyDoAnhKhongHopLe(tep: { readonly type: string; readonly size: number }): string | null {
  if (!(ANH_MIME_HOC_VIEN as readonly string[]).includes(tep.type)) return "Chỉ nhận ảnh JPG, PNG, WEBP, GIF.";
  if (tep.size <= 0) return "Tệp ảnh rỗng.";
  if (tep.size > ANH_TOI_DA_BYTE) return "Ảnh tối đa 5 MB.";
  return null;
}

const ANH_BIA_MIME = ["image/jpeg", "image/png", "image/webp"] as const;

/** Lý do một tệp không làm ảnh bìa được (kiểm ở máy trước khi gọi API), hoặc `null` khi hợp lệ. */
export function lyDoAnhBiaKhongHopLe(tep: { readonly type: string; readonly size: number }): string | null {
  if (!(ANH_BIA_MIME as readonly string[]).includes(tep.type) || tep.size <= 0) return "Ảnh bìa chỉ nhận JPG, PNG, WEBP.";
  if (tep.size > ANH_TOI_DA_BYTE) return "Ảnh lớn hơn 5 MB. Chọn ảnh nhỏ hơn.";
  return null;
}

export interface AnhDaTai {
  /** Id ảnh trong bài; chèn vào markdown là `anh:<id>`. */
  readonly id: string;
  readonly url: string;
}

export interface TuyChonTaiAnh {
  /** Huỷ ⇒ ném lỗi có `name === "AbortError"`; không gọi bước `xong`. */
  readonly signal?: AbortSignal;
  /** Có ⇒ bước PUT đi bằng `XMLHttpRequest` để báo phần trăm (0–100) đã gửi; không có ⇒ `fetch`. */
  readonly onTienDo?: (phanTram: number) => void;
}

function putCoTienDo(url: string, contentType: string, tep: File, signal: AbortSignal | undefined, onTienDo: (phanTram: number) => void): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const huy = () => xhr.abort();
    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-Type", contentType);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) onTienDo(Math.min(100, Math.round((e.loaded * 100) / e.total)));
    };
    xhr.onload = () => {
      signal?.removeEventListener("abort", huy);
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else reject(new ApiError(xhr.status, "server", `Kho lưu trữ trả ${xhr.status}.`));
    };
    xhr.onerror = () => {
      signal?.removeEventListener("abort", huy);
      reject(new ApiError(0, "network", "Không tải được ảnh lên."));
    };
    xhr.onabort = () => {
      signal?.removeEventListener("abort", huy);
      reject(new DOMException("Đã huỷ tải ảnh.", "AbortError"));
    };
    if (signal?.aborted === true) {
      reject(new DOMException("Đã huỷ tải ảnh.", "AbortError"));
      return;
    }
    signal?.addEventListener("abort", huy, { once: true });
    xhr.send(tep);
  });
}

/** Ba bước tải ảnh: xin URL ký, PUT thẳng lên kho lưu trữ, xác nhận. */
export async function taiAnhLenBai(baiId: string, tep: File, tuy: TuyChonTaiAnh = {}): Promise<AnhDaTai> {
  const { signal, onTienDo } = tuy;
  const goc = `${GOC}/bai/${encodeURIComponent(baiId)}/anh`;
  const xin = (await requestJson(goc, "POST", urlAnhSchema, { mime: tep.type, size_bytes: tep.size }, { signal })).data;
  if (onTienDo !== undefined) {
    await putCoTienDo(xin.upload_url, xin.content_type, tep, signal, onTienDo);
  } else {
    let res: Response;
    try {
      res = await fetch(xin.upload_url, { method: "PUT", headers: { "Content-Type": xin.content_type }, body: tep, signal });
    } catch (err) {
      if (isAbortError(err)) throw err;
      throw new ApiError(0, "network", `Không tải được ảnh lên: ${String(err)}`);
    }
    if (!res.ok) throw new ApiError(res.status, "server", `Kho lưu trữ trả ${res.status}.`);
  }
  return (await requestJson(`${goc}/${encodeURIComponent(xin.anh_id)}/xong`, "POST", anhDaTaiSchema, undefined, { signal })).data;
}

// --- Lỗi nội dung -----------------------------------------------------------------------------

const TEN_LOI_NOI_DUNG: Readonly<Record<string, string>> = {
  html_tho: "có HTML thô",
  lien_ket_nguy_hiem: "có link không an toàn (chỉ nhận https://)",
  anh_nguy_hiem: "có ảnh không an toàn",
  anh_khong_hop_le: "có ảnh không hợp lệ",
};

export interface LoiNoiDungBai {
  readonly dong: number;
  readonly mo_ta: string;
}

/** Danh sách chỗ sai của `400 VALIDATION_FAILED` kèm `details.loi`; không phải lỗi đó ⇒ mảng rỗng. */
export function loiNoiDungTuLoiApi(err: unknown): LoiNoiDungBai[] {
  if (!(err instanceof ApiError) || err.code !== "VALIDATION_FAILED") return [];
  const loi = typeof err.details === "object" && err.details !== null ? (err.details as { loi?: unknown }).loi : undefined;
  if (!Array.isArray(loi)) return [];
  const ra: LoiNoiDungBai[] = [];
  for (const l of loi) {
    if (typeof l !== "object" || l === null) continue;
    const { dong, loai } = l as { dong?: unknown; loai?: unknown };
    if (typeof dong !== "number" || typeof loai !== "string") continue;
    ra.push({ dong, mo_ta: TEN_LOI_NOI_DUNG[loai] ?? "có chỗ không hợp lệ" });
  }
  return ra;
}
