export const BOT_REMINDER_NOTIFICATION_TYPES = [
  "session_reminder_24h",
  "session_reminder_2h",
  "session_reminder_15m",
  "assignment_deadline_24h",
] as const;

export type BotReminderNotificationType =
  (typeof BOT_REMINDER_NOTIFICATION_TYPES)[number];

export interface UpdateNotificationPreferencesInput {
  notifyReminders?: boolean;
  timezone?: string;
  quietHoursEnabled?: boolean;
  quietHoursStart?: string;
  quietHoursEnd?: string;
}

export interface NotificationPreferenceRecord {
  notificationType: string;
  telegramEnabled: boolean;
  timezone: string;
  quietHoursEnabled: boolean;
  // NOT NULL ở DDL (luôn có giá trị, mặc định '22:00:00'/'07:00:00') — khớp
  // schema.prisma sau khi sửa drift nullability ở B16.
  quietHoursStart: Date;
  quietHoursEnd: Date;
}

export interface NotificationPreferencesResult {
  success: true;
  preferences: {
    notify_reminders: boolean;
    timezone: string;
    quiet_hours_enabled: boolean;
    quiet_hours_start: string | null;
    quiet_hours_end: string | null;
  };
}

export interface SparseNotificationPreferenceUpdate {
  telegramEnabled?: boolean;
  timezone?: string;
  quietHoursEnabled?: boolean;
  quietHoursStart?: Date;
  quietHoursEnd?: Date;
}

/**
 * R-08 `GET /v1/me/notifications` (DR-web-hoc-vien-v1 D7, PLAN-web-hoc-vien-A-api Việc 4) —
 * một dòng `he_thong.notifications` đã lọc `target_type='user'` ở repository. `dataJson` giữ
 * kiểu Prisma trả về (`unknown`) — cùng quy ước `AuditLogRecord.beforeState`
 * (`audit/audit-logs.types.ts`), không ép sang type cụ thể vì payload tuỳ theo `type`.
 */
export interface MyNotificationRecord {
  id: bigint;
  type: string;
  title: string;
  body: string;
  dataJson: unknown;
  createdAt: Date;
  readAt: Date | null;
}

export interface MyNotificationsPageResult {
  rows: MyNotificationRecord[];
  nextCursor: bigint | null;
  unreadCount: number;
}

/**
 * Kết quả của repository khi tra một notification theo `(id, user_id, target_type='user')` —
 * dùng SAU một lần `UPDATE` 0 dòng để phân biệt "không phải của mình/không tồn tại" (404) với
 * "đã đọc rồi" (200 idempotent), KHÔNG bao giờ đọc TRƯỚC khi ghi (DR D7).
 */
export interface OwnedNotificationRecord {
  id: bigint;
  readAt: Date | null;
}
