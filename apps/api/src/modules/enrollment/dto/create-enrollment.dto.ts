import { z } from "zod";
import { positiveIdString } from "../../../common/utils/pg-bigint-id";

/**
 * Body của `POST /v1/enrollments` — lệnh khai sinh số 7 (SPEC-web §8 v4.11).
 *
 * `hoTen` bắt buộc vì `he_thong.nguoi_dung.ho_ten` là `NOT NULL` (migration
 * 001) và §8 nói rõ lệnh này TẠO row người dùng khi email chưa có — cùng cách
 * suy field từ DDL mà `reschedule-session.dto.ts` đã lập tiền lệ với `reason`.
 *
 * KHÔNG có field `status` và KHÔNG có `authUserId`:
 *   - `status`: §8 không cho client chọn trạng thái ghi danh.
 *   - `authUserId`: §8 + §2 SPEC-web — admin KHÔNG BAO GIỜ cấp danh tính, học
 *     viên tự gắn khi đăng nhập Google lần đầu (Account Claim). Nhận field này
 *     là mở đường gán suất học vào tài khoản Google của người khác.
 * `.strict()` biến cả hai thành `400 VALIDATION_FAILED` thay vì im lặng bỏ qua.
 *
 * Email KHÔNG lowercase ở đây: giá trị gõ vào được lưu NGUYÊN VĂN vào
 * `nguoi_dung.email` (hiển thị lại đúng như học viên viết), còn việc so khớp
 * dùng `lower(trim(email))` ở tầng repository, khớp bất biến DDL
 * `uq_users_email_normalized`. Chuẩn hoá hai nơi khác nhau là cách tạo ra hai
 * row cho cùng một người.
 */
export const createEnrollmentBodySchema = z
  .object({
    cohortId: positiveIdString("cohortId must be a positive integer"),
    email: z.string().trim().email().max(255),
    hoTen: z.string().trim().min(1).max(200),
    sdt: z.string().trim().min(1).max(20).nullish(),
    dongYNhanTin: z.boolean(),
  })
  .strict();

export type CreateEnrollmentBody = z.infer<typeof createEnrollmentBodySchema>;
