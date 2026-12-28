import { z } from "zod";

/**
 * Body của `PATCH /v1/me` — SPEC-web §8 + §8d (freeze v4.13, 07/09/2026).
 *
 * `sdt` là khoá **BẮT BUỘC hiện diện** (`.nullable()`, KHÔNG `.nullish()`): §8d mục 3 nói rõ
 * *"gửi `null`"* (xoá số) và *"không gửi gì"* không được phép lẫn nhau — nếu dùng `.nullish()`
 * thì body rỗng `{}` sẽ đi qua thành công mà không ghi gì, đúng cái ca im lặng mà phương án (b)
 * bị loại vì nó.
 *
 * Cận `1..20` sau `trim` là **cùng cận với `sdt` của lệnh 7** (`create-enrollment.dto.ts`, §8c).
 * Cố ý không chặt hơn: siết charset ở đây mà không siết ở lệnh 7 tạo hai luật cho cùng một cột
 * (§8d mục 5).
 *
 * `danh_xung` là cách học viên tự chọn để được gọi: vắng mặt = không đổi, `null` = "chưa chọn".
 *
 * `.strict()` ⇒ mọi field lạ (`hoTen`, `email`, `userId`, `avatarUrl`...) là `400
 * VALIDATION_FAILED` chứ không im lặng bị bỏ qua — route này KHÔNG phải đường sửa danh tính.
 */
export const updateMeBodySchema = z
  .object({
    sdt: z.string().trim().min(1).max(20).nullable(),
    danh_xung: z.enum(["anh", "chi"]).nullable().optional(),
  })
  .strict();

export type UpdateMeBody = z.infer<typeof updateMeBodySchema>;
