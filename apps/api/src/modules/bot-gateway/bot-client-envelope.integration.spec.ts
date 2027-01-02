import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import type { PrismaService } from "../../common/database/prisma.service";

/**
 * Integration test THẬT (PLAN-bot-gateway-reconnect.md §6 mục 3) — bổ sung
 * lớp thứ 3 mà unit test (mock fetch) + contract test (literal so tay) đều
 * KHÔNG bắt được: route/DTO/header đúng NHƯNG chạy trên `apps/api` THẬT vẫn
 * fail vì lý do khác (guard order, resolve actor, context policy...).
 *
 * TÁI DÙNG pattern `apps/api/load-test/bootstrap.ts` (`Test.createTestingModule`
 * load nguyên `AppModule` thật, guard `assertNotProductionDatabase` chặn
 * chạy nhầm DB production) — KHÔNG viết lại hạ tầng bootstrap từ đầu.
 *
 * SỐNG Ở `apps/api` (không phải `apps/bot`) — quyết định kiến trúc PLAN §6
 * mục 3 để ngỏ "lúc code": `apps/api` đã có sẵn `@nestjs/testing` + Prisma +
 * jest, còn `apps/bot` chạy `tsx --test` (ESM, không có NestJS deps) — chi
 * phí dựng lại `TestingModule` ở phía `apps/bot` cao hơn nhiều so với gọi
 * HTTP THẬT từ đây bằng đúng envelope `apiClient.ts` gửi (path/header/body
 * copy tay, KHÔNG import chéo package — cùng giới hạn đã ghi ở
 * `botGateway.contract.spec.ts` phía `apps/bot`).
 *
 * ⚠️ CHƯA CHẠY TRONG PHIÊN COWORK NÀY — sandbox không có Postgres/Docker
 * (`pg_isready`/`docker` đều "command not found"). Mặc định SKIP toàn bộ
 * suite trừ khi set `RUN_BOT_INTEGRATION=1` VÀ `DATABASE_URL` trỏ DB có tên
 * chứa "test" (KHÔNG BAO GIỜ "hnca"). Panda/phiên sau PHẢI tự chạy
 * (`RUN_BOT_INTEGRATION=1 pnpm --filter @hnca/api test -- bot-client-envelope`)
 * trên máy có Postgres test + Qdrant reachable TRƯỚC KHI merge — PASS review
 * độc lập KHÔNG thay thế bước này (RULES §E10/§E21).
 */

function assertNotProductionDatabase(databaseUrl: string | undefined): void {
  const match = /\/([^/?]+)(\?.*)?$/.exec(databaseUrl ?? "");
  const dbName = match?.[1];
  if (!dbName || dbName === "hnca" || !dbName.toLowerCase().includes("test")) {
    throw new Error(
      `DATABASE_URL ("${dbName ?? "?"}") không rõ ràng là DB test — fail-closed, không chạy integration test.`,
    );
  }
}

const shouldRun = process.env.RUN_BOT_INTEGRATION === "1";

const describeIfEnabled = shouldRun ? describe : describe.skip;

