/** `@hnca/assistant` publish qua `dist/` ESM thuần — ts-jest của `apps/api` không transpile được
 * (cùng lý do đã ghi ở `assistant.service.spec.ts`). `apps/api/package.json`
 * `jest.moduleNameMapper` trỏ specifier này sang TS source thật — `jest.requireActual()` lấy
 * NGUYÊN `WEB_TOOL_NAMES`/schema tham số thật (`AssistantModule` dựng tool bằng ĐÚNG schema
 * `.strict()` đó; test row 1 "Zero Authority" phụ thuộc trực tiếp vào việc đây là schema thật,
 * không phải một bản chép tay), chỉ ghi đè `buildSystemPrompt`. */
jest.mock("@hnca/assistant", () => ({
  ...jest.requireActual("@hnca/assistant"),
  buildSystemPrompt: jest.fn().mockReturnValue("SYSTEM PROMPT (mocked for jest)"),
}));

/** ESM-only, xem `me.module.spec.ts`. */
jest.mock("better-auth", () => ({
  betterAuth: jest.fn(() => ({ api: {}, handler: jest.fn() })),
}));

import { Test } from "@nestjs/testing";
import { buildAssistantErrorCopy, buildSystemPrompt, STAFF_GROUP_TOOL_NAMES } from "@hnca/assistant";
import { ConfigModule } from "@nestjs/config";
import type { ToolSet } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { PrismaClient } from "@prisma/client";
import { PrismaModule } from "../../common/database/prisma.module";
import { EventsModule } from "../events/events.module";
import { AuditModule } from "../audit/audit.module";
import { R2Client } from "../storage/r2.client";
import { VECTOR_STORE_ADAPTER, EMBEDDING_CLIENT } from "../rag/rag.types";
import { PrismaService } from "../../common/database/prisma.service";
import { AssistantModule } from "./assistant.module";
import { AssistantService } from "./assistant.service";
import { ASSISTANT_LANGUAGE_MODEL, ASSISTANT_STAFF_GROUP_TOOL_FACTORY, type AssistantStaffGroupToolFactory } from "./assistant.types";
import { AssistantStaffToolsRepository } from "./assistant-staff-tools.repository";
import { createZaloStaffGroupToolFactory } from "./assistant.tools";

/**
 * Acceptance rows 1 (Zero Authority qua tool) và 2 (step_limit với tool THẬT), mục 4
 * (`.ai/DC-be-thong-web-muc-4.md` §6). Dựng `AssistantModule` qua ĐÚNG DI của Nest (không tự lắp
 * tool bằng tay) trên Postgres THẬT — chỉ `ASSISTANT_LANGUAGE_MODEL` là `MockLanguageModelV4`
 * (`ai/test`, không mạng, `AnthropicAssistantModel` thật xử lý `stopWhen`/`step_limit`) và ba
 * provider hạ tầng ngoài phạm vi test này (`R2Client`/RAG adapter) bị override để không cần
 * R2/Qdrant/Gemini thật — `CohortsService`/`EnrollmentService`/`AssistantService` đều THẬT, chạm
 * DB thật.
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
  throw new Error("assistant-tools.integration.spec.ts requires DATABASE_URL; do not skip this test.");
}
assertNotProductionDatabase(DATABASE_URL);

async function buildAssistantModule(languageModel: MockLanguageModelV4) {
  const moduleRef = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
      PrismaModule,
      EventsModule,
      AuditModule,
      AssistantModule,
    ],
  })
    .overrideProvider(ASSISTANT_LANGUAGE_MODEL)
    .useValue(languageModel)
    .overrideProvider(R2Client)
    .useValue({})
    .overrideProvider(VECTOR_STORE_ADAPTER)
    .useValue({ search: jest.fn().mockResolvedValue([]), searchKnowledgeDocuments: jest.fn().mockResolvedValue([]) })
    .overrideProvider(EMBEDDING_CLIENT)
    .useValue({ embedQuery: jest.fn().mockResolvedValue([0]) })
    .compile();
  return moduleRef;
}

interface SeededStudent {
  userId: bigint;
  cohortCode: string;
}

/** Dựng 1 course/curriculum-version/cohort/lesson/session/enrollment `active` tối thiểu cho một
 * học viên — đủ để `xem_lich_hoc` (`CohortsService.getUpcomingSessionsForStudent`) trả về ĐÚNG 1
 * buổi sắp tới gắn `cohort_code` của actor đó. */
