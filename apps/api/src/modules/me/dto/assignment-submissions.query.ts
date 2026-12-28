import { z } from "zod";
import { positiveBigintId } from "../../../common/utils/pg-bigint-id";

/**
 * Query của R-06 `GET /v1/me/assignments/:id/submissions` (`SPEC-web §8b.4`, DR-web-hoc-vien-v1
 * D20, `.ai/PLAN-web-hoc-vien-G.md` task 2) — trước D20 route này không nhận tham số nào
 * (`—` ở SPEC-web); D20 thêm `cohort_id?` cùng lý do R-05 (`assignments.query.ts`) và upload-intents
 * (`create-upload-intent.dto.ts`): một học viên có thể có hai enrollment active cùng giáo trình,
 * client khai rõ lớp để `SubmissionsService.getMySubmissionHistory` không phải đoán bằng luật tất
 * định. Không truyền = luật tất định (live trước self_paced, kích hoạt gần nhất, id lớn nhất).
 *
 * `.strict()`: param lạ ⇒ `400 VALIDATION_FAILED`, không im lặng bỏ qua (§8b.1).
 */
export const meAssignmentSubmissionsQuerySchema = z
  .object({
    cohort_id: positiveBigintId().optional(),
  })
  .strict();

export type MeAssignmentSubmissionsQuery = z.infer<
  typeof meAssignmentSubmissionsQuerySchema
>;