describeIfEnabled("Bot Gateway — integration thật qua envelope apiClient.ts (INTEGRATION-BOT-01)", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let baseUrl: string;

  const FAKE_TELEGRAM_USER_ID = 900_000_001n;
  let userId: bigint;
  let cohort: { id: bigint };

  beforeAll(async () => {
    assertNotProductionDatabase(process.env.DATABASE_URL);

    const { AppModule } = await import("../../app.module.js");
    const { PrismaService: RealPrismaService } = await import("../../common/database/prisma.service.js");

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix("v1", { exclude: ["health", "health/{*path}"] });
    await app.init();
    await app.listen(0);
    const address = app.getHttpServer().address();
    const port = typeof address === "object" && address ? address.port : address;
    baseUrl = `http://127.0.0.1:${port}`;

    prisma = app.get(RealPrismaService);

    const user = await prisma.nguoiDung.create({
      data: {
        email: `bot-integration-${Date.now()}@example.test`,
        hoTen: "Integration Test Student",
        roles: { create: { role: "student" } },
        telegramAccount: {
          create: { telegramUserId: FAKE_TELEGRAM_USER_ID, telegramUsername: "integration_test" },
        },
      },
    });
    userId = user.id;

    // Context `dm` (`X-Bot-Actor-Telegram-Chat-Id` == `X-Bot-Actor-Telegram-User-Id`,
    // convention DM 1-1 của bot Telegram) — đủ để `TelegramContextGuard` cho qua
    // các route `@AllowedContexts("dm", ...)` (students/upcoming-sessions,
    // assignments/open, escalations, rag/query).
    await prisma.telegramContext.create({
      data: { telegramChatId: FAKE_TELEGRAM_USER_ID, messageThreadId: 0n, contextType: "dm" },
    });

    // BUG THẬT phát hiện lúc Panda tự chạy suite này lần đầu (2026-08-30):
    // GET /v1/bot/students/upcoming-sessions trả 403 NOT_ENROLLED thay vì 200
    // vì actor test KHÔNG có Enrollment nào — `cohorts.repository.ts`
    // `findUpcomingSessionsForStudent` trả `null` (không tìm thấy enrollment
    // "active"/"completed"/"suspended") -> `cohorts.service.ts` throw
    // NOT_ENROLLED có chủ đích. KHÔNG PHẢI regression của PLAN-bot-gateway-
    // reconnect — là lỗ hổng dữ liệu seed của chính test này. Seed đủ
    // Course → CurriculumVersion → Lesson → Cohort → CohortSession →
    // Enrollment("active") để bài test đi đúng happy-path thật, thay vì né
    // bằng cách nới lỏng assertion (giữ nguyên `toBe(200)` có ý nghĩa).
    const course = await prisma.course.create({
      data: { slug: `bot-integration-course-${Date.now()}`, title: "Integration Test Course" },
    });
    const curriculumVersion = await prisma.curriculumVersion.create({
      data: { courseId: course.id, versionCode: "v1", title: "v1" },
    });
    const lesson = await prisma.lesson.create({
      data: { curriculumVersionId: curriculumVersion.id, orderIndex: 1, title: "Buổi 1 — Integration Test" },
    });
    cohort = await prisma.cohort.create({
      data: {
        courseId: course.id,
        curriculumVersionId: curriculumVersion.id,
        code: `BOT-IT-${Date.now()}`,
        title: "Bot Integration Test Cohort",
        startDate: new Date(),
      },
    });
    await prisma.cohortSession.create({
      data: {
        cohortId: cohort.id,
        lessonId: lesson.id,
        sessionDate: new Date(Date.now() + 24 * 60 * 60 * 1000), // ngày mai — "upcoming" thật
        calendarEventUid: `bot-integration-${Date.now()}@hnca.test`,
      },
    });
    // status="active" đòi hỏi activatedAt (chk_enrollment_active_has_activated_at,
    // db/migrations — bug thật phát hiện lúc Panda tự chạy suite này).
    await prisma.enrollment.create({
      data: { userId, cohortId: cohort.id, status: "active", activatedAt: new Date() },
    });
  }, 60_000);

  afterAll(async () => {
    await prisma.enrollment.deleteMany({ where: { userId } });
    await prisma.cohortSession.deleteMany({ where: { cohortId: cohort.id } });
    await prisma.cohort.deleteMany({ where: { id: cohort.id } });
    await prisma.telegramContext.deleteMany({ where: { telegramChatId: FAKE_TELEGRAM_USER_ID } });
    await prisma.telegramAccount.deleteMany({ where: { telegramUserId: FAKE_TELEGRAM_USER_ID } });
    await prisma.userRole.deleteMany({ where: { userId } });
    await prisma.nguoiDung.deleteMany({ where: { id: userId } });
    await app.close();
  });

  function actorHeaders(updateId: number) {
    return {
      "Content-Type": "application/json",
      "X-Service-Key": process.env.BOT_SERVICE_SECRET ?? "",
      "X-Bot-Actor-Telegram-User-Id": FAKE_TELEGRAM_USER_ID.toString(),
      "X-Bot-Actor-Telegram-Chat-Id": FAKE_TELEGRAM_USER_ID.toString(),
      "X-Bot-Actor-Telegram-Update-Id": String(updateId),
      "X-Bot-Actor-Message-Thread-Id": "0",
      "Idempotency-Key": randomUUID(),
      "X-Correlation-ID": randomUUID(),
    };
  }

  it("INTEGRATION-BOT-01: GET /v1/bot/students/upcoming-sessions — actor đã link + context dm hợp lệ -> KHÔNG 404 (route thật tồn tại), KHÔNG 401/403 (envelope đúng)", async () => {
    const res = await fetch(`${baseUrl}/v1/bot/students/upcoming-sessions`, {
      method: "GET",
      headers: actorHeaders(1),
    });

    assert404NeverHit(res.status);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { sessions: Array<{ cohort_id: number }> };
    expect(Array.isArray(body.sessions)).toBe(true);
    // Siết thật (không chỉ "là mảng") — actor đã enroll active vào 1 cohort có
    // đúng 1 session tương lai seed sẵn ở beforeAll, phải thấy được nó.
    expect(body.sessions.length).toBeGreaterThan(0);
    expect(body.sessions.some((s) => s.cohort_id === Number(cohort.id))).toBe(true);
  });

  it("INTEGRATION-BOT-02: GET /v1/bot/assignments/open — envelope đúng, route thật tồn tại (200, KHÔNG 404/401/403)", async () => {
    const res = await fetch(`${baseUrl}/v1/bot/assignments/open`, { method: "GET", headers: actorHeaders(2) });
    assert404NeverHit(res.status);
    expect(res.status).toBe(200);
  });

  it("INTEGRATION-BOT-03: POST /v1/bot/escalations — thiếu cohort_id thật (chưa enroll) -> lỗi NGHIỆP VỤ có mã (403 NOT_ENROLLED hoặc tương đương), KHÔNG PHẢI 404 route-not-found", async () => {
    const res = await fetch(`${baseUrl}/v1/bot/escalations`, {
      method: "POST",
      headers: actorHeaders(3),
      body: JSON.stringify({ cohort_id: 999_999, question: "câu hỏi test integration", reason: "cau_kho" }),
    });
    assert404NeverHit(res.status);
    expect(res.status).not.toBe(200);
    expect(res.status).not.toBe(201);
    const body = (await res.json()) as { success: boolean; error?: { code?: string } };
    expect(body.success).toBe(false);
    expect(typeof body.error?.code).toBe("string");
  });

  it("INTEGRATION-BOT-04: POST /v1/bot/rag/query — cohort không tồn tại -> lỗi nghiệp vụ có mã, KHÔNG PHẢI 404 route-not-found", async () => {
    const res = await fetch(`${baseUrl}/v1/bot/rag/query`, {
      method: "POST",
      headers: actorHeaders(4),
      body: JSON.stringify({ cohort_id: 999_999, query_text: "câu hỏi test integration" }),
    });
    assert404NeverHit(res.status);
    expect(res.status).not.toBe(200);
  });

  it("INTEGRATION-BOT-05: POST /v1/bot/telegram/link — actor MỚI (chưa từng link) + token rác -> 400 INVALID_OR_EXPIRED_TOKEN, KHÔNG PHẢI 404 route-not-found (Ingress Class A, không cần telegram_contexts)", async () => {
    const res = await fetch(`${baseUrl}/v1/bot/telegram/link`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Service-Key": process.env.BOT_SERVICE_SECRET ?? "",
        "X-Bot-Actor-Telegram-User-Id": "900000099",
        "X-Bot-Actor-Telegram-Chat-Id": "900000099",
        "X-Bot-Actor-Telegram-Update-Id": "5",
        "X-Bot-Actor-Message-Thread-Id": "0",
        "Idempotency-Key": randomUUID(),
        "X-Correlation-ID": randomUUID(),
      },
      body: JSON.stringify({
        link_token: "obviously-not-a-real-token-xxxxxxxx",
        telegram_user: { id: 900_000_099, username: "int_test_new" },
      }),
    });
    assert404NeverHit(res.status);
    expect(res.status).toBe(400);
  });

  function assert404NeverHit(status: number): void {
    // Đây LÀ điểm cốt lõi PLAN này tồn tại để sửa: bug gốc là 5 route bot cũ
    // gọi SAI PATH, nhận 404 TOÀN BỘ (`.ai/KNOWN_ISSUES.md`). Bất kỳ test nào
    // ở file này nhận 404 nghĩa là path vẫn sai — assert tường minh, không
    // để lẫn vào các expect() khác.
    expect(status).not.toBe(404);
  }
});
