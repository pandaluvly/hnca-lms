import { z } from "zod";

/**
 * Query của R-02 `GET /v1/me/enrollments`.
 *
 * `.strict()` là BẮT BUỘC theo §8b.1: *"Param lạ → 400 VALIDATION_FAILED, không im lặng bỏ
 * qua"*. Bỏ `.strict()` thì client gõ sai tên param sẽ nhận danh sách như chưa lọc gì —
 * người dùng tưởng dữ liệu của mình sai, đó là kiểu hỏng khó truy nhất.
 *
 * `status` chỉ nhận đúng tập đã freeze ở DDL `lop_hoc.enrollments.status` (migration 003).
 */
export const myEnrollmentsQuerySchema = z
  .object({
    status: z
      .enum([
        "pending",
        "active",
        "suspended",
        "withdrawn",
        "deferred",
        "transferred",
        "completed",
        "refunded",
      ])
      .optional(),
  })
  .strict();

export type MyEnrollmentsQuery = z.infer<typeof myEnrollmentsQuerySchema>;
