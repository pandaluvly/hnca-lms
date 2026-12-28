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
import {
  GHI_CHU_THAY_BAN_CHO_CHAM,
  GHI_CHU_TRUNG_BAN_CHO_CHAM,
  createZaloSubmitToolFactory,
} from "./assistant-submit.tools";
import { kiemTraLinkNopBai, type LinkCheckResult } from "../submissions/link-check";

/**
 * Nộp bài bằng link qua Zalo (`.ai/DC-nop-bai-qua-zalo.md` §2 B–C, §4 phần link) — PostgreSQL thật
 * (cột `link_access_unverified`, migration 032), kiểm link tiêm được. Đi qua tool thật →
 * `SubmissionsService.submitFromAssistantLink` → `resolveSubmissionContext` + `writeSubmission` +
 * idempotency thật, bằng role `hnca_api_user`.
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
  throw new Error("assistant-submit-link.integration.spec.ts requires DATABASE_URL; do not skip this test.");
}
assertNotProductionDatabase(DATABASE_URL);
/** Service chạy bằng role `hnca_api_user` như production — chứng minh đủ quyền ghi, không hơn. */
const API_DATABASE_URL = process.env.TEST_HNCA_API_USER_URL;
if (!API_DATABASE_URL) {
  throw new Error("assistant-submit-link.integration.spec.ts requires TEST_HNCA_API_USER_URL for production-equivalent API writes.");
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

describe("nop_bai_bang_link — nộp link Zalo thành bài nộp (PostgreSQL thật)", () => {
  let prisma: PrismaClient;
  let apiPrisma: PrismaClient;
  let service: SubmissionsService;
  let turns: AssistantTurnsRepository;
  const previousWebBaseUrl = process.env.HNCA_WEB_BASE_URL;

  let courseId: bigint;
  let versionId: bigint;
  let lessonId: bigint;
  let assignmentId: bigint;
  let cohortId: bigint;
  let studentId: bigint;
  let ketQuaLink: LinkCheckResult;
  let linkDaKiem: string[];

  function toolsFor(
    userId: bigint,
    luotXacNhan: string = randomUUID(),
    kiemTraLink: (url: string) => Promise<LinkCheckResult> = async (url) => {
      linkDaKiem.push(url);
      return ketQuaLink;
    },
  ): ToolSet {
    return createZaloSubmitToolFactory({ submissionsService: service, turns, kiemTraLink })({ userId, luotXacNhan });
  }

  function input(url = "https://docs.google.com/document/d/abc/edit") {
    return { assignment_id: Number(assignmentId), cohort_id: Number(cohortId), url };
  }

  async function submissionCount(): Promise<number> {
    return prisma.assignmentSubmission.count({ where: { assignmentId } });
  }

  async function markReviewed(): Promise<void> {
    await prisma.assignmentSubmission.updateMany({ where: { assignmentId, status: "submitted" }, data: { status: "needs_revision" } });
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
    const course = await prisma.course.create({ data: { slug: `nop-link-${suffix}`, title: "Nộp link" } });
    courseId = course.id;
    const version = await prisma.curriculumVersion.create({ data: { courseId, versionCode: `v1-${suffix}`, title: "V1" } });
    versionId = version.id;
    const lesson = await prisma.lesson.create({
      data: {
        curriculumVersionId: versionId,
        orderIndex: 1,
        title: "Buổi 1",
        assignment: { create: { title: "BTVN link", promptMarkdown: "Đề.", maxAttempts: 20 } },
      },
      include: { assignment: true },
    });
    lessonId = lesson.id;
    assignmentId = lesson.assignment!.id;
    const cohort = await prisma.cohort.create({
      data: { courseId, curriculumVersionId: versionId, code: `NOP-LINK-${suffix}`, title: "Lớp nộp link", startDate: new Date() },
    });
    cohortId = cohort.id;
    const student = await prisma.nguoiDung.create({
      data: { email: `nop-link-${suffix}@example.test`, hoTen: "Học viên Link", roles: { create: { role: "student" } } },
    });
    studentId = student.id;
    await prisma.enrollment.create({ data: { userId: studentId, cohortId, status: "active", activatedAt: new Date() } });
    await prisma.cohortSession.create({
      data: {
        cohortId,
        lessonId,
        sessionDate: new Date(Date.now() - 3 * 60 * 60 * 1000),
        durationMinutes: 120,
        releasePolicy: "scheduled",
        releasedAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
        calendarEventUid: `nop-link-${suffix}@hnca.test`,
      },
    });
  }, 60_000);

  beforeEach(async () => {
    ketQuaLink = "ok";
    linkDaKiem = [];
    await markReviewed();
  });

  afterAll(async () => {
    process.env.HNCA_WEB_BASE_URL = previousWebBaseUrl;
    await prisma.$executeRaw`DELETE FROM he_thong.idempotency_records WHERE service_name = 'assistant' AND response_body->>'submissionId' IN (
      SELECT id::text FROM lop_hoc.assignment_submissions WHERE assignment_id = ${assignmentId})`;
    await prisma.assignmentSubmission.deleteMany({ where: { assignmentId } });
    await prisma.cohortSession.deleteMany({ where: { cohortId } });
    await prisma.enrollment.deleteMany({ where: { cohortId } });
    await prisma.cohort.deleteMany({ where: { id: cohortId } });
    await prisma.assignment.deleteMany({ where: { id: assignmentId } });
    await prisma.lesson.deleteMany({ where: { id: lessonId } });
    await prisma.curriculumVersion.deleteMany({ where: { id: versionId } });
    await prisma.course.deleteMany({ where: { id: courseId } });
    await prisma.userRole.deleteMany({ where: { userId: studentId } });
    await prisma.nguoiDung.deleteMany({ where: { id: studentId } });
    await apiPrisma.$disconnect();
    await prisma.$disconnect();
  });

  test("bai_tap_dang_mo trả link_nop_tep tới đúng trang nộp bài /lop-cua-toi/<lớp>/bai-tap/<bài>", async () => {
    const result = await run(toolsFor(studentId), ZALO_SUBMIT_TOOL_NAMES.BAI_TAP_DANG_MO, {}) as {
      bai_tap: Array<{ assignment_id: number; link_nop_tep: string | null }>;
    };
    expect(result.bai_tap).toEqual([
      expect.objectContaining({
        assignment_id: Number(assignmentId),
        link_nop_tep: `https://hnca.test/lop-cua-toi/${cohortId}/bai-tap/${assignmentId}`,
      }),
    ]);
  });

  test("link ok ⇒ đúng 1 bài nộp chỉ có external_url, cờ link_access_unverified = false", async () => {
    const before = await submissionCount();
    const result = await run(toolsFor(studentId), ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_LINK, input());

    expect(result).toEqual(expect.objectContaining({
      da_nop: true,
      da_nop_truoc_do: false,
      chua_kiem_duoc_link: false,
      ten_bai: "BTVN link",
      link: `https://hnca.test/lop-cua-toi/${cohortId}/bai-tap/${assignmentId}`,
    }));
    expect(await submissionCount()).toBe(before + 1);
    const row = await prisma.assignmentSubmission.findFirstOrThrow({ where: { assignmentId }, orderBy: { id: "desc" } });
    expect(row.externalUrl).toBe("https://docs.google.com/document/d/abc/edit");
    expect(row.linkAccessUnverified).toBe(false);
    const staffView = await service.getStaffSubmission(row.id, studentId, ["academic_admin"]);
    expect(staffView.link_access_unverified).toBe(false);
    expect(row.filesMeta).toBeNull();
    expect(row.submissionText).toBeNull();
  });

  test.each(["blocked", "timeout"] as const)("link %s ⇒ vẫn nhận, gắn cờ link_access_unverified = true", async (ketQua) => {
    ketQuaLink = ketQua;
    const before = await submissionCount();
    const result = await run(toolsFor(studentId), ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_LINK, input());

    expect(result).toEqual(expect.objectContaining({ da_nop: true, chua_kiem_duoc_link: true }));
    expect(await submissionCount()).toBe(before + 1);
    const row = await prisma.assignmentSubmission.findFirstOrThrow({ where: { assignmentId }, orderBy: { id: "desc" } });
    expect(row.linkAccessUnverified).toBe(true);
    const staffView = await service.getStaffSubmission(row.id, studentId, ["academic_admin"]);
    expect(staffView.link_access_unverified).toBe(true);
    expect(staffView.external_url).toBe("https://docs.google.com/document/d/abc/edit");
  });

  test("link private ⇒ từ chối kèm hướng dẫn 'Bất kỳ ai có đường liên kết', không tạo bài nộp", async () => {
    ketQuaLink = "private";
    const before = await submissionCount();
    const result = await run(toolsFor(studentId), ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_LINK, input());

    expect(result.error_code).toBe("LINK_PRIVATE");
    expect(result.error).toContain("Bất kỳ ai có đường liên kết");
    expect(await submissionCount()).toBe(before);
  });

  test("link not_allowed ⇒ từ chối, không tạo bài nộp", async () => {
    ketQuaLink = "not_allowed";
    const before = await submissionCount();
    const result = await run(toolsFor(studentId), ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_LINK, input("https://evil.example/x"));

    expect(result.error_code).toBe("LINK_NOT_ALLOWED");
    expect(await submissionCount()).toBe(before);
  });

  test("kiểm link thật: DNS trả IP nội bộ ⇒ LINK_NOT_ALLOWED, không tạo bài nộp", async () => {
    const before = await submissionCount();
    const tools = toolsFor(studentId, randomUUID(), (url) =>
      kiemTraLinkNopBai(url, {
        resolve: async () => [{ address: "169.254.169.254", family: 4 }],
        transport: async () => {
          throw new Error("không được kết nối");
        },
      }));
    const result = await run(tools, ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_LINK, input());

    expect(result.error_code).toBe("LINK_NOT_ALLOWED");
    expect(await submissionCount()).toBe(before);
  });

  test("bài không thuộc lớp của học viên ⇒ NOT_ENROLLED, không kiểm link, không tạo bài nộp", async () => {
    const before = await submissionCount();
    const result = await run(toolsFor(studentId), ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_LINK, {
      ...input(),
      cohort_id: Number(cohortId) + 1_000_000,
    });

    expect(result.error_code).toBe("NOT_ENROLLED");
    expect(linkDaKiem).toEqual([]);
    expect(await submissionCount()).toBe(before);
  });

  test("cùng lượt xác nhận gọi lại ⇒ vẫn 1 bài nộp, phát lại kết quả cũ", async () => {
    const tools = toolsFor(studentId);
    const first = await run(tools, ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_LINK, input());
    const afterFirst = await submissionCount();
    await markReviewed();
    ketQuaLink = "timeout";

    const second = await run(tools, ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_LINK, input());

    expect(second).toEqual(expect.objectContaining({ da_nop: true, da_nop_truoc_do: true, lan_nop: first.lan_nop }));
    expect(await submissionCount()).toBe(afterFirst);
  });

  test("lượt đầu dùng lượt nộp cuối ⇒ gọi lại cùng lượt vẫn phát lại thành công, không kiểm link lần hai", async () => {
    const used = await submissionCount();
    await prisma.assignment.update({ where: { id: assignmentId }, data: { maxAttempts: used + 1 } });
    try {
      const tools = toolsFor(studentId);
      const first = await run(tools, ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_LINK, input());
      expect(first).toEqual(expect.objectContaining({ da_nop: true, da_nop_truoc_do: false }));
      await markReviewed();
      linkDaKiem = [];

      const second = await run(tools, ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_LINK, input());

      expect(second).toEqual(expect.objectContaining({ da_nop: true, da_nop_truoc_do: true, lan_nop: first.lan_nop }));
      expect(linkDaKiem).toEqual([]);
      expect(await submissionCount()).toBe(used + 1);
    } finally {
      await prisma.assignment.update({ where: { id: assignmentId }, data: { maxAttempts: 20 } });
    }
  });

  test("link đổi sang private giữa hai lần gọi cùng lượt ⇒ vẫn phát lại bài nộp cũ", async () => {
    const tools = toolsFor(studentId);
    const first = await run(tools, ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_LINK, input());
    const afterFirst = await submissionCount();
    ketQuaLink = "private";

    const second = await run(tools, ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_LINK, input());

    expect(second).toEqual(expect.objectContaining({ da_nop: true, da_nop_truoc_do: true, lan_nop: first.lan_nop }));
    expect(await submissionCount()).toBe(afterFirst);
  });

  test("DB chặn cờ link_access_unverified trên bài nộp không có external_url", async () => {
    const enrollment = await prisma.enrollment.findFirstOrThrow({ where: { cohortId, userId: studentId } });
    await expect(prisma.assignmentSubmission.create({
      data: { enrollmentId: enrollment.id, assignmentId, attemptNo: 9_999, submissionText: "chữ", linkAccessUnverified: true },
    })).rejects.toThrow(/assignment_submissions_link_unverified_has_url/);
  });
  describe("luật nộp lại khi bài đang chờ chấm", () => {
    async function luotConLai(): Promise<number> {
      const listed = await run(toolsFor(studentId), ZALO_SUBMIT_TOOL_NAMES.BAI_TAP_DANG_MO, {}) as {
        bai_tap: Array<{ assignment_id: number; luot_con_lai: number }>;
      };
      return listed.bai_tap.find((item) => item.assignment_id === Number(assignmentId))!.luot_con_lai;
    }

    afterEach(async () => {
      await prisma.assignmentSubmission.updateMany({ where: { assignmentId, status: "passed" }, data: { status: "needs_revision" } });
    });

    test("link khác khi bài đang chờ chấm ⇒ bản mới thay bản cũ (superseded), cùng lan_nop, báo ghi_chu, không tăng lượt", async () => {
      const first = await run(toolsFor(studentId), ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_LINK, input("https://docs.google.com/document/d/v1/edit"));
      const pending = await prisma.assignmentSubmission.findFirstOrThrow({ where: { assignmentId, status: "submitted" } });
      const luotTruoc = await luotConLai();
      const before = await submissionCount();

      const second = await run(toolsFor(studentId), ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_LINK, input("https://docs.google.com/document/d/v2/edit"));

      expect(first).not.toHaveProperty("ghi_chu");
      expect(second).toEqual(expect.objectContaining({
        da_nop: true,
        da_nop_truoc_do: false,
        lan_nop: first.lan_nop,
        ghi_chu: GHI_CHU_THAY_BAN_CHO_CHAM,
      }));
      expect((await prisma.assignmentSubmission.findUniqueOrThrow({ where: { id: pending.id } })).status).toBe("superseded");
      const live = await prisma.assignmentSubmission.findFirstOrThrow({ where: { assignmentId, status: "submitted" } });
      expect(live.externalUrl).toBe("https://docs.google.com/document/d/v2/edit");
      expect(live.attemptNo).toBe(pending.attemptNo);
      expect(await submissionCount()).toBe(before + 1);
      expect(await luotConLai()).toBe(luotTruoc);
    });

    test("gửi lặp đúng link đang chờ chấm (lượt xác nhận mới) ⇒ trả lại chính bản đó, không ghi gì mới", async () => {
      const first = await run(toolsFor(studentId), ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_LINK, input("https://docs.google.com/document/d/lap/edit"));
      const pending = await prisma.assignmentSubmission.findFirstOrThrow({ where: { assignmentId, status: "submitted" } });
      const before = await submissionCount();

      const second = await run(toolsFor(studentId), ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_LINK, input("https://docs.google.com/document/d/lap/edit"));

      expect(second).toEqual(expect.objectContaining({
        da_nop: true,
        da_nop_truoc_do: false,
        lan_nop: first.lan_nop,
        ghi_chu: GHI_CHU_TRUNG_BAN_CHO_CHAM,
      }));
      expect(await submissionCount()).toBe(before);
      expect((await prisma.assignmentSubmission.findUniqueOrThrow({ where: { id: pending.id } })).status).toBe("submitted");
    });

    test.each([
      ["ok", "timeout", true],
      ["timeout", "ok", false],
    ] as const)("gửi lại đúng link đang chờ chấm, kiểm lần đầu %s rồi %s ⇒ cập nhật cờ của chính bản đó, không tạo bản mới, không tăng lượt", async (lanDau, lanSau, coSau) => {
      const url = `https://docs.google.com/document/d/co-${lanDau}-${lanSau}/edit`;
      ketQuaLink = lanDau;
      const first = await run(toolsFor(studentId), ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_LINK, input(url));
      const pending = await prisma.assignmentSubmission.findFirstOrThrow({ where: { assignmentId, status: "submitted" } });
      expect(pending.linkAccessUnverified).toBe(!coSau);
      const luotTruoc = await luotConLai();
      const before = await submissionCount();

      ketQuaLink = lanSau;
      const second = await run(toolsFor(studentId), ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_LINK, input(url));

      expect(second).toEqual(expect.objectContaining({
        da_nop: true,
        lan_nop: first.lan_nop,
        ghi_chu: GHI_CHU_TRUNG_BAN_CHO_CHAM,
        chua_kiem_duoc_link: coSau,
      }));
      const after = await prisma.assignmentSubmission.findUniqueOrThrow({ where: { id: pending.id } });
      expect(after.status).toBe("submitted");
      expect(after.linkAccessUnverified).toBe(coSau);
      expect(await submissionCount()).toBe(before);
      expect(await luotConLai()).toBe(luotTruoc);
    });

    test("bài đã đạt ⇒ ALREADY_SUBMITTED với câu 'đã đạt', không tạo bài nộp", async () => {
      await run(toolsFor(studentId), ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_LINK, input());
      await prisma.assignmentSubmission.updateMany({ where: { assignmentId, status: "submitted" }, data: { status: "passed" } });
      const before = await submissionCount();

      const result = await run(toolsFor(studentId), ZALO_SUBMIT_TOOL_NAMES.NOP_BAI_BANG_LINK, input("https://docs.google.com/document/d/sau-khi-dat/edit"));

      expect(result).toEqual({ error_code: "ALREADY_SUBMITTED", error: expect.stringContaining("đã đạt") });
      expect(await submissionCount()).toBe(before);
    });
  });
});
