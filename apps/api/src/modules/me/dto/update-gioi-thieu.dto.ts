import { z } from "zod";

/**
 * Body của `PATCH /v1/me/gioi-thieu` (`.ai/DC-thu-vien-pr3-tuong-tac.md` F4): câu giới thiệu ngắn hiện ở trang tác giả.
 * Khoá BẮT BUỘC hiện diện; chuỗi rỗng sau `trim` và `null` đều là "xoá" ⇒ lưu `null`. Cận 300 khớp CHECK
 * `chk_nguoi_dung_gioi_thieu_ngan`. `.strict()`: route này không phải đường sửa danh tính.
 */
export const updateGioiThieuBodySchema = z
  .object({
    gioi_thieu_ngan: z
      .string()
      .trim()
      .max(300)
      .nullable()
      .transform((value) => (value === null || value === "" ? null : value)),
  })
  .strict();

export type UpdateGioiThieuBody = z.infer<typeof updateGioiThieuBodySchema>;
