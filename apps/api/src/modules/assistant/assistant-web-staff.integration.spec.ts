jest.mock("@hnca/assistant", () => ({
  ...jest.requireActual("@hnca/assistant"),
  buildSystemPrompt: jest.fn().mockReturnValue("SYSTEM PROMPT (mocked for jest)"),
}));

jest.mock("better-auth", () => ({
  betterAuth: jest.fn(() => ({ api: {}, handler: jest.fn() })),
}));

import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { ConfigModule } from "@nestjs/config";
import { MockLanguageModelV4 } from "ai/test";
import { PrismaClient } from "@prisma/client";
import { STAFF_GROUP_TOOL_NAMES } from "@hnca/assistant";
import { PrismaModule } from "../../common/database/prisma.module";
import { HncaExceptionFilter } from "../../common/filters/hnca-exception.filter";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { EventsModule } from "../events/events.module";
import { AuditModule } from "../audit/audit.module";
import { AuthService } from "../auth/auth.service";
import { HNCA_AUTH } from "../auth/auth.tokens";
import { R2Client } from "../storage/r2.client";
import { VECTOR_STORE_ADAPTER, EMBEDDING_CLIENT } from "../rag/rag.types";
import { AssistantModule } from "./assistant.module";
import { ASSISTANT_LANGUAGE_MODEL, ASSISTANT_STAFF_GROUP_TOOL_FACTORY, type AssistantStaffGroupToolFactory } from "./assistant.types";
import { STAFF_COHORT_OUT_OF_SCOPE } from "./assistant.tools";
import { SubmissionsService } from "../submissions/submissions.service";

/**
 * Bé Thông trong workspace giảng viên (`.ai/DC-be-thong-giang-vien-web.md`): route thật, AuthGuard +
 * RbacGuard thật, `AssistantModule` qua DI thật trên Postgres thật. Chỉ model là `MockLanguageModelV4`:
 * lượt 1 gọi một staff tool với tham số của test, lượt 2 trả nguyên kết quả tool làm câu trả lời để
 * test đọc được đúng dữ liệu tool đã trả cho vai đó.
 */
const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) throw new Error("assistant-web-staff.integration.spec.ts requires DATABASE_URL; do not skip this test.");
{
  const dbName = /\/([^/?]+)(\?.*)?$/.exec(DATABASE_URL)?.[1];
  if (!dbName || dbName === "hnca" || !dbName.toLowerCase().includes("test")) {
    throw new Error(`DATABASE_URL ("${dbName ?? "?"}") is not unambiguously a test database; refusing integration test.`);
  }
}

const COOKIE_NAME = "hnca-session";
const actors = new Map<string, ResolvedWebUser>();
let nextToolCall: { toolName: string; input: Record<string, unknown> } = { toolName: STAFF_GROUP_TOOL_NAMES.DANH_SACH_LOP, input: {} };

const MOCK_USAGE = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};

function makeEchoToolModel(): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    doGenerate: async (options: { prompt: Array<{ role: string; content: unknown }> }) => {
      const last = options.prompt.at(-1);
      if (last?.role === "tool") {
        return { content: [{ type: "text" as const, text: JSON.stringify(last.content) }], finishReason: { unified: "stop" as const, raw: undefined }, usage: MOCK_USAGE, warnings: [] };
      }
      return {
        content: [{ type: "tool-call" as const, toolCallId: "call-1", toolName: nextToolCall.toolName, input: JSON.stringify(nextToolCall.input) }],
        finishReason: { unified: "tool-calls" as const, raw: undefined },
        usage: MOCK_USAGE,
        warnings: [],
      };
    },
  });
}

interface Seeded {
  suffix: string;
  userIds: bigint[];
  courseIds: bigint[];
  versionIds: bigint[];
  cohortIds: bigint[];
  trainerA: bigint;
  admin: bigint;
  student: bigint;
  cohortA: { id: bigint; code: string };
  cohortB: { id: bigint; code: string };
}

