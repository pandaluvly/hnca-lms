import { PrismaClient } from "@prisma/client";
import { SubmissionsRepository } from "./submissions.repository";
import { SubmissionsService } from "./submissions.service";
import { StorageRepository } from "../storage/storage.repository";
import { StorageService } from "../storage/storage.service";
import type { R2Client } from "../storage/r2.client";
import type { HeadObjectResult } from "../storage/storage.types";
import type { OutboxWriterService } from "../events/outbox-writer.service";
import { HncaException } from "../../common/exceptions/hnca.exception";

/**
 * D21 (`.ai/DR-web-hoc-vien-v1.md` §8, `.ai/PLAN-web-hoc-vien-G.md` task 3) — "Xác nhận file lúc
 * nộp bài": sửa giả định sai của D5 (submission service chờ `upload_intents.status` chuyển
 * `pending -> verified`, nhưng KHÔNG code nào từng làm việc đó — mọi lượt nộp kèm file bị từ chối
 * âm thầm). Bản sửa: server tự HEAD object trên R2 NGAY LÚC NỘP, dùng chung web + bot.
 *
 * Integration test THẬT trên Postgres (không mock DB, cùng pattern `upload-intents.integration.
 * spec.ts`/`cohort-scoped-submission.integration.spec.ts`) — KHÁC hai file đó ở một điểm: R2 giả
 * ở đây ĐIỀU KHIỂN ĐƯỢC (`headObjectImpl`, gán lại trước mỗi test) để dựng đúng các nhánh D21 mô
 * tả (thiếu object / sai dung lượng / sai loại / lỗi mạng) — hai file kia chỉ cần "R2 xác nhận
 * đúng file đã khai" (đọc lại chính `upload_intents`), không cần điều khiển theo ca.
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
    "file-verification-on-submit.integration.spec.ts requires DATABASE_URL; do not skip this test.",
  );
}
assertNotProductionDatabase(DATABASE_URL);

/** Gán lại trước MỖI test — mặc định (không test nào set) sẽ throw để lộ ngay test nào quên set. */
let headObjectImpl: (storageKey: string) => Promise<HeadObjectResult | null> = () => {
  throw new Error("headObjectImpl chưa được set cho test này");
};

const fakeR2Client = {
  createPresignedPutUrl: async (input: { storageKey: string }) =>
    `https://r2.test.local/put/${encodeURIComponent(input.storageKey)}`,
  createPresignedGetUrl: async (input: { storageKey: string }) =>
    `https://r2.test.local/get/${encodeURIComponent(input.storageKey)}`,
  headObject: async (storageKey: string) => headObjectImpl(storageKey),
} as unknown as R2Client;

const fakeOutbox = {
  emit: async () => undefined,
} as unknown as OutboxWriterService;

