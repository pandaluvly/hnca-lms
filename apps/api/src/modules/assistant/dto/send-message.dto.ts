import { z } from "zod";

/**
 * `POST /v1/me/assistant/messages` body — contract §2: `{ message: string (1..2000 ký tự, trim) }`.
 * `.strict()` là Zero Authority (contract §2/§7 quyết định 2): trường thừa (`user_id`,
 * `hoc_vien_id`, `cohort_id`...) ⇒ `400 VALIDATION_FAILED` qua `ZodValidationPipe`, KHÔNG lặng
 * lẽ bỏ qua. Actor CHỈ lấy từ `@CurrentUser()` ở controller — kiểu `SendAssistantMessageBody`
 * dưới đây không có field nào khác `message`, nên controller không thể lỡ đọc id do client gửi
 * dù có muốn (không có field nào để đọc).
 */
export const sendAssistantMessageBodySchema = z
  .object({
    message: z.string().trim().min(1).max(2000),
  })
  .strict();

export type SendAssistantMessageBody = z.infer<typeof sendAssistantMessageBodySchema>;

export const sendAssistantMultipartBodySchema = z.object({
  message: z.string().trim().max(2000).optional(),
}).strict();
