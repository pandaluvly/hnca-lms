import { PrismaClient } from "@prisma/client";
import { SubmissionsRepository } from "./submissions.repository";
import { SubmissionsService } from "./submissions.service";
import { StorageRepository } from "../storage/storage.repository";
import { StorageService } from "../storage/storage.service";
import type { R2Client } from "../storage/r2.client";
import type { OutboxWriterService } from "../events/outbox-writer.service";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { BotGatewayIngressService } from "../bot-gateway/bot-gateway-ingress.service";
import type { BotGatewayRepo } from "../bot-gateway/bot-gateway.repository";
import type { UsersService } from "../users/users.service";
import type { EnrollmentService } from "../enrollment/enrollment.service";
import type { EscalationsService } from "../escalations/escalations.service";
import type { IdempotencyRepository } from "../../common/idempotency/idempotency.repository";
import type { IdempotencyLockContext } from "../../common/types/request-context.types";

/**
 * D20 (`.ai/DR-web-hoc-vien-v1.md` §8, `.ai/PLAN-web-hoc-vien-G.md` task 2) — "nộp bài nêu rõ
 * lớp": MỘT học viên có HAI enrollment `active` cùng giáo trình (một lớp `live`, một lớp
 * `self_paced`). Ba route (`POST /v1/assignments/:id/submissions`,
 * `POST /v1/me/assignments/:id/upload-intents`, `GET /v1/me/assignments/:id/submissions`) nhận
 * `cohort_id`: có ⇒ chỉ đúng lớp đó; không có ⇒ luật tất định (live trước self_paced, kích hoạt
 * gần nhất, id lớn nhất) thay `LIMIT 1` không thứ tự cũ.
 *
 * Integration test THẬT trên Postgres (không mock DB) — cùng pattern
 * `upload-intents.integration.spec.ts`/`self-paced-deadline.integration.spec.ts`: dựng
 * `SubmissionsRepository`/`StorageRepository`/`SubmissionsService` bằng tay với `PrismaClient`
 * thật + `R2Client` FAKE (presign là hàm thuần của `storageKey`, xem `fakeR2Client` dưới).
 *
 * `studentD.activatedAt` ở lớp `self_paced` CỐ Ý đặt GẦN HƠN (mới kích hoạt hơn) lớp `live` — nếu
 * bản triển khai chỉ sắp theo `activated_at DESC` mà QUÊN vế `delivery_mode = 'live'` trước, self
 * lớp `self_paced` sẽ thắng SAI; fixture này khoá đúng THỨ TỰ ƯU TIÊN (live trước, không phải chỉ
 * "kích hoạt gần nhất").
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
    "cohort-scoped-submission.integration.spec.ts requires DATABASE_URL; do not skip this test.",
  );
}
assertNotProductionDatabase(DATABASE_URL);

/**
 * D21 (`.ai/DR-web-hoc-vien-v1.md` §8, `.ai/PLAN-web-hoc-vien-G.md` task 3) — `headObject` đọc LẠI
 * CHÍNH row `upload_intents` vừa ghi (bằng `storageKey`) để đóng vai "R2 thật xác nhận đúng file
 * vừa tải lên" — file này KHÔNG test HEAD-mismatch (ca đó ở
 * `file-verification-on-submit.integration.spec.ts`, cần R2 giả điều khiển được từng ca).
 */
function makeFakeR2Client(prisma: PrismaClient): R2Client {
  return {
    createPresignedPutUrl: async (input: { storageKey: string }) =>
      `https://r2.test.local/put/${encodeURIComponent(input.storageKey)}`,
    createPresignedGetUrl: async (input: { storageKey: string }) =>
      `https://r2.test.local/get/${encodeURIComponent(input.storageKey)}`,
    headObject: async (storageKey: string) => {
      const intent = await prisma.uploadIntent.findFirst({ where: { storageKey } });
      if (!intent) return null;
      return {
        sizeBytes: Number(intent.expectedSizeBytes),
        contentType: intent.expectedMime,
      };
    },
  } as unknown as R2Client;
}

const fakeOutbox = {
  emit: async () => undefined,
} as unknown as OutboxWriterService;

