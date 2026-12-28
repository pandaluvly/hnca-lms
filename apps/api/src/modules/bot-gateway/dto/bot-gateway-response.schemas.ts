import { z } from "zod";

/**
 * Response Zod schema cho 25/25 route Bot Gateway (`API-BOT-01..25`) —
 * `10. SPEC-testing.md §6` Contract Test Suite (`TEST-CONTRACT-01`).
 *
 * Nguồn: chép theo "Response 200/201" literal ở `04. SPEC-api-v2.5.md
 * §13.2` — đây là SSoT của file này, KHÔNG phải `bot-gateway.types.ts`.
 * Đối chiếu tay 1 lượt với type TypeScript ở `bot-gateway.types.ts` lúc
 * viết: **3 chỗ lệch thật đã phát hiện** (review độc lập 2026-08-24) —
 * `AllowedContextEntry.context_type` khai literal hẹp hơn §13.2 (`string`),
 * `OpenAssignmentEntry.deadline` khai `string | null` rộng hơn §13.2
 * (`string`), `UpdatePreferencesResult.preferences.notify_reminders` khai
 * required trong khi §13.2 ghi `?:` optional — cả 3 đã sửa TRONG FILE NÀY
 * để bám đúng §13.2, KHÔNG sửa `bot-gateway.types.ts` (ngoài scope tài
 * liệu này, và đôi khi type nội bộ rộng hơn có chủ đích — ghi nhận cho
 * Panda xem xét, không tự ý coi là bug production cần fix ngay). File này
 * KHÔNG phải request DTO (đã có ở các file `*.dto.ts` cùng thư mục) — chỉ
 * response, dùng cho `bot-gateway.contract.spec.ts`.
 *
 * `.strict()` ở object cấp cao nhất mỗi schema — field lạ (rò rỉ dữ liệu
 * ngoài hợp đồng) làm `.parse()` throw, cùng nguyên tắc `READ-IMPL-01` (§14b.3
 * SPEC-api) đã áp dụng cho request query. KHÔNG strict() ở nested object bên
 * trong mảng nếu spec không đóng băng rõ field đó là closed set — giữ đúng
 * phạm vi "chỉ khoá cái đã freeze", tránh false-positive nếu domain object
 * thêm field không nhạy cảm sau này (khác top-level, nơi field lạ luôn đáng
 * ngờ).
 */

// API-BOT-01 — §13.2 literal: `context_type: string` (KHÔNG thu hẹp thành
// literal "cohort_group" — dù `bot-gateway.types.ts.AllowedContextEntry
// .context_type` khai literal hẹp hơn thế, review độc lập 2026-08-24 chỉ ra
// đúng: nguồn SSoT của FILE NÀY là §13.2, tự thu hẹp hơn SSoT là lệch hợp
// đồng, không phải "khoá chặt hơn cho chắc").
export const apiBot01ResponseSchema = z
  .object({
    success: z.literal(true),
    user_id: z.number(),
    ho_ten: z.string(),
    email: z.string(),
    allowed_contexts: z.array(
      z.object({
        cohort_id: z.number(),
        cohort_code: z.string(),
        telegram_chat_id: z.number(),
        context_type: z.string(),
        title: z.string(),
      }),
    ),
  })
  .strict();

// API-BOT-02 — union "granted" | "ignore" (§13.2 2 nhánh Response 200)
export const apiBot02ResponseSchema = z.union([
  z
    .object({
      status: z.literal("granted"),
      lease_token: z.string().uuid(),
      lease_generation: z.number(),
      expires_at: z.string(),
    })
    .strict(),
  z.object({ status: z.literal("ignore") }).strict(),
]);

// API-BOT-03
export const apiBot03ResponseSchema = z
  .object({ status: z.literal("renewed"), expires_at: z.string() })
  .strict();

// API-BOT-04
export const apiBot04ResponseSchema = z
  .object({ success: z.literal(true), status: z.literal("completed") })
  .strict();

// API-BOT-05
export const apiBot05ResponseSchema = z
  .object({ success: z.literal(true), status: z.enum(["dead_letter", "retry"]) })
  .strict();

// API-BOT-06 — §13.2 literal `decision_nonce: string (UUID)`.
export const apiBot06ResponseSchema = z
  .object({
    decision: z.enum(["approve", "decline"]),
    reason: z.string(),
    join_request_id: z.number(),
    decision_nonce: z.string().uuid(),
    user_id: z.number().optional(),
    cohort_id: z.number().optional(),
  })
  .strict();

// API-BOT-07
export const apiBot07ResponseSchema = z
  .object({ success: z.literal(true), membership_status: z.enum(["member", "rejected"]) })
  .strict();

// API-BOT-08
export const apiBot08ResponseSchema = z
  .object({
    success: z.literal(true),
    updated: z.boolean(),
    message: z.string().optional(),
  })
  .strict();

// API-BOT-09
export const apiBot09ResponseSchema = z
  .object({
    upload_id: z.string().uuid(),
    upload_url: z.string(),
    expires_at: z.string(),
    max_size_bytes: z.literal(26214400),
  })
  .strict();

// API-BOT-10 — §13.2 literal "status: submitted" (`SubmitAssignmentViaBotResult
// .status` ở types.ts khai `string` rộng hơn, nhưng response 200 chỉ 1 giá
// trị theo §13.2 — khoá đúng literal frozen, không nới theo type rộng hơn).
export const apiBot10ResponseSchema = z
  .object({
    submission_id: z.number(),
    attempt_no: z.number(),
    status: z.literal("submitted"),
    is_late: z.boolean(),
    submitted_at: z.string(),
  })
  .strict();

