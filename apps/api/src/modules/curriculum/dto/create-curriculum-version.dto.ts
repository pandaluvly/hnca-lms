import { z } from "zod";
import { positiveIdString } from "../../../common/utils/pg-bigint-id";

/**
 * Body của `POST /v1/curriculum-versions` (SPEC-web §8 v4.11).
 *
 * KHÔNG có field `status`: §8a mục 1 — version LUÔN sinh ra `draft`, đường duy
 * nhất sang `published` là `POST /v1/curriculum-versions/:id/publish` (giữ
 * INV-002 + INV-003, vốn kiểm "có >= 1 lesson"). Cho client truyền `status`
 * là mở đúng cái cửa hậu mà §8a cấm; `.strict()` biến nó thành
 * `400 VALIDATION_FAILED` thay vì im lặng bỏ qua.
 *
 * `courseId` là string thập phân (BigInt) — cùng quy ước encode với mọi path
 * param `:id` trong repo này.
 */
export const createCurriculumVersionBodySchema = z
  .object({
    courseId: positiveIdString("courseId must be a positive integer"),
    versionCode: z.string().trim().min(1).max(50),
    title: z.string().trim().min(1).max(200),
  })
  .strict();

export type CreateCurriculumVersionBody = z.infer<
  typeof createCurriculumVersionBodySchema
>;
