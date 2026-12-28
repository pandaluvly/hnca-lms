/**
 * Client API tương tác của mục Tài liệu: thích, theo dõi tác giả, bình luận, trang tác giả, giới thiệu ngắn
 * (`.ai/DC-thu-vien-pr3-tuong-tac.md` 3b). Kiểu khớp `apps/api/src/modules/thu-vien/thu-vien-tuong-tac.types.ts` và
 * `thu-vien.types.ts` (ngày giờ đi qua JSON thành chuỗi ISO).
 */

import { z } from "zod";
import { ApiError, requestJson } from "./api";
import { formatDate, formatShortDate, formatTime, GIO_VIET_NAM } from "./format";

const GOC = "/v1/thu-vien";

/** Trần ký tự của một bình luận (khớp CHECK `chk_binh_luan_noi_dung`). */
export const BINH_LUAN_TOI_DA = 5000;
/** Từ ngưỡng này ô viết bình luận hiện bộ đếm. */
export const BINH_LUAN_BAT_DAU_DEM = 4500;
/** Trần giới thiệu ngắn (khớp CHECK `chk_nguoi_dung_gioi_thieu_ngan`). */
export const GIOI_THIEU_TOI_DA = 300;
/** Từ ngưỡng này ô giới thiệu ngắn hiện bộ đếm. */
export const GIOI_THIEU_BAT_DAU_DEM = 250;
/** Mã lỗi 429 của trần 60 bình luận mỗi giờ. */
const MA_QUA_SO_BINH_LUAN = "THU_VIEN_QUA_SO_BINH_LUAN";

const thichKetQuaSchema = z.object({ da_thich: z.boolean(), so_thich: z.number() });
export type ThichKetQua = z.infer<typeof thichKetQuaSchema>;

const theoDoiKetQuaSchema = z.object({ da_theo_doi: z.boolean(), so_nguoi_theo_doi: z.number() });
export type TheoDoiKetQua = z.infer<typeof theoDoiKetQuaSchema>;

const binhLuanSchema = z.object({
  id: z.string(),
  cha_id: z.string().nullable(),
  nguoi_viet: z.object({ id: z.string(), ho_ten: z.string(), avatar_url: z.string().nullable(), la_tac_gia_bai: z.boolean() }).nullable(),
  noi_dung: z.string().nullable(),
  tao_luc: z.string(),
  da_sua: z.boolean(),
  da_xoa: z.boolean(),
  cua_toi: z.boolean(),
  xoa_duoc: z.boolean(),
});
export type BinhLuan = z.infer<typeof binhLuanSchema>;

const binhLuanGocSchema = binhLuanSchema.extend({ tra_loi: z.array(binhLuanSchema) });
export type BinhLuanGoc = z.infer<typeof binhLuanGocSchema>;

const thichResponseSchema = z.object({ success: z.literal(true), data: thichKetQuaSchema });
const theoDoiResponseSchema = z.object({ success: z.literal(true), data: theoDoiKetQuaSchema });
const binhLuanTrangSchema = z.object({ success: z.literal(true), next_cursor: z.string().nullable(), data: z.array(binhLuanGocSchema) });
const binhLuanResponseSchema = z.object({ success: z.literal(true), data: binhLuanSchema });
const xoaBinhLuanResponseSchema = z.object({ success: z.literal(true), data: z.object({ id: z.string(), da_xoa: z.literal(true) }) });

const baiTacGiaSchema = z.object({
  slug: z.string(),
  tieu_de: z.string(),
  phu_de: z.string().nullable(),
  nhom: z.string().nullable(),
  ghim: z.boolean(),
  anh_bia_url: z.string().nullable(),
  ma_bai: z.string().nullish(),
  tac_gia: z.object({ id: z.string(), ho_ten: z.string(), avatar_url: z.string().nullable() }),
  dang_luc: z.string(),
  so_thich: z.number(),
  so_binh_luan: z.number(),
});
const tacGiaTrangSchema = z.object({
  success: z.literal(true),
  next_cursor: z.string().nullable(),
  data: z.object({
    tac_gia: z.object({ id: z.string(), ho_ten: z.string(), avatar_url: z.string().nullable(), gioi_thieu_ngan: z.string().nullable() }),
    so_nguoi_theo_doi: z.number(),
    da_theo_doi: z.boolean(),
    bai: z.array(baiTacGiaSchema),
  }),
});
export type TacGiaTrang = z.infer<typeof tacGiaTrangSchema>["data"] & { readonly nextCursor: string | null };
export type BaiCuaTacGia = z.infer<typeof baiTacGiaSchema>;

