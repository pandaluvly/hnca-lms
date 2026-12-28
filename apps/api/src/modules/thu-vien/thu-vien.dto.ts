import { z } from "zod";
import { positiveIdString } from "../../common/utils/pg-bigint-id";
import { NHOM_BAI_VIET } from "./thu-vien.types";

const cursor = z.string().min(1).max(200);

export const listBaiQuerySchema = z
  .object({
    nhom: z.enum(NHOM_BAI_VIET).optional(),
    tac_gia: positiveIdString().optional(),
    /** `1` ⇒ chỉ bài của các tác giả người gọi đang theo dõi. */
    dang_theo_doi: z.literal("1").optional(),
    cursor: cursor.optional(),
  })
  .strict();
export type ListBaiQuery = z.infer<typeof listBaiQuerySchema>;

export const timQuerySchema = z
  .object({ q: z.string().trim().min(2).max(100) })
  .strict();
export type TimQuery = z.infer<typeof timQuerySchema>;

export const slugParamSchema = z
  .object({ slug: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(200) })
  .strict();

export const idParamSchema = z.object({ id: positiveIdString() }).strict();

export const tacGiaQuerySchema = z.object({ cursor: cursor.optional() }).strict();
export type TacGiaQuery = z.infer<typeof tacGiaQuerySchema>;

export const nhapVideoBodySchema = z
  .object({
    meeting_uuid: z.string().trim().min(1).max(200),
    tieu_de: z.string().trim().min(5).max(150),
    nhom: z.enum(NHOM_BAI_VIET),
    da_bao_ghi_hinh: z.boolean(),
  })
  .strict();
export type NhapVideoBody = z.infer<typeof nhapVideoBodySchema>;

export const binhLuanQuerySchema = z.object({ cursor: cursor.optional() }).strict();
export type BinhLuanQuery = z.infer<typeof binhLuanQuerySchema>;

/** `noi_dung` 1–5.000 ký tự sau khi cắt khoảng trắng đầu cuối, khớp CHECK `chk_binh_luan_noi_dung`. */
const noiDungBinhLuan = z.string().trim().min(1).max(5000);

export const taoBinhLuanBodySchema = z
  .object({
    noi_dung: noiDungBinhLuan,
    cha_id: positiveIdString().optional(),
  })
  .strict();
export type TaoBinhLuanBody = z.infer<typeof taoBinhLuanBodySchema>;

export const suaBinhLuanBodySchema = z.object({ noi_dung: noiDungBinhLuan }).strict();
export type SuaBinhLuanBody = z.infer<typeof suaBinhLuanBodySchema>;
