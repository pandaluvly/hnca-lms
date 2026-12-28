import { PrismaClient } from "@prisma/client";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { NotificationsRepository } from "./notifications.repository";
import { NotificationsService } from "./notifications.service";

/**
 * R-08 `GET /v1/me/notifications` + `POST /v1/me/notifications/:id/read` +
 * `POST /v1/me/notifications/read-all` (B-WEB-T4) — DR-web-hoc-vien-v1 D7,
 * PLAN-web-hoc-vien-A-api Việc 4 (`.dely-dispatch/prompt-A-T4.md`).
 *
 * Integration test THẬT trên Postgres (không mock DB) — cùng pattern
 * `upload-intents.integration.spec.ts` (T3): dựng `NotificationsRepository`/`NotificationsService`
 * bằng tay với `PrismaClient` thật, hai học viên (studentA/studentB) + một dòng
 * `target_type='telegram_context'` để chứng minh nó KHÔNG BAO GIỜ lọt vào chuông cá nhân, dù có
 * cùng `user_id` xuất hiện gián tiếp qua `telegram_context_id` (Acceptance row T4).
 */

const DATABASE_URL = process.env.DATABASE_URL;

function assertNotProductionDatabase(databaseUrl: string | undefined): void {
  const match = /\/([^/?]+)(\?.*)?$/.exec(databaseUrl ?? "");
  const dbName = match?.[1];
  if (!dbName || dbName === "hnca" || !dbName.toLowerCase().includes("test")) {
    throw new Error(
      `DATABASE_URL ("${dbName ?? "?"}") is not unambiguously a test database; refusing integration test.`,
    );
  }
}

if (!DATABASE_URL) {
  throw new Error(
    "my-notifications.integration.spec.ts requires DATABASE_URL; do not skip this test.",
  );
}
assertNotProductionDatabase(DATABASE_URL);

