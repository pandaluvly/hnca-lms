import { z } from "zod";
import { goiYHoiBeThong } from "./thu-vien-viet.dto";
import { NHOM_BAI_VIET } from "./thu-vien.types";

const lyDo = z.string().trim().min(5).max(500);

export const duyetBodySchema = z.object({ nhom: z.enum(NHOM_BAI_VIET).optional() }).strict();
export type DuyetBody = z.infer<typeof duyetBodySchema>;

export const lyDoBodySchema = z.object({ ly_do: lyDo }).strict();
export type LyDoBody = z.infer<typeof lyDoBodySchema>;

export const adminBaiBodySchema = z
  .object({
    cho_be_thong: z.boolean().optional(),
    ghim: z.boolean().optional(),
    nhom: z.enum(NHOM_BAI_VIET).optional(),
    goi_y_hoi_be_thong: goiYHoiBeThong.optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, { message: "Cần ít nhất một trường để đổi." });
export type AdminBaiBody = z.infer<typeof adminBaiBodySchema>;