describe("D21 — xác nhận file lúc nộp bài (integration thật trên PostgreSQL, R2 giả điều khiển được)", () => {
  let prisma: PrismaClient;
  let submissionsRepo: SubmissionsRepository;
  let storageRepo: StorageRepository;
  let storageService: StorageService;
  let service: SubmissionsService;

  let courseId: bigint;
  let versionId: bigint;
  let lessonId: bigint;
  let assignmentId: bigint;
  let cohortId: bigint;
  let studentId: bigint;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    submissionsRepo = new SubmissionsRepository(prisma as never);
    storageRepo = new StorageRepository(prisma as never);
    storageService = new StorageService(storageRepo, fakeR2Client);
    service = new SubmissionsService(
      prisma as never,
      submissionsRepo,
      storageService,
      fakeOutbox,
      {} as never, // AuditWriterService — không route nào dưới test ghi audit
    );

    const fixedNow = Date.now();
    const pastReleasedAt = new Date(fixedNow - 24 * 60 * 60 * 1000);
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const course = await prisma.course.create({
      data: { slug: `g-t3-course-${suffix}`, title: "G-T3 file verification" },
    });
    courseId = course.id;

    const version = await prisma.curriculumVersion.create({
      data: { courseId, versionCode: `v1-${suffix}`, title: "V1" },
    });
    versionId = version.id;

    const lesson = await prisma.lesson.create({
      data: {
        curriculumVersionId: versionId,
        orderIndex: 1,
        title: "Buổi 1 — G-T3",
        // maxAttempts lớn — nhiều test tuần tự cùng assignment, chỉ ca THÀNH CÔNG mới tiêu một lượt.
        assignment: { create: { title: "BTVN G-T3", promptMarkdown: "Đề.", maxAttempts: 20 } },
      },
      include: { assignment: true },
    });
    lessonId = lesson.id;
    assignmentId = lesson.assignment!.id;

    const cohort = await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionId,
        code: `G-T3-${suffix}`,
        title: "Cohort G-T3",
        startDate: new Date(),
      },
    });
    cohortId = cohort.id;

    const student = await prisma.nguoiDung.create({
      data: {
        email: `g-t3-student-${suffix}@example.test`,
        hoTen: "Student G-T3",
        roles: { create: { role: "student" } },
      },
    });
    studentId = student.id;

    await prisma.enrollment.create({
      data: { userId: studentId, cohortId, status: "active", activatedAt: new Date() },
    });

    await prisma.cohortSession.create({
      data: {
        cohortId,
        lessonId,
        sessionDate: new Date(fixedNow - 3 * 60 * 60 * 1000),
        durationMinutes: 120,
        releasePolicy: "scheduled",
        releasedAt: pastReleasedAt,
        calendarEventUid: `g-t3-${suffix}@hnca.test`,
      },
    });
  }, 60_000);

  afterAll(async () => {
    await prisma.uploadIntent.deleteMany({ where: { userId: studentId } });
    await prisma.assignmentSubmission.deleteMany({ where: { assignmentId } });
    await prisma.cohortSession.deleteMany({ where: { cohortId } });
    await prisma.enrollment.deleteMany({ where: { userId: studentId } });
    await prisma.cohort.deleteMany({ where: { id: cohortId } });
    await prisma.assignment.deleteMany({ where: { id: assignmentId } });
    await prisma.lesson.deleteMany({ where: { id: lessonId } });
    await prisma.curriculumVersion.deleteMany({ where: { id: versionId } });
    await prisma.course.deleteMany({ where: { id: courseId } });
    await prisma.userRole.deleteMany({ where: { userId: studentId } });
    await prisma.nguoiDung.deleteMany({ where: { id: studentId } });
    await prisma.$disconnect();
  });

  /** Xin một vé upload thật (route thật, `createUploadIntentForMyAssignment`) — trạng thái DB THẬT sau khi xin là `pending`. */
  async function requestTicket(fileName: string, fileSizeBytes: number) {
    return service.createUploadIntentForMyAssignment(studentId, assignmentId, cohortId, {
      fileName,
      mimeType: "application/pdf",
      fileSizeBytes,
    });
  }

  describe("web path (SubmissionsService.submitAssignment)", () => {
    test("R2 HEAD xác nhận ĐÚNG dung lượng + loại -> nộp thành công, vé chuyển 'attached', KHÔNG cần ai flip 'verified' trước", async () => {
      const intent = await requestTicket("dung-file.pdf", 51200);
      const row = await prisma.uploadIntent.findUniqueOrThrow({ where: { uploadId: intent.uploadId } });
      expect(row.status).toBe("pending"); // KHÔNG có bước nào flip 'verified' — đúng thực tế D21 mô tả.

      headObjectImpl = async () => ({ sizeBytes: 51200, contentType: "application/pdf" });

      const result = await service.submitAssignment(assignmentId, studentId, {
        uploadIds: [intent.uploadId],
        submissionText: null,
        externalUrl: null,
        cohortId,
      });

      expect(result.status).toBe("submitted");
      const attached = await prisma.uploadIntent.findUniqueOrThrow({
        where: { uploadId: intent.uploadId },
      });
      expect(attached.status).toBe("attached");
      expect(attached.attachedSubmissionId?.toString()).toBe(result.submissionId);

      // Đánh dấu "đã chấm cần sửa" NGAY — còn bản `status='submitted'` thì lượt nộp ở các test SAU
      // (cùng `assignmentId`/enrollment) thành "nộp lại" thay bản đó, không phải lượt mới độc lập
      // mà các test dưới giả định (cùng lý do `cohort-scoped-submission.integration.spec.ts`).
      await prisma.assignmentSubmission.update({
        where: { id: BigInt(result.submissionId) },
        data: { status: "needs_revision" },
      });
    });

    test("R2 HEAD báo KHÔNG có object -> 400 FILE_NOT_VERIFIED_ON_STORAGE, KHÔNG tạo submission, vé giữ nguyên 'pending'", async () => {
      const intent = await requestTicket("thieu-object.pdf", 2048);
      const before = await prisma.assignmentSubmission.count({ where: { assignmentId } });

      headObjectImpl = async () => null;

      await expect(
        service.submitAssignment(assignmentId, studentId, {
          uploadIds: [intent.uploadId],
          submissionText: null,
          externalUrl: null,
          cohortId,
        }),
      ).rejects.toMatchObject({ code: "FILE_NOT_VERIFIED_ON_STORAGE" } satisfies Partial<HncaException>);

      const after = await prisma.assignmentSubmission.count({ where: { assignmentId } });
      expect(after).toBe(before);
      const row = await prisma.uploadIntent.findUniqueOrThrow({ where: { uploadId: intent.uploadId } });
      expect(row.status).toBe("pending");
      expect(row.attachedSubmissionId).toBeNull();
    });

    test("R2 HEAD trả dung lượng thật KHÁC expected_size_bytes -> 400 FILE_NOT_VERIFIED_ON_STORAGE, vé giữ nguyên", async () => {
      const intent = await requestTicket("sai-dung-luong.pdf", 4096);

      headObjectImpl = async () => ({ sizeBytes: 1, contentType: "application/pdf" });

      await expect(
        service.submitAssignment(assignmentId, studentId, {
          uploadIds: [intent.uploadId],
          submissionText: null,
          externalUrl: null,
          cohortId,
        }),
      ).rejects.toMatchObject({ code: "FILE_NOT_VERIFIED_ON_STORAGE" } satisfies Partial<HncaException>);

      const row = await prisma.uploadIntent.findUniqueOrThrow({ where: { uploadId: intent.uploadId } });
      expect(row.status).toBe("pending");
    });

    test("R2 HEAD trả Content-Type KHÁC expected_mime -> 400 FILE_NOT_VERIFIED_ON_STORAGE, vé giữ nguyên", async () => {
      const intent = await requestTicket("sai-loai.pdf", 8192);

      headObjectImpl = async () => ({ sizeBytes: 8192, contentType: "application/zip" });

      await expect(
        service.submitAssignment(assignmentId, studentId, {
          uploadIds: [intent.uploadId],
          submissionText: null,
          externalUrl: null,
          cohortId,
        }),
      ).rejects.toMatchObject({ code: "FILE_NOT_VERIFIED_ON_STORAGE" } satisfies Partial<HncaException>);

      const row = await prisma.uploadIntent.findUniqueOrThrow({ where: { uploadId: intent.uploadId } });
      expect(row.status).toBe("pending");
    });

    test("R2 HEAD ném lỗi mạng -> 503 UPSTREAM_UNAVAILABLE, KHÔNG tạo submission, vé KHÔNG bị đánh dấu hỏng", async () => {
      const intent = await requestTicket("loi-mang.pdf", 1024);
      const before = await prisma.assignmentSubmission.count({ where: { assignmentId } });

      headObjectImpl = async () => {
        throw new Error("ETIMEDOUT: R2 unreachable");
      };

      await expect(
        service.submitAssignment(assignmentId, studentId, {
          uploadIds: [intent.uploadId],
          submissionText: null,
          externalUrl: null,
          cohortId,
        }),
      ).rejects.toMatchObject({ code: "UPSTREAM_UNAVAILABLE" } satisfies Partial<HncaException>);

      const after = await prisma.assignmentSubmission.count({ where: { assignmentId } });
      expect(after).toBe(before);
      const row = await prisma.uploadIntent.findUniqueOrThrow({ where: { uploadId: intent.uploadId } });
      expect(row.status).toBe("pending");
    });

    test("nộp CÙNG một vé hai lần -> lần hai bị từ chối, KHÔNG tạo thêm submission gắn cùng vé (chống nộp một file hai lần)", async () => {
      const intent = await requestTicket("nop-hai-lan.pdf", 3072);
      headObjectImpl = async () => ({ sizeBytes: 3072, contentType: "application/pdf" });

      const first = await service.submitAssignment(assignmentId, studentId, {
        uploadIds: [intent.uploadId],
        submissionText: null,
        externalUrl: null,
        cohortId,
      });
      expect(first.status).toBe("submitted");
      // Đánh dấu "đã chấm cần sửa" NGAY — cùng lý do test trên: lần nộp THỨ HAI ngay dưới đây là một
      // lượt mới độc lập, test này chỉ khoá "vé đã dùng không nộp lại được".
      await prisma.assignmentSubmission.update({
        where: { id: BigInt(first.submissionId) },
        data: { status: "needs_revision" },
      });

      // Vé giờ 'attached' — R2 vẫn "xác nhận đúng file" (headObjectImpl không đổi), nhưng
      // `verifyUploads` phải là nơi chặn (status không còn nằm trong tập chấp nhận), không phải để
      // lọt tới tận CAS.
      await expect(
        service.submitAssignment(assignmentId, studentId, {
          uploadIds: [intent.uploadId],
          submissionText: null,
          externalUrl: null,
          cohortId,
        }),
      ).rejects.toMatchObject({ code: "UPLOAD_INTENT_UNVERIFIED" } satisfies Partial<HncaException>);
      // Lý do 409 thật ở CAS (`ATTEMPT_ALREADY_ATTACHED`) không lộ ra được nữa vì `verifyUploads`
      // đã tự chặn status='attached' TRƯỚC khi chạm tới CAS (§8b.2 nguyên tắc 2 — gộp về
      // UNVERIFIED, xem docstring `verifyUploads`). Khoá đúng ĐIỀU BẤT BIẾN cần: KHÔNG tạo thêm
      // submission thứ hai gắn cùng vé.
      const row = await prisma.uploadIntent.findUniqueOrThrow({ where: { uploadId: intent.uploadId } });
      expect(row.status).toBe("attached");
      expect(row.attachedSubmissionId?.toString()).toBe(first.submissionId);
    });
  });

  /**
   * D23 (`.ai/DR-web-hoc-vien-v1.md` §8, `.ai/PLAN-web-hoc-vien-G.md` task 4, sửa 12/09/2026) —
   * `submitAssignmentInTx` (gộp đọc+HEAD+ghi trong MỘT `tx`) đã bị XOÁ. Đường Bot thật
   * (`BotGatewayIngressService.submitAssignmentViaBot`) giờ gọi `resolveSubmissionContext` (đọc +
   * HEAD R2, KHÔNG tx) TRƯỚC KHI mở `$transaction` của nó, rồi `writeSubmission(tx, ...)` TRONG
   * transaction — mô phỏng đúng thứ tự đó ở đây bằng hai lời gọi tách rời (không còn bọc chung
   * trong `prisma.$transaction` nữa vì HEAD không còn chạy trong tx). Bot cũng LUÔN gửi
   * `cohort_id` (D23 sửa bug "bot không forward cohortId") — truyền `cohortId` tường minh, không
   * còn cố ý bỏ trống như bản trước.
   */
  describe("bot path (SubmissionsService.resolveSubmissionContext + writeSubmission — đúng hai bước tách tx của BotGatewayIngressService.submitAssignmentViaBot sau D23)", () => {
    test("HEAD xác nhận đúng file -> nộp thành công qua resolveSubmissionContext (không tx) + writeSubmission (tx), cùng service dùng chung với Web", async () => {
      const intent = await requestTicket("bot-dung-file.pdf", 6144);
      headObjectImpl = async () => ({ sizeBytes: 6144, contentType: "application/pdf" });

      const input = {
        uploadIds: [intent.uploadId],
        submissionText: null,
        externalUrl: null,
        cohortId,
      };
      const resolved = await service.resolveSubmissionContext(assignmentId, studentId, input);
      const result = await prisma.$transaction((tx) =>
        service.writeSubmission(tx, assignmentId, studentId, input, undefined, resolved),
      );

      expect(result.status).toBe("submitted");
      const row = await prisma.uploadIntent.findUniqueOrThrow({ where: { uploadId: intent.uploadId } });
      expect(row.status).toBe("attached");

      // Đánh dấu "đã chấm" NGAY — cùng lý do các test trên: test kế tiếp (cùng assignmentId) không
      // được chặn bởi "còn attempt chờ chấm".
      await prisma.assignmentSubmission.update({
        where: { id: BigInt(result.submissionId) },
        data: { status: "needs_revision" },
      });
    });

    test("HEAD báo KHÔNG có object trên đường Bot -> resolveSubmissionContext từ chối CÙNG mã FILE_NOT_VERIFIED_ON_STORAGE với Web, KHÔNG BAO GIỜ tới writeSubmission, không tạo submission", async () => {
      const intent = await requestTicket("bot-thieu-object.pdf", 2048);
      const before = await prisma.assignmentSubmission.count({ where: { assignmentId } });

      headObjectImpl = async () => null;

      await expect(
        service.resolveSubmissionContext(assignmentId, studentId, {
          uploadIds: [intent.uploadId],
          submissionText: null,
          externalUrl: null,
          cohortId,
        }),
      ).rejects.toMatchObject({ code: "FILE_NOT_VERIFIED_ON_STORAGE" } satisfies Partial<HncaException>);

      const after = await prisma.assignmentSubmission.count({ where: { assignmentId } });
      expect(after).toBe(before);
      const row = await prisma.uploadIntent.findUniqueOrThrow({ where: { uploadId: intent.uploadId } });
      expect(row.status).toBe("pending");
    });
  });
});
