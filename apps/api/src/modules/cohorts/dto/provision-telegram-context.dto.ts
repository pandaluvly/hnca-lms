import { z } from "zod";

/**
 * Body của `POST /v1/cohorts/:id/telegram-contexts` (SPEC-web v4.10 §8 /
 * 04. SPEC-api-v2.5.md v2.6 §14) — Việc 4, xem
 * `.ai/PLAN-telegram-contexts-write-path.md §2` cho lý do/thiết kế đầy đủ.
 *
 * `context_type` CHỈ nhận `cohort_group`/`staff_operations` — `dm` tự động
 * (API-BOT-01, `BotGatewayRepo.upsertDmContext`), `forum_general`/
 * `forum_session` KHÔNG có route provision nào được freeze (CONTRA-PENDING,
 * không tự sáng tác).
 *
 * `messageThreadId` optional, default `0` — validate `cohort_group` bắt buộc
 * `0` xảy ra ở Service (cần biết `contextType` trước, Zod `.refine` cấp DTO
 * này chỉ áp field-shape, không áp cross-field business rule theo
 * `context_type` để giữ DTO đơn giản, cùng pattern các DTO khác trong repo
 * không dùng `.refine` cho invariant nghiệp vụ).
 */
export const provisionTelegramContextBodySchema = z
  .object({
    contextType: z.enum(["cohort_group", "staff_operations"]),
    telegramChatId: z.number().int(),
    messageThreadId: z.number().int().optional().default(0),
    title: z.string().trim().min(1).max(200).optional(),
    replaceExisting: z.boolean().optional().default(false),
  })
  .strict();

export type ProvisionTelegramContextBody = z.infer<
  typeof provisionTelegramContextBodySchema
>;