async function seedCohortWithMissingStudent(prisma: PrismaClient, seeded: Seeded, label: string, studentName: string) {
  const course = await prisma.course.create({ data: { slug: `web-staff-${label}-${seeded.suffix}`, title: `Web staff ${label}` } });
  const version = await prisma.curriculumVersion.create({ data: { courseId: course.id, versionCode: `web-staff-${label}-${seeded.suffix}`, title: `V ${label}` } });
  const code = `WEBSTAFF-${label}-${seeded.suffix}`;
  const cohort = await prisma.cohort.create({ data: { courseId: course.id, curriculumVersionId: version.id, code, title: `Lớp giảng viên ${label}`, startDate: new Date("2026-01-01T00:00:00.000Z") } });
  const lesson = await prisma.lesson.create({ data: { curriculumVersionId: version.id, orderIndex: 1, title: `Buổi ${label}` } });
  const assignment = await prisma.assignment.create({ data: { lessonId: lesson.id, title: `Bài tập ${label}`, promptMarkdown: "Làm bài." } });
  const submitter = await prisma.nguoiDung.create({ data: { email: `web-staff-nop-${label}-${seeded.suffix}@test.local`, hoTen: `Lê Đã Nộp ${label} ${seeded.suffix}` } });
  const submitterEnrollment = await prisma.enrollment.create({ data: { userId: submitter.id, cohortId: cohort.id, status: "active", activatedAt: new Date() } });
  await prisma.assignmentSubmission.create({ data: { enrollmentId: submitterEnrollment.id, assignmentId: assignment.id, submissionText: `NOI-DUNG-BAI-NOP-${label}`, status: "submitted" } });
  seeded.userIds.push(submitter.id);
  const student = await prisma.nguoiDung.create({ data: { email: `web-staff-hv-${label}-${seeded.suffix}@test.local`, hoTen: studentName, sdt: `09${Math.floor(10_000_000 + Math.random() * 89_999_999)}` } });
  await prisma.enrollment.create({ data: { userId: student.id, cohortId: cohort.id, status: "active", activatedAt: new Date() } });
  seeded.userIds.push(student.id);
  seeded.courseIds.push(course.id);
  seeded.versionIds.push(version.id);
  seeded.cohortIds.push(cohort.id);
  return { id: cohort.id, code, studentEmail: student.email, studentSdt: student.sdt!, assignmentId: assignment.id };
}

/** Lớp A thêm ba ca KHÔNG thuộc hàng đợi chấm, và một ca thuộc:
 *  - học viên đã rút (`withdrawn`) có bài `submitted`;
 *  - học viên nộp 2 lần, cả hai `submitted` — chỉ attempt mới nhất được tính;
 *  - bài `submitted` cho bài tập của giáo trình khác (không phải giáo trình của lớp).
 * Sau cùng, hàng đợi lớp A có đúng 2 bài của "Bài tập A": người nộp gốc + attempt 2 của người nộp 2 lần. */
