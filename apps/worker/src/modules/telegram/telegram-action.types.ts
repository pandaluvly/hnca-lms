// Poller thứ ba `telegram_action` — PLAN-worker-phase3a.md §2 (task 3.1).
// Bảng nguồn: `he_thong.telegram_action_receipts` (007 §A12 + migration 011).
//
// MỌI cột BIGINT (`target_chat_id`, `user_id`, `enrollment_id`) giữ nguyên
// dạng CHUỖI như `pg` trả về. Không `Number()` hoá: chat_id của Telegram
// supergroup là số âm 13 chữ số, còn ranh giới an toàn của JS là 2^53 — so
// sánh R2 (`target_chat_id` vs `cohorts.telegram_group_id`) phải là so sánh
// chuỗi trên giá trị DB gốc, không phải trên số đã đi qua một phép ép kiểu.

import type { ClaimedItem } from "../../runtime/poller.js";

/** Trạng thái enrollment hợp lệ — bám đúng CHECK của `lop_hoc.enrollments.status` (003:96-100). */
export type EnrollmentStatus =
  | "pending"
  | "active"
  | "suspended"
  | "withdrawn"
  | "deferred"
  | "transferred"
  | "completed"
  | "refunded";

export interface TelegramActionClaimedItem extends ClaimedItem {
  id: number;
  attempts: number;
  /** Lấy từ `outbox_events.correlation_id` — bảng receipt KHÔNG có cột này. */
  correlation_id: string | null;

  action_key: string;
  consumer_name: string;
  event_id: string;
  action_type: string;
  target_chat_id: string;
  user_id: string;
  max_attempts: number;

  /** R1 lớp 1 — NULL hợp lệ (receipt không gắn học viên: 3.2, 3.4). */
  enrollment_id: string | null;
  expected_enrollment_status: string | null;

  /** `outbox_events.payload_json` của event sinh ra receipt này. */
  payload_json: unknown;
}

/**
 * Ngữ cảnh kiểm tra đọc lại từ DB NGAY LÚC THỰC THI (không phải giá trị đông
 * cứng trong receipt). `undefined` = không tìm thấy enrollment.
 */
export interface ActionGuardContext {
  enrollment_status: EnrollmentStatus;
  cohort_id: string;
  /** `lop_hoc.cohorts.telegram_group_id` HIỆN TẠI — NULL = cohort chưa/không còn map nhóm nào. */
  cohort_telegram_group_id: string | null;
}

/**
 * Lý do skip — ghi thẳng vào `skip_reason` (migration 011 §4 ép NOT NULL khi
 * `status='skipped'`). Enum thay vì chuỗi tự do: `skipped` mà không phân biệt
 * được R1 với R2 là một hố đen không điều tra được (011:35-37).
 */
export const SKIP_REASON = {
  ENROLLMENT_MISSING: "enrollment_missing",
  ENROLLMENT_STATUS_CHANGED: "enrollment_status_changed",
  CHAT_MAPPING_CHANGED: "chat_mapping_changed",
  NOT_A_MEMBER: "not_a_member",
} as const;

export type SkipReason = (typeof SKIP_REASON)[keyof typeof SKIP_REASON];