describe("R-08 GET /v1/me/notifications + POST .../read + POST .../read-all (B-WEB-T4) — integration thật trên PostgreSQL", () => {
  let prisma: PrismaClient;
  let repo: NotificationsRepository;
  let service: NotificationsService;

  let studentAId: bigint;
  let studentBId: bigint;
  let telegramContextId: bigint;

  // studentA: 2 unread (notifOldId cũ hơn, notifNewId mới hơn) + 1 đã đọc từ trước (notifReadId).
  let notifOldId: bigint;
  let notifNewId: bigint;
  let notifReadId: bigint;
  let readAtBefore: Date;

  // studentB: 1 unread — dùng để kiểm "A không đánh dấu đọc hộ B được".
  let notifBId: bigint;

  // target_type='telegram_context' — KHÔNG BAO GIỜ được trả về / đánh dấu đọc qua route cá nhân.
  let notifContextId: bigint;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    repo = new NotificationsRepository(prisma as never);
    service = new NotificationsService(repo);

    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const studentA = await prisma.nguoiDung.create({
      data: {
        email: `t4-student-a-${suffix}@example.test`,
        hoTen: "Student A",
        roles: { create: { role: "student" } },
      },
    });
    studentAId = studentA.id;
    const studentB = await prisma.nguoiDung.create({
      data: {
        email: `t4-student-b-${suffix}@example.test`,
        hoTen: "Student B (chủ của thông báo bị A tấn công)",
        roles: { create: { role: "student" } },
      },
    });
    studentBId = studentB.id;

    const context = await prisma.telegramContext.create({
      data: {
        telegramChatId: BigInt(Date.now()),
        messageThreadId: 0,
        contextType: "cohort_group",
        title: `T4 context ${suffix}`,
      },
    });
    telegramContextId = context.id;

    const notifOld = await prisma.notification.create({
      data: {
        userId: studentAId,
        targetType: "user",
        type: "session.rescheduled",
        title: "Buổi học đã dời lịch (cũ hơn)",
        body: "Buổi 1 dời sang 10h.",
        createdAt: new Date(Date.now() - 60_000),
      },
    });
    notifOldId = notifOld.id;

    const notifNew = await prisma.notification.create({
      data: {
        userId: studentAId,
        targetType: "user",
        type: "submission.reviewed",
        title: "Bài đã được chấm (mới hơn)",
        body: "Mentor A đã chấm bài Buổi 1.",
        dataJson: { submission_id: 88 },
      },
    });
    notifNewId = notifNew.id;

    readAtBefore = new Date(Date.now() - 3600_000);
    const notifRead = await prisma.notification.create({
      data: {
        userId: studentAId,
        targetType: "user",
        type: "escalation.answered",
        title: "Câu hỏi đã được trả lời (đã đọc từ trước)",
        body: "Mentor B đã trả lời.",
        readAt: readAtBefore,
      },
    });
    notifReadId = notifRead.id;

    const notifB = await prisma.notification.create({
      data: {
        userId: studentBId,
        targetType: "user",
        type: "submission.reviewed",
        title: "Thông báo của studentB — KHÔNG phải của A",
        body: "Bài của B đã được chấm.",
      },
    });
    notifBId = notifB.id;

    const notifContext = await prisma.notification.create({
      data: {
        telegramContextId,
        targetType: "telegram_context",
        type: "submission_created",
        title: "Thông báo nhóm — KHÔNG phải chuông cá nhân",
        body: "Một học viên vừa nộp bài.",
      },
    });
    notifContextId = notifContext.id;
  }, 60_000);

  afterAll(async () => {
    await prisma.notification.deleteMany({
      where: { id: { in: [notifOldId, notifNewId, notifReadId, notifBId, notifContextId] } },
    });
    await prisma.telegramContext.deleteMany({ where: { id: telegramContextId } });
    await prisma.userRole.deleteMany({ where: { userId: { in: [studentAId, studentBId] } } });
    await prisma.nguoiDung.deleteMany({ where: { id: { in: [studentAId, studentBId] } } });
    await prisma.$disconnect();
  });

  describe("GET /v1/me/notifications (R-08)", () => {
    // Sort là `ORDER BY id DESC` (repository docstring) — `id` tự tăng theo THỨ TỰ CHÈN, không
    // theo `created_at` tuỳ ý set tay. Ba fixture chèn theo thứ tự Old -> New -> Read (xem
    // `beforeAll`), nên id tăng dần Old < New < Read ⇒ DESC cho ra Read, New, Old.
    test("chỉ trả dòng của studentA, target_type='user' — dòng telegram_context và của studentB KHÔNG lọt vào, mới chèn trước", async () => {
      const result = await service.listMyNotifications(studentAId, false, 20, null);

      const ids = result.rows.map((r) => r.id);
      expect(ids).toEqual([notifReadId, notifNewId, notifOldId]);
      expect(ids).not.toContain(notifBId);
      expect(ids).not.toContain(notifContextId);
      expect(result.unreadCount).toBe(2);
      expect(result.nextCursor).toBeNull();
    });

    test("unread_only=true ⇒ chỉ 2 dòng chưa đọc của A", async () => {
      const result = await service.listMyNotifications(studentAId, true, 20, null);

      expect(result.rows.map((r) => r.id)).toEqual([notifNewId, notifOldId]);
      expect(result.rows.every((r) => r.readAt === null)).toBe(true);
    });

    test("phân trang keyset: limit=1 trả 1 dòng + nextCursor; trang kế nối liền, không lặp/không bỏ sót", async () => {
      const page1 = await service.listMyNotifications(studentAId, false, 1, null);
      expect(page1.rows.map((r) => r.id)).toEqual([notifReadId]);
      expect(page1.nextCursor).toBe(notifReadId);

      const page2 = await service.listMyNotifications(studentAId, false, 1, page1.nextCursor);
      expect(page2.rows.map((r) => r.id)).toEqual([notifNewId]);
      expect(page2.nextCursor).toBe(notifNewId);

      const page3 = await service.listMyNotifications(studentAId, false, 1, page2.nextCursor);
      expect(page3.rows.map((r) => r.id)).toEqual([notifOldId]);
      expect(page3.nextCursor).toBeNull();
    });

    test("data_json trả nguyên payload; dòng không có data_json ⇒ null", async () => {
      const result = await service.listMyNotifications(studentAId, false, 20, null);
      const newRow = result.rows.find((r) => r.id === notifNewId);
      const oldRow = result.rows.find((r) => r.id === notifOldId);

      expect(newRow?.dataJson).toEqual({ submission_id: 88 });
      expect(oldRow?.dataJson).toBeNull();
    });
  });

  describe("POST /v1/me/notifications/:id/read", () => {
    test("A đánh dấu ĐÚNG thông báo của mình (đang chưa đọc) ⇒ read_at được ghi vào DB", async () => {
      const before = await prisma.notification.findUniqueOrThrow({ where: { id: notifOldId } });
      expect(before.readAt).toBeNull();

      const result = await service.markNotificationRead(studentAId, notifOldId);

      expect(result.readAt).toBeInstanceOf(Date);
      const after = await prisma.notification.findUniqueOrThrow({ where: { id: notifOldId } });
      expect(after.readAt).not.toBeNull();
      expect(after.readAt!.getTime()).toBe(result.readAt.getTime());

      // Không đụng unread_count của B hay dòng khác của A.
      const unreadA = await service.listMyNotifications(studentAId, true, 20, null);
      expect(unreadA.unreadCount).toBe(1);
    });

    test("A đánh dấu lại thông báo ĐÃ ĐỌC TỪ TRƯỚC (notifReadId) ⇒ 200 idempotent, read_at KHÔNG đổi", async () => {
      const result = await service.markNotificationRead(studentAId, notifReadId);

      expect(result.readAt.getTime()).toBe(readAtBefore.getTime());
      const row = await prisma.notification.findUniqueOrThrow({ where: { id: notifReadId } });
      expect(row.readAt!.getTime()).toBe(readAtBefore.getTime());
    });

    test("A đánh dấu id của B ⇒ 404 NOT_FOUND, read_at của B VẪN NULL (Acceptance row T4)", async () => {
      const beforeB = await prisma.notification.findUniqueOrThrow({ where: { id: notifBId } });
      expect(beforeB.readAt).toBeNull();

      await expect(
        service.markNotificationRead(studentAId, notifBId),
      ).rejects.toMatchObject({ code: "NOT_FOUND" } satisfies Partial<HncaException>);

      const afterB = await prisma.notification.findUniqueOrThrow({ where: { id: notifBId } });
      expect(afterB.readAt).toBeNull();
    });

    test("A đánh dấu id của dòng target_type='telegram_context' ⇒ 404 NOT_FOUND, không bao giờ ghi read_at lên nó", async () => {
      await expect(
        service.markNotificationRead(studentAId, notifContextId),
      ).rejects.toMatchObject({ code: "NOT_FOUND" } satisfies Partial<HncaException>);

      const row = await prisma.notification.findUniqueOrThrow({ where: { id: notifContextId } });
      expect(row.readAt).toBeNull();
    });

    test("id không tồn tại ⇒ 404 NOT_FOUND", async () => {
      await expect(
        service.markNotificationRead(studentAId, 999999999n),
      ).rejects.toMatchObject({ code: "NOT_FOUND" } satisfies Partial<HncaException>);
    });
  });

  describe("POST /v1/me/notifications/read-all", () => {
    test("read-all của A chỉ đụng dòng CHƯA ĐỌC của A — không chạm B, không chạm telegram_context, không tự tăng lại dòng đã đọc", async () => {
      // Tại điểm này notifOldId đã được đánh dấu đọc ở test trước — chỉ còn notifNewId chưa đọc.
      const beforeUnread = await service.listMyNotifications(studentAId, true, 20, null);
      expect(beforeUnread.rows.map((r) => r.id)).toEqual([notifNewId]);

      const updated = await service.markAllNotificationsRead(studentAId);
      expect(updated).toBe(1);

      const afterA = await service.listMyNotifications(studentAId, true, 20, null);
      expect(afterA.rows).toHaveLength(0);
      expect(afterA.unreadCount).toBe(0);

      // B và dòng telegram_context không bị đụng tới.
      const rowB = await prisma.notification.findUniqueOrThrow({ where: { id: notifBId } });
      expect(rowB.readAt).toBeNull();
      const rowContext = await prisma.notification.findUniqueOrThrow({
        where: { id: notifContextId },
      });
      expect(rowContext.readAt).toBeNull();

      // Gọi lại lần 2 ⇒ idempotent, updated = 0 (không còn dòng chưa đọc nào của A).
      const updatedAgain = await service.markAllNotificationsRead(studentAId);
      expect(updatedAgain).toBe(0);
    });
  });
});
