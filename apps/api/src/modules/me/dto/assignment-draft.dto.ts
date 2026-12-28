import { z } from "zod";
import { positiveBigintId } from "../../../common/utils/pg-bigint-id";

/**
 * Query của `GET /v1/me/assignments/:id/draft` (`.ai/DR-web-hoc-vien-v1.md` §9 D27,
 * `.ai/PLAN-web-hoc-vien-H.md` Task H1) — cùng hình `?cohort_id=` D20 dùng ở R-06/upload-intents/
 * submit: một học viên có thể có hai enrollment active cùng giáo trình, client khai rõ lớp để
 * Service không phải đoán bằng luật tất định. Web LUÔN gửi.
 *
 * `.strict()`: param lạ ⇒ `400 VALIDATION_FAILED`, không im lặng bỏ qua (§8b.1).
 */
export const assignmentDraftQuerySchema = z
  .object({
    cohort_id: positiveBigintId().optional(),
  })
  .strict();

export type AssignmentDraftQuery = z.infer<typeof assignmentDraftQuerySchema>;

/**
 * Body của `PUT /v1/me/assignments/:id/draft` (D27, sửa D29) — PUT là GHI ĐÈ TOÀN BỘ, không phải
 * PATCH từng phần: thiếu trường `submission_text`/`external_url` ⇒ `MeController` coi trường đó
 * là rỗng, KHÔNG giữ giá trị cũ của trường đó (D27: "cả hai trường rỗng ⇒ xoá nháp"). Ghi có THẬT
 * SỰ thắng hay không giờ còn phụ thuộc `attempts_seen` (D29, xem dưới) — không còn tuyệt đối "ai
 * gửi request sau cùng luôn thắng" như mô tả D27 gốc.
 *
 * `.trim()` trên cả hai trường string — chuỗi toàn khoảng trắng trở thành `""`, để
 * `MeController` gộp chung với "không truyền" khi xét "cả hai trường rỗng". `external_url`
 * KHÔNG ép `.url()` như `submitAssignmentBodySchema` (route NỘP thật): đây là NHÁP — bản đang gõ
 * dở, tự lưu mỗi 2 giây (D27 phía web) — ép URL hợp lệ giữa chừng gõ sẽ làm tự lưu báo lỗi liên
 * tục trước khi học viên gõ xong link; DTO nộp bài thật vẫn giữ nguyên `.url()`.
 *
 * `submission_text.max(20000)` — defense-in-depth ở tầng Zod, khớp CHECK DB (migration 017, D24:
 * trần áp lên chuỗi Markdown). DB CHECK vẫn là chốt cuối khi có ai ghi thẳng SQL.
 *
 * `attempts_seen` (D29, `.ai/DR-web-hoc-vien-v1.md` §10, `.ai/PLAN-web-hoc-vien-H.md` Task H4,
 * BẮT BUỘC — khác `cohort_id`/`submission_text`/`external_url` ở trên) — số lượt nộp của
 * `(enrollment, assignment)` mà client ĐANG THẤY lúc gửi PUT. `SubmissionsService
 * .putMyAssignmentDraft` đếm số lượt THẬT trong khoá advisory và so với giá trị này; lệch ⇒
 * `409 DRAFT_STALE`, không ghi gì (đóng race "nháp ma": PUT cũ rời máy trước, về server SAU một
 * lượt nộp mới, tưởng đang ghi đè nháp cũ nhưng thật ra tạo lại nháp cho một attempt đã qua).
 * Thiếu hoặc sai kiểu ⇒ `400 VALIDATION_FAILED` (Zod bắt buộc, không có `.optional()`).
 */
export const putAssignmentDraftBodySchema = z
  .object({
    cohort_id: z.number().int().positive().optional(),
    submission_text: z.string().trim().max(20000).optional(),
    external_url: z.string().trim().max(2048).optional(),
    attempts_seen: z.number().int().min(0),
  })
  .strict();

export type PutAssignmentDraftBody = z.infer<typeof putAssignmentDraftBodySchema>;
