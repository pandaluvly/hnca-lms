import { Injectable } from "@nestjs/common";
import type { RepositoryContext } from "../../common/database/base.repository";
import { PrismaService } from "../../common/database/prisma.service";
import type {
  BotReminderNotificationType,
  MyNotificationRecord,
  NotificationPreferenceRecord,
  OwnedNotificationRecord,
  SparseNotificationPreferenceUpdate,
} from "./notification.types";

@Injectable()
export class NotificationsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async userExists(userId: bigint, ctx: RepositoryContext = {}): Promise<boolean> {
    const client = ctx.tx ?? this.prisma;
    return (await client.nguoiDung.findUnique({ where: { id: userId }, select: { id: true } })) !== null;
  }

  async findBotReminderPreferences(
    userId: bigint,
    notificationTypes: readonly BotReminderNotificationType[],
    ctx: RepositoryContext = {},
  ): Promise<NotificationPreferenceRecord[]> {
    const client = ctx.tx ?? this.prisma;
    return client.notificationPreference.findMany({
      where: { userId, notificationType: { in: [...notificationTypes] } },
      select: {
        notificationType: true,
        telegramEnabled: true,
        timezone: true,
        quietHoursEnabled: true,
        quietHoursStart: true,
        quietHoursEnd: true,
      },
      orderBy: { notificationType: "asc" },
    });
  }

  async upsertBotReminderPreference(
    userId: bigint,
    notificationType: BotReminderNotificationType,
    update: SparseNotificationPreferenceUpdate,
    ctx: RepositoryContext = {},
  ): Promise<void> {
    const client = ctx.tx ?? this.prisma;
    await client.notificationPreference.upsert({
      where: { userId_notificationType: { userId, notificationType } },
      create: { userId, notificationType, ...update },
      update,
    });
  }

  /**
   * R-08 `GET /v1/me/notifications` — chuông cá nhân. `target_type='user'` LUÔN có mặt trong
   * `WHERE` cùng `user_id`, đúng nguyên văn Acceptance row T4 "Thông báo nhóm không lọt vào
   * chuông cá nhân" (`unread_only`/`limit`/`cursor` như R-08).
   *
   * **Đo được, không chỉ suy luận:** mutation-test bỏ `targetType: "user"` khỏi `WHERE` này
   * (giữ `userId`) rồi chạy lại `my-notifications.integration.spec.ts` — KHÔNG có test nào đỏ.
   * Lý do: DDL `chk_notification_target` (`SPEC-web.md` dòng ~836-839) buộc
   * `target_type='telegram_context' ⇒ user_id IS NULL`, nên một dòng nhóm không BAO GIỜ khớp
   * được `userId` của một actor thật — `user_id` đã đủ loại nó ra, bất kể có filter
   * `target_type` hay không. Giữ field này là ĐÚNG theo spec + phòng thủ chiều sâu (nếu CHECK
   * đổi sau này), nhưng đừng đọc test hiện có như bằng chứng nó đang chặn một rò rỉ thật — nó
   * không tạo ra được fixture nào để quan sát đỏ trong schema hiện tại (xem handoff).
   *
   * Keyset pagination `ORDER BY id DESC`, cùng khuôn `AuditLogsRepository.findPage`
   * (`audit/audit-logs.repository.ts`) — `id` tự tăng nên đồng biến với `created_at`, không cần
   * mang `k` riêng như R-03.
   */
  async findMyNotificationsPage(
    userId: bigint,
    unreadOnly: boolean,
    limitPlusOne: number,
    cursorId: bigint | null,
    ctx: RepositoryContext = {},
  ): Promise<MyNotificationRecord[]> {
    const client = ctx.tx ?? this.prisma;
    return client.notification.findMany({
      where: {
        userId,
        targetType: "user",
        ...(unreadOnly ? { readAt: null } : {}),
        ...(cursorId === null ? {} : { id: { lt: cursorId } }),
      },
      orderBy: { id: "desc" },
      take: limitPlusOne,
      select: {
        id: true,
        type: true,
        title: true,
        body: true,
        dataJson: true,
        createdAt: true,
        readAt: true,
      },
    });
  }

  /** Tổng chưa đọc — R-08 trả kèm, KHÔNG phụ thuộc `unread_only`/`cursor` của trang hiện tại. */
  async countUnread(userId: bigint, ctx: RepositoryContext = {}): Promise<number> {
    const client = ctx.tx ?? this.prisma;
    return client.notification.count({
      where: { userId, targetType: "user", readAt: null },
    });
  }

  /**
   * `POST /v1/me/notifications/:id/read` (DR D7) — MỘT câu `UPDATE` có điều kiện đủ cả bốn vế
   * trong `WHERE` (`id`, `user_id`, `target_type='user'`, `read_at IS NULL`), KHÔNG
   * đọc-rồi-ghi (memory `mot-cau-ghi-khong-co-nghia-la-an-toan`). Trả số dòng bị ảnh hưởng —
   * `0` không tự nói lên "không phải của mình" hay "đã đọc rồi"; service gọi `findOwn` SAU đó
   * (không phải trước) để phân biệt hai ca.
   *
   * Acceptance row T4 "Không đánh dấu đọc hộ người khác": counterexample là `WHERE id=:id`
   * thiếu `user_id` — **đo được**: bỏ `userId` khỏi `WHERE` này rồi chạy lại
   * `my-notifications.integration.spec.ts` làm ĐÚNG MỘT test đỏ ("A đánh dấu id của B ⇒ 404
   * NOT_FOUND, read_at của B VẪN NULL") — actor A ghi được lên dòng của B. Ngược lại, bỏ
   * `targetType: "user"` (giữ `userId`) KHÔNG làm test nào đỏ — cùng lý do `chk_notification_target`
   * đã nói ở `findMyNotificationsPage`: dòng `target_type='telegram_context'` luôn có
   * `user_id IS NULL`, nên `userId` một mình đã đủ loại nó ra. Giữ cả hai field vì đúng nguyên
   * văn spec, nhưng field quyết định thật cho Acceptance row này là `userId`.
   */
  async markRead(
    userId: bigint,
    notificationId: bigint,
    readAt: Date,
    ctx: RepositoryContext = {},
  ): Promise<number> {
    const client = ctx.tx ?? this.prisma;
    const result = await client.notification.updateMany({
      where: { id: notificationId, userId, targetType: "user", readAt: null },
      data: { readAt },
    });
    return result.count;
  }

  /**
   * Đọc SAU khi `markRead`/`markAllRead` trả `0` dòng — phân biệt "không phải của mình/không
   * tồn tại" (`null` ⇒ 404) với "đã đọc rồi" (row có, `readAt` khác null ⇒ 200 idempotent).
   * Cùng predicate sở hữu (`user_id`, `target_type='user'`) nhưng KHÔNG có `read_at IS NULL` —
   * đây là bước đọc xác nhận, không phải bước ghi.
   */
  async findOwn(
    userId: bigint,
    notificationId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<OwnedNotificationRecord | null> {
    const client = ctx.tx ?? this.prisma;
    return client.notification.findFirst({
      where: { id: notificationId, userId, targetType: "user" },
      select: { id: true, readAt: true },
    });
  }

  /**
   * `POST /v1/me/notifications/read-all` (DR D7) — MỘT câu `UPDATE`, cùng bốn vế `WHERE` (trừ
   * `id` — đánh dấu mọi dòng chưa đọc của actor). Trả số dòng bị ảnh hưởng cho response
   * `{ updated: n }`. Không đụng dòng của người khác hay dòng `target_type='telegram_context'`.
   */
  async markAllRead(
    userId: bigint,
    readAt: Date,
    ctx: RepositoryContext = {},
  ): Promise<number> {
    const client = ctx.tx ?? this.prisma;
    const result = await client.notification.updateMany({
      where: { userId, targetType: "user", readAt: null },
      data: { readAt },
    });
    return result.count;
  }
}
