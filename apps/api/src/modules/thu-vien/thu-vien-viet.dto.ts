import { z } from "zod";
import { positiveIdString } from "../../common/utils/pg-bigint-id";
import { ANH_ID_PATTERN } from "./thu-vien-anh";
import { TRANG_THAI_BAI } from "./thu-vien-trang-thai";
import { NHOM_BAI_VIET } from "./thu-vien.types";

const tieuDe = z.string().trim().min(5).max(150);
/** Chuỗi rỗng và `null` đều là "không có phụ đề". */
const phuDe = z
  .string()
  .trim()
  .max(300)
  .nullable()
  .transform((value) => (value === "" ? null : value));
const nhom = z.enum(NHOM_BAI_VIET).nullable();
/** Câu gợi ý "Hỏi Bé Thông" cuối bài. Chuỗi rỗng và `null` đều là "dùng câu chung"; trần 300 khớp CHECK của cột. */
export const goiYHoiBeThong = z
  .string()
  .trim()
  .max(300)
  .nullable()
  .transform((value) => (value === "" ? null : value));
const noiDungMd = z.string().max(200_000);

export const taoBaiBodySchema = z
  .object({
    tieu_de: tieuDe,
    phu_de: phuDe.optional(),
    nhom: nhom.optional(),
    noi_dung_md: noiDungMd.default(""),
    goi_y_hoi_be_thong: goiYHoiBeThong.optional(),
  })
  .strict();
export type TaoBaiBody = z.infer<typeof taoBaiBodySchema>;

export const suaBaiBodySchema = z
  .object({
    tieu_de: tieuDe.optional(),
    phu_de: phuDe.optional(),
    nhom: nhom.optional(),
    noi_dung_md: noiDungMd.optional(),
    goi_y_hoi_be_thong: goiYHoiBeThong.optional(),
    /** Id dòng `bai_viet_anh` của chính bài (trường `id` mà bước `xong` của ảnh trả về); `null` bỏ ảnh bìa. */
    anh_bia_id: positiveIdString().nullable().optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, { message: "Cần ít nhất một trường để sửa." });
export type SuaBaiBody = z.infer<typeof suaBaiBodySchema>;

export const cuaToiQuerySchema = z.object({ trang_thai: z.enum(TRANG_THAI_BAI).optional() }).strict();
export type CuaToiQuery = z.infer<typeof cuaToiQuerySchema>;

export const taoAnhBodySchema = z
  .object({ mime: z.string().min(1).max(100), size_bytes: z.number().int().positive().max(2_147_483_647) })
  .strict();
export type TaoAnhBody = z.infer<typeof taoAnhBodySchema>;

export const baiAnhParamSchema = z.object({ id: positiveIdString(), anhId: z.string().regex(ANH_ID_PATTERN) }).strict();