/**
 * D23 (`.ai/DR-web-hoc-vien-v1.md` §8, `.ai/PLAN-web-hoc-vien-G.md` task 4) — `idempotencyLock`
 * dùng cho `BotGatewayIngressService` thật ở describe block "Bot path" dưới. `verifyLock`/
 * `verifyAndComplete` FAKE (không đi qua DB thật — cơ chế Generic Idempotency Store đã có bộ test
 * riêng ở `bot-gateway-ingress.service.spec.ts`); test ở ĐÂY chỉ khoá hành vi
 * `submitAssignmentViaBot` gọi ĐÚNG `SubmissionsService` với `cohort_id` bot gửi + ĐÚNG thứ tự
 * HEAD/transaction — không phải hành vi CAS idempotency.
 */
const FAKE_BOT_IDEMPOTENCY_LOCK: IdempotencyLockContext = {
  serviceName: "bot",
  route: "/v1/bot/assignments/submit",
  idempotencyKey: "g-t4-idem-key",
  requestHash: "g-t4-request-hash",
  lockToken: "g-t4-lock-token",
  lockGeneration: 1n,
};

function makeFakeIdempotencyRepo(): IdempotencyRepository {
  return {
    verifyLock: async () => undefined,
    verifyAndComplete: async () => undefined,
  } as unknown as IdempotencyRepository;
}

const DAY_MS = 24 * 60 * 60 * 1000;

