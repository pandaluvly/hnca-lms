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
 * D27 (`.ai/DR-web-hoc-vien-v1.md` §9, `.ai/PLAN-web-hoc-vien-H.md` Task H1) — nháp bài nộp lưu
 * server (`lop_hoc.assignment_submission_drafts`, migration 017): `GET`/`PUT
 * /v1/me/assignments/:id/draft`, và xoá nháp trong `SubmissionsService.writeSubmission`.
 *
 * Integration test THẬT trên Postgres (không mock DB) — cùng pattern
 * `cohort-scoped-submission.integration.spec.ts`/`file-verification-on-submit.integration.spec.ts`:
 * dựng `SubmissionsRepository`/`StorageRepository`/`SubmissionsService` bằng tay với `PrismaClient`
 * thật + `R2Client` FAKE điều khiển được (`headObjectImpl`, cần cho ca "R2 báo thiếu file ⇒ nháp
 * còn").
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
    "assignment-draft.integration.spec.ts requires DATABASE_URL; do not skip this test.",
  );
}
assertNotProductionDatabase(DATABASE_URL);

/** Gán lại trước MỖI test cần R2 điều khiển được; mặc định "R2 xác nhận đúng file". */
let headObjectImpl: (storageKey: string) => Promise<HeadObjectResult | null> = async (
  storageKey,
) => {
  throw new Error(`headObjectImpl chưa được set cho storageKey=${storageKey}`);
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

const DAY_MS = 24 * 60 * 60 * 1000;

describe("D27 — nháp bài nộp lưu server (integration thật trên PostgreSQL)", () => {
  let prisma: PrismaClient;
  let submissionsRepo: SubmissionsRepository;
  let storageRepo: StorageRepository;
  let storageService: StorageService;
  let service: SubmissionsService;

  let courseId: bigint;
  let versionId: bigint;

  let cohortAId: bigint;
  let cohortBId: bigint; // cùng giáo trình với A — dùng cho ca "hai enrollment cùng giáo trình"

  let studentAId: bigint;
  let studentBId: bigint; // KHÔNG có enrollment nào ở cohort A/B
  let enrollmentAId: bigint;
  let enrollmentBId: bigint;

  let assignmentBasicId: bigint; // save/read/overwrite + DB CHECK
  let assignmentSubmitOkId: bigint; // nộp thành công ⇒ nháp mất
  let assignmentSubmitFailId: bigint; // nộp thất bại (R2 thiếu file) ⇒ nháp còn
  let assignmentTwoEnrollId: bigint; // released ở CẢ HAI cohort A/B — hai nháp tách biệt
  let assignmentUnreleasedId: bigint; // buổi CHƯA release ở cohort A
  let assignmentTxRollbackId: bigint; // remediation H1: deleteDraft phải tham gia ĐÚNG tx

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
    const pastReleasedAt = new Date(fixedNow - DAY_MS);
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const course = await prisma.course.create({
      data: { slug: `h1-course-${suffix}`, title: "H1 assignment drafts" },
    });
    courseId = course.id;

    const version = await prisma.curriculumVersion.create({
      data: { courseId, versionCode: `v1-${suffix}`, title: "V1" },
    });
    versionId = version.id;

    async function mkLessonWithAssignment(orderIndex: number, title: string) {
      const lesson = await prisma.lesson.create({
        data: {
          curriculumVersionId: versionId,
          orderIndex,
          title,
          assignment: {
            create: { title: `BTVN ${title}`, promptMarkdown: `Đề ${title}.`, maxAttempts: 20 },
          },
        },
        include: { assignment: true },
      });
      return { lessonId: lesson.id, assignmentId: lesson.assignment!.id };
    }

    const basicFixture = await mkLessonWithAssignment(1, "H1 Basic");
    assignmentBasicId = basicFixture.assignmentId;
    const submitOkFixture = await mkLessonWithAssignment(2, "H1 SubmitOk");
    assignmentSubmitOkId = submitOkFixture.assignmentId;
    const submitFailFixture = await mkLessonWithAssignment(3, "H1 SubmitFail");
    assignmentSubmitFailId = submitFailFixture.assignmentId;
    const twoEnrollFixture = await mkLessonWithAssignment(4, "H1 TwoEnroll");
    assignmentTwoEnrollId = twoEnrollFixture.assignmentId;
    const unreleasedFixture = await mkLessonWithAssignment(5, "H1 Unreleased");
    assignmentUnreleasedId = unreleasedFixture.assignmentId;
    const txRollbackFixture = await mkLessonWithAssignment(6, "H1 TxRollback");
    assignmentTxRollbackId = txRollbackFixture.assignmentId;

    const cohortA = await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionId,
        code: `H1-A-${suffix}`,
        title: "Cohort A",
        startDate: new Date(),
      },
    });
    cohortAId = cohortA.id;

    const cohortB = await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionId,
        code: `H1-B-${suffix}`,
        title: "Cohort B — cùng giáo trình với A",
        startDate: new Date(),
      },
    });
    cohortBId = cohortB.id;

    const studentA = await prisma.nguoiDung.create({
      data: {
        email: `h1-student-a-${suffix}@example.test`,
        hoTen: "Student A (H1 drafts)",
        roles: { create: { role: "student" } },
      },
    });
    studentAId = studentA.id;

    const studentB = await prisma.nguoiDung.create({
      data: {
        email: `h1-student-b-${suffix}@example.test`,
        hoTen: "Student B — KHÔNG enrollment ở cohort A/B",
        roles: { create: { role: "student" } },
      },
    });
    studentBId = studentB.id;

    const enrollmentA = await prisma.enrollment.create({
      data: { userId: studentAId, cohortId: cohortAId, status: "active", activatedAt: new Date() },
    });
    enrollmentAId = enrollmentA.id;
    const enrollmentB = await prisma.enrollment.create({
      data: { userId: studentAId, cohortId: cohortBId, status: "active", activatedAt: new Date() },
    });
    enrollmentBId = enrollmentB.id;

    // Released ở cohort A: basic, submitOk, submitFail, twoEnroll. Released ở cohort B: twoEnroll.
    // `unreleased` KHÔNG có released_at (buổi chưa mở).
    const releasedInA = [
      [basicFixture.lessonId, "basic"],
      [submitOkFixture.lessonId, "submit-ok"],
      [submitFailFixture.lessonId, "submit-fail"],
      [twoEnrollFixture.lessonId, "two-enroll"],
      [txRollbackFixture.lessonId, "tx-rollback"],
    ] as const;
    for (const [lessonId, tag] of releasedInA) {
      await prisma.cohortSession.create({
        data: {
          cohortId: cohortAId,
          lessonId,
          sessionDate: new Date(fixedNow - 3 * 60 * 60 * 1000),
          durationMinutes: 120,
          releasePolicy: "manual_open",
          releasedAt: pastReleasedAt,
          calendarEventUid: `h1-${suffix}-a-${tag}@hnca.test`,
        },
      });
    }
    await prisma.cohortSession.create({
      data: {
        cohortId: cohortBId,
        lessonId: twoEnrollFixture.lessonId,
        sessionDate: new Date(fixedNow - 3 * 60 * 60 * 1000),
        durationMinutes: 120,
        releasePolicy: "manual_open",
        releasedAt: pastReleasedAt,
        calendarEventUid: `h1-${suffix}-b-two-enroll@hnca.test`,
      },
    });
    // Buổi CHƯA mở — `releasedAt` vắng (mặc định release_policy='scheduled', released_at NULL).
    await prisma.cohortSession.create({
      data: {
        cohortId: cohortAId,
        lessonId: unreleasedFixture.lessonId,
        sessionDate: new Date(fixedNow + 3 * DAY_MS),
        durationMinutes: 120,
        calendarEventUid: `h1-${suffix}-a-unreleased@hnca.test`,
      },
    });
  }, 60_000);

  afterAll(async () => {
    await prisma.assignmentSubmissionDraft.deleteMany({
      where: { enrollmentId: { in: [enrollmentAId, enrollmentBId] } },
    });
    await prisma.uploadIntent.deleteMany({ where: { userId: studentAId } });
    await prisma.assignmentSubmission.deleteMany({
      where: { enrollmentId: { in: [enrollmentAId, enrollmentBId] } },
    });
    await prisma.cohortSession.deleteMany({ where: { cohortId: { in: [cohortAId, cohortBId] } } });
    await prisma.enrollment.deleteMany({ where: { userId: { in: [studentAId, studentBId] } } });
    await prisma.cohort.deleteMany({ where: { id: { in: [cohortAId, cohortBId] } } });
    await prisma.assignment.deleteMany({
      where: {
        id: {
          in: [
            assignmentBasicId,
            assignmentSubmitOkId,
            assignmentSubmitFailId,
            assignmentTwoEnrollId,
            assignmentUnreleasedId,
            assignmentTxRollbackId,
          ],
        },
      },
    });
    await prisma.lesson.deleteMany({ where: { curriculumVersionId: versionId } });
    await prisma.curriculumVersion.deleteMany({ where: { id: versionId } });
    await prisma.course.deleteMany({ where: { id: courseId } });
    await prisma.userRole.deleteMany({ where: { userId: { in: [studentAId, studentBId] } } });
    await prisma.nguoiDung.deleteMany({ where: { id: { in: [studentAId, studentBId] } } });
    await prisma.$disconnect();
  });

  describe("Lưu / đọc / ghi đè", () => {
    test("chưa lưu nháp nào ⇒ GET trả null", async () => {
      const draft = await service.getMyAssignmentDraft(studentAId, assignmentBasicId, cohortAId);
      expect(draft).toBeNull();
    });

    test("PUT lưu, GET đọc lại ĐÚNG nội dung + updated_at là mốc DB thật", async () => {
      const putResult = await service.putMyAssignmentDraft(studentAId, assignmentBasicId, cohortAId, {
        attemptsSeen: 0,
        submissionText: "Bản nháp đầu tiên",
        externalUrl: null,
      });
      expect(putResult).toEqual({
        submission_text: "Bản nháp đầu tiên",
        external_url: null,
        updated_at: expect.any(String),
      });

      const getResult = await service.getMyAssignmentDraft(studentAId, assignmentBasicId, cohortAId);
      expect(getResult).toEqual(putResult);
    });

    test("PUT lần hai GHI ĐÈ (attempts_seen khớp, không đua tranh) — KHÔNG giữ giá trị cũ của trường không gửi", async () => {
      await service.putMyAssignmentDraft(studentAId, assignmentBasicId, cohortAId, {
        attemptsSeen: 0,
        submissionText: "Bản nháp đầu tiên",
        externalUrl: "https://vidu.test/link-cu",
      });

      const overwritten = await service.putMyAssignmentDraft(studentAId, assignmentBasicId, cohortAId, {
        attemptsSeen: 0,
        submissionText: "Bản nháp THỨ HAI — ghi đè",
        externalUrl: null, // client PUT toàn phần không gửi link ⇒ phải MẤT, không giữ link cũ
      });

      expect(overwritten).toMatchObject({
        submission_text: "Bản nháp THỨ HAI — ghi đè",
        external_url: null,
      });

      const readBack = await service.getMyAssignmentDraft(studentAId, assignmentBasicId, cohortAId);
      expect(readBack).toMatchObject({
        submission_text: "Bản nháp THỨ HAI — ghi đè",
        external_url: null,
      });
    });

    test("cả hai trường rỗng ⇒ xoá nháp, GET sau đó trả null", async () => {
      await service.putMyAssignmentDraft(studentAId, assignmentBasicId, cohortAId, {
        attemptsSeen: 0,
        submissionText: "Sẽ bị xoá",
        externalUrl: null,
      });
      expect(
        await service.getMyAssignmentDraft(studentAId, assignmentBasicId, cohortAId),
      ).not.toBeNull();

      const deleted = await service.putMyAssignmentDraft(studentAId, assignmentBasicId, cohortAId, {
        attemptsSeen: 0,
        submissionText: null,
        externalUrl: null,
      });
      expect(deleted).toBeNull();

      expect(
        await service.getMyAssignmentDraft(studentAId, assignmentBasicId, cohortAId),
      ).toBeNull();
    });
  });

  /**
   * MUTATION CHECK (Method H1: "khoá nháp theo (user, assignment) ⇒ đỏ") — nếu bản triển khai
   * khoá nháp bằng `(user_id, assignment_id)` thay vì `(enrollment_id, assignment_id)`, ghi ở
   * cohort B sẽ GHI ĐÈ LÊN nháp của cohort A (cùng user, cùng assignment) — test này đỏ ngay ở
   * assertion đầu tiên nếu mutant đó tồn tại.
   */
  describe("D20 — hai enrollment cùng giáo trình ⇒ hai nháp TÁCH BIỆT", () => {
    test("nháp lớp A và nháp lớp B độc lập nhau, dù cùng user + cùng assignment", async () => {
      await service.putMyAssignmentDraft(studentAId, assignmentTwoEnrollId, cohortAId, {
        attemptsSeen: 0,
        submissionText: "Nháp CỦA LỚP A",
        externalUrl: null,
      });
      await service.putMyAssignmentDraft(studentAId, assignmentTwoEnrollId, cohortBId, {
        attemptsSeen: 0,
        submissionText: "Nháp CỦA LỚP B",
        externalUrl: null,
      });

      const draftA = await service.getMyAssignmentDraft(studentAId, assignmentTwoEnrollId, cohortAId);
      const draftB = await service.getMyAssignmentDraft(studentAId, assignmentTwoEnrollId, cohortBId);

      expect(draftA).toMatchObject({ submission_text: "Nháp CỦA LỚP A" });
      expect(draftB).toMatchObject({ submission_text: "Nháp CỦA LỚP B" });

      // Xác nhận TRỰC TIẾP ở tầng DB: hai row riêng, khoá đúng enrollment_id khác nhau.
      const rows = await prisma.assignmentSubmissionDraft.findMany({
        where: { assignmentId: assignmentTwoEnrollId },
        orderBy: { enrollmentId: "asc" },
      });
      expect(rows).toHaveLength(2);
      expect(rows.map((r) => r.enrollmentId).sort()).toEqual(
        [enrollmentAId, enrollmentBId].sort(),
      );
    });
  });

  describe("Gate truy cập nháp = gate nộp bài", () => {
    test("học viên B (KHÔNG enrollment ở cohort A) GET nháp ⇒ NOT_ENROLLED, không lộ tồn tại", async () => {
      await expect(
        service.getMyAssignmentDraft(studentBId, assignmentBasicId, cohortAId),
      ).rejects.toMatchObject({ code: "NOT_ENROLLED" } satisfies Partial<HncaException>);
    });

    test("học viên B (KHÔNG enrollment ở cohort A) PUT nháp ⇒ NOT_ENROLLED, KHÔNG ghi được gì", async () => {
      await expect(
        service.putMyAssignmentDraft(studentBId, assignmentBasicId, cohortAId, {
          attemptsSeen: 0,
          submissionText: "Học viên B không được phép",
          externalUrl: null,
        }),
      ).rejects.toMatchObject({ code: "NOT_ENROLLED" } satisfies Partial<HncaException>);

      // Từ chối TRƯỚC khi chạm bước ghi — không draft nào được tạo ra cho assignment này.
      const rows = await prisma.assignmentSubmissionDraft.findMany({
        where: { assignmentId: assignmentBasicId },
      });
      expect(rows).toHaveLength(0);
    });

    /**
     * MUTATION CHECK (Method H1: "chỉ kiểm enrollment, bỏ gate release ⇒ đỏ") — nếu bản triển
     * khai chỉ gọi `findActiveEnrollmentForAssignment` (bỏ bước `findOpenAssignmentsForUser`),
     * hai test dưới đây sẽ đỏ vì đáng lẽ phải NOT_ENROLLED nhưng lại đọc/ghi được nháp.
     */
    test("bài thuộc buổi CHƯA MỞ ⇒ GET/PUT nháp đều NOT_ENROLLED dù enrollment active thật", async () => {
      await expect(
        service.getMyAssignmentDraft(studentAId, assignmentUnreleasedId, cohortAId),
      ).rejects.toMatchObject({ code: "NOT_ENROLLED" } satisfies Partial<HncaException>);

      await expect(
        service.putMyAssignmentDraft(studentAId, assignmentUnreleasedId, cohortAId, {
          attemptsSeen: 0,
          submissionText: "Không được phép — buổi chưa mở",
          externalUrl: null,
        }),
      ).rejects.toMatchObject({ code: "NOT_ENROLLED" } satisfies Partial<HncaException>);

      const rows = await prisma.assignmentSubmissionDraft.findMany({
        where: { assignmentId: assignmentUnreleasedId },
      });
      expect(rows).toHaveLength(0);
    });
  });

  describe("Nộp bài xoá/giữ nháp", () => {
    /** Xin một vé upload thật, cùng pattern các integration spec khác của module này. */
    async function requestTicket(assignmentId: bigint, fileName: string, fileSizeBytes: number) {
      return service.createUploadIntentForMyAssignment(studentAId, assignmentId, cohortAId, {
        fileName,
        mimeType: "application/pdf",
        fileSizeBytes,
      });
    }

    test("nộp bài THÀNH CÔNG ⇒ nháp của ĐÚNG (enrollment, assignment) đó biến mất", async () => {
      await service.putMyAssignmentDraft(studentAId, assignmentSubmitOkId, cohortAId, {
        attemptsSeen: 0,
        submissionText: "Nháp trước khi nộp thành công",
        externalUrl: null,
      });
      expect(
        await service.getMyAssignmentDraft(studentAId, assignmentSubmitOkId, cohortAId),
      ).not.toBeNull();

      const result = await service.submitAssignment(assignmentSubmitOkId, studentAId, {
        uploadIds: [],
        submissionText: "Bài nộp thật",
        externalUrl: null,
        cohortId: cohortAId,
      });
      expect(result.status).toBe("submitted");

      expect(
        await service.getMyAssignmentDraft(studentAId, assignmentSubmitOkId, cohortAId),
      ).toBeNull();
      const rows = await prisma.assignmentSubmissionDraft.findMany({
        where: { enrollmentId: enrollmentAId, assignmentId: assignmentSubmitOkId },
      });
      expect(rows).toHaveLength(0);
    });

    test("nộp bài THẤT BẠI (R2 báo thiếu file) ⇒ nháp CÒN NGUYÊN, KHÔNG bị xoá", async () => {
      await service.putMyAssignmentDraft(studentAId, assignmentSubmitFailId, cohortAId, {
        attemptsSeen: 0,
        submissionText: "Nháp phải sống sót qua lượt nộp thất bại",
        externalUrl: null,
      });

      const intent = await requestTicket(assignmentSubmitFailId, "thieu-object.pdf", 2048);
      headObjectImpl = async () => null; // R2 giả báo KHÔNG có object.

      const before = await prisma.assignmentSubmission.count({
        where: { assignmentId: assignmentSubmitFailId },
      });

      await expect(
        service.submitAssignment(assignmentSubmitFailId, studentAId, {
          uploadIds: [intent.uploadId],
          submissionText: null,
          externalUrl: null,
          cohortId: cohortAId,
        }),
      ).rejects.toMatchObject({ code: "FILE_NOT_VERIFIED_ON_STORAGE" } satisfies Partial<HncaException>);

      const after = await prisma.assignmentSubmission.count({
        where: { assignmentId: assignmentSubmitFailId },
      });
      expect(after).toBe(before); // KHÔNG tạo submission nửa vời.

      const draft = await service.getMyAssignmentDraft(studentAId, assignmentSubmitFailId, cohortAId);
      expect(draft).toMatchObject({
        submission_text: "Nháp phải sống sót qua lượt nộp thất bại",
      });
    });
  });

  /**
   * Remediation H1 (integration review codex sol, job 16e47afb3e98, finding "Important") — bản
   * đầu chỉ chứng minh "nộp thất bại giữ nháp" cho ca thất bại xảy ra ở NỬA ĐỌC
   * (`resolveSubmissionContext`, TRƯỚC khi `$transaction` mở) — ca đó không bao giờ CHẠM tới
   * `deleteDraft` nên không hề khoá được việc `deleteDraft` có thực sự THAM GIA `tx` truyền vào
   * hay không. Mutant cụ thể reviewer nêu (`submissions.repository.ts` dòng ~609: `const client =
   * this.prisma;` thay vì `ctx.tx ?? this.prisma`) làm TOÀN BỘ suite `@hnca/api` xanh nguyên (đã tự
   * đo lại: `pnpm --filter @hnca/api test` — 1373 passed, 0 failed với mutant đó) — xem
   * `.dely-dispatch/handoff-H1-rem.md`.
   *
   * Test này bịt đúng lỗ đó: `deleteDraft` chạy THẬT (không mock) bên trong MỘT transaction Prisma
   * thật, ngay SAU nó (còn trong CÙNG transaction) một lỗi test-only được ném ra — đúng khuyến nghị
   * remediation "test-only failure injected at the repository step", vì `deleteDraft` là câu lệnh
   * CUỐI CÙNG trong `writeSubmission` (không có bước thật nào đứng sau nó để mượn làm điểm ép lỗi).
   * Bọc quanh `submissionsRepo.deleteDraft` bằng `jest.spyOn` GỌI LẠI implementation THẬT trước khi
   * ném lỗi — cùng khuôn `jest.spyOn(storageService, "headObject")` (giữ nguyên hành vi gốc, chỉ
   * thêm quan sát/ép lỗi) mà `cohort-scoped-submission.integration.spec.ts` (D23) đã dùng — nên đây
   * vẫn là `SubmissionsService.submitAssignment` → `writeSubmission` THẬT chạy trọn, không phải một
   * transaction dựng riêng mô phỏng lại logic.
   *
   * - `ctx.tx ?? this.prisma` (ĐÚNG, hiện tại): `deleteMany` chạy TRONG `tx` → lỗi test-only ném ra
   *   SAU đó làm Prisma ROLLBACK toàn bộ transaction, gồm CẢ delete vừa chạy → nháp SỐNG SÓT.
   * - `this.prisma` (SAI, mutant): `deleteMany` COMMIT NGAY LẬP TỨC trên connection riêng, tách rời
   *   `tx` — rollback của transaction bao quanh KHÔNG hoàn tác được nó → nháp MẤT dù bài nộp không
   *   hề được ghi (submission cũng rollback, vì đứng trước nó trong transaction).
   */
  describe("Remediation H1 — deleteDraft phải THAM GIA đúng tx được truyền vào", () => {
    test("lỗi test-only ném ra NGAY SAU deleteDraft (còn trong CÙNG tx) ⇒ rollback phải hoàn tác CẢ xoá nháp lẫn tạo submission", async () => {
      await service.putMyAssignmentDraft(studentAId, assignmentTxRollbackId, cohortAId, {
        attemptsSeen: 0,
        submissionText: "Nháp phải sống sót qua rollback XẢY RA SAU khi deleteDraft đã chạy",
        externalUrl: null,
      });

      const originalDeleteDraft = submissionsRepo.deleteDraft.bind(submissionsRepo);
      const forcedError = new Error(
        "H1-REM: lỗi test-only ép ra NGAY SAU deleteDraft, còn trong cùng transaction",
      );
      const deleteDraftSpy = jest
        .spyOn(submissionsRepo, "deleteDraft")
        .mockImplementation(async (enrollmentId, assignmentId, ctx) => {
          // Gọi LẠI implementation THẬT trước — đúng câu lệnh, đúng `ctx.tx`, đúng mutant surface
          // reviewer nêu — rồi MỚI ném lỗi. Đây là "later step inside the same tx" duy nhất khả
          // thi vì `deleteDraft` vốn là câu lệnh cuối trong `writeSubmission`.
          await originalDeleteDraft(enrollmentId, assignmentId, ctx);
          throw forcedError;
        });

      try {
        await expect(
          service.submitAssignment(assignmentTxRollbackId, studentAId, {
            uploadIds: [],
            submissionText: "Bài nộp này KHÔNG được phép tồn tại sau rollback",
            externalUrl: null,
            cohortId: cohortAId,
          }),
        ).rejects.toBe(forcedError);
      } finally {
        deleteDraftSpy.mockRestore();
      }

      // Rollback phải hoàn tác CẢ HAI: submission KHÔNG được ghi (đã có test riêng cho case
      // "throw ở nửa đọc" — đây là case MỚI, throw SAU khi đã ghi + đã xoá nháp bên trong tx)...
      const submissionRows = await prisma.assignmentSubmission.findMany({
        where: { assignmentId: assignmentTxRollbackId },
      });
      expect(submissionRows).toHaveLength(0);

      // ...VÀ nháp phải CÒN NGUYÊN — đây là assertion bắt đúng mutant `this.prisma` (nếu
      // `deleteDraft` bỏ qua `tx`, deleteMany đã commit thật trước khi forcedError ném ra, rollback
      // phía trên không hoàn tác lại được).
      const survivingDraft = await prisma.assignmentSubmissionDraft.findUnique({
        where: {
          enrollmentId_assignmentId: {
            enrollmentId: enrollmentAId,
            assignmentId: assignmentTxRollbackId,
          },
        },
      });
      expect(survivingDraft).not.toBeNull();
      expect(survivingDraft?.submissionText).toBe(
        "Nháp phải sống sót qua rollback XẢY RA SAU khi deleteDraft đã chạy",
      );
    });
  });

  describe("Trần 20.000 ký tự", () => {
    test("DTO (Service/Zod, gián tiếp qua CHECK DB): đúng 20.000 ký tự ⇒ được, ghi thẳng SQL 20.001 ký tự ⇒ DB CHECK chặn", async () => {
      const okText = "a".repeat(20000);
      const putResult = await service.putMyAssignmentDraft(studentAId, assignmentBasicId, cohortAId, {
        attemptsSeen: 0,
        submissionText: okText,
        externalUrl: null,
      });
      expect(putResult?.submission_text).toHaveLength(20000);

      // Dọn dòng vừa tạo để ghi thẳng SQL dưới không đụng UNIQUE(enrollment_id, assignment_id).
      await prisma.assignmentSubmissionDraft.deleteMany({
        where: { enrollmentId: enrollmentAId, assignmentId: assignmentBasicId },
      });

      const tooLong = "a".repeat(20001);
      await expect(
        prisma.$executeRaw`
          INSERT INTO lop_hoc.assignment_submission_drafts (enrollment_id, assignment_id, submission_text)
          VALUES (${enrollmentAId}, ${assignmentBasicId}, ${tooLong})
        `,
      ).rejects.toThrow();

      // CHECK chặn ⇒ KHÔNG có row nào được ghi (transaction ngầm của một câu INSERT tự rollback).
      const rows = await prisma.assignmentSubmissionDraft.findMany({
        where: { enrollmentId: enrollmentAId, assignmentId: assignmentBasicId },
      });
      expect(rows).toHaveLength(0);

      // Đúng 20.000 ký tự ghi thẳng SQL vẫn được (biên trên, không lệch-một của CHECK <=).
      await prisma.$executeRaw`
        INSERT INTO lop_hoc.assignment_submission_drafts (enrollment_id, assignment_id, submission_text)
        VALUES (${enrollmentAId}, ${assignmentBasicId}, ${okText})
      `;
      const okRow = await prisma.assignmentSubmissionDraft.findUniqueOrThrow({
        where: {
          enrollmentId_assignmentId: { enrollmentId: enrollmentAId, assignmentId: assignmentBasicId },
        },
      });
      expect(okRow.submissionText).toHaveLength(20000);
    });
  });
});
