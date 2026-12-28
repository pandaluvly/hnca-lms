import { Injectable, Logger } from "@nestjs/common";
import type { PrismaTransactionClient } from "../../common/database/base.repository";
import { HncaException } from "../../common/exceptions/hnca.exception";
import {
  BOT_REMINDER_NOTIFICATION_TYPES,
  type MyNotificationsPageResult,
  type NotificationPreferenceRecord,
  type NotificationPreferencesResult,
  type SparseNotificationPreferenceUpdate,
  type UpdateNotificationPreferencesInput,
} from "./notification.types";
import { NotificationsRepository } from "./notifications.repository";

const DEFAULT_QUIET_START = "22:00";
const DEFAULT_QUIET_END = "07:00";

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(private readonly notificationsRepo: NotificationsRepository) {}

  async updatePreferences(
    tx: PrismaTransactionClient,
    actorUserId: bigint,
    input: UpdateNotificationPreferencesInput,
    correlationId?: string,
  ): Promise<NotificationPreferencesResult> {
    if (!(await this.notificationsRepo.userExists(actorUserId, { tx }))) {
      throw new HncaException({ code: "USER_NOT_FOUND", message: "User not found." });
    }

    const existing = await this.notificationsRepo.findBotReminderPreferences(
      actorUserId,
      BOT_REMINDER_NOTIFICATION_TYPES,
      { tx },
    );
    const existingByType = new Map(existing.map((row) => [row.notificationType, row]));
    const sparseUpdate = this.toSparseUpdate(input);

    // B16-PANDA-FREEZE (2026-08-21): CHỈ đúng bốn row reminder này lưu CẢ
    // telegram_enabled lẫn timezone/quiet_hours_*. Không update các
    // notification_type khác; đây là scope explicit của route, không phải
    // quyết định tự suy ra từ §13.2 cũ.
    for (const notificationType of BOT_REMINDER_NOTIFICATION_TYPES) {
      this.assertQuietHoursDiffer(
        existingByType.get(notificationType),
        input,
      );
      await this.notificationsRepo.upsertBotReminderPreference(
        actorUserId,
        notificationType,
        sparseUpdate,
        { tx },
      );
    }

    const rows = await this.notificationsRepo.findBotReminderPreferences(
      actorUserId,
      BOT_REMINDER_NOTIFICATION_TYPES,
      { tx },
    );
    const representative = rows[0];
    if (!representative || rows.length !== BOT_REMINDER_NOTIFICATION_TYPES.length) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Notification preferences could not be synchronized.",
      });
    }

    this.logger.log(
      `updatePreferences: synchronized bot reminder preferences for userId=${actorUserId}. correlationId=${correlationId ?? "none"}`,
    );

    return {
      success: true,
      preferences: {
        notify_reminders: rows.every((row) => row.telegramEnabled),
        timezone: representative.timezone,
        quiet_hours_enabled: representative.quietHoursEnabled,
        quiet_hours_start: this.formatTime(representative.quietHoursStart),
        quiet_hours_end: this.formatTime(representative.quietHoursEnd),
      },
    };
  }

  private toSparseUpdate(
    input: UpdateNotificationPreferencesInput,
  ): SparseNotificationPreferenceUpdate {
    return {
      ...(input.notifyReminders !== undefined
        ? { telegramEnabled: input.notifyReminders }
        : {}),
      ...(input.timezone !== undefined ? { timezone: input.timezone } : {}),
      ...(input.quietHoursEnabled !== undefined
        ? { quietHoursEnabled: input.quietHoursEnabled }
        : {}),
      ...(input.quietHoursStart !== undefined
        ? { quietHoursStart: this.parseTime(input.quietHoursStart) }
        : {}),
      ...(input.quietHoursEnd !== undefined
        ? { quietHoursEnd: this.parseTime(input.quietHoursEnd) }
        : {}),
    };
  }

  private assertQuietHoursDiffer(
    existing: NotificationPreferenceRecord | undefined,
    input: UpdateNotificationPreferencesInput,
  ): void {
    const enabled = input.quietHoursEnabled ?? existing?.quietHoursEnabled ?? false;
    const start = input.quietHoursStart ?? this.formatTime(existing?.quietHoursStart ?? null) ?? DEFAULT_QUIET_START;
    const end = input.quietHoursEnd ?? this.formatTime(existing?.quietHoursEnd ?? null) ?? DEFAULT_QUIET_END;
    if (enabled && start === end) {
      throw new HncaException({
        code: "VALIDATION_FAILED",
        message: "quiet_hours_start and quiet_hours_end must differ when quiet hours are enabled.",
      });
    }
  }

  private parseTime(value: string): Date {
    const [hours, minutes] = value.split(":").map(Number);
    return new Date(Date.UTC(1970, 0, 1, hours, minutes, 0, 0));
  }

  private formatTime(value: Date | null): string | null {
    if (!value) return null;
    return `${String(value.getUTCHours()).padStart(2, "0")}:${String(value.getUTCMinutes()).padStart(2, "0")}`;
  }

  /**
   * R-08 `GET /v1/me/notifications` (DR-web-hoc-vien-v1 D7, PLAN-web-hoc-vien-A-api Việc 4).
   * `unreadCount` tính SONG SONG với trang hiện tại — tổng số chưa đọc của actor, không phụ
   * thuộc `unreadOnly`/`cursor` của lần gọi này (SPEC-web §8b.4 R-08 "kèm tổng số chưa đọc").
   *
   * Keyset `limit+1` — cùng khuôn `AuditLogsService.list` (`audit/audit-logs.service.ts`): lấy
   * dư 1 dòng để tự biết còn trang sau mà không cần `COUNT(*)` riêng.
   */
  async listMyNotifications(
    actorUserId: bigint,
    unreadOnly: boolean,
    limit: number,
    cursorId: bigint | null,
  ): Promise<MyNotificationsPageResult> {
    const [rows, unreadCount] = await Promise.all([
      this.notificationsRepo.findMyNotificationsPage(actorUserId, unreadOnly, limit + 1, cursorId),
      this.notificationsRepo.countUnread(actorUserId),
    ]);

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const lastRow = pageRows[pageRows.length - 1];

    return {
      rows: pageRows,
      nextCursor: hasMore && lastRow !== undefined ? lastRow.id : null,
      unreadCount,
    };
  }

  /**
   * `POST /v1/me/notifications/:id/read` (DR D7) — MỘT câu `UPDATE` có điều kiện
   * (`NotificationsRepository.markRead`), không đọc-rồi-ghi. `0` dòng bị ảnh hưởng không tự
   * phân biệt được hai ca, nên đọc lại SAU (không phải trước) bằng `findOwn`:
   *  - không có row của actor này (sai chủ, `target_type` khác, hoặc id không tồn tại) ⇒
   *    `404 NOT_FOUND` — không phân biệt "không phải của mình" với "không tồn tại" (§8b.2
   *    nguyên tắc 2, tránh tự xây oracle dò `id` của người khác);
   *  - có row (nghĩa là nó đã `read_at` khác null từ trước request này) ⇒ `200` idempotent,
   *    trả nguyên `read_at` đã ghi TRƯỚC đó — không dội lại `now()` của lần gọi này.
   */
  async markNotificationRead(
    actorUserId: bigint,
    notificationId: bigint,
  ): Promise<{ readAt: Date }> {
    const now = new Date();
    const updatedCount = await this.notificationsRepo.markRead(
      actorUserId,
      notificationId,
      now,
    );
    if (updatedCount > 0) {
      return { readAt: now };
    }

    const existing = await this.notificationsRepo.findOwn(actorUserId, notificationId);
    if (existing === null) {
      throw new HncaException({
        code: "NOT_FOUND",
        message: "Notification not found.",
      });
    }
    // `existing.readAt` phải khác null ở đây: nếu nó còn null, câu UPDATE ở trên đã bắt được
    // và `updatedCount` sẽ > 0. Giữ fallback `now` cho ca hiếm gần như không xảy ra được (một
    // request khác đọc mất đúng giữa UPDATE và SELECT này) thay vì ném lỗi không cần thiết.
    return { readAt: existing.readAt ?? now };
  }

  /**
   * `POST /v1/me/notifications/read-all` (DR D7) — MỘT câu `UPDATE`
   * (`NotificationsRepository.markAllRead`), trả `{ updated: n }`. Chỉ đụng dòng của actor
   * (`user_id` + `target_type='user'`), không bao giờ chạm dòng của người khác hay dòng
   * `target_type='telegram_context'`.
   */
  async markAllNotificationsRead(actorUserId: bigint): Promise<number> {
    return this.notificationsRepo.markAllRead(actorUserId, new Date());
  }
}