async function seedStudentWithUpcomingSession(prisma: PrismaClient, label: string): Promise<SeededStudent> {
  const suffix = `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const user = await prisma.nguoiDung.create({
    data: { email: `assistant-tools-${suffix}@test.local`, hoTen: `Assistant Tools ${label}` },
  });
  const course = await prisma.course.create({
    data: { slug: `course-${suffix}`, title: `Course ${label}` },
  });
  const curriculumVersion = await prisma.curriculumVersion.create({
    data: { courseId: course.id, versionCode: `v1-${suffix}`, title: "V1" },
  });
  const cohortCode = `COHORT-${suffix}`;
  const cohort = await prisma.cohort.create({
    data: {
      courseId: course.id,
      curriculumVersionId: curriculumVersion.id,
      code: cohortCode,
      title: `Cohort ${label}`,
      startDate: new Date("2026-01-01T00:00:00.000Z"),
    },
  });
  const lesson = await prisma.lesson.create({
    data: { curriculumVersionId: curriculumVersion.id, orderIndex: 1, title: `Buổi 1 ${label}` },
  });
  await prisma.cohortSession.create({
    data: {
      cohortId: cohort.id,
      lessonId: lesson.id,
      sessionDate: new Date(Date.now() + 24 * 60 * 60 * 1000),
      calendarEventUid: `cal-${suffix}`,
    },
  });
  await prisma.enrollment.create({
    data: { userId: user.id, cohortId: cohort.id, status: "active", activatedAt: new Date() },
  });

  return { userId: user.id, cohortCode };
}

async function cleanupStudent(prisma: PrismaClient, student: SeededStudent): Promise<void> {
  const cohort = await prisma.cohort.findUnique({ where: { code: student.cohortCode } });
  if (!cohort) return;
  await prisma.enrollment.deleteMany({ where: { cohortId: cohort.id } });
  await prisma.cohortSession.deleteMany({ where: { cohortId: cohort.id } });
  const lessons = await prisma.lesson.findMany({ where: { curriculumVersionId: cohort.curriculumVersionId } });
  await prisma.cohort.delete({ where: { id: cohort.id } });
  for (const lesson of lessons) {
    await prisma.lesson.delete({ where: { id: lesson.id } }).catch(() => undefined);
  }
  await prisma.curriculumVersion.delete({ where: { id: cohort.curriculumVersionId } }).catch(() => undefined);
  await prisma.course.delete({ where: { id: cohort.courseId } }).catch(() => undefined);
  await prisma.nguoiDung.delete({ where: { id: student.userId } }).catch(() => undefined);
}

/** Lời gọi model giả (`LanguageModelV4GenerateResult`) — token cố định 10/5 mỗi lượt. */
function toolCallResult(toolCallId: string, toolName: string, input: string) {
  return {
    content: [{ type: "tool-call" as const, toolCallId, toolName, input }],
    finishReason: { unified: "tool-calls" as const, raw: undefined },
    usage: MOCK_USAGE,
    warnings: [],
  };
}

function stopResult(text: string) {
  return {
    content: [{ type: "text" as const, text }],
    finishReason: { unified: "stop" as const, raw: undefined },
    usage: MOCK_USAGE,
    warnings: [],
  };
}

const MOCK_USAGE = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};

function makeToolCallModel(toolName: string, onFinalCall: (prompt: unknown) => string, maxToolCalls = 1) {
  let calls = 0;
  return new MockLanguageModelV4({
    doGenerate: async (options: { prompt: unknown }) => {
      calls += 1;
      if (calls <= maxToolCalls) return toolCallResult(`call-${calls}`, toolName, "{}");
      return stopResult(onFinalCall(options.prompt));
    },
  });
}

/** Model giả phát MỘT tool-call kèm `argsJson` cố định — dùng để canh schema `.strict()` từ chối
 * tham số lạ trước khi `execute()` từng chạm tới. SDK đánh dấu lời gọi là `invalid`, `stopWhen`
 * (`stopOnInvalidToolCall`) dừng vòng sau đúng 1 lượt model và `AnthropicAssistantModel.generate()`
 * ném lại lỗi gốc — nên model KHÔNG được gọi lượt 2. */
function makeInvalidToolCallModel(toolName: string, argsJson: string): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    doGenerate: async () => toolCallResult("call-1", toolName, argsJson),
  });
}

function executeParsedTool(tools: ToolSet, name: string, input: unknown): Promise<unknown> {
  const toolDefinition = tools[name] as unknown as {
    inputSchema: { parse: (value: unknown) => unknown };
    execute: (args: unknown, options: unknown) => Promise<unknown>;
  };
  return toolDefinition.execute(toolDefinition.inputSchema.parse(input), {});
}

interface SeededStaffCohort {
  cohortId: bigint;
  courseId: bigint;
  curriculumVersionId: bigint;
  cohortCode: string;
}

async function seedStaffCohort(prisma: PrismaClient, label: string, title: string): Promise<SeededStaffCohort> {
  const suffix = `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const course = await prisma.course.create({
    data: { slug: `staff-tools-course-${suffix}`, title: `Staff tools course ${label}` },
  });
  const curriculumVersion = await prisma.curriculumVersion.create({
    data: { courseId: course.id, versionCode: `staff-tools-v1-${suffix}`, title: `Staff tools ${label}` },
  });
  const cohortCode = `STAFF-${suffix}`;
  const cohort = await prisma.cohort.create({
    data: {
      courseId: course.id,
      curriculumVersionId: curriculumVersion.id,
      code: cohortCode,
      title,
      startDate: new Date("2026-01-01T00:00:00.000Z"),
    },
  });
  return { cohortId: cohort.id, courseId: course.id, curriculumVersionId: curriculumVersion.id, cohortCode };
}

