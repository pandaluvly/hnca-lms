import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import type { ToolSet } from "ai";
import { ZALO_SUBMIT_TOOL_NAMES } from "@hnca/assistant";
import { IdempotencyRepository } from "../../common/idempotency/idempotency.repository";
import type { OutboxWriterService } from "../events/outbox-writer.service";
import type { R2Client } from "../storage/r2.client";
import { StorageRepository } from "../storage/storage.repository";
import { StorageService } from "../storage/storage.service";
import { SubmissionsRepository } from "../submissions/submissions.repository";
import { SubmissionsService } from "../submissions/submissions.service";
import { AssistantTurnsRepository } from "./assistant-turns.repository";
import { GHI_CHU_THAY_BAN_CHO_CHAM, createZaloSubmitToolFactory } from "./assistant-submit.tools";

/**
 * Nộp bài bằng ảnh qua Zalo (`.ai/DC-nop-bai-qua-zalo.md` §4, phần ảnh) — PostgreSQL thật, R2 giả
 * giữ object trong bộ nhớ và ghi lại mọi lệnh copy. Đi qua tool thật → `SubmissionsService`
 * thật → `resolveSubmissionContext` + `writeSubmission` + idempotency thật, bằng role `hnca_api_user`.
 */

const DATABASE_URL = process.env.DATABASE_URL;

function assertNotProductionDatabase(databaseUrl: string | undefined): void {
  const match = /\/([^/?]+)(\?.*)?$/.exec(databaseUrl ?? "");
  const dbName = match?.[1];
  if (!dbName || dbName === "hnca" || !dbName.toLowerCase().includes("test")) {
    throw new Error(`DATABASE_URL ("${dbName ?? "?"}") is not unambiguously a test database; refusing integration test.`);
  }
}

if (!DATABASE_URL) {
  throw new Error("assistant-submit.integration.spec.ts requires DATABASE_URL; do not skip this test.");
}
assertNotProductionDatabase(DATABASE_URL);
/** Service chạy bằng role `hnca_api_user` như production — chứng minh đủ quyền ghi, không hơn. */
const API_DATABASE_URL = process.env.TEST_HNCA_API_USER_URL;
if (!API_DATABASE_URL) {
  throw new Error("assistant-submit.integration.spec.ts requires TEST_HNCA_API_USER_URL for production-equivalent API writes.");
}
assertNotProductionDatabase(API_DATABASE_URL);

const objects = new Map<string, { bytes: Uint8Array; contentType: string }>();
const copyCommands: Array<{ from: string; to: string }> = [];

const fakeR2 = {
  createPresignedPutUrl: async () => "https://r2.test.local/put",
  createPresignedGetUrl: async () => "https://r2.test.local/get",
  headObject: async (key: string) => {
    const object = objects.get(key);
    return object ? { sizeBytes: object.bytes.length, contentType: object.contentType } : null;
  },
  copyObject: async (from: string, to: string) => {
    copyCommands.push({ from, to });
    const object = objects.get(from);
    if (!object) throw Object.assign(new Error("NoSuchKey"), { $metadata: { httpStatusCode: 404 } });
    objects.set(to, { bytes: object.bytes.slice(), contentType: object.contentType });
  },
} as unknown as R2Client;

const fakeOutbox = { emit: async () => undefined } as unknown as OutboxWriterService;

type ToolResult = Record<string, unknown>;

async function run(tools: ToolSet, name: string, input: unknown): Promise<ToolResult> {
  const definition = tools[name] as unknown as {
    inputSchema: { parse: (value: unknown) => unknown };
    execute: (args: unknown, options: unknown) => Promise<ToolResult>;
  };
  return definition.execute(definition.inputSchema.parse(input), {});
}

