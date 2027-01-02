import "reflect-metadata";
import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { MockLanguageModelV4 } from "ai/test";
import { STAFF_GROUP_TOOL_NAMES, WEB_TOOL_NAMES, ZALO_PRIVATE_STAFF_TOOL_NAMES, ZALO_SUBMIT_TOOL_NAMES } from "@hnca/assistant";
import { loadChaosDb01Env } from "../../common/config/chaos-db-01-env";
import { PrismaService } from "../../common/database/prisma.service";
import { PrismaModule } from "../../common/database/prisma.module";
import { HncaExceptionFilter } from "../../common/filters/hnca-exception.filter";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { ZaloServiceKeyGuard } from "../../common/guards/zalo-service-key.guard";
import { AssistantService } from "../assistant/assistant.service";
import { ASSISTANT_LANGUAGE_MODEL } from "../assistant/assistant.types";
import { R2Client } from "../storage/r2.client";
import { EMBEDDING_CLIENT, VECTOR_STORE_ADAPTER } from "../rag/rag.types";
import { UsersModule } from "../users/users.module";
import { OutboxWriterService } from "../events/outbox-writer.service";
import { ZaloLinkRepository } from "../zalo-link/zalo-link.repository";
import { ZaloLinkService } from "../zalo-link/zalo-link.service";
import { ZaloUnlinkTokenService } from "../zalo-link/zalo-unlink-token";
import { ZaloChannelController } from "./zalo-channel.controller";

jest.mock("better-auth", () => ({
  betterAuth: jest.fn(() => ({ api: {}, handler: jest.fn() })),
}));

jest.mock("@hnca/assistant", () => ({
  ...jest.requireActual("@hnca/assistant"),
  buildSystemPrompt: jest.fn((channel: string, learner?: unknown, options?: unknown) =>
    jest.requireActual<typeof import("@hnca/assistant")>("@hnca/assistant").buildSystemPrompt(channel as never, learner as never, options as never),
  ),
  buildAssistantErrorCopy: jest.fn().mockReturnValue("mock: assistant error"),
}));

const DATABASE_URL = process.env.DATABASE_URL;
const CURRENT_KEY = "zalo-current-key-for-e2e-test-at-least-32-chars";
const PREVIOUS_KEY = "zalo-previous-key-for-e2e-test-at-least-32";
const TELEGRAM_KEY = "telegram-key-must-not-authorize-zalo-e2e";
const MOCK_USAGE = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

function stopResult(text: string) {
  return {
    content: [{ type: "text" as const, text }],
    finishReason: { unified: "stop" as const, raw: undefined },
    usage: MOCK_USAGE,
    warnings: [],
  };
}

function toolCallResult(toolName: string) {
  return {
    content: [{ type: "tool-call" as const, toolCallId: "group-tool", toolName, input: "{}" }],
    finishReason: { unified: "tool-calls" as const, raw: undefined },
    usage: MOCK_USAGE,
    warnings: [],
  };
}

function assertTestDatabase(databaseUrl: string): void {
  const database = /\/([^/?]+)(?:\?.*)?$/.exec(databaseUrl)?.[1];
  if (!database || database === "hnca" || !database.toLowerCase().includes("test")) {
    throw new Error("zalo-channel.integration.spec.ts requires DATABASE_URL for an explicitly named test database.");
  }
}

if (!DATABASE_URL) throw new Error("zalo-channel.integration.spec.ts requires DATABASE_URL for an explicitly named test database.");
assertTestDatabase(DATABASE_URL);