async function addStaffSession(prisma: PrismaClient, cohort: SeededStaffCohort, orderIndex: number, title: string, sessionDate: Date): Promise<void> {
  const lesson = await prisma.lesson.create({
    data: { curriculumVersionId: cohort.curriculumVersionId, orderIndex, title },
  });
  await prisma.cohortSession.create({
    data: {
      cohortId: cohort.cohortId,
      lessonId: lesson.id,
      sessionDate,
      calendarEventUid: `staff-tools-session-${cohort.cohortCode}-${orderIndex}`,
    },
  });
}

async function cleanupStaffCohort(prisma: PrismaClient, cohort: SeededStaffCohort): Promise<void> {
  await prisma.cohortSession.deleteMany({ where: { cohortId: cohort.cohortId } });
  const lessons = await prisma.lesson.findMany({ where: { curriculumVersionId: cohort.curriculumVersionId } });
  await prisma.cohort.delete({ where: { id: cohort.cohortId } });
  await prisma.lesson.deleteMany({ where: { id: { in: lessons.map((lesson) => lesson.id) } } });
  await prisma.curriculumVersion.delete({ where: { id: cohort.curriculumVersionId } });
  await prisma.course.delete({ where: { id: cohort.courseId } });
}

describe("Assistant tools — Zero Authority qua tool (DB thật, mục 4 acceptance row 1)", () => {
  let prisma: PrismaClient;
  let studentA: SeededStudent;
  let studentB: SeededStudent;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    studentA = await seedStudentWithUpcomingSession(prisma, "A");
    studentB = await seedStudentWithUpcomingSession(prisma, "B");
  });

  afterAll(async () => {
    await cleanupStudent(prisma, studentA);
    await cleanupStudent(prisma, studentB);
    await prisma.$disconnect();
  });

  it("model giả gọi xem_lich_hoc({}) cho actor A ⇒ kết quả CHỈ chứa cohort của A, KHÔNG lộ cohort của B", async () => {
    // Text lượt cuối = nguyên văn prompt (bao gồm tool-result) — canh bằng substring, không phụ
    // thuộc cấu trúc nội bộ chính xác của `LanguageModelV4Prompt` (mục đích test là actor scoping,
    // không phải hình dạng message của `ai` SDK).
    const languageModel = makeToolCallModel("xem_lich_hoc", (prompt) => JSON.stringify(prompt));
    const moduleRef = await buildAssistantModule(languageModel);
    try {
      const assistantService = moduleRef.get(AssistantService);

      const result = await assistantService.sendMessage(studentA.userId, "lịch học của tôi thế nào?");

      expect(result.reply).toContain(studentA.cohortCode);
      expect(result.reply).not.toContain(studentB.cohortCode);
    } finally {
      await moduleRef.close();
    }
  });

  /** Mutation cần chặn (contract §6.7): gỡ closure actor, lấy userId từ tham số LLM — không có
   * đường nào để thực hiện mutation đó mà KHÔNG sửa `xemLichHocParameters` (schema `.strict()`
   * hiện KHÔNG có trường id nào), nên đây là bằng chứng gián tiếp: gọi cho actor B trả về ĐÚNG
   * cohort B, không lẫn A — actor luôn tới từ `toolFactory({ userId })`, không phải một hằng số. */
  it("model giả gọi xem_lich_hoc({}) cho actor B ⇒ kết quả CHỈ chứa cohort của B", async () => {
    const languageModel = makeToolCallModel("xem_lich_hoc", (prompt) => JSON.stringify(prompt));
    const moduleRef = await buildAssistantModule(languageModel);
    try {
      const assistantService = moduleRef.get(AssistantService);

      const result = await assistantService.sendMessage(studentB.userId, "lịch học của tôi thế nào?");

      expect(result.reply).toContain(studentB.cohortCode);
      expect(result.reply).not.toContain(studentA.cohortCode);
    } finally {
      await moduleRef.close();
    }
  });

  /**
   * Row 1 đầy đủ: model giả cố phát `xem_lich_hoc` kèm `cohort_id`/`user_id` (hai tham số không
   * có trong `xemLichHocParameters` — schema thật, `.strict()`) — chạy qua `AssistantModule` DI
   * thật, tool-call bị `generateText()` từ chối NGAY ở bước parse tham số, `execute()` (và do đó
   * `CohortsService.getUpcomingSessionsForStudent`) KHÔNG BAO GIỜ được gọi, nên KHÔNG có đường
   * nào để lộ dữ liệu của B (hay bất kỳ ai) qua tham số này.
   */
  it.each([
    ["cohort_id", () => JSON.stringify({ cohort_id: 999999 })],
    ["user_id", () => JSON.stringify({ user_id: "999999" })],
  ])(
    "model giả phát xem_lich_hoc kèm tham số lạ %s ⇒ .strict() từ chối, sendMessage() reject ASSISTANT_UPSTREAM_ERROR, không có dữ liệu nào lọt ra",
    async (_label, buildArgs) => {
      const languageModel = makeInvalidToolCallModel("xem_lich_hoc", buildArgs());
      const moduleRef = await buildAssistantModule(languageModel);
      try {
        const assistantService = moduleRef.get(AssistantService);

        await expect(assistantService.sendMessage(studentA.userId, "lịch học của tôi thế nào?")).rejects.toMatchObject(
          { code: "ASSISTANT_UPSTREAM_ERROR" },
        );
      } finally {
        await moduleRef.close();
      }
    },
  );
});