describe("nop_bai_bang_anh — nộp ảnh Zalo thành bài nộp (PostgreSQL thật, R2 giả)", () => {
  let prisma: PrismaClient;
  let apiPrisma: PrismaClient;
  let service: SubmissionsService;
  let turns: AssistantTurnsRepository;
  let now: Date;
  const previousWebBaseUrl = process.env.HNCA_WEB_BASE_URL;

  let courseId: bigint;
  let versionId: bigint;
  let lessonId: bigint;
  let assignmentId: bigint;
  let cohortId: bigint;
  let studentId: bigint;
  let otherStudentId: bigint;
  let keyCounter = 0;

  /** Mỗi lần gọi = một lượt chat mới, trừ khi truyền lại cùng `luotXacNhan`. */
  function toolsFor(userId: bigint, luotXacNhan: string = randomUUID()): ToolSet {
    return createZaloSubmitToolFactory({ submissionsService: service, turns, now: () => now })({ userId, luotXacNhan });
  }

  /** Ảnh học viên gửi Bé Thông: object R2 + lượt `hoc_vien` có `tep_key`, đúng như luồng chat lưu. */
  async function sendImage(userId: bigint, at: Date, kenh: "zalo" | "web" = "zalo"): Promise<number> {
    keyCounter += 1;
    const key = `tro-ly/${userId}/test/${keyCounter}.jpg`;
    objects.set(key, { bytes: new Uint8Array(1000 + keyCounter), contentType: "image/jpeg" });
    await turns.appendPair({ phamVi: "rieng", userId }, {
      askerUserId: userId,
      kenh,
      question: "bài làm",
      reply: "Anh/chị nộp ảnh này cho bài nào ạ?",
      attachment: { tepKey: key, tepMime: "image/jpeg", tepTen: `anh-${keyCounter}.jpg` },
      now: at,
    });
    const row = await prisma.assistantTurn.findFirstOrThrow({ where: { tepKey: key }, select: { id: true } });
    return Number(row.id);
  }

  async function submissionCount(): Promise<number> {
    return prisma.assignmentSubmission.count({ where: { assignmentId } });
  }

  beforeAll(async () => {
    process.env.HNCA_WEB_BASE_URL = "https://hnca.test";
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    apiPrisma = new PrismaClient({ datasources: { db: { url: API_DATABASE_URL } } });
    turns = new AssistantTurnsRepository(apiPrisma as never);
    service = new SubmissionsService(
      apiPrisma as never,
      new SubmissionsRepository(apiPrisma as never),
      new StorageService(new StorageRepository(apiPrisma as never), fakeR2),
      fakeOutbox,
      {} as never,
      new IdempotencyRepository(apiPrisma as never),
    );

    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const course = await prisma.course.create({ data: { slug: `nop-anh-${suffix}`, title: "Nộp ảnh" } });
    courseId = course.id;
    const version = await prisma.curriculumVersion.create({ data: { courseId, versionCode: `v1-${suffix}`, title: "V1" } });
    versionId = version.id;
    const lesson = await prisma.lesson.create({
      data: {
        curriculumVersionId: versionId,
        orderIndex: 1,
        title: "Buổi 1",
        assignment: { create: { title: "BTVN buổi 1", promptMarkdown: "Đề.", maxAttempts: 20 } },
      },
      include: { assignment: true },
    });
    lessonId = lesson.id;
    assignmentId = lesson.assignment!.id;
    const cohort = await prisma.cohort.create({
      data: { courseId, curriculumVersionId: versionId, code: `NOP-ANH-${suffix}`, title: "Lớp nộp ảnh", startDate: new Date() },
    });
    cohortId = cohort.id;
    const student = await prisma.nguoiDung.create({
      data: { email: `nop-anh-a-${suffix}@example.test`, hoTen: "Học viên A", roles: { create: { role: "student" } } },
    });
    studentId = student.id;
    const other = await prisma.nguoiDung.create({
      data: { email: `nop-anh-b-${suffix}@example.test`, hoTen: "Học viên B", roles: { create: { role: "student" } } },
    });
    otherStudentId = other.id;
    await prisma.enrollment.createMany({
      data: [
        { userId: studentId, cohortId, status: "active", activatedAt: new Date() },
        { userId: otherStudentId, cohortId, status: "active", activatedAt: new Date() },
      ],
    });
    await prisma.cohortSession.create({
      data: {
        cohortId,
        lessonId,
        sessionDate: new Date(Date.now() - 3 * 60 * 60 * 1000),
        durationMinutes: 120,
        releasePolicy: "scheduled",
        releasedAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
        calendarEventUid: `nop-anh-${suffix}@hnca.test`,
      },
    });
  }, 60_000);

  beforeEach(() => {
    now = new Date();
    copyCommands.length = 0;
  });

  /** Đánh dấu bản chờ chấm đã chấm (cần sửa) để lượt nộp sau là lượt mới, không thay bản chờ chấm. */
  async function markReviewed(): Promise<void> {
    await prisma.assignmentSubmission.updateMany({ where: { assignmentId, status: "submitted" }, data: { status: "needs_revision" } });
  }

  afterAll(async () => {
    process.env.HNCA_WEB_BASE_URL = previousWebBaseUrl;
    await prisma.$executeRaw`DELETE FROM he_thong.idempotency_records WHERE service_name = 'assistant' AND response_body->>'submissionId' IN (
      SELECT id::text FROM lop_hoc.assignment_submissions WHERE assignment_id = ${assignmentId})`;
    await prisma.uploadIntent.deleteMany({ where: { assignmentId } });
    await prisma.assignmentSubmission.deleteMany({ where: { assignmentId } });
    await prisma.assistantTurn.deleteMany({ where: { userId: { in: [studentId, otherStudentId] } } });
    await prisma.assistantAttachmentDeleteOutbox.deleteMany({ where: { tepKey: { startsWith: "tro-ly/" } } });
    await prisma.cohortSession.deleteMany({ where: { cohortId } });
    await prisma.enrollment.deleteMany({ where: { cohortId } });
    await prisma.cohort.deleteMany({ where: { id: cohortId } });
    await prisma.assignment.deleteMany({ where: { id: assignmentId } });
    await prisma.lesson.deleteMany({ where: { id: lessonId } });
    await prisma.curriculumVersion.deleteMany({ where: { id: versionId } });
    await prisma.course.deleteMany({ where: { id: courseId } });
    await prisma.userRole.deleteMany({ where: { userId: { in: [studentId, otherStudentId] } } });
    await prisma.nguoiDung.deleteMany({ where: { id: { in: [studentId, otherStudentId] } } });
    await apiPrisma.$disconnect();
    await prisma.$disconnect();
  });

  test("bai_tap_dang_mo trả bài đang mở kèm lượt còn lại và ảnh 30 phút gần nhất của chính học viên", async () => {
    const mine = await sendImage(studentId, new Date(now.getTime() - 60_000));
    const old = await sendImage(studentId, new Date(now.getTime() - 31 * 60_000));
    const others = await sendImage(otherStudentId, new Date(now.getTime() - 60_000));

    const result = await run(toolsFor(studentId), ZALO_SUBMIT_TOOL_NAMES.BAI_TAP_DANG_MO, {}) as {
      bai_tap: Array<{ assignment_id: number; cohort_id: number; luot_con_lai: number }>;
      anh_gan_day: Array<{ attachment_id: number }>;
    };

    expect(result.bai_tap).toEqual([
      expect.objectContaining({ assignment_id: Number(assignmentId), cohort_id: Number(cohortId), luot_con_lai: expect.any(Number) }),
    ]);
    const ids = result.anh_gan_day.map((image) => image.attachment_id);
    expect(ids).toContain(mine);
    expect(ids).not.toContain(old);
    expect(ids).not.toContain(others);
  });

  test("nộp 2 ảnh ⇒ đúng 1 bài nộp + 2 vé upload attached, object được SAO CHÉP sang key bài nộp", async () => {
    await markReviewed();
    const before = await submissionCount();
    const a = await sendImage(studentId, new Date(now.getTime() - 60_000));
    const b = await sendImage(studentId, new Date(now.getTime() - 30_000));

    const result = await run(toolsFor(studentId), ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_ANH, {
      assignment_id: Number(assignmentId),
      cohort_id: Number(cohortId),
      attachment_ids: [b, a],
    });

    expect(result).toEqual(expect.objectContaining({
      da_nop: true,
      da_nop_truoc_do: false,
      so_anh: 2,
      ten_bai: "BTVN buổi 1",
      link: `https://hnca.test/lop-cua-toi/${cohortId}/bai-tap`,
    }));
    expect(await submissionCount()).toBe(before + 1);
    const submission = await prisma.assignmentSubmission.findFirstOrThrow({ where: { assignmentId }, orderBy: { id: "desc" } });
    const intents = await prisma.uploadIntent.findMany({ where: { attachedSubmissionId: submission.id } });
    expect(intents).toHaveLength(2);
    expect(intents.every((intent) => intent.status === "attached" && intent.expectedMime === "image/jpeg")).toBe(true);
    expect(copyCommands).toHaveLength(2);
    for (const command of copyCommands) {
      expect(command.from.startsWith("tro-ly/")).toBe(true);
      expect(command.to.startsWith(`btvn/${cohortId}/${assignmentId}/${studentId}/`)).toBe(true);
    }
    expect(new Set(intents.map((intent) => intent.storageKey))).toEqual(new Set(copyCommands.map((command) => command.to)));
  });

  test("cùng lượt xác nhận gọi tool lại ⇒ vẫn 1 bài nộp, trả kết quả cũ, không sao chép lần nữa", async () => {
    await markReviewed();
    const a = await sendImage(studentId, new Date(now.getTime() - 60_000));
    const input = { assignment_id: Number(assignmentId), cohort_id: Number(cohortId), attachment_ids: [a] };
    const tools = toolsFor(studentId);
    const first = await run(tools, ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_ANH, input);
    const afterFirst = await submissionCount();
    copyCommands.length = 0;
    await markReviewed();

    const second = await run(tools, ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_ANH, input);

    expect(second).toEqual(expect.objectContaining({ da_nop: true, da_nop_truoc_do: true, lan_nop: first.lan_nop }));
    expect(await submissionCount()).toBe(afterFirst);
    expect(copyCommands).toHaveLength(0);
  });

  test("lượt xác nhận MỚI với cùng ảnh ⇒ một lần nộp mới", async () => {
    await markReviewed();
    const a = await sendImage(studentId, new Date(now.getTime() - 60_000));
    const input = { assignment_id: Number(assignmentId), cohort_id: Number(cohortId), attachment_ids: [a] };
    const first = await run(toolsFor(studentId), ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_ANH, input);
    const afterFirst = await submissionCount();
    await markReviewed();

    const second = await run(toolsFor(studentId), ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_ANH, input);

    expect(second).toEqual(expect.objectContaining({ da_nop: true, da_nop_truoc_do: false, lan_nop: (first.lan_nop as number) + 1 }));
    expect(await submissionCount()).toBe(afterFirst + 1);
  });

  test("ảnh gửi trên web (không phải Zalo) ⇒ không liệt kê, ATTACHMENT_FORBIDDEN, không tạo bài nộp", async () => {
    await markReviewed();
    const before = await submissionCount();
    const web = await sendImage(studentId, new Date(now.getTime() - 60_000), "web");

    const listed = await run(toolsFor(studentId), ZALO_SUBMIT_TOOL_NAMES.BAI_TAP_DANG_MO, {}) as { anh_gan_day: Array<{ attachment_id: number }> };
    const result = await run(toolsFor(studentId), ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_ANH, {
      assignment_id: Number(assignmentId),
      cohort_id: Number(cohortId),
      attachment_ids: [web],
    });

    expect(listed.anh_gan_day.map((image) => image.attachment_id)).not.toContain(web);
    expect(result.error_code).toBe("ATTACHMENT_FORBIDDEN");
    expect(await submissionCount()).toBe(before);
    expect(copyCommands).toHaveLength(0);
  });

  test("ảnh của học viên khác ⇒ ATTACHMENT_FORBIDDEN, không tạo bài nộp, không sao chép", async () => {
    await markReviewed();
    const before = await submissionCount();
    const others = await sendImage(otherStudentId, new Date(now.getTime() - 60_000));

    const result = await run(toolsFor(studentId), ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_ANH, {
      assignment_id: Number(assignmentId),
      cohort_id: Number(cohortId),
      attachment_ids: [others],
    });

    expect(result.error_code).toBe("ATTACHMENT_FORBIDDEN");
    expect(await submissionCount()).toBe(before);
    expect(copyCommands).toHaveLength(0);
  });

  test("ảnh gửi quá 30 phút ⇒ ATTACHMENT_EXPIRED, không tạo bài nộp", async () => {
    await markReviewed();
    const before = await submissionCount();
    const old = await sendImage(studentId, new Date(now.getTime() - 31 * 60_000));

    const result = await run(toolsFor(studentId), ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_ANH, {
      assignment_id: Number(assignmentId),
      cohort_id: Number(cohortId),
      attachment_ids: [old],
    });

    expect(result.error_code).toBe("ATTACHMENT_EXPIRED");
    expect(await submissionCount()).toBe(before);
  });

  test("object tệp trợ lý bị xoá sau khi nộp ⇒ bài nộp vẫn trỏ tới bản sao còn nguyên", async () => {
    await markReviewed();
    const a = await sendImage(studentId, new Date(now.getTime() - 60_000));
    await run(toolsFor(studentId), ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_ANH, {
      assignment_id: Number(assignmentId),
      cohort_id: Number(cohortId),
      attachment_ids: [a],
    });
    const [command] = copyCommands;
    objects.delete(command!.from);

    const submission = await prisma.assignmentSubmission.findFirstOrThrow({ where: { assignmentId }, orderBy: { id: "desc" } });
    const files = (submission.filesMeta as { files: Array<{ storage_key: string }> }).files;
    expect(files.map((file) => file.storage_key)).toEqual([command!.to]);
    expect(files[0]!.storage_key).not.toBe(command!.from);
    expect(objects.has(files[0]!.storage_key)).toBe(true);
  });
  describe("luật nộp lại khi bài đang chờ chấm", () => {
    type BaiTap = { assignment_id: number; luot_con_lai: number; dang_cho_cham: boolean };

    async function liveSubmissions() {
      return prisma.assignmentSubmission.findMany({
        where: { assignmentId, enrollment: { userId: studentId }, status: { not: "superseded" } },
        orderBy: { id: "asc" },
      });
    }

    async function nopAnh(): Promise<ToolResult> {
      const a = await sendImage(studentId, new Date(now.getTime() - 60_000));
      return run(toolsFor(studentId), ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_ANH, {
        assignment_id: Number(assignmentId),
        cohort_id: Number(cohortId),
        attachment_ids: [a],
      });
    }

    async function baiTap(): Promise<BaiTap | undefined> {
      const listed = await run(toolsFor(studentId), ZALO_SUBMIT_TOOL_NAMES.BAI_TAP_DANG_MO, {}) as { bai_tap: BaiTap[] };
      return listed.bai_tap.find((item) => item.assignment_id === Number(assignmentId));
    }

    afterEach(async () => {
      await prisma.assignment.update({ where: { id: assignmentId }, data: { maxAttempts: 20 } });
      await prisma.assignmentSubmission.updateMany({ where: { assignmentId, status: "passed" }, data: { status: "needs_revision" } });
    });

    test("bài đang chờ chấm ⇒ bản mới thay bản cũ (superseded), cùng lan_nop, báo ghi_chu, không tăng lượt", async () => {
      await markReviewed();
      const first = await nopAnh();
      const liveBefore = await liveSubmissions();
      const luotTruoc = (await baiTap())!.luot_con_lai;

      const second = await nopAnh();

      expect(second).toEqual(expect.objectContaining({
        da_nop: true,
        da_nop_truoc_do: false,
        lan_nop: first.lan_nop,
        ghi_chu: GHI_CHU_THAY_BAN_CHO_CHAM,
      }));
      expect(first).not.toHaveProperty("ghi_chu");
      const liveAfter = await liveSubmissions();
      expect(liveAfter).toHaveLength(liveBefore.length);
      const replaced = await prisma.assignmentSubmission.findUniqueOrThrow({ where: { id: liveBefore.at(-1)!.id } });
      expect(replaced.status).toBe("superseded");
      expect(liveAfter.at(-1)!.status).toBe("submitted");
      expect(liveAfter.at(-1)!.attemptNo).toBe(first.lan_nop);
      expect((await baiTap())!.luot_con_lai).toBe(luotTruoc);
    });

    test("bản chờ chấm ở lượt cuối ⇒ bai_tap_dang_mo vẫn liệt kê (dang_cho_cham) và nộp thay được", async () => {
      await markReviewed();
      const first = await nopAnh();
      await prisma.assignment.update({ where: { id: assignmentId }, data: { maxAttempts: first.lan_nop as number } });

      expect(await baiTap()).toEqual(expect.objectContaining({ luot_con_lai: 0, dang_cho_cham: true }));
      const second = await nopAnh();

      expect(second).toEqual(expect.objectContaining({ da_nop: true, lan_nop: first.lan_nop, ghi_chu: GHI_CHU_THAY_BAN_CHO_CHAM }));
    });

    test("bài đã đạt ⇒ ALREADY_SUBMITTED với câu 'đã đạt', không tạo bài nộp, không liệt kê trong bai_tap_dang_mo", async () => {
      await markReviewed();
      await nopAnh();
      await prisma.assignmentSubmission.updateMany({ where: { assignmentId, status: "submitted" }, data: { status: "passed" } });
      const before = await submissionCount();
      copyCommands.length = 0;

      const result = await nopAnh();

      expect(result).toEqual({ error_code: "ALREADY_SUBMITTED", error: expect.stringContaining("đã đạt") });
      expect(await submissionCount()).toBe(before);
      expect(copyCommands).toHaveLength(0);
      expect(await baiTap()).toBeUndefined();
    });
  });
});
