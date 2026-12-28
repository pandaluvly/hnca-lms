import { z } from "zod";
import { positiveIdString } from "../../../common/utils/pg-bigint-id";

/**
 * Body của `POST /v1/forms/:id/responses`. Không có DTO nào được §14/
 * SPEC-web/SPEC-cross-core-bot freeze cho route này (không có API-BOT-XX
 * tương đương) — shape dưới đây tự thiết kế bám sát cột vật lý
 * `form_answers` (`number_value`/`text_value`/`json_value`, migration 005
 * dòng 233-241) + CHECK constraint `question_type` (dòng 180-183).
 *
 * Zod chỉ ép đúng KIỂU dữ liệu chung (`questionId` + `value` một trong 3
 * dạng); khớp `value` với ĐÚNG `question_type` của câu hỏi đó (rating_5
 * phải là số 0-5, single_choice phải là string, ...) được
 * `FormsService.coerceAnswerValue` làm — Zod không biết `question_type`
 * tại thời điểm parse body (cần query DB).
 */
const formAnswerValueSchema = z.union([
  z.number(),
  z.string(),
  z.array(z.string()).min(1),
]);

export const submitFormResponseBodySchema = z
  .object({
    answers: z
      .array(
        z
          .object({
            questionId: positiveIdString("questionId must be a positive integer"),
            value: formAnswerValueSchema,
          })
          .strict(),
      )
      .min(1, "answers must contain at least one item"),
  })
  .strict();

export type SubmitFormResponseBody = z.infer<typeof submitFormResponseBodySchema>;