describe("D20 — nộp bài nêu rõ lớp, một học viên hai enrollment active cùng giáo trình (integration thật trên PostgreSQL)", () => {
  let prisma: PrismaClient;
  let submissionsRepo: SubmissionsRepository;
  let storageRepo: StorageRepository;
  let storageService: StorageService;
  let service: SubmissionsService;
  // D23 (Plan G task 4) — `BotGatewayIngressService` THẬT, wired cùng `service`/`storageService`
  // (real Postgres) — xem describe block "Bot path" dưới. Deps không chạm bởi
  // `submitAssignmentViaBot`/`requestPresignedUpload` (`botGatewayRepo`, `usersService`,
  // `escalationsService`) là FAKE tối thiểu; `enrollmentService` FAKE nhưng phản ánh ĐÚNG hai
  // enrollment active thật đã seed dưới (`hasActiveEnrollment`).
  let botIngress: BotGatewayIngressService;

  let courseId: bigint;
  let versionId: bigint;

  let cohortLiveId: bigint;
  let cohortPacedId: bigint;
  let cohortUnrelatedId: bigint; // cùng giáo trình, studentD KHÔNG ghi danh

  let studentDId: bigint;
  let enrollmentLiveId: bigint;
  let enrollmentPacedId: bigint;

  // Bốn assignment TÁCH RIÊNG — cô lập trạng thái attempt/upload giữa các nhóm test (submit,
  // history, upload-intent, bot path), cùng lý do `upload-intents.integration.spec.ts` tách
  // fixture pending/exhausted/needs-revision.
  let assignmentSubmitId: bigint;
  let assignmentHistoryId: bigint;
  let assignmentUploadId: bigint;
  let assignmentBotId: bigint;

  const createdSubmissionIds: bigint[] = [];

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    submissionsRepo = new SubmissionsRepository(prisma as never);
    storageRepo = new StorageRepository(prisma as never);
    storageService = new StorageService(storageRepo, makeFakeR2Client(prisma));
    service = new SubmissionsService(
      prisma as never,
      submissionsRepo,
      storageService,
      fakeOutbox,
      {} as never, // AuditWriterService — không route nào dưới test ghi audit
    );

    const fixedNow = Date.now();
    const pastReleasedAt = new Date(fixedNow - DAY_MS);
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const course = await prisma.course.create({
      data: { slug: `g-t2-course-${suffix}`, title: "G-T2 cohort-scoped submission" },
    });
    courseId = course.id;

    const version = await prisma.curriculumVersion.create({
      data: { courseId, versionCode: `v1-${suffix}`, title: "V1" },
    });
    versionId = version.id;

    async function mkLessonWithAssignment(orderIndex: number, title: string, maxAttempts: number) {
      const lesson = await prisma.lesson.create({
        data: {
          curriculumVersionId: versionId,
          orderIndex,
          title,
          assignment: {
            create: { title: `BTVN ${title}`, promptMarkdown: `Đề ${title}.`, maxAttempts },
          },
        },
        include: { assignment: true },
      });
      return { lessonId: lesson.id, assignmentId: lesson.assignment!.id };
    }

    const submitFixture = await mkLessonWithAssignment(1, "G-T2 Submit", 20);
    assignmentSubmitId = submitFixture.assignmentId;
    const historyFixture = await mkLessonWithAssignment(2, "G-T2 History", 5);
    assignmentHistoryId = historyFixture.assignmentId;
    const uploadFixture = await mkLessonWithAssignment(3, "G-T2 Upload", 5);
    assignmentUploadId = uploadFixture.assignmentId;
    const botFixture = await mkLessonWithAssignment(4, "G-T2 Bot", 20);
    assignmentBotId = botFixture.assignmentId;

    const cohortLive = await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionId,
        code: `G-T2-LIVE-${suffix}`,
        title: "Cohort LIVE",
        startDate: new Date(),
      },
    });
    cohortLiveId = cohortLive.id;

    const cohortPaced = await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionId,
        code: `G-T2-PACED-${suffix}`,
        title: "Cohort SELF_PACED",
        startDate: new Date(),
      },
    });
    cohortPacedId = cohortPaced.id;
    // `delivery_mode`/`self_paced_pace_days` chưa có trong schema.prisma (migration 016) — set
    // bằng $executeRaw, cùng tiền lệ `self-paced-deadline.integration.spec.ts`.
    await prisma.$executeRaw`
      UPDATE lop_hoc.cohorts SET delivery_mode = 'self_paced', self_paced_pace_days = NULL
      WHERE id = ${cohortPacedId}
    `;

    const cohortUnrelated = await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionId,
        code: `G-T2-UNRELATED-${suffix}`,
        title: "Cohort KHÔNG ghi danh — cùng giáo trình",
        startDate: new Date(),
      },
    });
    cohortUnrelatedId = cohortUnrelated.id;

    const studentD = await prisma.nguoiDung.create({
      data: {
        email: `g-t2-student-d-${suffix}@example.test`,
        hoTen: "Student D (hai enrollment cùng giáo trình)",
        roles: { create: { role: "student" } },
      },
    });
    studentDId = studentD.id;

    // Live kích hoạt LÂU HƠN — self_paced kích hoạt GẦN ĐÂY HƠN. Luật D20 vẫn phải chọn live
    // trước (xem docstring đầu file) — không phải trùng hợp "vừa hay live cũng activated gần
    // nhất".
    const enrollmentLive = await prisma.enrollment.create({
      data: {
        userId: studentDId,
        cohortId: cohortLiveId,
        status: "active",
        activatedAt: new Date(fixedNow - 100 * DAY_MS),
      },
    });
    enrollmentLiveId = enrollmentLive.id;
    const enrollmentPaced = await prisma.enrollment.create({
      data: {
        userId: studentDId,
        cohortId: cohortPacedId,
        status: "active",
        activatedAt: new Date(fixedNow - 1 * DAY_MS),
      },
    });
    enrollmentPacedId = enrollmentPaced.id;

    // Mỗi cohort có RIÊNG một `cohort_session` cho CÙNG lesson (assignment gắn theo lesson, không
    // theo cohort — đúng cơ chế D20 mô tả: "một học viên có hai enrollment active cùng giáo
    // trình"). Cả ba assignment đều cần session released ở CẢ HAI cohort.
    for (const [lessonId, tag] of [
      [submitFixture.lessonId, "submit"],
      [historyFixture.lessonId, "history"],
      [uploadFixture.lessonId, "upload"],
      [botFixture.lessonId, "bot"],
    ] as const) {
      await prisma.cohortSession.create({
        data: {
          cohortId: cohortLiveId,
          lessonId,
          sessionDate: new Date(fixedNow - 3 * 60 * 60 * 1000),
          durationMinutes: 120,
          releasePolicy: "manual_open",
          releasedAt: pastReleasedAt,
          calendarEventUid: `g-t2-${suffix}-live-${tag}@hnca.test`,
        },
      });
      await prisma.cohortSession.create({
        data: {
          cohortId: cohortPacedId,
          lessonId,
          sessionDate: new Date(fixedNow - 3 * 60 * 60 * 1000),
          durationMinutes: 120,
          releasePolicy: "manual_open",
          releasedAt: pastReleasedAt,
          calendarEventUid: `g-t2-${suffix}-paced-${tag}@hnca.test`,
        },
      });
    }

    // D23 (Plan G task 4) — `BotGatewayIngressService` thật, wired với `service`/`storageService`
    // real Postgres ở trên. `enrollmentService` FAKE nhưng phản ánh ĐÚNG hai enrollment active
    // thật của studentD (live + paced) — đủ cho `requestPresignedUpload` (API-BOT-09, cần
    // `hasActiveEnrollment`); enrollment thật của LƯỢT NỘP tự resolve trong
    // `SubmissionsService.resolveSubmissionContext` (repo thật, không qua fake này).
    const fakeEnrollmentService = {
      hasActiveEnrollment: async (
        _tx: unknown,
        userId: bigint,
        cohortId: bigint,
      ) =>
        userId === studentDId &&
        (cohortId === cohortLiveId || cohortId === cohortPacedId),
    } as unknown as EnrollmentService;
    const fakeUsersService = {} as unknown as UsersService;
    const fakeBotGatewayRepo = {} as unknown as BotGatewayRepo;
    const fakeEscalationsService = {} as unknown as EscalationsService;
    botIngress = new BotGatewayIngressService(
      prisma as never,
      fakeBotGatewayRepo,
      fakeUsersService,
      fakeEnrollmentService,
      storageService,
      service,
      fakeEscalationsService,
      makeFakeIdempotencyRepo(),
    );
  }, 60_000);

  afterAll(async () => {
    await prisma.uploadIntent.deleteMany({ where: { userId: studentDId } });
    if (createdSubmissionIds.length > 0) {
      await prisma.outboxEvent.deleteMany({ where: { aggregateId: { in: createdSubmissionIds } } });
      await prisma.assignmentSubmission.deleteMany({ where: { id: { in: createdSubmissionIds } } });
    }
    await prisma.cohortSession.deleteMany({
      where: { cohortId: { in: [cohortLiveId, cohortPacedId, cohortUnrelatedId] } },
    });
    await prisma.enrollment.deleteMany({ where: { userId: studentDId } });
    await prisma.cohort.deleteMany({
      where: { id: { in: [cohortLiveId, cohortPacedId, cohortUnrelatedId] } },
    });
    await prisma.assignment.deleteMany({
      where: {
        id: { in: [assignmentSubmitId, assignmentHistoryId, assignmentUploadId, assignmentBotId] },
      },
    });
    await prisma.lesson.deleteMany({ where: { curriculumVersionId: versionId } });
    await prisma.curriculumVersion.deleteMany({ where: { id: versionId } });
    await prisma.course.deleteMany({ where: { id: courseId } });
    await prisma.userRole.deleteMany({ where: { userId: studentDId } });
    await prisma.nguoiDung.deleteMany({ where: { id: studentDId } });
    await prisma.$disconnect();
  });

  describe("POST /v1/assignments/:id/submissions — cohort_id chọn đúng enrollment", () => {
    test("cohort_id = lớp LIVE ⇒ attempt gắn vào enrollment LIVE", async () => {
      const result = await service.submitAssignment(assignmentSubmitId, studentDId, {
        uploadIds: [],
        submissionText: "Nộp cho lớp LIVE (cohort_id tường minh).",
        externalUrl: null,
        cohortId: cohortLiveId,
      });
      createdSubmissionIds.push(BigInt(result.submissionId));

      const row = await prisma.assignmentSubmission.findUniqueOrThrow({
        where: { id: BigInt(result.submissionId) },
      });
      expect(row.enrollmentId).toBe(enrollmentLiveId);
      // Đánh dấu "đã chấm" ngay — attempt `status='submitted'` còn treo sẽ chặn
      // `assertAttemptStateAllowsNewAttempt` ở test "KHÔNG cohort_id" phía dưới (cùng enrollment
      // LIVE); không phải điều test đó đang khoá.
      await prisma.assignmentSubmission.update({ where: { id: row.id }, data: { status: "needs_revision" } });
    });

    test("cohort_id = lớp SELF_PACED ⇒ attempt gắn vào enrollment SELF_PACED, KHÔNG rơi vào LIVE", async () => {
      const result = await service.submitAssignment(assignmentSubmitId, studentDId, {
        uploadIds: [],
        submissionText: "Nộp cho lớp SELF_PACED (cohort_id tường minh).",
        externalUrl: null,
        cohortId: cohortPacedId,
      });
      createdSubmissionIds.push(BigInt(result.submissionId));

      const row = await prisma.assignmentSubmission.findUniqueOrThrow({
        where: { id: BigInt(result.submissionId) },
      });
      expect(row.enrollmentId).toBe(enrollmentPacedId);
    });

    test("KHÔNG cohort_id ⇒ luật tất định LUÔN chọn lớp LIVE, lặp lại 5 lần không đổi", async () => {
      for (let i = 0; i < 5; i++) {
        const result = await service.submitAssignment(assignmentSubmitId, studentDId, {
          uploadIds: [],
          submissionText: `Nộp KHÔNG cohort_id, lần ${i}.`,
          externalUrl: null,
          // cohortId cố ý bỏ trống — đường bot/client cũ.
        });
        createdSubmissionIds.push(BigInt(result.submissionId));

        const row = await prisma.assignmentSubmission.findUniqueOrThrow({
          where: { id: BigInt(result.submissionId) },
        });
        expect(row.enrollmentId).toBe(enrollmentLiveId);

        // Còn bản `submitted` thì lượt kế tiếp là "nộp lại" thay bản đó — đánh dấu "đã chấm cần sửa"
        // NGAY để mỗi lần lặp là một lượt mới độc lập (không phải điều test này đang khoá;
        // `maxAttempts=20` đã chừa đủ chỗ cho 5 lần lặp).
        await prisma.assignmentSubmission.update({
          where: { id: row.id },
          data: { status: "needs_revision" },
        });
      }
    });

    test("cohort_id của lớp KHÔNG ghi danh (cùng giáo trình) ⇒ NOT_ENROLLED, KHÔNG rơi sang lớp khác", async () => {
      const before = await prisma.assignmentSubmission.count({
        where: { assignmentId: assignmentSubmitId },
      });

      await expect(
        service.submitAssignment(assignmentSubmitId, studentDId, {
          uploadIds: [],
          submissionText: "Không được phép — cohort chưa ghi danh.",
          externalUrl: null,
          cohortId: cohortUnrelatedId,
        }),
      ).rejects.toMatchObject({ code: "NOT_ENROLLED" } satisfies Partial<HncaException>);

      const after = await prisma.assignmentSubmission.count({
        where: { assignmentId: assignmentSubmitId },
      });
      expect(after).toBe(before);
    });
  });

  describe("GET /v1/me/assignments/:id/submissions (R-06) — cohort_id lọc đúng lớp", () => {
    let submissionLiveId: bigint;
    let submissionPacedId: bigint;

    beforeAll(async () => {
      const live = await service.submitAssignment(assignmentHistoryId, studentDId, {
        uploadIds: [],
        submissionText: "Lịch sử — lớp LIVE.",
        externalUrl: null,
        cohortId: cohortLiveId,
      });
      submissionLiveId = BigInt(live.submissionId);
      createdSubmissionIds.push(submissionLiveId);

      const paced = await service.submitAssignment(assignmentHistoryId, studentDId, {
        uploadIds: [],
        submissionText: "Lịch sử — lớp SELF_PACED.",
        externalUrl: null,
        cohortId: cohortPacedId,
      });
      submissionPacedId = BigInt(paced.submissionId);
      createdSubmissionIds.push(submissionPacedId);
    });

    test("cohort_id = LIVE ⇒ chỉ thấy attempt của LIVE", async () => {
      const rows = await service.getMySubmissionHistory(studentDId, assignmentHistoryId, cohortLiveId);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.id).toBe(Number(submissionLiveId));
      expect(rows[0]!.submission_text).toBe("Lịch sử — lớp LIVE.");
    });

    test("cohort_id = SELF_PACED ⇒ chỉ thấy attempt của SELF_PACED, KHÔNG lẫn attempt của LIVE", async () => {
      const rows = await service.getMySubmissionHistory(studentDId, assignmentHistoryId, cohortPacedId);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.id).toBe(Number(submissionPacedId));
      expect(rows[0]!.submission_text).toBe("Lịch sử — lớp SELF_PACED.");
    });

    test("KHÔNG cohort_id ⇒ luật tất định, luôn ra lớp LIVE", async () => {
      const rows = await service.getMySubmissionHistory(studentDId, assignmentHistoryId, null);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.id).toBe(Number(submissionLiveId));
    });

    test("cohort_id của lớp KHÔNG ghi danh ⇒ 404 ASSIGNMENT_NOT_FOUND, KHÔNG rơi sang lớp khác", async () => {
      await expect(
        service.getMySubmissionHistory(studentDId, assignmentHistoryId, cohortUnrelatedId),
      ).rejects.toMatchObject({ code: "ASSIGNMENT_NOT_FOUND" } satisfies Partial<HncaException>);
    });
  });

  describe("POST /v1/me/assignments/:id/upload-intents — cohort_id ghi đúng lớp + vé khác lớp bị từ chối lúc nộp", () => {
    test("xin vé với cohort_id = SELF_PACED ⇒ upload_intents.cohort_id = SELF_PACED (không phải LIVE, dù LIVE được ưu tiên khi không khai)", async () => {
      const intent = await service.createUploadIntentForMyAssignment(
        studentDId,
        assignmentUploadId,
        cohortPacedId,
        { fileName: "bai.pdf", mimeType: "application/pdf", fileSizeBytes: 1024 },
      );

      const row = await prisma.uploadIntent.findUniqueOrThrow({
        where: { uploadId: intent.uploadId },
      });
      expect(row.cohortId).toBe(cohortPacedId);
      expect(row.storageKey).toBe(
        `btvn/${cohortPacedId}/${assignmentUploadId}/${studentDId}/${intent.uploadId}.pdf`,
      );
    });

    test("VÉ XIN Ở LỚP LIVE nộp vào SELF_PACED (cohort_id khác) ⇒ từ chối UPLOAD_INTENT_UNVERIFIED, KHÔNG tạo submission", async () => {
      const intent = await service.createUploadIntentForMyAssignment(
        studentDId,
        assignmentUploadId,
        cohortLiveId,
        { fileName: "cheo-lop.pdf", mimeType: "application/pdf", fileSizeBytes: 2048 },
      );
      await prisma.uploadIntent.update({
        where: { uploadId: intent.uploadId },
        data: { status: "verified" },
      });

      const before = await prisma.assignmentSubmission.count({
        where: { assignmentId: assignmentUploadId },
      });

      await expect(
        service.submitAssignment(assignmentUploadId, studentDId, {
          uploadIds: [intent.uploadId],
          submissionText: null,
          externalUrl: null,
          cohortId: cohortPacedId, // KHÁC lớp đã xin vé (LIVE) — phải bị từ chối.
        }),
      ).rejects.toMatchObject({ code: "UPLOAD_INTENT_UNVERIFIED" } satisfies Partial<HncaException>);

      const after = await prisma.assignmentSubmission.count({
        where: { assignmentId: assignmentUploadId },
      });
      expect(after).toBe(before);

      // Vé giữ nguyên `verified`, KHÔNG bị đổi trạng thái bởi lượt nộp bị từ chối.
      const row = await prisma.uploadIntent.findUniqueOrThrow({
        where: { uploadId: intent.uploadId },
      });
      expect(row.status).toBe("verified");
      expect(row.attachedSubmissionId).toBeNull();
    });

    test("VÉ XIN Ở LỚP LIVE nộp vào ĐÚNG lớp LIVE ⇒ thành công, vé chuyển 'attached'", async () => {
      const intent = await service.createUploadIntentForMyAssignment(
        studentDId,
        assignmentUploadId,
        cohortLiveId,
        { fileName: "dung-lop.pdf", mimeType: "application/pdf", fileSizeBytes: 2048 },
      );
      await prisma.uploadIntent.update({
        where: { uploadId: intent.uploadId },
        data: { status: "verified" },
      });

      const result = await service.submitAssignment(assignmentUploadId, studentDId, {
        uploadIds: [intent.uploadId],
        submissionText: null,
        externalUrl: null,
        cohortId: cohortLiveId,
      });
      createdSubmissionIds.push(BigInt(result.submissionId));

      const row = await prisma.uploadIntent.findUniqueOrThrow({
        where: { uploadId: intent.uploadId },
      });
      expect(row.status).toBe("attached");
      expect(row.attachedSubmissionId?.toString()).toBe(result.submissionId);
    });
  });

  /**
   * D23 (`.ai/DR-web-hoc-vien-v1.md` §8, `.ai/PLAN-web-hoc-vien-G.md` task 4, sửa 12/09/2026) —
   * remediation integration review G (`.dely-dispatch/review-G-integration.md`, 3 điểm Blocking).
   * Bản TRƯỚC gọi THẲNG `service.submitAssignmentInTx` với input KHÔNG có `cohortId` — đúng bug
   * thật lúc đó (`BotGatewayIngressService.submitAssignmentViaBot` âm thầm bỏ `input.cohortId` khi
   * build input xuống service), nhưng test đó PIN nguyên bug làm hành vi "mong muốn". Bản này gọi
   * qua ĐÚNG `BotGatewayIngressService.submitAssignmentViaBot` THẬT (`botIngress`, wired ở
   * `beforeAll`) — chứng minh cả hai điểm D23 đã sửa: (1) `cohort_id` bot gửi được DÙNG để resolve
   * đúng enrollment (không rơi sang lớp khác dù có hai enrollment active cùng giáo trình), (2)
   * HEAD R2 chạy TRƯỚC KHI `prisma.$transaction` mở (không giữ khoá dòng nào trong lúc chờ mạng).
   */
  describe("Bot path — BotGatewayIngressService.submitAssignmentViaBot THẬT (D23: cohort_id bot gửi + HEAD trước transaction)", () => {
    test("cohort_id = SELF_PACED (bot gửi, qua requestPresignedUpload + submitAssignmentViaBot thật) ⇒ vé + submission gắn ĐÚNG enrollment SELF_PACED, KHÔNG rơi vào LIVE", async () => {
      const ticket = await botIngress.requestPresignedUpload(
        {
          actorUserId: studentDId,
          assignmentId: assignmentBotId,
          cohortId: cohortPacedId,
          fileName: "bot-paced.pdf",
          fileSizeBytes: 2048,
          mimeType: "application/pdf",
        },
        FAKE_BOT_IDEMPOTENCY_LOCK,
      );
      await prisma.uploadIntent.update({
        where: { uploadId: ticket.upload_id },
        data: { status: "verified" },
      });

      const result = await botIngress.submitAssignmentViaBot(
        {
          actorUserId: studentDId,
          assignmentId: assignmentBotId,
          cohortId: cohortPacedId,
          uploadIds: [ticket.upload_id],
          submissionText: null,
          externalUrl: null,
        },
        FAKE_BOT_IDEMPOTENCY_LOCK,
        "cid-bot-paced",
      );
      createdSubmissionIds.push(BigInt(result.submission_id));

      const row = await prisma.assignmentSubmission.findUniqueOrThrow({
        where: { id: BigInt(result.submission_id) },
      });
      expect(row.enrollmentId).toBe(enrollmentPacedId);
      const uploadRow = await prisma.uploadIntent.findUniqueOrThrow({
        where: { uploadId: ticket.upload_id },
      });
      expect(uploadRow.status).toBe("attached");

      await prisma.assignmentSubmission.update({ where: { id: row.id }, data: { status: "needs_revision" } });
    });

    test("cohort_id = LIVE (bot gửi) ⇒ vé + submission gắn ĐÚNG enrollment LIVE, KHÔNG rơi vào SELF_PACED", async () => {
      const ticket = await botIngress.requestPresignedUpload(
        {
          actorUserId: studentDId,
          assignmentId: assignmentBotId,
          cohortId: cohortLiveId,
          fileName: "bot-live.pdf",
          fileSizeBytes: 3072,
          mimeType: "application/pdf",
        },
        FAKE_BOT_IDEMPOTENCY_LOCK,
      );
      await prisma.uploadIntent.update({
        where: { uploadId: ticket.upload_id },
        data: { status: "verified" },
      });

      const result = await botIngress.submitAssignmentViaBot(
        {
          actorUserId: studentDId,
          assignmentId: assignmentBotId,
          cohortId: cohortLiveId,
          uploadIds: [ticket.upload_id],
          submissionText: null,
          externalUrl: null,
        },
        FAKE_BOT_IDEMPOTENCY_LOCK,
        "cid-bot-live",
      );
      createdSubmissionIds.push(BigInt(result.submission_id));

      const row = await prisma.assignmentSubmission.findUniqueOrThrow({
        where: { id: BigInt(result.submission_id) },
      });
      expect(row.enrollmentId).toBe(enrollmentLiveId);
      const uploadRow = await prisma.uploadIntent.findUniqueOrThrow({
        where: { uploadId: ticket.upload_id },
      });
      expect(uploadRow.status).toBe("attached");

      await prisma.assignmentSubmission.update({ where: { id: row.id }, data: { status: "needs_revision" } });
    });

    test("cohort_id của lớp KHÔNG ghi danh (bot gửi) ⇒ NOT_ENROLLED, KHÔNG rơi sang lớp khác, KHÔNG tạo submission", async () => {
      const before = await prisma.assignmentSubmission.count({
        where: { assignmentId: assignmentBotId },
      });

      await expect(
        botIngress.submitAssignmentViaBot(
          {
            actorUserId: studentDId,
            assignmentId: assignmentBotId,
            cohortId: cohortUnrelatedId,
            uploadIds: [],
            submissionText: "Không được phép — cohort chưa ghi danh (bot).",
            externalUrl: null,
          },
          FAKE_BOT_IDEMPOTENCY_LOCK,
          "cid-bot-unrelated",
        ),
      ).rejects.toMatchObject({ code: "NOT_ENROLLED" } satisfies Partial<HncaException>);

      const after = await prisma.assignmentSubmission.count({
        where: { assignmentId: assignmentBotId },
      });
      expect(after).toBe(before);
    });

    /**
     * D23 điểm 2 — HEAD (R2 xác nhận file, chạy trong `resolveSubmissionContext`) PHẢI hoàn tất
     * TRƯỚC KHI `this.prisma.$transaction` của `submitAssignmentViaBot` mở (không giữ khoá dòng
     * idempotency trong lúc chờ mạng). Spy TRÊN CHÍNH `storageService`/`prisma` thật (không mock
     * toàn bộ service) để bắt đúng thứ tự gọi thật, không suy luận từ code.
     */
    test("D23 — HEAD (R2 xác nhận file) chạy TRƯỚC khi prisma.$transaction mở, qua đúng submitAssignmentViaBot thật", async () => {
      const ticket = await botIngress.requestPresignedUpload(
        {
          actorUserId: studentDId,
          assignmentId: assignmentBotId,
          cohortId: cohortLiveId,
          fileName: "bot-order.pdf",
          fileSizeBytes: 4096,
          mimeType: "application/pdf",
        },
        FAKE_BOT_IDEMPOTENCY_LOCK,
      );
      await prisma.uploadIntent.update({
        where: { uploadId: ticket.upload_id },
        data: { status: "verified" },
      });

      const callOrder: string[] = [];
      const originalHeadObject = storageService.headObject.bind(storageService);
      const headObjectSpy = jest
        .spyOn(storageService, "headObject")
        .mockImplementation(async (storageKey: string) => {
          callOrder.push("head-object");
          return originalHeadObject(storageKey);
        });
      // `as unknown as (...a: unknown[]) => unknown` — tránh vật lộn với overload union của
      // `$transaction` (callback vs mảng promise); test này chỉ cần bắt THỨ TỰ gọi, không cần
      // kiểu chính xác của tham số.
      const originalTransaction = prisma.$transaction.bind(prisma) as unknown as (
        ...a: unknown[]
      ) => unknown;
      const transactionSpy = jest
        .spyOn(prisma, "$transaction")
        .mockImplementation(((...args: unknown[]) => {
          callOrder.push("transaction-open");
          return originalTransaction(...args);
        }) as typeof prisma.$transaction);

      try {
        const result = await botIngress.submitAssignmentViaBot(
          {
            actorUserId: studentDId,
            assignmentId: assignmentBotId,
            cohortId: cohortLiveId,
            uploadIds: [ticket.upload_id],
            submissionText: null,
            externalUrl: null,
          },
          FAKE_BOT_IDEMPOTENCY_LOCK,
          "cid-bot-order",
        );
        createdSubmissionIds.push(BigInt(result.submission_id));

        // Mutation "gọi phần đọc/HEAD bên trong $transaction" đảo ngược thứ tự này ⇒ đỏ.
        expect(callOrder).toEqual(["head-object", "transaction-open"]);

        const row = await prisma.assignmentSubmission.findUniqueOrThrow({
          where: { id: BigInt(result.submission_id) },
        });
        await prisma.assignmentSubmission.update({ where: { id: row.id }, data: { status: "needs_revision" } });
      } finally {
        headObjectSpy.mockRestore();
        transactionSpy.mockRestore();
      }
    });
  });
});