async function seedQueueEdgeCases(prisma: PrismaClient, seeded: Seeded, cohortId: bigint, assignmentId: bigint) {
  const user = (tag: string) => prisma.nguoiDung.create({ data: { email: `web-staff-${tag}-${seeded.suffix}@test.local`, hoTen: `Ca biên ${tag} ${seeded.suffix}` } });
  const withdrawn = await user("rut");
  const twice = await user("hai-lan");
  const foreign = await user("khac-giao-trinh");
  seeded.userIds.push(withdrawn.id, twice.id, foreign.id);
  const withdrawnEnrollment = await prisma.enrollment.create({ data: { userId: withdrawn.id, cohortId, status: "withdrawn", activatedAt: new Date() } });
  await prisma.assignmentSubmission.create({ data: { enrollmentId: withdrawnEnrollment.id, assignmentId, submissionText: "NOI-DUNG-BAI-NOP-rut", status: "submitted" } });
  const twiceEnrollment = await prisma.enrollment.create({ data: { userId: twice.id, cohortId, status: "active", activatedAt: new Date() } });
  await prisma.assignmentSubmission.create({ data: { enrollmentId: twiceEnrollment.id, assignmentId, attemptNo: 1, submissionText: "NOI-DUNG-BAI-NOP-lan-1", status: "submitted" } });
  await prisma.assignmentSubmission.create({ data: { enrollmentId: twiceEnrollment.id, assignmentId, attemptNo: 2, submissionText: "NOI-DUNG-BAI-NOP-lan-2", status: "submitted" } });
  const course = await prisma.course.create({ data: { slug: `web-staff-khac-${seeded.suffix}`, title: "Giáo trình khác" } });
  const version = await prisma.curriculumVersion.create({ data: { courseId: course.id, versionCode: `web-staff-khac-${seeded.suffix}`, title: "V khác" } });
  seeded.courseIds.push(course.id);
  seeded.versionIds.push(version.id);
  const lesson = await prisma.lesson.create({ data: { curriculumVersionId: version.id, orderIndex: 1, title: "Buổi khác" } });
  const foreignAssignment = await prisma.assignment.create({ data: { lessonId: lesson.id, title: "Bài tập giáo trình khác", promptMarkdown: "Khác." } });
  const foreignEnrollment = await prisma.enrollment.create({ data: { userId: foreign.id, cohortId, status: "active", activatedAt: new Date() } });
  await prisma.assignmentSubmission.create({ data: { enrollmentId: foreignEnrollment.id, assignmentId: foreignAssignment.id, submissionText: "NOI-DUNG-BAI-NOP-khac", status: "submitted" } });
}