describe("POST /v1/channels/zalo/assistant/messages", () => {
  const prefix = `zalo-channel-${randomUUID()}`;
  const userIds: bigint[] = [];
  const staffChatIds: string[] = [];
  const assistant = {
    sendMessage: jest.fn().mockResolvedValue({ reply: "Zalo reply", proposedAction: null }),
  };
  let app: INestApplication;
  let prisma: PrismaService;
  let baseUrl: string;

  afterEach(() => {
    assistant.sendMessage.mockClear();
  });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              DATABASE_URL,
              ZALO_BOT_SERVICE_SECRET: CURRENT_KEY,
              ZALO_BOT_SERVICE_SECRET_PREVIOUS: PREVIOUS_KEY,
            }),
          ],
        }),
        PrismaModule,
        UsersModule,
      ],
      controllers: [ZaloChannelController],
      providers: [
        ZaloServiceKeyGuard,
        { provide: AssistantService, useValue: assistant },
        ZaloLinkRepository,
        ZaloLinkService,
        { provide: OutboxWriterService, useValue: {} },
        { provide: ZaloUnlinkTokenService, useValue: {} },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix("v1");
    app.useGlobalFilters(new HncaExceptionFilter());
    await app.init();
    await app.listen(0);
    const address = app.getHttpServer().address();
    const port = typeof address === "object" && address ? address.port : address;
    baseUrl = `http://127.0.0.1:${port}`;
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    if (staffChatIds.length > 0) await prisma.$executeRaw`DELETE FROM he_thong.zalo_staff_groups WHERE zalo_chat_id = ANY(${staffChatIds})`;
    if (askableCohort !== null) {
      await prisma.enrollment.deleteMany({ where: { cohortId: askableCohort.cohortId } });
      await prisma.cohort.delete({ where: { id: askableCohort.cohortId } });
      await prisma.curriculumVersion.delete({ where: { id: askableCohort.versionId } });
      await prisma.course.delete({ where: { id: askableCohort.courseId } });
    }
    if (userIds.length > 0) {
      await prisma.$executeRaw`DELETE FROM he_thong.zalo_links WHERE user_id = ANY(${userIds}::bigint[])`;
      await prisma.userRole.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.nguoiDung.deleteMany({ where: { id: { in: userIds } } });
    }
    await app.close();
  });

  let askableCohort: { courseId: bigint; versionId: bigint; cohortId: bigint } | null = null;

  /** Ghi danh `active` vào một lớp bật cờ hỏi Bé Thông, chưa kết thúc — điều kiện để học viên được hỏi. */
  async function enrollInAskableCohort(userId: bigint): Promise<void> {
    if (askableCohort === null) {
      const course = await prisma.course.create({ data: { slug: `${prefix}-askable`, title: "Askable" } });
      const version = await prisma.curriculumVersion.create({ data: { courseId: course.id, versionCode: `${prefix}-v`, title: "V" } });
      const cohort = await prisma.cohort.create({
        data: { courseId: course.id, curriculumVersionId: version.id, code: `${prefix}-askable`, title: "Askable", startDate: new Date("2026-01-01"), choPhepHoiBeThong: true },
      });
      askableCohort = { courseId: course.id, versionId: version.id, cohortId: cohort.id };
    }
    await prisma.enrollment.create({ data: { userId, cohortId: askableCohort.cohortId, status: "active", activatedAt: new Date() } });
  }

  async function createLinkedUser(name: string, roles: string[], active = true): Promise<bigint> {
    const user = await prisma.nguoiDung.create({
      data: {
        email: `${prefix}-${name}@example.invalid`,
        hoTen: name,
        isActive: active,
        roles: { create: roles.map((role) => ({ role })) },
      },
    });
    userIds.push(user.id);
    return user.id;
  }

  async function link(userId: bigint, zaloUserId: string, revoked = false): Promise<void> {
    await prisma.$executeRaw`
      INSERT INTO he_thong.zalo_links (user_id, zalo_user_id, linked_via, unlinked_at)
      VALUES (${userId}, ${zaloUserId}, 'self_service', ${revoked ? new Date() : null})
    `;
  }

  function request(body: unknown, key?: string): Promise<Response> {
    return fetch(`${baseUrl}/v1/channels/zalo/assistant/messages`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(key ? { "X-Service-Key": key } : {}),
      },
      body: JSON.stringify(body),
    });
  }

  function groupRequest(body: unknown, key?: string): Promise<Response> {
    return fetch(`${baseUrl}/v1/channels/zalo/assistant/group-messages`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(key ? { "X-Service-Key": key } : {}),
      },
      body: JSON.stringify(body),
    });
  }

  function unsupportedFileRequest(body: unknown, key?: string): Promise<Response> {
    return fetch(`${baseUrl}/v1/channels/zalo/assistant/unsupported-file`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(key ? { "X-Service-Key": key } : {}),
      },
      body: JSON.stringify(body),
    });
  }

  it("rejects missing, invalid, and Telegram service keys before AssistantService", async () => {
    for (const key of [undefined, "wrong-zalo-key", TELEGRAM_KEY]) {
      const response = await request({ zalo_user_id: `${prefix}-unlinked`, message: "hello" }, key);
      expect(response.status).toBe(401);
      await expect(response.json()).resolves.toMatchObject({ error: { code: "INVALID_SERVICE_KEY" } });
    }
    expect(assistant.sendMessage).not.toHaveBeenCalled();
  });

  it("accepts previous Zalo key, uses the resolved student, and rejects body user_id", async () => {
    const studentId = await createLinkedUser("student", ["student"]);
    await enrollInAskableCohort(studentId);
    const zaloUserId = `${prefix}-student`;
    await link(studentId, zaloUserId);

    const success = await request({ zalo_user_id: zaloUserId, message: "hello" }, PREVIOUS_KEY);
    expect(success.status).toBe(200);
    expect(success.headers.get("cache-control")).toBe("private, no-store");
    await expect(success.json()).resolves.toEqual({
      success: true,
      data: { reply: "Zalo reply", proposed_action: null },
    });
    expect(assistant.sendMessage).toHaveBeenCalledWith(studentId, "hello", "zalo");

    assistant.sendMessage.mockClear();
    const rejectedBody = await request(
      { zalo_user_id: zaloUserId, user_id: "another-user", message: "hello" },
      CURRENT_KEY,
    );
    expect(rejectedBody.status).toBe(400);
    expect(assistant.sendMessage).not.toHaveBeenCalled();
  });

  it("429 cho học viên Zalo đã liên kết chỉ trả cach_goi đã tính, không lộ hồ sơ", async () => {
    const studentId = await createLinkedUser("Nguyễn Thị Lan", ["student"]);
    await enrollInAskableCohort(studentId);
    await prisma.nguoiDung.update({ where: { id: studentId }, data: { danhXung: "chi" } });
    const zaloUserId = `${prefix}-limited`;
    await link(studentId, zaloUserId);
    assistant.sendMessage.mockRejectedValueOnce(new HncaException({
      code: "ASSISTANT_USER_DAILY_LIMIT",
      message: "limit",
    }));

    const response = await request({ zalo_user_id: zaloUserId, message: "hello" }, CURRENT_KEY);
    expect(response.status).toBe(429);
    const body = await response.json() as { error: { code: string; details?: Record<string, unknown> } };
    expect(body.error).toMatchObject({ code: "ASSISTANT_USER_DAILY_LIMIT" });
    expect(body.error.details).toEqual({ cach_goi: "chị Lan" });
    const { correlation_id: _correlationId, ...errorWithoutCorrelation } = body.error as Record<string, unknown>;
    const serialized = JSON.stringify({ ...body, error: errorWithoutCorrelation });
    expect(serialized).not.toContain("Nguyễn Thị Lan");
    expect(serialized).not.toMatch(new RegExp(`[:\\[,]\\s*"?${studentId.toString()}"?\\s*[,}\\]]`, "u"));
    expect(serialized).not.toMatch(/\bsdt\b|\bho_ten\b|\buser_id\b/u);
  });

  it("returns the same ZALO_NOT_LINKED denial for unlinked, revoked, inactive, and non-eligible identities", async () => {
    const revoked = await createLinkedUser("revoked", ["student"]);
    const inactive = await createLinkedUser("inactive", ["student"], false);
    const noRole = await createLinkedUser("no-role", []);
    await link(revoked, `${prefix}-revoked`, true);
    await link(inactive, `${prefix}-inactive`);
    await link(noRole, `${prefix}-no-role`);

    const denials = await Promise.all(
      ["unlinked", "revoked", "inactive", "no-role"].map(async (suffix) => {
        const response = await request({ zalo_user_id: `${prefix}-${suffix}`, message: "hello" }, CURRENT_KEY);
        return { status: response.status, body: await response.json() };
      }),
    );
    for (const denial of denials) {
      expect(denial).toMatchObject({ status: 403, body: { error: { code: "ZALO_NOT_LINKED" } } });
    }
    expect(assistant.sendMessage).not.toHaveBeenCalled();
  });

  it("unsupported-file asks an unlinked or revoked actor for their phone number, without calling AssistantService", async () => {
    const revoked = await createLinkedUser("unsupported-revoked", ["student"]);
    const unlinkedZaloUserId = `uf-u-${randomUUID().slice(0, 12)}`;
    const revokedZaloUserId = `uf-r-${randomUUID().slice(0, 12)}`;
    await link(revoked, revokedZaloUserId, true);

    for (const zaloUserId of [unlinkedZaloUserId, revokedZaloUserId]) {
      const response = await unsupportedFileRequest({ zalo_user_id: zaloUserId }, CURRENT_KEY);
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        success: true,
        data: {
          reply: "Em chưa đọc được loại tin này trên Zalo (tệp, danh thiếp…). Để liên kết, anh/chị gõ số điện thoại đã đăng ký học với HNCA, ví dụ 0901234567. Nếu anh/chị muốn gửi tệp, vui lòng gửi qua Bé Thông trên web giúp em nhé.",
          proposed_action: null,
        },
      });
    }
    expect(assistant.sendMessage).not.toHaveBeenCalled();
  });

  it("unsupported-file tells an actor with an active link to type in words, without calling AssistantService", async () => {
    const linked = await createLinkedUser("unsupported-linked", ["student"]);
    const zaloUserId = `uf-l-${randomUUID().slice(0, 12)}`;
    await link(linked, zaloUserId);

    const response = await unsupportedFileRequest({ zalo_user_id: zaloUserId }, CURRENT_KEY);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      success: true,
      data: {
        reply: "Em chưa đọc được loại tin này trên Zalo (tệp, danh thiếp…). Anh/chị gõ nội dung bằng chữ, hoặc gửi tệp qua Bé Thông trên web giúp em nhé.",
        proposed_action: null,
      },
    });
    expect(assistant.sendMessage).not.toHaveBeenCalled();
  });

  it("unassigned group returns ZALO_GROUP_NOT_ASSIGNED before the model is called", async () => {
    assistant.sendMessage.mockClear();
    const response = await groupRequest(
      { zalo_user_id: `${prefix}-stranger`, zalo_chat_id: `${prefix}-unassigned`, message: "hello" },
      CURRENT_KEY,
    );
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      error: { code: "ZALO_GROUP_NOT_ASSIGNED", message: "Zalo group is not assigned to a cohort." },
    });
    expect(assistant.sendMessage).not.toHaveBeenCalled();
  });

  it("internal staff groups accept only linked active staff and bind the internal channel", async () => {
    const chatId = `${prefix}-staff`;
    staffChatIds.push(chatId);
    const [staff, student, inactive, revoked] = await Promise.all([
      createLinkedUser("staff", ["academic_admin"]),
      createLinkedUser("staff-student", ["student"]),
      createLinkedUser("staff-inactive", ["mentor"], false),
      createLinkedUser("staff-revoked", ["mentor"]),
    ]);
    await Promise.all([
      link(staff, `${prefix}-staff-user`),
      link(student, `${prefix}-staff-student`),
      link(inactive, `${prefix}-staff-inactive`),
      link(revoked, `${prefix}-staff-revoked`, true),
    ]);
    await prisma.$executeRaw`INSERT INTO he_thong.zalo_staff_groups (zalo_chat_id, created_by) VALUES (${chatId}, ${staff})`;

    const accepted = await groupRequest({ zalo_user_id: `${prefix}-staff-user`, zalo_chat_id: chatId, message: "tra lớp" }, CURRENT_KEY);
    expect(accepted.status).toBe(200);
    expect(assistant.sendMessage).toHaveBeenCalledWith(staff, "tra lớp", "zalo_staff_group", expect.any(Date), undefined, chatId);
    assistant.sendMessage.mockClear();

    for (const zaloUserId of [`${prefix}-staff-student`, `${prefix}-staff-inactive`, `${prefix}-staff-revoked`, `${prefix}-unlinked`]) {
      const denied = await groupRequest({ zalo_user_id: zaloUserId, zalo_chat_id: chatId, message: "tra lớp" }, CURRENT_KEY);
      expect(denied.status).toBe(403);
      await expect(denied.json()).resolves.toMatchObject({ error: { code: "ZALO_GROUP_NOT_MEMBER" } });
    }
    expect(assistant.sendMessage).not.toHaveBeenCalled();
  });

  it("a removed internal group returns ZALO_GROUP_NOT_ASSIGNED", async () => {
    const chatId = `${prefix.slice(0, 40)}-removed`;
    staffChatIds.push(chatId);
    const staff = await createLinkedUser("removed-staff", ["mentor"]);
    const zaloUserId = `rs-${randomUUID()}`;
    await link(staff, zaloUserId);
    await prisma.$executeRaw`INSERT INTO he_thong.zalo_staff_groups (zalo_chat_id, created_by, removed_at, removed_by) VALUES (${chatId}, ${staff}, now(), ${staff})`;

    const response = await groupRequest({ zalo_user_id: zaloUserId, zalo_chat_id: chatId, message: "tra lớp" }, CURRENT_KEY);
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ error: { code: "ZALO_GROUP_NOT_ASSIGNED" } });
  });
});

