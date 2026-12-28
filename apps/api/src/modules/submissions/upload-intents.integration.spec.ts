import { Prisma, PrismaClient } from "@prisma/client";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { SubmissionsRepository } from "./submissions.repository";
import { SubmissionsService } from "./submissions.service";
import { StorageRepository } from "../storage/storage.repository";
import { StorageService } from "../storage/storage.service";
import type { R2Client } from "../storage/r2.client";
import type { OutboxWriterService } from "../events/outbox-writer.service";

/**
 * `POST /v1/me/assignments/:id/upload-intents` (B-WEB-T3) — DR-web-hoc-vien-v1 D5,
 * PLAN-web-hoc-vien-A-api Việc 3 (`.dely-dispatch/prompt-A-T3.md`).
 *
 * Integration test THẬT trên Postgres (không mock DB) — cùng pattern
 * `my-assignments-and-submissions.integration.spec.ts` (T2): dựng `SubmissionsRepository`/
 * `SubmissionsService` bằng tay với `PrismaClient` thật. KHÁC T2 ở một điểm: `StorageService` ở
 * đây là bản THẬT (`StorageRepository` thật + `R2Client` FAKE, không phải `StorageService` giả
 * toàn bộ) — route này ĐI QUA `StorageService.createUploadIntent` thật (MIME/size/curriculum
 * check của chính nó), chỉ lớp R2 thật sự gọi mạng mới bị thay (`fakeR2Client`, "Cannot be
 * observed" của dispatch: R2 thật cần biến `R2_*` trên prod — presign vẫn là hàm thuần nhận
 * `storageKey` nên assertion trên `uploadUrl` vẫn kiểm được chữ ký DÙNG ĐÚNG key).
 *
 * Test cuối (`vòng đầu-cuối`) đi từ `createUploadIntentForMyAssignment` sang thẳng
 * `submitAssignment` — memory `test-xanh-khong-chung-minh-day-noi`: không tự lắp
 * `assignment_submissions.files_meta` bằng tay, phải để CHÍNH `submitAssignment` đọc lại
 * `upload_intents` bằng `upload_id` route này vừa trả.
 *
 * D21 (`.ai/DR-web-hoc-vien-v1.md` §8, `.ai/PLAN-web-hoc-vien-G.md` task 3) SỬA test này: bản
 * TRƯỚC D21 tự `UPDATE upload_intents SET status='verified'` bằng Prisma trước khi submit — giả
 * lập bước "verify" mà KHÔNG route/service nào trong repo từng làm (giả định sai của D5). D21 xoá
 * bước giả đó: vé đứng nguyên `pending` (trạng thái THẬT sau `createUploadIntentForMyAssignment`),
 * `submitAssignment` tự xác nhận file qua `fakeR2Client.headObject` (dưới — "hàm thuần" đọc lại
 * CHÍNH `upload_intents` vừa ghi để biết `expected_size_bytes`/`expected_mime`, đóng vai "R2 thật
 * báo có đúng file", KHÔNG phải test HEAD-mismatch — ca đó ở
 * `file-verification-on-submit.integration.spec.ts`).
 *
 * Remediation A-T3-rem (review CHANGES_REQUESTED trên `bc24534`, finding "Important") — thêm 3
 * fixture RIÊNG (assignment/session/attempt tách biệt, không đụng `assignmentReleasedId` mà các
 * test trên đã dùng — test "vòng đầu-cuối" để lại đúng 1 attempt `status='submitted'` trên
 * `assignmentReleasedId`, dùng lại nó cho test attempt-state sẽ lẫn trạng thái, không cô lập
 * được): `assignmentPendingGateId` (chờ chấm — vẫn xin được để nộp lại), `assignmentExhaustedGateId` (hết
 * `max_attempts` chặn, bằng attempt `needs_revision` — CHỨNG MINH `needs_revision` không bị tính
 * là "pending"), `assignmentNeedsRevisionAllowedId` (attempt `needs_revision` còn lượt — PHẢI cho
 * xin upload, đúng nghiệp vụ "nộp lại sau khi bị yêu cầu sửa").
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
    "upload-intents.integration.spec.ts requires DATABASE_URL; do not skip this test.",
  );
}
assertNotProductionDatabase(DATABASE_URL);

/**
 * Presign là HÀM THUẦN nhận `storageKey` (docstring dispatch, Focused verification) — fake trả
 * URL tất định NHÚNG NGUYÊN `storageKey` để assertion dưới kiểm được đúng key đã dựng (đúng
 * `cohortId`/`assignmentId`/`userId` từ gate, KHÔNG phải giá trị client tự khai).
 *
 * D21 — `headObject` đọc LẠI CHÍNH row `upload_intents` vừa ghi (bằng `storageKey`) để trả đúng
 * `expected_size_bytes`/`expected_mime` của NÓ, đóng vai "R2 thật xác nhận đúng file vừa xin vé
 * đã tải lên" — KHÔNG phải test HEAD-mismatch (test đó cần R2 giả ĐIỀU KHIỂN ĐƯỢC từng ca, ở
 * `file-verification-on-submit.integration.spec.ts`). Nhận `prisma` qua tham số (thay vì đóng
 * biến module-scope) vì `prisma` chỉ được khởi tạo trong `beforeAll`, sau khi file này đã evaluate
 * xong phần module-level.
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

describe("POST /v1/me/assignments/:id/upload-intents (B-WEB-T3) — integration thật trên PostgreSQL", () => {
  let prisma: PrismaClient;
  let submissionsRepo: SubmissionsRepository;
  let storageRepo: StorageRepository;
  let storageService: StorageService;
  let service: SubmissionsService;

  let courseId: bigint;
  let versionV1Id: bigint;
  let versionV2Id: bigint;
  let lessonReleasedId: bigint;
  let lessonNotReleasedId: bigint;
  let lessonV2Id: bigint;
  let assignmentReleasedId: bigint;
  let assignmentNotReleasedId: bigint;
  let assignmentV2Id: bigint;

  let cohortAId: bigint; // versionV1 — studentA enrolled active
  let cohortCId: bigint; // versionV2 — studentC enrolled active (lớp/curriculum KHÁC)
  let studentAId: bigint;
  let studentCId: bigint;
  let enrollmentAId: bigint; // enrollment của studentA/cohortA — cần để chèn tay attempt fixture

  // Remediation A-T3-rem — fixture RIÊNG cho gate trạng thái attempt (pending-review /
  // attempts-exhausted / needs_revision-allowed), xem docstring đầu file.
  let lessonPendingGateId: bigint;
  let lessonExhaustedGateId: bigint;
  let lessonNeedsRevisionAllowedId: bigint;
  let assignmentPendingGateId: bigint;
  let assignmentExhaustedGateId: bigint; // maxAttempts=1
  let assignmentNeedsRevisionAllowedId: bigint; // maxAttempts=3

  let fixedNow: number;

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

    fixedNow = Date.now();
    const pastReleasedAt = new Date(fixedNow - 24 * 60 * 60 * 1000);

    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const course = await prisma.course.create({
      data: { slug: `t3-course-${suffix}`, title: "T3 integration course" },
    });
    courseId = course.id;

    const versionV1 = await prisma.curriculumVersion.create({
      data: { courseId, versionCode: `v1-${suffix}`, title: "V1" },
    });
    versionV1Id = versionV1.id;
    const versionV2 = await prisma.curriculumVersion.create({
      data: { courseId, versionCode: `v2-${suffix}`, title: "V2" },
    });
    versionV2Id = versionV2.id;

    const lessonReleased = await prisma.lesson.create({
      data: {
        curriculumVersionId: versionV1Id,
        orderIndex: 1,
        title: "Buổi 1 — released",
        assignment: {
          create: { title: "BTVN Buổi 1", promptMarkdown: "Làm bài tập 1-5.", maxAttempts: 3 },
        },
      },
      include: { assignment: true },
    });
    lessonReleasedId = lessonReleased.id;
    assignmentReleasedId = lessonReleased.assignment!.id;

    const lessonNotReleased = await prisma.lesson.create({
      data: {
        curriculumVersionId: versionV1Id,
        orderIndex: 2,
        title: "Buổi 2 — chưa release",
        assignment: {
          create: {
            title: "BTVN Buổi 2 (chưa release, không được xin upload)",
            promptMarkdown: "Đề bài buổi 2.",
            maxAttempts: 3,
          },
        },
      },
      include: { assignment: true },
    });
    lessonNotReleasedId = lessonNotReleased.id;
    assignmentNotReleasedId = lessonNotReleased.assignment!.id;

    const lessonV2 = await prisma.lesson.create({
      data: {
        curriculumVersionId: versionV2Id,
        orderIndex: 1,
        title: "Buổi 1 — version/lớp KHÁC",
        assignment: {
          create: { title: "BTVN version khác", promptMarkdown: "Đề bài version khác.", maxAttempts: 3 },
        },
      },
      include: { assignment: true },
    });
    lessonV2Id = lessonV2.id;
    assignmentV2Id = lessonV2.assignment!.id;

    const cohortA = await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionV1Id,
        code: `T3-A-${suffix}`,
        title: "Cohort A (V1)",
        startDate: new Date(),
      },
    });
    cohortAId = cohortA.id;
    const cohortC = await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionV2Id,
        code: `T3-C-${suffix}`,
        title: "Cohort C (V2) — lớp khác",
        startDate: new Date(),
      },
    });
    cohortCId = cohortC.id;

    const studentA = await prisma.nguoiDung.create({
      data: {
        email: `t3-student-a-${suffix}@example.test`,
        hoTen: "Student A",
        roles: { create: { role: "student" } },
      },
    });
    studentAId = studentA.id;
    const studentC = await prisma.nguoiDung.create({
      data: {
        email: `t3-student-c-${suffix}@example.test`,
        hoTen: "Student C (lớp khác)",
        roles: { create: { role: "student" } },
      },
    });
    studentCId = studentC.id;

    const enrollmentA = await prisma.enrollment.create({
      data: { userId: studentAId, cohortId: cohortAId, status: "active", activatedAt: new Date() },
    });
    enrollmentAId = enrollmentA.id;
    await prisma.enrollment.create({
      data: { userId: studentCId, cohortId: cohortCId, status: "active", activatedAt: new Date() },
    });

    // Session RELEASED của cohortA — assignmentReleased xin upload được.
    await prisma.cohortSession.create({
      data: {
        cohortId: cohortAId,
        lessonId: lessonReleasedId,
        sessionDate: new Date(fixedNow - 3 * 60 * 60 * 1000),
        durationMinutes: 120,
        releasePolicy: "scheduled",
        releasedAt: pastReleasedAt,
        calendarEventUid: `t3-${suffix}-a-released@hnca.test`,
      },
    });
    // Session CHƯA release của cohortA — assignmentNotReleased KHÔNG được xin upload (DR D5,
    // Acceptance row "Không xin upload cho đề chưa lộ").
    await prisma.cohortSession.create({
      data: {
        cohortId: cohortAId,
        lessonId: lessonNotReleasedId,
        sessionDate: new Date(fixedNow + 48 * 60 * 60 * 1000),
        durationMinutes: 120,
        releasePolicy: "scheduled",
        releasedAt: null,
        calendarEventUid: `t3-${suffix}-a-not-released@hnca.test`,
      },
    });
    // Session của cohortC (version khác) — cần tồn tại để assignmentV2 "mở" cho studentC, không
    // liên quan trực tiếp tới test nhưng giữ fixture nhất quán (không có session thì assignmentV2
    // không lọt qua findOpenAssignmentsForUser của CHÍNH studentC — không phải điều test này kiểm).
    await prisma.cohortSession.create({
      data: {
        cohortId: cohortCId,
        lessonId: lessonV2Id,
        sessionDate: new Date(fixedNow - 3 * 60 * 60 * 1000),
        durationMinutes: 120,
        releasePolicy: "scheduled",
        releasedAt: pastReleasedAt,
        calendarEventUid: `t3-${suffix}-c-released@hnca.test`,
      },
    });

    // ---------------------------------------------------------------------
    // Remediation A-T3-rem — fixture gate trạng thái attempt (studentA/cohortA, đã enrolled ở
    // trên), mỗi ca một lesson/assignment RIÊNG (KHÔNG đụng assignmentReleasedId).
    // ---------------------------------------------------------------------

    const lessonPendingGate = await prisma.lesson.create({
      data: {
        curriculumVersionId: versionV1Id,
        orderIndex: 5,
        title: "Buổi 5 — pending-review gate",
        assignment: {
          create: { title: "BTVN pending-review gate", promptMarkdown: "Đề.", maxAttempts: 3 },
        },
      },
      include: { assignment: true },
    });
    lessonPendingGateId = lessonPendingGate.id;
    assignmentPendingGateId = lessonPendingGate.assignment!.id;

    const lessonExhaustedGate = await prisma.lesson.create({
      data: {
        curriculumVersionId: versionV1Id,
        orderIndex: 6,
        title: "Buổi 6 — attempts-exhausted gate",
        assignment: {
          // maxAttempts=1 — MỘT attempt needs_revision đã đủ chạm trần.
          create: { title: "BTVN attempts-exhausted gate", promptMarkdown: "Đề.", maxAttempts: 1 },
        },
      },
      include: { assignment: true },
    });
    lessonExhaustedGateId = lessonExhaustedGate.id;
    assignmentExhaustedGateId = lessonExhaustedGate.assignment!.id;

    const lessonNeedsRevisionAllowed = await prisma.lesson.create({
      data: {
        curriculumVersionId: versionV1Id,
        orderIndex: 7,
        title: "Buổi 7 — needs_revision vẫn được xin upload",
        assignment: {
          create: {
            title: "BTVN needs_revision allowed",
            promptMarkdown: "Đề.",
            maxAttempts: 3,
          },
        },
      },
      include: { assignment: true },
    });
    lessonNeedsRevisionAllowedId = lessonNeedsRevisionAllowed.id;
    assignmentNeedsRevisionAllowedId = lessonNeedsRevisionAllowed.assignment!.id;

    for (const lessonId of [lessonPendingGateId, lessonExhaustedGateId, lessonNeedsRevisionAllowedId]) {
      await prisma.cohortSession.create({
        data: {
          cohortId: cohortAId,
          lessonId,
          sessionDate: new Date(fixedNow - 3 * 60 * 60 * 1000),
          durationMinutes: 60,
          releasePolicy: "scheduled",
          releasedAt: pastReleasedAt,
          calendarEventUid: `t3-${suffix}-attemptgate-${lessonId}@hnca.test`,
        },
      });
    }

    // Attempt 1 (status='submitted') — CHỜ CHẤM, vẫn xin upload được để nộp lại.
    await prisma.assignmentSubmission.create({
      data: {
        enrollmentId: enrollmentAId,
        assignmentId: assignmentPendingGateId,
        attemptNo: 1,
        submissionText: "Bài chờ chấm",
        externalUrl: null,
        filesMeta: Prisma.JsonNull,
        isLate: false,
        status: "submitted",
      },
    });

    // Attempt 1 (status='needs_revision', maxAttempts=1) — ĐÃ hết lượt (KHÔNG phải pending —
    // needs_revision không tính vào hasPendingReview), chặn bằng MAX_ATTEMPTS_REACHED.
    await prisma.assignmentSubmission.create({
      data: {
        enrollmentId: enrollmentAId,
        assignmentId: assignmentExhaustedGateId,
        attemptNo: 1,
        submissionText: "Bài đã chấm, cần sửa, nhưng hết lượt",
        externalUrl: null,
        filesMeta: Prisma.JsonNull,
        isLate: false,
        status: "needs_revision",
      },
    });

    // Attempt 1 (status='needs_revision', maxAttempts=3) — CÒN LƯỢT, phải xin upload được.
    await prisma.assignmentSubmission.create({
      data: {
        enrollmentId: enrollmentAId,
        assignmentId: assignmentNeedsRevisionAllowedId,
        attemptNo: 1,
        submissionText: "Bài cần sửa, còn lượt nộp lại",
        externalUrl: null,
        filesMeta: Prisma.JsonNull,
        isLate: false,
        status: "needs_revision",
      },
    });
  }, 60_000);

  afterAll(async () => {
    const allAssignmentIds = [
      assignmentReleasedId,
      assignmentNotReleasedId,
      assignmentV2Id,
      assignmentPendingGateId,
      assignmentExhaustedGateId,
      assignmentNeedsRevisionAllowedId,
    ];
    const allLessonIds = [
      lessonReleasedId,
      lessonNotReleasedId,
      lessonV2Id,
      lessonPendingGateId,
      lessonExhaustedGateId,
      lessonNeedsRevisionAllowedId,
    ];

    await prisma.uploadIntent.deleteMany({ where: { userId: { in: [studentAId, studentCId] } } });
    await prisma.assignmentSubmission.deleteMany({
      where: { assignmentId: { in: allAssignmentIds } },
    });
    await prisma.cohortSession.deleteMany({ where: { cohortId: { in: [cohortAId, cohortCId] } } });
    await prisma.enrollment.deleteMany({ where: { userId: { in: [studentAId, studentCId] } } });
    await prisma.cohort.deleteMany({ where: { id: { in: [cohortAId, cohortCId] } } });
    await prisma.assignment.deleteMany({ where: { id: { in: allAssignmentIds } } });
    await prisma.lesson.deleteMany({ where: { id: { in: allLessonIds } } });
    await prisma.curriculumVersion.deleteMany({ where: { id: { in: [versionV1Id, versionV2Id] } } });
    await prisma.course.deleteMany({ where: { id: courseId } });
    await prisma.userRole.deleteMany({ where: { userId: { in: [studentAId, studentCId] } } });
    await prisma.nguoiDung.deleteMany({ where: { id: { in: [studentAId, studentCId] } } });
    await prisma.$disconnect();
  });

  test("studentA + assignment ĐÃ release: tạo được upload_intents thật, storage_key đúng cohort/assignment/user, uploadUrl mang ĐÚNG key đó", async () => {
    const result = await service.createUploadIntentForMyAssignment(studentAId, assignmentReleasedId, null, {
      fileName: "bai-nop.pdf",
      mimeType: "application/pdf",
      fileSizeBytes: 204800,
    });

    expect(result.uploadId).toEqual(expect.any(String));
    expect(result.expiresAt.getTime()).toBeGreaterThan(Date.now());
    expect(result.maxSizeBytes).toBe(26214400);

    const row = await prisma.uploadIntent.findUniqueOrThrow({
      where: { uploadId: result.uploadId },
    });
    expect(row.userId).toBe(studentAId);
    expect(row.assignmentId).toBe(assignmentReleasedId);
    expect(row.cohortId).toBe(cohortAId);
    expect(row.status).toBe("pending");
    expect(row.expectedMime).toBe("application/pdf");
    expect(row.expectedSizeBytes).toBe(204800n);
    expect(row.storageKey).toBe(
      `btvn/${cohortAId}/${assignmentReleasedId}/${studentAId}/${result.uploadId}.pdf`,
    );
    // `uploadUrl` là hàm thuần của `storageKey` — kiểm URL mang ĐÚNG key vừa xác nhận ở trên,
    // không phải một key khác (vd cohortId lấy sai nguồn).
    expect(result.uploadUrl).toBe(
      `https://r2.test.local/put/${encodeURIComponent(row.storageKey)}`,
    );
  });

  test("assignment thuộc buổi CHƯA release (cùng lớp studentA) -> 403 NOT_ENROLLED, KHÔNG tạo row upload_intents nào", async () => {
    const before = await prisma.uploadIntent.count({
      where: { userId: studentAId, assignmentId: assignmentNotReleasedId },
    });

    await expect(
      service.createUploadIntentForMyAssignment(studentAId, assignmentNotReleasedId, null, {
        fileName: "bai-som.pdf",
        mimeType: "application/pdf",
        fileSizeBytes: 1024,
      }),
    ).rejects.toMatchObject({ code: "NOT_ENROLLED" } satisfies Partial<HncaException>);

    const after = await prisma.uploadIntent.count({
      where: { userId: studentAId, assignmentId: assignmentNotReleasedId },
    });
    expect(after).toBe(before);
  });

  test("học viên lớp/curriculum KHÁC (studentC) xin upload cho assignment của cohortA -> 403 NOT_ENROLLED", async () => {
    await expect(
      service.createUploadIntentForMyAssignment(studentCId, assignmentReleasedId, null, {
        fileName: "bai.pdf",
        mimeType: "application/pdf",
        fileSizeBytes: 1024,
      }),
    ).rejects.toMatchObject({ code: "NOT_ENROLLED" } satisfies Partial<HncaException>);
  });

  test("MIME không nằm trong whitelist (cùng luật bot) -> 400 INVALID_MIME_TYPE", async () => {
    await expect(
      service.createUploadIntentForMyAssignment(studentAId, assignmentReleasedId, null, {
        fileName: "virus.exe",
        mimeType: "application/x-msdownload",
        fileSizeBytes: 1024,
      }),
    ).rejects.toMatchObject({ code: "INVALID_MIME_TYPE" } satisfies Partial<HncaException>);
  });

  test("size_bytes vượt trần 26214400 (cùng luật bot) -> 400 FILE_SIZE_EXCEEDS_LIMIT", async () => {
    await expect(
      service.createUploadIntentForMyAssignment(studentAId, assignmentReleasedId, null, {
        fileName: "to-qua.pdf",
        mimeType: "application/pdf",
        fileSizeBytes: 26214401,
      }),
    ).rejects.toMatchObject({ code: "FILE_SIZE_EXCEEDS_LIMIT" } satisfies Partial<HncaException>);
  });

  test("VÒNG ĐẦU-CUỐI: upload_id trả về dùng được NGAY trong submitAssignment — không tự lắp files_meta tay", async () => {
    const intent = await service.createUploadIntentForMyAssignment(studentAId, assignmentReleasedId, null, {
      fileName: "bai-cuoi.pdf",
      mimeType: "application/pdf",
      fileSizeBytes: 51200,
    });

    // D21 — KHÔNG còn tự flip trạng thái vé (xem docstring đầu file): vé đứng nguyên `pending`,
    // `submitAssignment` tự xác nhận file qua `fakeR2Client.headObject` (đọc lại CHÍNH row này).
    const submitted = await service.submitAssignment(assignmentReleasedId, studentAId, {
      uploadIds: [intent.uploadId],
      submissionText: null,
      externalUrl: null,
    });

    expect(submitted.status).toBe("submitted");
    expect(submitted.attemptNo).toBe(1);

    const attachedRow = await prisma.uploadIntent.findUniqueOrThrow({
      where: { uploadId: intent.uploadId },
    });
    expect(attachedRow.status).toBe("attached");
    expect(attachedRow.attachedSubmissionId?.toString()).toBe(submitted.submissionId);

    const submission = await prisma.assignmentSubmission.findUniqueOrThrow({
      where: { id: BigInt(submitted.submissionId) },
    });
    const filesMeta = submission.filesMeta as { files: Array<{ file_name: string; storage_key: string }> };
    expect(filesMeta.files).toHaveLength(1);
    expect(filesMeta.files[0]!.file_name).toBe("bai-cuoi.pdf");
    expect(filesMeta.files[0]!.storage_key).toBe(attachedRow.storageKey);
  });

  // -------------------------------------------------------------------------
  // Gate trạng thái attempt DÙNG CHUNG với submit (`assertAttemptStateAllowsNewAttempt`): vé xin
  // được thì dùng được để nộp — hết lượt thì từ chối ở cả hai; chờ chấm thì cả hai đều cho (nộp lại).
  // -------------------------------------------------------------------------

  test("attempt đang CHỜ CHẤM (status='submitted') -> ĐƯỢC xin upload để nộp lại (DC nộp lại khi chờ chấm)", async () => {
    const before = await prisma.uploadIntent.count({
      where: { userId: studentAId, assignmentId: assignmentPendingGateId },
    });

    const result = await service.createUploadIntentForMyAssignment(studentAId, assignmentPendingGateId, null, {
      fileName: "bai-nop-lai.pdf",
      mimeType: "application/pdf",
      fileSizeBytes: 1024,
    });

    expect(result.uploadId).toEqual(expect.any(String));
    const after = await prisma.uploadIntent.count({
      where: { userId: studentAId, assignmentId: assignmentPendingGateId },
    });
    expect(after).toBe(before + 1);
  });

  test("đã hết max_attempts (attempt needs_revision, maxAttempts=1) -> 409 MAX_ATTEMPTS_REACHED, cùng mã submit dùng", async () => {
    await expect(
      service.createUploadIntentForMyAssignment(studentAId, assignmentExhaustedGateId, null, {
        fileName: "bai-them.pdf",
        mimeType: "application/pdf",
        fileSizeBytes: 1024,
      }),
    ).rejects.toMatchObject({ code: "MAX_ATTEMPTS_REACHED" } satisfies Partial<HncaException>);
  });

  test("attempt needs_revision NHƯNG còn lượt (maxAttempts=3, đã dùng 1) -> ĐƯỢC xin upload (không tính là pending)", async () => {
    const result = await service.createUploadIntentForMyAssignment(
      studentAId,
      assignmentNeedsRevisionAllowedId,
      null,
      { fileName: "bai-sua-lai.pdf", mimeType: "application/pdf", fileSizeBytes: 1024 },
    );

    expect(result.uploadId).toEqual(expect.any(String));
    const row = await prisma.uploadIntent.findUniqueOrThrow({
      where: { uploadId: result.uploadId },
    });
    expect(row.assignmentId).toBe(assignmentNeedsRevisionAllowedId);
    expect(row.status).toBe("pending");
  });
});
