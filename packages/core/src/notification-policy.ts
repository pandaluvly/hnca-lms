// NotificationPolicy — hàm THUẦN, không phụ thuộc `pg` — PLAN-worker-phase2.md
// §0.7. `@hnca/core` (khác `@hnca/shared`, dùng cho `apps/api`/`apps/bot` chạy
// CommonJS) — package NÀY dành riêng cho `apps/worker` (ESM/NodeNext), nên
// khai báo `"type": "module"` tường minh trong package.json (deviation có chủ
// đích so với convention `packages/shared`, không phải bỏ sót).

export type NotificationChannel = "telegram" | "web" | "push_ios" | "push_android" | "email";

export interface NotificationPreferenceRow {
  telegram_enabled: boolean;
  web_enabled: boolean;
  push_enabled: boolean;
  email_enabled: boolean;
  quiet_hours_enabled: boolean;
  quiet_hours_start: string; // "HH:MM:SS"
  quiet_hours_end: string;
  timezone: string;
}

// Khớp default cột DDL 006 (telegram/web/push TRUE, email FALSE) + 007
// (quiet_hours_enabled FALSE, 22:00/07:00, Asia/Ho_Chi_Minh) — dùng khi user
// CHƯA có row cho notification_type cụ thể (1 row/loại, UNIQUE(user_id, notification_type)).
// Object.freeze — hằng số dùng chung (singleton), tránh 1 caller lỡ tay gán
// trực tiếp field (vd `pref.web_enabled = false`) đầu độc default cho MỌI
// caller khác (review round 3, nit). Callers muốn override PHẢI spread
// (`{ ...DEFAULT_NOTIFICATION_PREFERENCE, ... }`, đã đúng convention hiện tại
// ở mọi call site) — freeze khiến gán trực tiếp throw ngay ở strict mode
// thay vì âm thầm lan default sai.
export const DEFAULT_NOTIFICATION_PREFERENCE: NotificationPreferenceRow = Object.freeze({
  telegram_enabled: true,
  web_enabled: true,
  push_enabled: true,
  email_enabled: false,
  quiet_hours_enabled: false,
  quiet_hours_start: "22:00:00",
  quiet_hours_end: "07:00:00",
  timezone: "Asia/Ho_Chi_Minh",
});

// §8.4 và nhắc học — các loại thông báo bỏ qua quiet hours. `zalo_link_created` mang nút hủy liên kết
// Zalo — hoãn tới `quiet_hours_end` để kẻ ghép nhầm/impostor đọc lịch học, bài tập, tài liệu lớp
// qua Zalo tới 9 tiếng trước khi chủ tài khoản thấy nút hủy, nên KHÔNG được hoãn theo quiet hours.
export const URGENT_NOTIFICATION_TYPES = [
  "session_starting_soon",
  "escalation_answered",
  "payment_failed",
  "zalo_link_created",
  "session_reminder",
  "session_staff_reminder",
  "cohort_thank_you",
  "chung_nhan_issued",
  "hoc_bu_scheduled",
  "hoc_bu_cancelled",
  "enrollment_withdrawn",
] as const;
export type UrgentNotificationType = (typeof URGENT_NOTIFICATION_TYPES)[number];

/**
 * §8.3 verbatim (khoảng qua đêm start > end: now>=start OR now<end). `nowInTz`
 * = giờ hiện tại ĐÃ quy đổi timezone (caller tính bằng SQL Postgres, worker
 * không tự làm toán timezone trong JS — §0.6), dạng chuỗi "HH:MM:SS" so sánh
 * từ điển (an toàn vì cùng định dạng cố định, cùng độ dài).
 *
 * `start === end` (nhánh `now>=start && now<end`) luôn trả `false` — KHÔNG
 * xử lý như "quiet 24h". Cố ý: DB constraint `chk_quiet_hours_differ`
 * (migration 007) đã cấm trạng thái này ở nguồn (`NOT quiet_hours_enabled OR
 * quiet_hours_start <> quiet_hours_end`) — hàm này không cần tự xử lý case
 * DB không bao giờ tạo ra được (review round 3, nit).
 */
export function isInQuietHours(pref: NotificationPreferenceRow, nowInTz: string): boolean {
  if (!pref.quiet_hours_enabled) return false;
  const { quiet_hours_start: start, quiet_hours_end: end } = pref;
  return start > end ? nowInTz >= start || nowInTz < end : nowInTz >= start && nowInTz < end;
}

export function isUrgentNotificationType(type: string): type is UrgentNotificationType {
  return (URGENT_NOTIFICATION_TYPES as readonly string[]).includes(type);
}

/**
 * §8.2/§8.1 — kênh nào được BẬT theo preferences (KHÔNG tính khả dụng kỹ
 * thuật — link Telegram/device push do caller kiểm riêng theo từng phase, xem
 * §0.8 PLAN-worker-phase2.md).
 */
export function enabledChannels(pref: NotificationPreferenceRow): NotificationChannel[] {
  const out: NotificationChannel[] = [];
  if (pref.web_enabled) out.push("web");
  if (pref.telegram_enabled) out.push("telegram");
  if (pref.push_enabled) out.push("push_ios", "push_android");
  if (pref.email_enabled) out.push("email");
  return out;
}