describe("Zalo channel through AppModule", () => {
  let app: INestApplication;
  let baseUrl: string;
  let originalValues: Map<string, string | undefined>;
  let prisma: PrismaService;
  const capturedPrompts: string[] = [];
  const capturedToolNames: string[][] = [];
  let groupToolCalled = false;
  const prefix = `zalo-group-app-${randomUUID()}`;
  const userIds: bigint[] = [];
  const staffChatIds: string[] = [];
  let cohortAId: bigint;
  let cohortBId: bigint;

  const languageModel = new MockLanguageModelV4({
    doGenerate: async (options: { prompt: unknown; tools?: unknown }) => {
      const prompt = JSON.stringify(options.prompt);
      capturedPrompts.push(prompt);
      const tools = options.tools;
      capturedToolNames.push(
        Array.isArray(tools)
          ? tools.flatMap((tool) => typeof tool === "object" && tool !== null && "name" in tool && typeof tool.name === "string" ? [tool.name] : [])
          : tools && typeof tools === "object" ? Object.keys(tools) : [],
      );
      if (prompt.includes("group-private-proof") && !groupToolCalled) {
        groupToolCalled = true;
        return toolCallResult("xem_bai_tap");
      }
      return stopResult("group reply");
    },
  });

  // Compiles + boots the ENTIRE real `AppModule` (every module the app has — assistant, rag,
  // curriculum, cohorts, submissions, ...), wires Prisma, and opens a real TCP listener. That is
  // seconds of work on its own, and this suite runs alongside many other Jest suites under
  // parallel workers, each competing for the same CPU/Postgres — Jest's default 5s hook timeout is
  // well below the real cost. 60s (same bound already used by
  // `zalo-link-admin-rbac.integration.spec.ts`'s smaller test-module boot) leaves headroom without
  // masking an actual hang.
  beforeAll(async () => {
    const env = loadChaosDb01Env();
    originalValues = new Map(Object.keys(env).map((key) => [key, process.env[key]]));
    Object.assign(process.env, { ...env, DATABASE_URL, ZALO_BOT_SERVICE_SECRET: CURRENT_KEY });

    const { AppModule } = await import("../../app.module.js");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ASSISTANT_LANGUAGE_MODEL)
      .useValue(languageModel)
      .overrideProvider(R2Client)
      .useValue({})
      .overrideProvider(VECTOR_STORE_ADAPTER)
      .useValue({ search: jest.fn().mockResolvedValue([]), searchKnowledgeDocuments: jest.fn().mockResolvedValue([]) })
      .overrideProvider(EMBEDDING_CLIENT)
      .useValue({ embedQuery: jest.fn().mockResolvedValue([0]) })
      .compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix("v1", { exclude: ["health", "health/{*path}"] });
    await app.init();
    await app.listen(0);
    const address = app.getHttpServer().address();
    const port = typeof address === "object" && address ? address.port : address;
    baseUrl = `http://127.0.0.1:${port}`;
    prisma = app.get(PrismaService);

    const course = await prisma.course.create({ data: { slug: `${prefix}-course`, title: "Group route test" } });
    const curriculumVersion = await prisma.curriculumVersion.create({
      data: { courseId: course.id, versionCode: `${prefix}-v1`, title: "V1" },
    });
    const [cohortA, cohortB] = await Promise.all([
      prisma.cohort.create({
        data: { courseId: course.id, curriculumVersionId: curriculumVersion.id, code: `${prefix}-A`, title: "A", startDate: new Date("2026-01-01") },
      }),
      prisma.cohort.create({
        data: { courseId: course.id, curriculumVersionId: curriculumVersion.id, code: `${prefix}-B`, title: "B", startDate: new Date("2026-01-01") },
      }),
    ]);
    cohortAId = cohortA.id;
    cohortBId = cohortB.id;
    await prisma.$executeRaw`INSERT INTO he_thong.zalo_group_cohorts (zalo_chat_id, cohort_id) VALUES (${`${prefix}-chat`}, ${cohortA.id})`;
  }, 60_000);

  afterAll(async () => {
    if (cohortAId !== undefined) {
      if (staffChatIds.length > 0) await prisma.$executeRaw`DELETE FROM he_thong.zalo_staff_groups WHERE zalo_chat_id = ANY(${staffChatIds})`;
      await prisma.$executeRaw`DELETE FROM he_thong.zalo_group_cohorts WHERE cohort_id IN (${cohortAId}, ${cohortBId})`;
      await prisma.$executeRaw`DELETE FROM he_thong.assistant_turns WHERE user_id = ANY(${userIds}::bigint[]) OR cohort_id IN (${cohortAId}, ${cohortBId})`;
      await prisma.assistantUsage.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.assignmentSubmission.deleteMany({ where: { enrollment: { cohortId: { in: [cohortAId, cohortBId] } } } });
      await prisma.assignment.deleteMany({ where: { lesson: { curriculumVersionId: (await prisma.cohort.findUniqueOrThrow({ where: { id: cohortAId } })).curriculumVersionId } } });
      await prisma.cohortSession.deleteMany({ where: { cohortId: { in: [cohortAId, cohortBId] } } });
      await prisma.enrollment.deleteMany({ where: { cohortId: { in: [cohortAId, cohortBId] } } });
      await prisma.trainerAssignment.deleteMany({ where: { cohortId: { in: [cohortAId, cohortBId] } } });
      await prisma.$executeRaw`DELETE FROM he_thong.zalo_links WHERE user_id = ANY(${userIds}::bigint[])`;
      await prisma.userRole.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.nguoiDung.deleteMany({ where: { id: { in: userIds } } });
      const cohortA = await prisma.cohort.findUnique({ where: { id: cohortAId } });
      if (cohortA) {
        await prisma.cohort.deleteMany({ where: { id: { in: [cohortAId, cohortBId] } } });
        await prisma.lesson.deleteMany({ where: { curriculumVersionId: cohortA.curriculumVersionId } });
        await prisma.curriculumVersion.delete({ where: { id: cohortA.curriculumVersionId } });
        await prisma.course.delete({ where: { id: cohortA.courseId } });
      }
    }
    await app.close();
    for (const [key, value] of originalValues) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("exposes the Zalo route through AppModule and rejects a missing service key", async () => {
    const response = await fetch(`${baseUrl}/v1/channels/zalo/assistant/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ zalo_user_id: "unlinked", message: "hello" }),
    });

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({ error: { code: "INVALID_SERVICE_KEY" } });
  });

  it("exposes the group route through AppModule and rejects a missing service key", async () => {
    const response = await fetch(`${baseUrl}/v1/channels/zalo/assistant/group-messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ zalo_user_id: "unlinked", zalo_chat_id: "unassigned", message: "hello" }),
    });
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({ error: { code: "INVALID_SERVICE_KEY" } });
  });

  it("uses the real AppModule group route to enforce cohort membership and keep group tool results public", async () => {
    async function createUser(label: string, roles: string[]): Promise<bigint> {
      const user = await prisma.nguoiDung.create({
        data: { email: `${prefix}-${label}@example.invalid`, hoTen: label, roles: { create: roles.map((role) => ({ role })) } },
      });
      userIds.push(user.id);
      await prisma.$executeRaw`INSERT INTO he_thong.zalo_links (user_id, zalo_user_id, linked_via) VALUES (${user.id}, ${`${prefix}-${label}`}, 'staff')`;
      return user.id;
    }

    const [studentA, studentB, trainerA, trainerB, _outsider, academicAdmin, assignmentWithoutStaffRole] = await Promise.all([
      createUser("student-a", ["student"]),
      createUser("student-b", ["student"]),
      createUser("trainer-a", ["trainer"]),
      createUser("trainer-b", ["trainer"]),
      createUser("outsider", ["student"]),
      createUser("admin-a", ["academic_admin"]),
      createUser("ta-no-role", ["academic_admin"]),
    ]);
    const enrollmentA = await prisma.enrollment.create({ data: { userId: studentA, cohortId: cohortAId, status: "active", activatedAt: new Date() } });
    await prisma.enrollment.create({ data: { userId: studentB, cohortId: cohortBId, status: "active", activatedAt: new Date() } });
    await prisma.enrollment.create({ data: { userId: academicAdmin, cohortId: cohortAId, status: "active", activatedAt: new Date() } });
    await prisma.trainerAssignment.create({ data: { trainerId: trainerA, cohortId: cohortAId } });
    await prisma.trainerAssignment.create({ data: { trainerId: trainerB, cohortId: cohortBId } });
    await prisma.trainerAssignment.create({ data: { trainerId: assignmentWithoutStaffRole, cohortId: cohortAId } });
    const cohortA = await prisma.cohort.findUniqueOrThrow({ where: { id: cohortAId } });
    const lesson = await prisma.lesson.create({ data: { curriculumVersionId: cohortA.curriculumVersionId, orderIndex: 1, title: "Private submission" } });
    const assignment = await prisma.assignment.create({ data: { lessonId: lesson.id, title: "Private", promptMarkdown: "private", maxAttempts: 3 } });
    await prisma.curriculumVersion.update({ where: { id: cohortA.curriculumVersionId }, data: { status: "published" } });
    await prisma.cohortSession.create({
      data: { cohortId: cohortAId, lessonId: lesson.id, sessionDate: new Date(Date.now() + 86400000), releasedAt: new Date(), calendarEventUid: `${prefix}-session` },
    });
    await prisma.assignmentSubmission.create({
      data: { enrollmentId: enrollmentA.id, assignmentId: assignment.id, attemptNo: 2, status: "passed", submissionText: "private work" },
    });

    const group = (zaloUserId: string, message = "hello") => fetch(`${baseUrl}/v1/channels/zalo/assistant/group-messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Service-Key": CURRENT_KEY, "X-Correlation-Id": "00000000-0000-4000-8000-000000000003" },
      body: JSON.stringify({ zalo_user_id: zaloUserId, zalo_chat_id: `${prefix}-chat`, message }),
    });

    await expect(group(`${prefix}-student-b`)).resolves.toMatchObject({ status: 403 });
    const trainerAResponse = await group(`${prefix}-trainer-a`);
    expect(trainerAResponse.status).toBe(200);
    // Mọi vai staff được hỏi trong nhóm lớp, không cần gán lớp hay ghi danh.
    await expect(group(`${prefix}-trainer-b`)).resolves.toMatchObject({ status: 200 });
    await expect(group(`${prefix}-admin-a`)).resolves.toMatchObject({ status: 200 });
    await expect(group(`${prefix}-ta-no-role`)).resolves.toMatchObject({ status: 200 });

    const [unlinked, linked] = await Promise.all([
      group(`${prefix}-unlinked`),
      group(`${prefix}-outsider`),
    ]);
    const anonymousDenial = { status: unlinked.status, body: await unlinked.text() };
    expect(anonymousDenial.status).toBe(403);
    expect(anonymousDenial).toEqual({ status: linked.status, body: await linked.text() });

    const privateResult = await group(`${prefix}-student-a`, "group-private-proof");
    expect(privateResult.status).toBe(200);
    const toolResultPrompt = capturedPrompts.at(-1) ?? "";
    expect(toolResultPrompt).toContain("Private");
    expect(toolResultPrompt).not.toContain("passed");
    expect(toolResultPrompt).not.toContain("current_attempts");
    expect(toolResultPrompt).not.toContain("submission");
  }, 60_000);

  it("passes the private, class-group, and staff-group tool boundaries through the real AppModule", async () => {
    async function createUser(label: string, roles: string[]): Promise<bigint> {
      const user = await prisma.nguoiDung.create({
        data: { email: `${prefix}-${label}@example.invalid`, hoTen: label, roles: { create: roles.map((role) => ({ role })) } },
      });
      userIds.push(user.id);
      await prisma.$executeRaw`INSERT INTO he_thong.zalo_links (user_id, zalo_user_id, linked_via) VALUES (${user.id}, ${`${prefix}-${label}`}, 'staff')`;
      return user.id;
    }

    const [student, staff] = await Promise.all([createUser("tool-student", ["student"]), createUser("tool-staff", ["trainer"])]);
    await prisma.enrollment.create({ data: { userId: student, cohortId: cohortAId, status: "active", activatedAt: new Date() } });
    const staffChatId = `${prefix}-staff-tools`;
    staffChatIds.push(staffChatId);
    await prisma.$executeRaw`INSERT INTO he_thong.zalo_staff_groups (zalo_chat_id, created_by) VALUES (${staffChatId}, ${staff})`;

    const request = (path: string, body: object) => fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Service-Key": CURRENT_KEY, "X-Correlation-Id": "00000000-0000-4000-8000-000000000004" },
      body: JSON.stringify(body),
    });

    capturedToolNames.length = 0;
    await expect(request("/v1/channels/zalo/assistant/messages", { zalo_user_id: `${prefix}-tool-student`, message: "chat riêng" })).resolves.toMatchObject({ status: 200 });
    await expect(request("/v1/channels/zalo/assistant/group-messages", { zalo_user_id: `${prefix}-tool-student`, zalo_chat_id: `${prefix}-chat`, message: "nhóm lớp" })).resolves.toMatchObject({ status: 200 });
    await expect(request("/v1/channels/zalo/assistant/group-messages", { zalo_user_id: `${prefix}-tool-staff`, zalo_chat_id: staffChatId, message: "nhóm nội bộ" })).resolves.toMatchObject({ status: 200 });

    expect(capturedToolNames).toHaveLength(3);
    expect(capturedToolNames[0]?.sort()).toEqual([...Object.values(WEB_TOOL_NAMES), ...Object.values(ZALO_SUBMIT_TOOL_NAMES)].sort());
    expect(capturedToolNames[1]?.sort()).toEqual(Object.values(WEB_TOOL_NAMES).sort());
    expect(capturedToolNames[2]?.sort()).toEqual(Object.values(STAFF_GROUP_TOOL_NAMES).sort());
  }, 60_000);

  it("grants staff tools in private Zalo per DB request, preserves a dual-role learner toolset, and never grants them to class-group or web", async () => {
    const privateStaffToolNames = Object.values(ZALO_PRIVATE_STAFF_TOOL_NAMES);
    const createUser = async (label: string, roles: string[]): Promise<bigint> => {
      const user = await prisma.nguoiDung.create({
        data: { email: `${prefix}-${label}@example.invalid`, hoTen: label, roles: { create: roles.map((role) => ({ role })) } },
      });
      userIds.push(user.id);
      await prisma.$executeRaw`INSERT INTO he_thong.zalo_links (user_id, zalo_user_id, linked_via) VALUES (${user.id}, ${`${prefix}-${label}`}, 'staff')`;
      return user.id;
    };
    const [student, staff, dualRole] = await Promise.all([
      createUser("pst", ["student"]),
      createUser("psf", ["mentor"]),
      createUser("pdu", ["student", "trainer"]),
    ]);
    await Promise.all([
      prisma.enrollment.create({ data: { userId: student, cohortId: cohortAId, status: "active", activatedAt: new Date() } }),
      prisma.enrollment.create({ data: { userId: dualRole, cohortId: cohortAId, status: "active", activatedAt: new Date() } }),
    ]);
    const request = (path: string, body: object) => fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Service-Key": CURRENT_KEY, "X-Correlation-Id": "00000000-0000-4000-8000-000000000006" },
      body: JSON.stringify(body),
    });

    capturedPrompts.length = 0;
    capturedToolNames.length = 0;
    await expect(request("/v1/channels/zalo/assistant/messages", { zalo_user_id: `${prefix}-pst`, message: "học viên" })).resolves.toMatchObject({ status: 200 });
    await expect(request("/v1/channels/zalo/assistant/messages", { zalo_user_id: `${prefix}-psf`, message: "đội ngũ" })).resolves.toMatchObject({ status: 200 });
    await expect(request("/v1/channels/zalo/assistant/messages", { zalo_user_id: `${prefix}-pdu`, message: "cả hai" })).resolves.toMatchObject({ status: 200 });

    expect(capturedToolNames.map((names) => names.sort())).toEqual([
      [...Object.values(WEB_TOOL_NAMES), ...Object.values(ZALO_SUBMIT_TOOL_NAMES)].sort(),
      privateStaffToolNames.sort(),
      [...Object.values(WEB_TOOL_NAMES), ...privateStaffToolNames].sort(),
    ]);
    expect(capturedPrompts[0]).not.toContain("SĐT và email học viên khi anh chị hỏi");
    expect(capturedPrompts[1]).toContain("SĐT và email học viên khi anh chị hỏi");
    expect(capturedPrompts[2]).toContain("SĐT và email học viên khi anh chị hỏi");
    expect(capturedToolNames[0]).not.toContain(STAFF_GROUP_TOOL_NAMES.DANH_BA_STAFF);
    expect(capturedToolNames[1]).toContain(STAFF_GROUP_TOOL_NAMES.DANH_BA_STAFF);
    expect(capturedToolNames[2]).toContain(STAFF_GROUP_TOOL_NAMES.DANH_BA_STAFF);

    await createUser("pad", ["academic_admin"]);
    capturedToolNames.length = 0;
    await expect(request("/v1/channels/zalo/assistant/messages", { zalo_user_id: `${prefix}-pad`, message: "quản trị" })).resolves.toMatchObject({ status: 200 });
    expect(capturedToolNames.map((names) => [...names].sort())).toEqual([[...privateStaffToolNames].sort()]);
    expect(capturedToolNames[0]).toContain(STAFF_GROUP_TOOL_NAMES.DANH_BA_STAFF);

    await prisma.userRole.delete({ where: { userId_role: { userId: dualRole, role: "trainer" } } });
    capturedPrompts.length = 0;
    capturedToolNames.length = 0;
    await expect(request("/v1/channels/zalo/assistant/messages", { zalo_user_id: `${prefix}-pdu`, message: "sau khi gỡ vai" })).resolves.toMatchObject({ status: 200 });
    expect(capturedToolNames).toEqual([[...Object.values(WEB_TOOL_NAMES), ...Object.values(ZALO_SUBMIT_TOOL_NAMES)]]);
    expect(capturedPrompts[0]).not.toContain("SĐT và email học viên khi anh chị hỏi");

    capturedToolNames.length = 0;
    // Mọi staff (kể cả mentor không được gán lớp) tag bot trong nhóm lớp ⇒ AI trả lời.
    await expect(request("/v1/channels/zalo/assistant/group-messages", { zalo_user_id: `${prefix}-psf`, zalo_chat_id: `${prefix}-chat`, message: "nhóm lớp" })).resolves.toMatchObject({ status: 200 });
    capturedToolNames.length = 0;
    await expect(app.get(AssistantService).sendMessage(staff, "web", "web", new Date(), undefined, undefined, { isStaff: true, includeLearnerTools: false })).resolves.toMatchObject({ reply: "group reply" });
    expect(capturedToolNames).toEqual([Object.values(WEB_TOOL_NAMES)]);
  }, 60_000);

  it("keeps a staff member in the assigned class-group channel, prompt, tools, and nhom stream", async () => {
    const member = await prisma.nguoiDung.create({
      data: {
        email: `${prefix}-dual-role-class@example.invalid`,
        hoTen: "Dual role class member",
        roles: { create: [{ role: "student" }, { role: "trainer" }] },
      },
    });
    userIds.push(member.id);
    const zaloUserId = `${prefix}-dual`;
    await prisma.$executeRaw`INSERT INTO he_thong.zalo_links (user_id, zalo_user_id, linked_via) VALUES (${member.id}, ${zaloUserId}, 'staff')`;
    await prisma.enrollment.create({ data: { userId: member.id, cohortId: cohortAId, status: "active", activatedAt: new Date() } });

    const message = `class-group-staff-member-${randomUUID()}`;
    capturedPrompts.length = 0;
    capturedToolNames.length = 0;
    const response = await fetch(`${baseUrl}/v1/channels/zalo/assistant/group-messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Service-Key": CURRENT_KEY, "X-Correlation-Id": "00000000-0000-4000-8000-000000000005" },
      body: JSON.stringify({ zalo_user_id: zaloUserId, zalo_chat_id: `${prefix}-chat`, message }),
    });

    expect(response.status).toBe(200);
    expect(capturedPrompts).toHaveLength(1);
    expect(capturedPrompts[0]).toContain("nhóm lớp trên Zalo");
    expect(capturedPrompts[0]).not.toContain("zalo_staff_group");
    expect(capturedToolNames).toEqual([Object.values(WEB_TOOL_NAMES)]);

    const questions = await prisma.$queryRaw<Array<{ id: bigint }>>`
      SELECT id
      FROM he_thong.assistant_turns
      WHERE user_id = ${member.id} AND noi_dung = ${message}
    `;
    expect(questions).toHaveLength(1);
    const questionId = questions[0]!.id;
    const turns = await prisma.$queryRaw<Array<{ user_id: string | null; pham_vi: string; cohort_id: string | null; zalo_chat_id: string | null; kenh: string }>>`
      SELECT user_id::text, pham_vi, cohort_id::text, zalo_chat_id, kenh
      FROM he_thong.assistant_turns
      WHERE id BETWEEN ${questionId} AND ${questionId + 1n}
      ORDER BY id
    `;
    expect(turns).toEqual([
      { user_id: member.id.toString(), pham_vi: "nhom", cohort_id: cohortAId.toString(), zalo_chat_id: null, kenh: "zalo_group" },
      { user_id: null, pham_vi: "nhom", cohort_id: cohortAId.toString(), zalo_chat_id: null, kenh: "zalo_group" },
    ]);
  }, 60_000);
});
