import { z } from "zod";
import { positiveIdString } from "../../../common/utils/pg-bigint-id";

/**
 * Body của `POST /v1/courses` (SPEC-web §8 v4.11).
 *
 * `slug` kebab-case là precondition ĐƯỢC ĐẶC TẢ, không phải khẩu vị: slug đi
 * vào URL công khai, nên chặn ở biên rẻ hơn nhiều so với sửa sau khi đã có
 * link chia sẻ ra ngoài. Regex khớp đúng nghĩa kebab-case: các đoạn
 * alphanumeric thường nối bằng MỘT dấu `-`, không mở đầu/kết thúc bằng `-`,
 * không có `--`.
 *
 * `isPublished` KHÔNG nhận từ client — DDL đã `DEFAULT TRUE`, và §8a mục 4 ghi
 * rõ route sửa/xoá cho 7 thực thể này chưa đặc tả. Thêm field chưa được
 * freeze vào command đầu tiên là tự sáng tác contract.
 *
 * Không có `thumbnailKey`: ảnh bìa chỉ ghi qua `PUT /v1/admin/courses/:id/anh-bia`, nơi key do API
 * cấp và object đã được HEAD trên R2. Body có `thumbnailKey` ⇒ `.strict()` trả 400.
 */
export const createCourseBodySchema = z
  .object({
    slug: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .regex(
        /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
        "slug must be kebab-case (lowercase alphanumeric segments joined by single hyphens)",
      ),
    title: z.string().trim().min(1).max(200),
    description: z.string().trim().min(1).max(5000).nullish(),
    programId: positiveIdString("programId must be a positive integer")
      .nullish(),
    sortOrder: z.number().int().optional(),
  })
  .strict();

export type CreateCourseBody = z.infer<typeof createCourseBodySchema>;