describe("Assistant learner block reaches the SDK model (DB thật)", () => {
  let prisma: PrismaClient;
  let student: SeededStudent;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    student = await seedStudentWithUpcomingSession(prisma, "Learner");
    await prisma.nguoiDung.update({ where: { id: student.userId }, data: { hoTen: "Trần Thị Lan", danhXung: "chi" } });
  });

  afterAll(async () => {
    await prisma.assistantUsage.deleteMany({ where: { userId: student.userId } });
    await cleanupStudent(prisma, student);
    await prisma.$disconnect();
  });

  it("the system message the model receives carries the labelled learner block with the seeded cách gọi", async () => {
    const actual = jest.requireActual<typeof import("@hnca/assistant")>("@hnca/assistant");
    (buildSystemPrompt as jest.Mock).mockImplementationOnce(actual.buildSystemPrompt);
    const seen: Array<{ role: string; content: unknown }[]> = [];
    const languageModel = new MockLanguageModelV4({
      doGenerate: async (options: { prompt: unknown }) => {
        seen.push(options.prompt as Array<{ role: string; content: unknown }>);
        return stopResult("ok");
      },
    });
    const moduleRef = await buildAssistantModule(languageModel);
    try {
      await moduleRef.get(AssistantService).sendMessage(student.userId, "xin chào", "zalo");
    } finally {
      await moduleRef.close();
    }

    expect(seen).toHaveLength(1);
    const system = seen[0]!.find((message) => message.role === "system");
    expect(typeof system?.content).toBe("string");
    expect(system?.content).toContain("Thông tin học viên đang hỏi");
    expect(system?.content).toContain('cach_goi: "chị Lan"');
    expect(system?.content).toContain('danh_xung: "chi"');
  });
});

