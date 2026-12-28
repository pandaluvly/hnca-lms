import { z } from "zod";
import { positiveIdString } from "../../../common/utils/pg-bigint-id";

/**
 * `start_date`/`end_date` là cột `DATE` (không có giờ, không có timezone), nên
 * nhận đúng dạng `YYYY-MM-DD`.
 *
 * Regex KHÔNG đủ để chặn ngày không tồn tại, và đây là cái bẫy đã trả giá ở
 * chặng 2 (cursor R-03): đo thật trên Node 20 —
 * `new Date("2026-02-31T00:00:00Z")` KHÔNG phải `Invalid Date`, nó im lặng
 * trượt sang **03/03**. Chỉ kiểm `NaN` là lọt. Cách duy nhất chắc chắn là
 * kiểm **khứ hồi**: parse xong render ngược lại, phải ra đúng chuỗi ban đầu.
 */
const dateOnlySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "must be YYYY-MM-DD")
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    if (Number.isNaN(parsed.getTime())) return false;
    // Khứ hồi: "2026-02-31" parse ra 2026-03-03, render ngược thành
    // "2026-03-03" ≠ chuỗi gốc ⇒ từ chối.
    return parsed.toISOString().slice(0, 10) === value;
  }, "must be a real calendar date");

/**
 * Body của `POST /v1/cohorts` — lệnh khai sinh số 5 (SPEC-web §8 v4.11).
 *
 * KHÔNG có field `status`: §8a mục 1 — cohort LUÔN sinh ra `draft`, đường duy
 * nhất sang `enrollment_open` là `:id/open-enrollment`, vốn kiểm INV-001
 * (curriculum phải `published`). Cho client truyền `status` là vòng qua đúng
 * cái kiểm đó; `.strict()` biến nó thành `400 VALIDATION_FAILED`.
 *
 * `end_date >= start_date` KHÔNG kiểm ở đây mà ở Service: §8 freeze mã riêng
 * `400 INVALID_DATE_RANGE` cho nhánh đó, khác `400 VALIDATION_FAILED` mà pipe
 * sinh ra — cùng lý do `INVALID_SCORE_RANGE` ở lệnh 4.
 */
export const createCohortBodySchema = z
  .object({
    courseId: positiveIdString("courseId must be a positive integer"),
    curriculumVersionId: positiveIdString("curriculumVersionId must be a positive integer"),
    code: z.string().trim().min(1).max(50),
    title: z.string().trim().min(1).max(200),
    // DDL: `CHECK (capacity > 0)`, DEFAULT 30.
    capacity: z.number().int().gt(0).max(10000).default(30),
    startDate: dateOnlySchema,
    endDate: dateOnlySchema.nullish(),
    timezone: z.string().trim().min(1).max(64).default("Asia/Ho_Chi_Minh"),
    // Không gửi ⇒ DEFAULT của cột (`TRUE`, migration 051).
    choPhepHoiBeThong: z.boolean().optional(),
  })
  .strict();

export type CreateCohortBody = z.infer<typeof createCohortBodySchema>;
