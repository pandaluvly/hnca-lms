import { z } from "zod";

/**
 * Body của `POST /v1/me/assignments/:id/upload-intents` (`SPEC-web.md §8`,
 * DR-web-hoc-vien-v1 D5, PLAN-web-hoc-vien-A-api Việc 3) — cùng field MIME/size với
 * `requestPresignedUploadBodySchema` (API-BOT-09, `bot-gateway/dto/request-presigned-upload.dto.ts`),
 * trừ `assignment_id`/`cohort_id`: assignment đã xác định bằng route param `:id`, cohort suy ra từ
 * enrollment active của actor trong session — cùng lý do `submitAssignmentBodySchema` (Web) bỏ hai
 * field đó so với DTO tương đương của Bot.
 *
 * `size_bytes.max(26214400)` là defense-in-depth ở tầng Zod (khớp literal
 * `MAX_UPLOAD_SIZE_BYTES`/`max_size_bytes` của `StorageService.createUploadIntent`, §13.2
 * API-BOT-09) — `StorageService` vẫn tự kiểm lại vô điều kiện, route Web không đổi luật đó.
 */
export const createUploadIntentBodySchema = z
  .object({
    file_name: z.string(),
    mime_type: z.string(),
    size_bytes: z.number().int().max(26214400),
    // D20 (`.ai/DR-web-hoc-vien-v1.md` §8, Plan G task 2) — lớp client khai rõ đang xin vé của lớp
    // nào (một học viên có thể có hai enrollment active cùng giáo trình). Web LUÔN gửi field này;
    // optional để không phá client cũ — thiếu ⇒ Service tự áp luật tất định
    // (`SubmissionsRepository.findActiveEnrollmentForAssignment`).
    cohort_id: z.number().int().positive().optional(),
  })
  .strict();

export type CreateUploadIntentBody = z.infer<typeof createUploadIntentBodySchema>;