describe("Bé Thông workspace giảng viên — 4 vai qua route thật (DB thật)", () => {
  let prisma: PrismaClient;
  let app: INestApplication;
  let baseUrl: string;
  let seeded: Seeded;
  let contactA: { studentEmail: string; studentSdt: string };
  let contactB: { studentEmail: string; studentSdt: string };
  let moduleRef: Awaited<ReturnType<ReturnType<typeof Test.createTestingModule>["compile"]>>;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    seeded = { suffix, userIds: [], courseIds: [], versionIds: [], cohortIds: [] } as unknown as Seeded;
    const trainerA = await prisma.nguoiDung.create({ data: { email: `web-staff-gv-${suffix}@test.local`, hoTen: "Giảng Viên A" } });
    const admin = await prisma.nguoiDung.create({ data: { email: `web-staff-admin-${suffix}@test.local`, hoTen: "Quản Trị" } });
    const student = await prisma.nguoiDung.create({ data: { email: `web-staff-student-${suffix}@test.local`, hoTen: "Học Viên Thường" } });
    seeded.userIds.push(trainerA.id, admin.id, student.id);
    seeded.trainerA = trainerA.id;
    seeded.admin = admin.id;
    seeded.student = student.id;
    const a = await seedCohortWithMissingStudent(prisma, seeded, "A", `Nguyễn Chưa Nộp A ${suffix}`);
    const b = await seedCohortWithMissingStudent(prisma, seeded, "B", `Trần Chưa Nộp B ${suffix}`);
    seeded.cohortA = { id: a.id, code: a.code };
    seeded.cohortB = { id: b.id, code: b.code };
    contactA = a;
    contactB = b;
    await prisma.trainerAssignment.create({ data: { trainerId: trainerA.id, cohortId: a.id, role: "lead_trainer" } });
    await seedQueueEdgeCases(prisma, seeded, a.id, a.assignmentId);

    moduleRef = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), PrismaModule, EventsModule, AuditModule, AssistantModule],
    })
      .overrideProvider(ASSISTANT_LANGUAGE_MODEL).useValue(makeEchoToolModel())
      .overrideProvider(R2Client).useValue({})
      .overrideProvider(VECTOR_STORE_ADAPTER).useValue({ search: jest.fn().mockResolvedValue([]) })
      .overrideProvider(EMBEDDING_CLIENT).useValue({ embedQuery: jest.fn().mockResolvedValue([0]) })
      .overrideProvider(AuthService).useValue({ resolveSessionActor: (token: string) => actors.get(token) ?? null })
      .overrideProvider(HNCA_AUTH).useValue({ $context: Promise.resolve({ authCookies: { sessionToken: { name: COOKIE_NAME } } }) })
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new HncaExceptionFilter());
    await app.listen(0);
    const address = app.getHttpServer().address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : address}`;
  });

  afterAll(async () => {
    await app?.close();
    if (!prisma) return;
    await prisma.assistantUsage.deleteMany({ where: { userId: { in: seeded.userIds } } });
    await prisma.trainerAssignment.deleteMany({ where: { cohortId: { in: seeded.cohortIds } } });
    await prisma.assignmentSubmission.deleteMany({ where: { enrollment: { cohortId: { in: seeded.cohortIds } } } });
    await prisma.enrollment.deleteMany({ where: { cohortId: { in: seeded.cohortIds } } });
    await prisma.cohort.deleteMany({ where: { id: { in: seeded.cohortIds } } });
    await prisma.assignmentSubmission.deleteMany({ where: { assignment: { lesson: { curriculumVersionId: { in: seeded.versionIds } } } } });
    await prisma.assignment.deleteMany({ where: { lesson: { curriculumVersionId: { in: seeded.versionIds } } } });
    await prisma.lesson.deleteMany({ where: { curriculumVersionId: { in: seeded.versionIds } } });
    await prisma.curriculumVersion.deleteMany({ where: { id: { in: seeded.versionIds } } });
    await prisma.course.deleteMany({ where: { id: { in: seeded.courseIds } } });
    await prisma.userRole.deleteMany({ where: { userId: { in: seeded.userIds } } });
    await prisma.nguoiDung.deleteMany({ where: { id: { in: seeded.userIds } } });
    await prisma.$disconnect();
  });

  afterEach(() => actors.clear());

  async function ask(actor: ResolvedWebUser | null, toolName: string, input: Record<string, unknown>) {
    nextToolCall = { toolName, input };
    if (actor) actors.set("actor", actor);
    const response = await fetch(`${baseUrl}/me/assistant/staff/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(actor ? { Cookie: `${COOKIE_NAME}=actor` } : {}) },
      body: JSON.stringify({ message: "Lớp nào còn ai chưa nộp bài?" }),
    });
    const body = await response.json() as { data?: { reply: string }; error?: { code: string } };
    return { status: response.status, reply: body.data?.reply ?? "", code: body.error?.code };
  }

  async function call(actor: ResolvedWebUser | null, method: "GET" | "DELETE", path: string) {
    if (actor) actors.set("actor", actor);
    const response = await fetch(`${baseUrl}${path}`, { method, headers: actor ? { Cookie: `${COOKIE_NAME}=actor` } : {} });
    const body = await response.json() as { data?: Record<string, unknown>; error?: { code: string } };
    return { status: response.status, data: body.data, code: body.error?.code };
  }

  const trainer = (): ResolvedWebUser => ({ userId: seeded.trainerA.toString(), authUserId: "auth-gv", email: "gv@test.local", roles: ["trainer"] });
  const mentor = (): ResolvedWebUser => ({ userId: seeded.trainerA.toString(), authUserId: "auth-gv", email: "gv@test.local", roles: ["mentor"] });
  const admin = (): ResolvedWebUser => ({ userId: seeded.admin.toString(), authUserId: "auth-ad", email: "ad@test.local", roles: ["academic_admin"] });

  it("khách không có session ⇒ 401", async () => {
    const result = await ask(null, STAFF_GROUP_TOOL_NAMES.DANH_SACH_LOP, {});
    expect(result.status).toBe(401);
  });

  it("học viên gọi route workspace giảng viên ⇒ 403, không chạm model", async () => {
    const result = await ask({ userId: seeded.student.toString(), authUserId: "auth-hv", email: "hv@test.local", roles: ["student"] }, STAFF_GROUP_TOOL_NAMES.DANH_SACH_LOP, {});
    expect(result).toMatchObject({ status: 403, code: "FORBIDDEN" });
    expect(await prisma.assistantUsage.count({ where: { userId: seeded.student } })).toBe(0);
  });

  it("giảng viên lớp A hỏi bài tập lớp B ⇒ câu 'không thuộc lớp phụ trách', không lộ học viên lớp B", async () => {
    const result = await ask(trainer(), STAFF_GROUP_TOOL_NAMES.BAI_TAP_LOP, { lop: seeded.cohortB.code });
    expect(result.status).toBe(200);
    expect(result.reply).toContain(STAFF_COHORT_OUT_OF_SCOPE);
    expect(result.reply).not.toContain("Trần Chưa Nộp B");
  });

  it("giảng viên lớp A hỏi lớp B bằng id ⇒ vẫn bị chặn", async () => {
    const result = await ask(trainer(), STAFF_GROUP_TOOL_NAMES.HOC_VIEN_LOP, { lop: `#${seeded.cohortB.id.toString()}` });
    expect(result.reply).toContain(STAFF_COHORT_OUT_OF_SCOPE);
    expect(result.reply).not.toContain("Trần Chưa Nộp B");
  });

  it("giảng viên lớp A thấy ai chưa nộp ở lớp A", async () => {
    const result = await ask(trainer(), STAFF_GROUP_TOOL_NAMES.BAI_TAP_LOP, { lop: seeded.cohortA.code });
    expect(result.reply).toContain("Nguyễn Chưa Nộp A");
    expect(result.reply).toContain("Bài tập A");
  });

  it("mentor theo trainer_assignments có cùng phạm vi giảng viên", async () => {
    const result = await ask(mentor(), STAFF_GROUP_TOOL_NAMES.DANH_SACH_LOP, {});
    expect(result.reply).toContain(seeded.cohortA.code);
    expect(result.reply).not.toContain(seeded.cohortB.code);
  });

  it("danh sách lớp và tìm học viên của giảng viên chỉ gồm lớp A", async () => {
    const list = await ask(trainer(), STAFF_GROUP_TOOL_NAMES.DANH_SACH_LOP, {});
    expect(list.reply).toContain(seeded.cohortA.code);
    expect(list.reply).not.toContain(seeded.cohortB.code);
    const search = await ask(trainer(), STAFF_GROUP_TOOL_NAMES.TIM_HOC_VIEN, { tu_khoa: `Chưa Nộp` });
    expect(search.reply).toContain("Nguyễn Chưa Nộp A");
    expect(search.reply).not.toContain("Trần Chưa Nộp B");
  });

  it("workspace giảng viên trả SĐT/email học viên lớp A, không trả học viên lớp B", async () => {
    const students = await ask(trainer(), STAFF_GROUP_TOOL_NAMES.HOC_VIEN_LOP, { lop: seeded.cohortA.code });
    expect(students.reply).toContain("Nguyễn Chưa Nộp A");
    expect(students.reply).toContain(contactA.studentEmail);
    expect(students.reply).toContain(contactA.studentSdt);
    const search = await ask(trainer(), STAFF_GROUP_TOOL_NAMES.TIM_HOC_VIEN, { tu_khoa: "Chưa Nộp" });
    expect(search.reply).toContain(contactA.studentEmail);
    expect(search.reply).toContain(contactA.studentSdt);
    expect(search.reply).not.toContain("Trần Chưa Nộp B");
    expect(search.reply).not.toContain(contactB.studentEmail);
    expect(search.reply).not.toContain(contactB.studentSdt);
    for (const tu_khoa of [contactB.studentSdt, contactB.studentEmail]) {
      const byContact = await ask(trainer(), STAFF_GROUP_TOOL_NAMES.TIM_HOC_VIEN, { tu_khoa });
      expect(byContact.reply).toContain('"students":[]');
    }
    const blocked = await ask(trainer(), STAFF_GROUP_TOOL_NAMES.HOC_VIEN_LOP, { lop: seeded.cohortB.code });
    expect(blocked.reply).not.toContain(contactB.studentEmail);
    expect(blocked.reply).not.toContain(contactB.studentSdt);
  });

  it("admin tìm được liên hệ học viên lớp B", async () => {
    const search = await ask(admin(), STAFF_GROUP_TOOL_NAMES.TIM_HOC_VIEN, { tu_khoa: contactB.studentSdt });
    expect(search.reply).toContain("Trần Chưa Nộp B");
    expect(search.reply).toContain(contactB.studentEmail);
  });

  it("admin thấy mọi lớp, kể cả lớp B không được phân công", async () => {
    const result = await ask(admin(), STAFF_GROUP_TOOL_NAMES.BAI_TAP_LOP, { lop: seeded.cohortB.code });
    expect(result.status).toBe(200);
    expect(result.reply).toContain("Trần Chưa Nộp B");
    const list = await ask(admin(), STAFF_GROUP_TOOL_NAMES.DANH_SACH_LOP, {});
    expect(list.reply).toContain(seeded.cohortA.code);
    expect(list.reply).toContain(seeded.cohortB.code);
  });

  it("bai_cho_cham: giảng viên lớp A chỉ thấy bài chờ chấm lớp A, không có nội dung bài", async () => {
    const result = await ask(trainer(), STAFF_GROUP_TOOL_NAMES.BAI_CHO_CHAM, {});
    expect(result.status).toBe(200);
    expect(result.reply).toContain(seeded.cohortA.code);
    expect(result.reply).toContain("Bài tập A");
    expect(result.reply).not.toContain(seeded.cohortB.code);
    expect(result.reply).not.toContain("Bài tập B");
    expect(result.reply).not.toContain("NOI-DUNG-BAI-NOP");
  });

  it("bai_cho_cham đếm đúng hàng đợi chấm: bỏ ghi danh đã rút, attempt cũ, bài giáo trình khác; khớp nguồn trang Bài cần chấm", async () => {
    const result = await ask(trainer(), STAFF_GROUP_TOOL_NAMES.BAI_CHO_CHAM, {});
    expect(result.reply).toContain('"tong_bai_cho_cham":2');
    expect(result.reply).toContain('"pending_count":2');
    expect(result.reply).not.toContain("Bài tập giáo trình khác");
    const queuePage = await moduleRef.get(SubmissionsService, { strict: false }).listStaffCohortSubmissions(seeded.trainerA, seeded.cohortA.id, "submitted", 100, null);
    expect(queuePage.rows).toHaveLength(2);
    expect(result.reply).toContain(`"tong_bai_cho_cham":${queuePage.rows.length}`);
  });

  it("bai_cho_cham: admin thấy bài chờ chấm của mọi lớp", async () => {
    const result = await ask(admin(), STAFF_GROUP_TOOL_NAMES.BAI_CHO_CHAM, {});
    expect(result.reply).toContain(seeded.cohortA.code);
    expect(result.reply).toContain(seeded.cohortB.code);
    expect(result.reply).not.toContain("NOI-DUNG-BAI-NOP");
  });

  it("nhóm Zalo nội bộ giữ phạm vi mọi lớp và vẫn trả liên hệ như trước", async () => {
    const tools = moduleRef.get<AssistantStaffGroupToolFactory>(ASSISTANT_STAFF_GROUP_TOOL_FACTORY)({ zaloChatId: "web-staff-regression" });
    const run = (name: string, input: unknown) => {
      const definition = tools[name] as unknown as { inputSchema: { parse: (v: unknown) => unknown }; execute: (a: unknown, o: unknown) => Promise<unknown> };
      return definition.execute(definition.inputSchema.parse(input), {}).then((value) => JSON.stringify(value));
    };
    const pending = await run(STAFF_GROUP_TOOL_NAMES.BAI_CHO_CHAM, {});
    expect(pending).toContain(seeded.cohortA.code);
    expect(pending).toContain(seeded.cohortB.code);
    const students = await run(STAFF_GROUP_TOOL_NAMES.HOC_VIEN_LOP, { lop: seeded.cohortB.code });
    expect(students).toContain(contactA.studentEmail.replace("-A-", "-B-"));
  });

  it("danh_ba_staff có ở cả workspace giảng viên trên web lẫn nhóm Zalo nội bộ", () => {
    const factory = moduleRef.get<AssistantStaffGroupToolFactory>(ASSISTANT_STAFF_GROUP_TOOL_FACTORY);
    const webTools = factory({ webStaffUserId: seeded.trainerA, scope: { kind: "trainer", trainerId: seeded.trainerA } });
    const groupTools = factory({ zaloChatId: "web-staff-danh-ba" });
    expect(Object.keys(webTools)).toContain(STAFF_GROUP_TOOL_NAMES.DANH_BA_STAFF);
    expect(Object.keys(groupTools)).toContain(STAFF_GROUP_TOOL_NAMES.DANH_BA_STAFF);
  });

  it("danh_ba_staff: giảng viên trên web hỏi ai phụ trách lớp ⇒ tên, vai trò, lớp; không SĐT/email", async () => {
    const sdt = `09${seeded.suffix.replace(/\D/g, "").slice(-8)}`;
    await prisma.nguoiDung.update({ where: { id: seeded.trainerA }, data: { sdt } });
    await prisma.userRole.create({ data: { userId: seeded.trainerA, role: "trainer" } });
    try {
      const result = await ask(trainer(), STAFF_GROUP_TOOL_NAMES.DANH_BA_STAFF, { tu_khoa: seeded.cohortA.code });
      expect(result.status).toBe(200);
      expect(result.reply).toContain("Giảng Viên A");
      expect(result.reply).toContain('"vai_tro":["trainer"]');
      expect(result.reply).toContain(seeded.cohortA.code);
      expect(result.reply).toContain('"vai_tro_lop":"lead_trainer"');
      expect(result.reply).not.toContain(sdt);
      expect(result.reply).not.toContain(`web-staff-gv-${seeded.suffix}`);
    } finally {
      await prisma.userRole.deleteMany({ where: { userId: seeded.trainerA } });
      await prisma.nguoiDung.update({ where: { id: seeded.trainerA }, data: { sdt: null } });
    }
  });

  describe("lịch sử Bé Thông của workspace giảng viên", () => {
    // Người vừa là học viên vừa là giảng viên: hai luồng `rieng` và `giang_vien` không lẫn nhau.
    const dual = (): ResolvedWebUser => ({ userId: seeded.trainerA.toString(), authUserId: "auth-gv", email: "gv@test.local", roles: ["student", "trainer"] });

    const clearTurns = () => prisma.assistantTurn.deleteMany({ where: { userId: seeded.trainerA } });
    beforeEach(clearTurns);
    afterEach(clearTurns);

    it("lượt hỏi được lưu ở luồng giang_vien, kênh web_staff, và nạp lại qua route staff", async () => {
      await ask(trainer(), STAFF_GROUP_TOOL_NAMES.DANH_SACH_LOP, {});
      const rows = await prisma.assistantTurn.findMany({ where: { userId: seeded.trainerA }, orderBy: { id: "asc" } });
      expect(rows.map((row) => [row.phamVi, row.kenh, row.vai])).toEqual([["giang_vien", "web_staff", "hoc_vien"], ["giang_vien", "web_staff", "be_thong"]]);
      const list = await call(trainer(), "GET", "/me/assistant/staff/sessions");
      const sessions = list.data?.sessions as Array<{ id: string; is_current: boolean }>;
      expect(sessions).toHaveLength(1);
      expect(sessions[0]!.is_current).toBe(true);
      const detail = await call(trainer(), "GET", `/me/assistant/staff/sessions/${sessions[0]!.id}`);
      const turns = detail.data?.turns as Array<{ role: string; channel: string; content: string }>;
      expect(turns.map((turn) => [turn.role, turn.channel])).toEqual([["user", "web_staff"], ["assistant", "web_staff"]]);
      expect(turns[1]!.content).toContain(seeded.cohortA.code);
    });

    it("lượt thứ hai nối vào cùng phiên giang_vien", async () => {
      await ask(trainer(), STAFF_GROUP_TOOL_NAMES.DANH_SACH_LOP, {});
      await ask(trainer(), STAFF_GROUP_TOOL_NAMES.DANH_SACH_LOP, {});
      const phien = await prisma.assistantTurn.findMany({ where: { userId: seeded.trainerA, phamVi: "giang_vien" }, select: { phienId: true }, distinct: ["phienId"] });
      expect(phien).toHaveLength(1);
    });

    it("luồng học viên và luồng giảng viên của cùng người không thấy phiên của nhau", async () => {
      await ask(dual(), STAFF_GROUP_TOOL_NAMES.DANH_SACH_LOP, {});
      const riengPhien = "11111111-2222-4333-8444-555555555555";
      await prisma.assistantTurn.create({ data: { userId: seeded.trainerA, phamVi: "rieng", phienId: riengPhien, vai: "hoc_vien", kenh: "web", noiDung: "câu hỏi học viên" } });
      const staffList = await call(dual(), "GET", "/me/assistant/staff/sessions");
      const staffIds = (staffList.data?.sessions as Array<{ id: string }>).map((session) => session.id);
      expect(staffIds).toHaveLength(1);
      expect(staffIds).not.toContain(riengPhien);
      const studentList = await call(dual(), "GET", "/me/assistant/sessions");
      expect((studentList.data?.sessions as Array<{ id: string }>).map((session) => session.id)).toEqual([riengPhien]);
      expect((await call(dual(), "GET", `/me/assistant/sessions/${staffIds[0]}`)).status).toBe(404);
      expect((await call(dual(), "GET", `/me/assistant/staff/sessions/${riengPhien}`)).status).toBe(404);
      expect((await call(dual(), "DELETE", `/me/assistant/staff/sessions/${riengPhien}`)).status).toBe(404);
      expect((await call(dual(), "DELETE", `/me/assistant/sessions/${staffIds[0]}`)).status).toBe(404);
      expect(await prisma.assistantTurn.count({ where: { userId: seeded.trainerA } })).toBe(3);
    });

    it("giảng viên xoá phiên giang_vien của mình; người khác không xoá được", async () => {
      await ask(trainer(), STAFF_GROUP_TOOL_NAMES.DANH_SACH_LOP, {});
      const sessions = (await call(trainer(), "GET", "/me/assistant/staff/sessions")).data?.sessions as Array<{ id: string }>;
      const id = sessions[0]!.id;
      expect((await call(admin(), "DELETE", `/me/assistant/staff/sessions/${id}`)).status).toBe(404);
      expect(await prisma.assistantTurn.count({ where: { userId: seeded.trainerA, phienId: id } })).toBe(2);
      expect((await call(trainer(), "DELETE", `/me/assistant/staff/sessions/${id}`)).status).toBe(200);
      expect(await prisma.assistantTurn.count({ where: { userId: seeded.trainerA, phienId: id } })).toBe(0);
    });

    it("học viên gọi route lịch sử giảng viên ⇒ 403; khách ⇒ 401", async () => {
      const student = { userId: seeded.student.toString(), authUserId: "auth-hv", email: "hv@test.local", roles: ["student"] } as ResolvedWebUser;
      expect((await call(student, "GET", "/me/assistant/staff/sessions")).status).toBe(403);
      expect((await call(null, "GET", "/me/assistant/staff/sessions")).status).toBe(401);
    });

    it("mentor có phân công dùng được route workspace và lịch sử giảng viên", async () => {
      const result = await ask(mentor(), STAFF_GROUP_TOOL_NAMES.DANH_SACH_LOP, {});
      expect(result.status).toBe(200);
      const list = await call(mentor(), "GET", "/me/assistant/staff/sessions");
      expect(list.status).toBe(200);
      expect(list.data?.sessions as unknown[]).toHaveLength(1);
    });
  });
});