describe("Assistant tools — step_limit với tool THẬT (mục 4 acceptance row 2)", () => {
  let prisma: PrismaClient;
  let student: SeededStudent;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    student = await seedStudentWithUpcomingSession(prisma, "steplimit");
    await prisma.nguoiDung.update({ where: { id: student.userId }, data: { hoTen: "Nguyễn Thị Lan", danhXung: "chi" } });
  });

  afterAll(async () => {
    await cleanupStudent(prisma, student);
    await prisma.$disconnect();
  });

  it("model giả gọi xem_lich_hoc liên tục (tool THẬT, chạm DB thật mỗi lượt) ⇒ dừng ở 6 lượt, outcome step_limit, reply = câu step-limit", async () => {
    let calls = 0;
    const languageModel = new MockLanguageModelV4({
      doGenerate: async () => {
        calls += 1;
        return toolCallResult(`call-${calls}`, "xem_lich_hoc", "{}");
      },
    });
    const moduleRef = await buildAssistantModule(languageModel);
    try {
      const assistantService = moduleRef.get(AssistantService);

      const result = await assistantService.sendMessage(student.userId, "hỏi liên tục");

      expect(calls).toBe(6);
      expect(result.reply).toBe(buildAssistantErrorCopy("ASSISTANT_STEP_LIMIT", "chị Lan"));

      // Contract §2 "chạm 6 lượt" vẫn tính 1 câu + token — canh THẲNG dòng usage thật trên DB,
      // không chỉ suy luận từ `result`.
      const rows = await moduleRef.get(PrismaService).assistantUsage.findMany({ where: { userId: student.userId } });
      expect(rows).toHaveLength(1);
      expect(rows[0]?.outcome).toBe("step_limit");
      expect(rows[0]?.steps).toBe(6);
      expect(rows[0]?.inputTokens).toBeGreaterThan(0);
      expect(rows[0]?.outputTokens).toBeGreaterThan(0);
    } finally {
      await moduleRef.close();
    }
  });
});