// API-BOT-11 — §13.2 literal `deadline: string` (KHÔNG nullable). Ghi nhận:
// `bot-gateway.types.ts.OpenAssignmentEntry.deadline` khai `string | null`
// rộng hơn — CHÊNH LỆCH THẬT giữa contract đã freeze và type nội bộ, review
// độc lập 2026-08-24 chỉ ra. File này bám §13.2 (SSoT) — nếu ingress service
// thật sự trả `null`, test CONTRACT-BOT-11 sẽ đỏ, đúng mục đích "phát hiện
// drift" của Contract Test Suite, không phải lỗi của test.
export const apiBot11ResponseSchema = z
  .object({
    assignments: z.array(
      z.object({
        assignment_id: z.number(),
        cohort_id: z.number(),
        title: z.string(),
        deadline: z.string(),
        is_overdue: z.boolean(),
        max_attempts: z.number(),
        current_attempts: z.number(),
        status: z.string(),
      }),
    ),
  })
  .strict();

// API-BOT-12
export const apiBot12ResponseSchema = z
  .object({
    ticket_id: z.number(),
    status: z.literal("open"),
    created_at: z.string(),
    staff_context: z
      .object({ telegram_chat_id: z.number(), message_thread_id: z.number() })
      .strict(),
  })
  .strict();

// API-BOT-13
export const apiBot13ResponseSchema = z
  .object({
    ticket_id: z.number(),
    student_user_id: z.number(),
    student_telegram_user_id: z.number(),
    ticket_status: z.literal("answered"),
    answer_text: z.string(),
  })
  .strict();

// API-BOT-14
export const apiBot14ResponseSchema = z
  .object({ ticket_id: z.number(), status: z.literal("open") })
  .strict();

// API-BOT-15
export const apiBot15ResponseSchema = z
  .object({ ticket_id: z.number(), status: z.literal("closed") })
  .strict();

// API-BOT-16
export const apiBot16ResponseSchema = z
  .object({ message_id: z.number(), created_at: z.string() })
  .strict();

// API-BOT-17
export const apiBot17ResponseSchema = z
  .object({
    tickets: z.array(
      z.object({
        ticket_id: z.number(),
        cohort_id: z.number(),
        question: z.string(),
        status: z.string(),
        created_at: z.string(),
      }),
    ),
  })
  .strict();

// API-BOT-18
export const apiBot18ResponseSchema = z
  .object({
    sessions: z.array(
      z.object({
        cohort_session_id: z.number(),
        cohort_id: z.number(),
        cohort_code: z.string(),
        session_number: z.number(),
        title: z.string(),
        start_time: z.string(),
        end_time: z.string(),
        meeting_url: z.string().optional(),
        is_rescheduled: z.boolean(),
      }),
    ),
  })
  .strict();

// API-BOT-19
export const apiBot19ResponseSchema = z
  .object({
    progress: z
      .object({
        cohort_id: z.number(),
        cohort_code: z.string(),
        total_sessions: z.number(),
        attended_sessions: z.number(),
        total_assignments: z.number(),
        passed_assignments: z.number(),
        pending_assignments: z.number(),
        attendance_rate_percent: z.number(),
      })
      .strict(),
  })
  .strict();

// API-BOT-20 — §13.2 literal "no Record<string, any>", wire format HH:MM.
// `notify_reminders?: boolean` là OPTIONAL theo đúng literal §13.2 (khớp
// `CONTRA-12 BLOCKER` — field này chưa persist được nên có thể vắng mặt
// trong response; review độc lập 2026-08-24 bắt đúng lỗi bản đầu khai
// required). `quiet_hours_start`/`quiet_hours_end` nullable theo
// `bot-gateway.types.ts`.
export const apiBot20ResponseSchema = z
  .object({
    success: z.literal(true),
    preferences: z
      .object({
        notify_reminders: z.boolean().optional(),
        timezone: z.string(),
        quiet_hours_enabled: z.boolean(),
        quiet_hours_start: z.string().nullable(),
        quiet_hours_end: z.string().nullable(),
      })
      .strict(),
  })
  .strict();

// API-BOT-21
export const apiBot21ResponseSchema = z
  .object({
    session_order: z.number(),
    lesson_title: z.string(),
    resources: z.array(
      z.object({ title: z.string(), resource_type: z.string(), url: z.string() }),
    ),
  })
  .strict();

// API-BOT-22
export const apiBot22ResponseSchema = z
  .object({
    cohort_id: z.number(),
    curriculum_version_id: z.number(),
    version_tag: z.string(),
    released_sessions: z.array(z.number()),
    cache_digest: z.string(),
  })
  .strict();

// API-BOT-23
export const apiBot23ResponseSchema = z
  .object({
    cohort_id: z.number(),
    cohort_code: z.string(),
    active_students_count: z.number(),
    submissions_pending_review_count: z.number(),
    open_escalations_count: z.number(),
    next_session_time: z.string().optional(),
  })
  .strict();

// API-BOT-24
export const apiBot24ResponseSchema = z
  .object({
    results: z.array(
      z.object({
        lesson_id: z.number(),
        lesson_title: z.string(),
        section_title: z.string(),
        content_chunk: z.string(),
        citation: z.string(),
        similarity_score: z.number(),
      }),
    ),
  })
  .strict();

// API-BOT-25
export const apiBot25ResponseSchema = z
  .object({
    ticket_id: z.number(),
    status: z.literal("assigned"),
    assigned_to: z.number(),
  })
  .strict();