const gioiThieuResponseSchema = z.object({ success: z.literal(true), data: z.object({ gioi_thieu_ngan: z.string().nullable() }) });

const idPath = (id: string) => encodeURIComponent(id);

/** `PUT /v1/thu-vien/bai/:id/thich`. */
export async function thichBai(baiId: string): Promise<ThichKetQua> {
  return (await requestJson(`${GOC}/bai/${idPath(baiId)}/thich`, "PUT", thichResponseSchema)).data;
}

/** `DELETE /v1/thu-vien/bai/:id/thich`. */
export async function boThichBai(baiId: string): Promise<ThichKetQua> {
  return (await requestJson(`${GOC}/bai/${idPath(baiId)}/thich`, "DELETE", thichResponseSchema)).data;
}

/** `PUT /v1/thu-vien/tac-gia/:id/theo-doi`. */
export async function theoDoiTacGia(tacGiaId: string): Promise<TheoDoiKetQua> {
  return (await requestJson(`${GOC}/tac-gia/${idPath(tacGiaId)}/theo-doi`, "PUT", theoDoiResponseSchema)).data;
}

/** `DELETE /v1/thu-vien/tac-gia/:id/theo-doi`. */
export async function boTheoDoiTacGia(tacGiaId: string): Promise<TheoDoiKetQua> {
  return (await requestJson(`${GOC}/tac-gia/${idPath(tacGiaId)}/theo-doi`, "DELETE", theoDoiResponseSchema)).data;
}

/** Một trang bình luận gốc (50 gốc kèm toàn bộ trả lời); `cursor` do API trả ở trang trước. */
export async function getBinhLuanTrang(baiId: string, cursor?: string): Promise<{ items: BinhLuanGoc[]; nextCursor: string | null }> {
  const qs = cursor === undefined ? "" : `?cursor=${encodeURIComponent(cursor)}`;
  const res = await requestJson(`${GOC}/bai/${idPath(baiId)}/binh-luan${qs}`, "GET", binhLuanTrangSchema);
  return { items: res.data, nextCursor: res.next_cursor };
}

/** `POST /v1/thu-vien/bai/:id/binh-luan`; `chaId` có ⇒ trả lời (API gắn về gốc). */
export async function taoBinhLuan(baiId: string, noiDung: string, chaId?: string): Promise<BinhLuan> {
  const body: Record<string, unknown> = chaId === undefined ? { noi_dung: noiDung } : { noi_dung: noiDung, cha_id: chaId };
  return (await requestJson(`${GOC}/bai/${idPath(baiId)}/binh-luan`, "POST", binhLuanResponseSchema, body)).data;
}

/** `PATCH /v1/thu-vien/binh-luan/:id`. */
export async function suaBinhLuan(id: string, noiDung: string): Promise<BinhLuan> {
  return (await requestJson(`${GOC}/binh-luan/${idPath(id)}`, "PATCH", binhLuanResponseSchema, { noi_dung: noiDung })).data;
}

/** `DELETE /v1/thu-vien/binh-luan/:id` (xoá mềm, gọi lặp vẫn 200). */
export async function xoaBinhLuan(id: string): Promise<void> {
  await requestJson(`${GOC}/binh-luan/${idPath(id)}`, "DELETE", xoaBinhLuanResponseSchema);
}

/** Một trang của trang tác giả: hồ sơ, số người theo dõi, cờ đang theo dõi và 20 bài mới nhất; `cursor` do API trả. */
export async function getTacGiaTrang(tacGiaId: string, cursor?: string): Promise<TacGiaTrang> {
  const qs = cursor === undefined ? "" : `?cursor=${encodeURIComponent(cursor)}`;
  const res = await requestJson(`${GOC}/tac-gia/${idPath(tacGiaId)}${qs}`, "GET", tacGiaTrangSchema);
  return { ...res.data, nextCursor: res.next_cursor };
}

/** `PATCH /v1/me/gioi-thieu`: rỗng hoặc chỉ khoảng trắng ⇒ gửi `null` (xoá). Trả câu đã lưu. */
export async function capNhatGioiThieu(chu: string): Promise<string | null> {
  const gon = chu.trim();
  return (await requestJson("/v1/me/gioi-thieu", "PATCH", gioiThieuResponseSchema, { gioi_thieu_ngan: gon === "" ? null : gon })).data.gioi_thieu_ngan;
}

/** `true` khi lỗi là 429 của trần bình luận mỗi giờ. */
export function laQuaTranBinhLuan(err: unknown): boolean {
  return err instanceof ApiError && err.status === 429 && err.code === MA_QUA_SO_BINH_LUAN;
}

