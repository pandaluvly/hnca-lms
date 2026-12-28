import { z } from "zod";

/**
 * Body của `POST /v1/me/cohort-sessions/:id/check-in` (DR-web-hoc-vien-v1 §7 D17,
 * PLAN-web-hoc-vien-F-offline Task 3) — `token` đọc từ `?t=` trên URL QR (`/check-in/<session>?t=<mã>`,
 * D17), web gửi nguyên văn lên đây.
 *
 * Zod chỉ kiểm KIỂU/độ dài tối thiểu (chuỗi, 1-128 ký tự sau trim) — KHÔNG kiểm khớp cửa sổ/HMAC
 * ở đây, dồn hết về `CohortsService.selfCheckIn` (`timingSafeStringEqual` so với
 * `computeCheckinCode`, cùng lý do `extractYoutubeVideoId`/`normalizeSessionLocationInput` ở
 * Service thay vì Zod: một nguồn sự thật duy nhất cho luật nghiệp vụ + testable bằng integration
 * gọi thẳng service). 128 là biên rộng rãi — mã thật luôn đúng `CHECKIN_CODE_LENGTH` (8 hex), biên
 * này chỉ chặn payload rác/quá khổ trước khi chạm DB.
 */
export const sessionCheckInBodySchema = z
  .object({
    token: z.string().trim().min(1).max(128),
  })
  .strict();

export type SessionCheckInBody = z.infer<typeof sessionCheckInBodySchema>;