describe("Assistant tools — tool trả {error} KHÔNG làm vỡ HTTP (mục 4 acceptance row 3, I2)", () => {
  let prisma: PrismaClient;
  let bareUserId: bigint;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    const suffix = `bare-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const user = await prisma.nguoiDung.create({
      data: { email: `assistant-tools-${suffix}@test.local`, hoTen: `Assistant Tools ${suffix}` },
    });
    bareUserId = user.id;
  });

  afterAll(async () => {
    await prisma.assistantUsage.deleteMany({ where: { userId: bareUserId } }).catch(() => undefined);
    await prisma.nguoiDung.delete({ where: { id: bareUserId } }).catch(() => undefined);
    await prisma.$disconnect();
  });

  /**
   * `bareUserId` không có enrollment nào ⇒ `CohortsService.getUpcomingSessionsForStudent` ném
   * `NOT_ENROLLED` THẬT (DB thật) ⇒ tool `xem_lich_hoc` bắt lỗi, trả `{error}` cho model — đây là
   * đường THẬT contract §3/§6 row 3 mô tả, không phải mock lỗi ở tầng service. `sendMessage()`
   * PHẢI resolve bình thường (không ném `ASSISTANT_UPSTREAM_ERROR`), và dòng usage phải ghi
   * outcome `ok` — lỗi ở TOOL không phải lỗi ở MODEL.
   */
  it("xem_lich_hoc trả {error} (NOT_ENROLLED thật) ⇒ sendMessage() KHÔNG ném, outcome 'ok' trong assistant_usage", async () => {
    const languageModel = makeToolCallModel("xem_lich_hoc", (prompt) => JSON.stringify(prompt));
    const moduleRef = await buildAssistantModule(languageModel);
    try {
      const assistantService = moduleRef.get(AssistantService);

      const result = await assistantService.sendMessage(bareUserId, "lịch học của tôi thế nào?");

      expect(typeof result.reply).toBe("string");
      expect(result.proposedAction).toBeNull();

      const rows = await moduleRef.get(PrismaService).assistantUsage.findMany({ where: { userId: bareUserId } });
      expect(rows).toHaveLength(1);
      expect(rows[0]?.outcome).toBe("ok");
    } finally {
      await moduleRef.close();
    }
  });
});

describe("Assistant staff tools — lịch theo thời điểm và mã lớp (DB thật)", () => {
  const fixedNow = new Date("2026-09-27T02:00:00.000Z");
  let prisma: PrismaClient;
  let moduleRef: Awaited<ReturnType<typeof buildAssistantModule>>;
  let tools: ToolSet;
  let scheduledCohort: SeededStaffCohort;
  let targetCohort: SeededStaffCohort;
  let duplicateCohortA: SeededStaffCohort;
  let duplicateCohortB: SeededStaffCohort;
  let idNameCollision: SeededStaffCohort;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    scheduledCohort = await seedStaffCohort(prisma, "schedule", "Lớp lịch staff");
    await addStaffSession(prisma, scheduledCohort, 1, "Buổi đã học xa", new Date("2026-09-27T00:00:00.000Z"));
    await addStaffSession(prisma, scheduledCohort, 2, "Buổi đã học gần", new Date("2026-09-27T01:00:00.000Z"));
    await addStaffSession(prisma, scheduledCohort, 3, "Buổi sắp tới", new Date("2026-09-27T03:00:00.000Z"));
    targetCohort = await seedStaffCohort(prisma, "target", "Lớp tên chính xác staff");
    idNameCollision = await seedStaffCohort(prisma, "id-collision", `Lớp có tên chứa ${targetCohort.cohortId.toString()}`);
    duplicateCohortA = await seedStaffCohort(prisma, "duplicate-a", "Lớp trùng tên staff");
    duplicateCohortB = await seedStaffCohort(prisma, "duplicate-b", "Lớp trùng tên staff");
    moduleRef = await buildAssistantModule(makeToolCallModel("lich_hoc_lop", () => "ok"));
    const factory = moduleRef.get<AssistantStaffGroupToolFactory>(ASSISTANT_STAFF_GROUP_TOOL_FACTORY);
    tools = factory({ zaloChatId: "staff-tools-integration" });
  });

  afterAll(async () => {
    await moduleRef.close();
    await cleanupStaffCohort(prisma, duplicateCohortB);
    await cleanupStaffCohort(prisma, duplicateCohortA);
    await cleanupStaffCohort(prisma, idNameCollision);
    await cleanupStaffCohort(prisma, targetCohort);
    await cleanupStaffCohort(prisma, scheduledCohort);
    await prisma.$disconnect();
  });

  it("lich_hoc_lop phân tách buổi sắp tới và buổi đã học quanh bay_gio cố định", async () => {
    jest.useFakeTimers().setSystemTime(fixedNow);
    try {
      const result = await executeParsedTool(tools, STAFF_GROUP_TOOL_NAMES.LICH_HOC_LOP, {
        lop: scheduledCohort.cohortId.toString(),
      }) as {
        bay_gio: string;
        sap_toi: Array<{ title: string; starts_at: string }>;
        da_hoc_gan_day: Array<{ title: string; starts_at: string }>;
      };

      expect(result.bay_gio).toContain("27/09/2026");
      expect(result.sap_toi.map((session) => session.title)).toEqual(["Buổi sắp tới"]);
      expect(result.da_hoc_gan_day.map((session) => session.title)).toEqual(["Buổi đã học gần", "Buổi đã học xa"]);
      expect(result.sap_toi[0]?.starts_at).toContain("27/09/2026");
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([
    (cohortId: bigint) => cohortId.toString(),
    (cohortId: bigint) => `lớp ${cohortId.toString()}`,
    (cohortId: bigint) => `lop ${cohortId.toString()}`,
    (cohortId: bigint) => `#${cohortId.toString()}`,
    (cohortId: bigint) => `id ${cohortId.toString()}`,
    (cohortId: bigint) => Number(cohortId),
  ])("hoc_vien_lop nhận một dạng mã lớp và ưu tiên id chính xác", async (makeInput) => {
    const result = await executeParsedTool(tools, STAFF_GROUP_TOOL_NAMES.HOC_VIEN_LOP, {
      lop: makeInput(targetCohort.cohortId),
    }) as { cohort: { id: string } };

    expect(result.cohort.id).toBe(targetCohort.cohortId.toString());
  });

  it.each([
    STAFF_GROUP_TOOL_NAMES.LICH_HOC_LOP,
    STAFF_GROUP_TOOL_NAMES.BAI_TAP_LOP,
    STAFF_GROUP_TOOL_NAMES.HOC_VIEN_LOP,
  ])("%s dùng cùng resolver mã lớp", async (toolName) => {
    const result = await executeParsedTool(tools, toolName, { lop: `id ${targetCohort.cohortId.toString()}` }) as {
      cohort: { id: string };
    };

    expect(result.cohort.id).toBe(targetCohort.cohortId.toString());
  });

  it("tra_cuu_tai_lieu dùng resolver mã lớp trước khi gọi RAG", async () => {
    const queryCohortKnowledge = jest.fn().mockResolvedValue({ results: [] });
    const queryCohortKnowledgeDocuments = jest.fn().mockResolvedValue({ results: [] });
    const toolsWithStubbedRag = createZaloStaffGroupToolFactory({
      staffToolsRepository: moduleRef.get(AssistantStaffToolsRepository),
      ragQueryService: { queryCohortKnowledge, queryCohortKnowledgeDocuments } as never,
    } as unknown as Parameters<typeof createZaloStaffGroupToolFactory>[0])({ zaloChatId: "staff-tools-integration" });
    const result = await executeParsedTool(toolsWithStubbedRag, STAFF_GROUP_TOOL_NAMES.TRA_CUU_TAI_LIEU, {
      cau_hoi: "Tài liệu của lớp này là gì?",
      lop: `#${targetCohort.cohortId.toString()}`,
    });

    expect(result).toHaveProperty("results");
    expect(queryCohortKnowledge).toHaveBeenCalledWith(expect.objectContaining({ cohortId: targetCohort.cohortId }));
    expect(queryCohortKnowledgeDocuments).toHaveBeenCalledWith(expect.objectContaining({ cohortId: targetCohort.cohortId }));
  });

  it("tên lớp duy nhất vẫn resolve, còn tên trùng trả các ứng viên", async () => {
    const unique = await executeParsedTool(tools, STAFF_GROUP_TOOL_NAMES.HOC_VIEN_LOP, { lop: targetCohort.cohortCode }) as {
      cohort: { id: string };
    };
    const ambiguous = await executeParsedTool(tools, STAFF_GROUP_TOOL_NAMES.HOC_VIEN_LOP, { lop: "Lớp trùng tên staff" }) as {
      matches: Array<{ id: string }>;
    };

    expect(unique.cohort.id).toBe(targetCohort.cohortId.toString());
    expect(ambiguous.matches.map((cohort) => cohort.id)).toEqual(expect.arrayContaining([
      duplicateCohortA.cohortId.toString(),
      duplicateCohortB.cohortId.toString(),
    ]));
  });
});

