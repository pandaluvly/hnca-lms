import type { Prisma } from "@prisma/client";

/** `form_assignments.response_mode` — CHECK constraint migration 005 dòng 199-200. */
export const FORM_RESPONSE_MODES = ["identified", "anonymous_to_staff", "student_choice"] as const;
export type FormResponseMode = (typeof FORM_RESPONSE_MODES)[number];

/** `form_questions.question_type` — CHECK constraint migration 005 dòng 180-183. */
export const FORM_QUESTION_TYPES = [
  "rating_5",
  "rating_5_per_session",
  "nps_10",
  "short_text",
  "long_text",
  "single_choice",
  "multiple_choice",
] as const;
export type FormQuestionType = (typeof FORM_QUESTION_TYPES)[number];

/**
 * `:id` của route `POST /v1/forms/:id/responses` (§14) — CHỌN LÀ
 * `form_assignments.id`, KHÔNG PHẢI `forms.id`.
 *
 * Lý do (đọc từ DDL, không suy đoán tên route): `form_participations` và
 * `form_responses` đều FK thẳng vào `form_assignment_id` (migration 005
 * dòng 209-229) — không có cột nào FK vào `forms.id` hay `form_version_id`
 * ở hai bảng này. Một `form_version` có thể có NHIỀU `form_assignments`
 * (gán cho nhiều `cohort`/`cohort_session`/`course` khác nhau, `target_type`/
 * `target_id`) — "form mà học viên cần trả lời" luôn là MỘT assignment cụ
 * thể, không phải form/form_version trừu tượng. `form_assignments.is_active`
 * cũng là cột duy nhất khớp nghĩa "Form active" ở §14 Preconditions.
 */
export interface FormAssignmentForResponseRecord {
  id: bigint;
  formVersionId: bigint;
  /** `cohort` | `cohort_session` | `course` — đối tượng được gán form. */
  targetType: string;
  targetId: bigint;
  responseMode: FormResponseMode;
  isActive: boolean;
}

export interface FormQuestionRecord {
  id: bigint;
  orderIndex: number;
  questionType: FormQuestionType;
  label: string;
  isRequired: boolean;
  /** Shape KHÔNG được freeze ở bất kỳ SPEC nào (chỉ biết là JSONB) — xem CONTRA-PENDING ở forms.service.ts. */
  optionsJson: Prisma.JsonValue | null;
}

/** Answer đã coerce đúng cột vật lý (`number_value`/`text_value`/`json_value`) — trước khi INSERT `form_answers`. */
export interface CoercedFormAnswer {
  questionId: bigint;
  numberValue: number | null;
  textValue: string | null;
  jsonValue: Prisma.InputJsonValue | null;
}

export interface CreateFormResponseInput {
  formAssignmentId: bigint;
  /** NOT NULL khi `identified`; NULL khi `anonymous_to_staff` (chk_response_identity, migration 005 dòng 225-228). */
  userId: bigint | null;
  anonymousToken: string | null;
}

export interface CreateFormResponseResult {
  id: bigint;
  submittedAt: Date;
}

/** Response DTO — BigInt/Date đã serialize sang string. */
export interface SubmitFormResponseResponseDto {
  responseId: string;
  submittedAt: string;
}