/** Số ký tự của chữ đã gõ, đếm theo độ dài chuỗi như `.max(5000)` của API. */
export function demKyTu(chu: string): number {
  return chu.length;
}

/** "1.234" — số có dấu chấm ngàn kiểu Việt. */
export function soCoDauCham(n: number): string {
  return n.toLocaleString("vi-VN");
}

const PHUT = 60_000;
const GIO = 60 * PHUT;
const NGAY = 24 * GIO;

/**
 * Giờ tương đối "2 giờ trước" cho mốc gần; từ 7 ngày trở đi là ngày "28/11/2026" theo giờ Việt Nam. `now` do nơi gọi truyền
 * vào để hàm không tự đọc đồng hồ; mốc nằm sau `now` (lệch đồng hồ) coi như "Vừa xong".
 */
export function thoiGianTuongDoi(iso: string, now: Date): string {
  const chenh = now.getTime() - Date.parse(iso);
  if (!Number.isFinite(chenh) || chenh < PHUT) return "Vừa xong";
  if (chenh < GIO) return `${Math.floor(chenh / PHUT)} phút trước`;
  if (chenh < NGAY) return `${Math.floor(chenh / GIO)} giờ trước`;
  if (chenh < 7 * NGAY) return `${Math.floor(chenh / NGAY)} ngày trước`;
  return formatDate(iso, GIO_VIET_NAM);
}

/** Ngày giờ đủ cho `title` khi rê: "21:40 · T2, 14/12/2026" (giờ Việt Nam). */
export function ngayGioDay(iso: string): string {
  const nam = formatDate(iso, GIO_VIET_NAM).slice(-4);
  return `${formatTime(iso, GIO_VIET_NAM)} · ${formatShortDate(iso, GIO_VIET_NAM)}/${nam}`;
}

/** Thêm bình luận vừa gửi: gốc ⇒ cuối danh sách; trả lời ⇒ cuối luồng của gốc (`cha_id` API đã chuẩn hoá về gốc). Gốc không có trong danh sách ⇒ giữ nguyên. */
export function themBinhLuan(ds: readonly BinhLuanGoc[], moi: BinhLuan): BinhLuanGoc[] {
  if (moi.cha_id === null) return [...ds.filter((g) => g.id !== moi.id), { ...moi, tra_loi: [] }];
  return ds.map((g) => (g.id === moi.cha_id ? { ...g, tra_loi: [...g.tra_loi.filter((r) => r.id !== moi.id), moi] } : g));
}

/** Thay một bình luận (gốc hoặc trả lời) bằng bản server trả sau khi sửa; luồng trả lời của gốc giữ nguyên. */
export function thayBinhLuan(ds: readonly BinhLuanGoc[], moi: BinhLuan): BinhLuanGoc[] {
  return ds.map((g) => {
    if (g.id === moi.id) return { ...moi, tra_loi: g.tra_loi };
    return g.tra_loi.some((r) => r.id === moi.id) ? { ...g, tra_loi: g.tra_loi.map((r) => (r.id === moi.id ? moi : r)) } : g;
  });
}

/**
 * Sau khi xoá: trả lời đã xoá biến mất; gốc đã xoá còn trả lời thì thành chỗ giữ ("Bình luận đã xoá": không tên, không chữ, không nút),
 * không còn trả lời thì biến mất (khớp cách API trả danh sách).
 */
export function goBinhLuan(ds: readonly BinhLuanGoc[], id: string): BinhLuanGoc[] {
  const ra: BinhLuanGoc[] = [];
  for (const g of ds) {
    if (g.id === id) {
      if (g.tra_loi.length > 0) ra.push({ ...g, nguoi_viet: null, noi_dung: null, da_xoa: true, cua_toi: false, xoa_duoc: false });
      continue;
    }
    if (!g.tra_loi.some((r) => r.id === id)) {
      ra.push(g);
      continue;
    }
    const conLai = g.tra_loi.filter((r) => r.id !== id);
    if (g.da_xoa && conLai.length === 0) continue;
    ra.push({ ...g, tra_loi: conLai });
  }
  return ra;
}

/** Bình luận có id này nằm ở đâu trong danh sách (gốc hoặc trả lời) và có trả lời nào bên dưới không; không thấy ⇒ `null`. */
export function timBinhLuan(ds: readonly BinhLuanGoc[], id: string): { readonly binhLuan: BinhLuan; readonly coTraLoi: boolean } | null {
  for (const g of ds) {
    if (g.id === id) return { binhLuan: g, coTraLoi: g.tra_loi.length > 0 };
    const r = g.tra_loi.find((x) => x.id === id);
    if (r !== undefined) return { binhLuan: r, coTraLoi: false };
  }
  return null;
}