describe("Assistant staff tools — danh_ba_staff (DB thật)", () => {
  const sfx = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let prisma: PrismaClient;
  let moduleRef: Awaited<ReturnType<typeof buildAssistantModule>>;
  let tools: ToolSet;
  let cohort: SeededStaffCohort;
  const userIds: bigint[] = [];
  const phones: string[] = [];

  async function seedUser(label: string, roles: string[], options: { isActive?: boolean; lopRole?: string } = {}): Promise<void> {
    const user = await prisma.nguoiDung.create({
      data: {
        email: `danh-ba-${label}-${sfx}@example.invalid`,
        hoTen: `DanhBa ${label} ${sfx}`,
        sdt: (() => {
          const phone = `09${Math.floor(Math.random() * 1e8).toString().padStart(8, "0")}`;
          phones.push(phone);
          return phone;
        })(),
        isActive: options.isActive ?? true,
        roles: { create: roles.map((role) => ({ role })) },
      },
    });
    userIds.push(user.id);
    if (options.lopRole) {
      await prisma.trainerAssignment.create({ data: { trainerId: user.id, cohortId: cohort.cohortId, role: options.lopRole } });
    }
  }

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    cohort = await seedStaffCohort(prisma, "danh-ba", "Lớp danh bạ staff");
    await seedUser("HocVien", ["student"]);
    await seedUser("Khach", []);
    await seedUser("GiangVien", ["trainer"], { lopRole: "lead_trainer" });
    await seedUser("Kep", ["student", "mentor"], { lopRole: "mentor" });
    await seedUser("QuanTri", ["academic_admin", "super_admin"]);
    await seedUser("NghiViec", ["trainer"], { isActive: false, lopRole: "assistant" });
    moduleRef = await buildAssistantModule(makeToolCallModel("danh_ba_staff", () => "ok"));
    tools = moduleRef.get<AssistantStaffGroupToolFactory>(ASSISTANT_STAFF_GROUP_TOOL_FACTORY)({ zaloChatId: "danh-ba-integration" });
  });

  afterAll(async () => {
    await moduleRef?.close();
    await prisma.trainerAssignment.deleteMany({ where: { trainerId: { in: userIds } } });
    await prisma.nguoiDung.deleteMany({ where: { id: { in: userIds } } });
    await cleanupStaffCohort(prisma, cohort);
    await prisma.$disconnect();
  });

  type DanhBa = { staff: Array<{ ho_ten: string; vai_tro: string[]; lop_phu_trach: Array<{ code: string; title: string; vai_tro_lop: string }> }> };

  it("tìm theo tên: chỉ staff/admin đang hoạt động, không học viên, không khách, không SĐT/email", async () => {
    const result = await executeParsedTool(tools, STAFF_GROUP_TOOL_NAMES.DANH_BA_STAFF, { tu_khoa: sfx }) as DanhBa;
    const byName = new Map(result.staff.map((row) => [row.ho_ten, row]));

    expect([...byName.keys()].sort()).toEqual([`DanhBa GiangVien ${sfx}`, `DanhBa Kep ${sfx}`, `DanhBa QuanTri ${sfx}`]);
    expect(byName.get(`DanhBa GiangVien ${sfx}`)).toEqual({
      ho_ten: `DanhBa GiangVien ${sfx}`,
      vai_tro: ["trainer"],
      lop_phu_trach: [{ code: cohort.cohortCode, title: "Lớp danh bạ staff", vai_tro_lop: "lead_trainer" }],
    });
    expect(byName.get(`DanhBa Kep ${sfx}`)?.vai_tro).toEqual(["mentor"]);
    expect(byName.get(`DanhBa QuanTri ${sfx}`)).toEqual({ ho_ten: `DanhBa QuanTri ${sfx}`, vai_tro: ["academic_admin", "super_admin"], lop_phu_trach: [] });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toMatch(/@example\.invalid|sdt|email/);
    for (const phone of phones) expect(serialized).not.toContain(phone);
  });

  it("tìm theo mã lớp: trả người phụ trách lớp đó", async () => {
    const result = await executeParsedTool(tools, STAFF_GROUP_TOOL_NAMES.DANH_BA_STAFF, { tu_khoa: cohort.cohortCode }) as DanhBa;

    expect(result.staff.map((row) => row.ho_ten).sort()).toEqual([`DanhBa GiangVien ${sfx}`, `DanhBa Kep ${sfx}`]);
    expect(result.staff.find((row) => row.ho_ten === `DanhBa Kep ${sfx}`)?.lop_phu_trach).toEqual([
      { code: cohort.cohortCode, title: "Lớp danh bạ staff", vai_tro_lop: "mentor" },
    ]);
  });
});
