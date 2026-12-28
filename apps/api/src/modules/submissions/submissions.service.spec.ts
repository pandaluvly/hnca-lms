import { Prisma } from "@prisma/client";
import type { PrismaService } from "../../common/database/prisma.service";
import type { AuditWriterService } from "../audit/audit-writer.service";
import type { AuditContext } from "../audit/audit.types";
import {
  submissionCreatedEmitSchema,
  submissionReviewedEmitSchema,
} from "../events/dto/outbox-event-emit.schemas";
import type { OutboxWriterService } from "../events/outbox-writer.service";
import type { StorageService } from "../storage/storage.service";
import type { SubmissionsRepository } from "./submissions.repository";
import { SubmissionsService } from "./submissions.service";
import type {
  ActiveEnrollmentForAssignmentRecord,
  AssignmentContextRecord,
  OpenAssignmentRecord,
  SubmissionForReviewRecord,
  UploadIntentForAttachRecord,
} from "./submission.types";

function makeProgressTx(marker: string) {
  return {
    marker,
    $queryRaw: jest.fn(async (strings: TemplateStringsArray) => {
      const sql = strings.join("?");
      if (sql.includes("FROM lop_hoc.enrollments e")) {
        return [{
          completion_policy: "video_and_submission",
          delivery_mode: "self_paced",
          has_video: false,
          has_assignment: true,
          has_attendance: false,
          has_submission: true,
          has_passed_submission: false,
        }];
      }
      if (sql.includes("UPDATE lop_hoc.lesson_progress")) {
        return [{ status: "in_progress", completed_at: null }];
      }
      return [{ id: 1n, status: "not_started", video_percent: 0, completed_at: null }];
    }),
  };
}

/** Cùng pattern `enrollment.service.spec.ts` (B9): `$transaction` mock chạy callback ngay với một `tx` cố định. */
function makePrisma(): { prisma: PrismaService; tx: unknown } {
  const tx = makeProgressTx("fake-tx");
  const prisma = {
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn(tx),
    ),
  };
  return { prisma: prisma as unknown as PrismaService, tx };
}

function makeRepo(
  overrides: Partial<Record<keyof SubmissionsRepository, jest.Mock>> = {},
): SubmissionsRepository {
  return {
    findAssignmentContext: jest.fn(),
    findActiveEnrollmentForAssignment: jest.fn(),
    findAttemptsSummary: jest
      .fn()
      .mockResolvedValue({ attemptsCount: 0, rowsCount: 0, hasPendingReview: false, hasPassed: false, pending: null }),
    findUploadsForVerification: jest.fn().mockResolvedValue([]),
    createSubmission: jest.fn(),
    findSubmissionForReview: jest.fn(),
    createReview: jest.fn().mockResolvedValue({ id: 800n }),
    updateSubmissionStatusCas: jest.fn().mockResolvedValue(1),
    // Gate release của nộp bài/xin upload/nháp: mặc định assignment 21n, 22n đã release cho lớp
    // của enrollment. Test về gate release tự override.
    findOpenAssignmentsForUser: jest.fn().mockResolvedValue([{ assignmentId: 21n }, { assignmentId: 22n }]),
    // H1 (`.ai/DR-web-hoc-vien-v1.md` §9 D27) — `writeSubmission` xoá nháp trong CÙNG `tx` sau
    // khi ghi bài nộp thành công. Mặc định no-op; test riêng của H1 override để kiểm tham số.
    deleteDraft: jest.fn().mockResolvedValue(undefined),
    // H4 (`.ai/DR-web-hoc-vien-v1.md` §10 D29) — `writeSubmission` giữ khoá advisory TRƯỚC
    // `deleteDraft`; `putMyAssignmentDraft` giữ CÙNG khoá trước khi đếm/ghi. Mặc định no-op ở đây
    // (mock, không phải Postgres thật) — khoá THẬT chỉ chứng minh được ở integration test.
    lockAssignmentSubmissionDraft: jest.fn().mockResolvedValue(undefined),
    // DC nộp lại khi chờ chấm — CAS `submitted -> superseded` và khoá dòng trước khi chấm.
    supersedeSubmissionCas: jest.fn().mockResolvedValue(1),
    findIdenticalPendingSubmission: jest.fn().mockResolvedValue(null),
    lockSubmissionRow: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as SubmissionsRepository;
}

function makeStorage(
  overrides: Partial<Record<keyof StorageService, jest.Mock>> = {},
): StorageService {
  return {
    attachUploadsToSubmission: jest
      .fn()
      .mockResolvedValue({ attachedCount: 0 }),
    // D21 (`.ai/DR-web-hoc-vien-v1.md` §8, Plan G task 3) — mặc định "R2 xác nhận đúng file" (khớp
    // `VERIFIED_UPLOAD` bên dưới: 204800 byte, `application/pdf`), để mọi test KHÔNG đặc biệt về
    // R2 (đã xanh trước D21) không phải tự khai lại mock này.
    headObject: jest
      .fn()
      .mockResolvedValue({ sizeBytes: 204800, contentType: "application/pdf" }),
    ...overrides,
  } as unknown as StorageService;
}

function makeOutbox(): OutboxWriterService {
  return {
    emit: jest.fn().mockResolvedValue({ eventId: "evt-1" }),
  } as unknown as OutboxWriterService;
}

function makeAudit(): AuditWriterService {
  return {
    write: jest.fn().mockResolvedValue(undefined),
  } as unknown as AuditWriterService;
}

/**
 * Đường Web: actor thật + ip/user-agent thật (khác đường Bot Gateway — ghi
 * `null` cả hai, xem `audit.types.ts`).
 */
const AUDIT_CTX: AuditContext = {
  actorId: 77n,
  kenh: "web",
  ipAddress: "203.0.113.7",
  userAgent: "Mozilla/5.0 (jest)",
};

const ASSIGNMENT: AssignmentContextRecord = {
  id: 21n,
  maxAttempts: 3,
  lessonId: 7n,
  curriculumVersionId: 100n,
};

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const DEADLINE_IN_FUTURE = new Date(Date.now() + ONE_DAY_MS);
const DEADLINE_IN_PAST = new Date(Date.now() - ONE_DAY_MS);

const ENROLLMENT_BEFORE_DEADLINE: ActiveEnrollmentForAssignmentRecord = {
  enrollmentId: 5n,
  cohortId: 12n,
  assignmentDeadline: DEADLINE_IN_FUTURE,
};

const ENROLLMENT_AFTER_DEADLINE: ActiveEnrollmentForAssignmentRecord = {
  ...ENROLLMENT_BEFORE_DEADLINE,
  assignmentDeadline: DEADLINE_IN_PAST,
};

const VERIFIED_UPLOAD: UploadIntentForAttachRecord = {
  id: 900n,
  uploadId: "11111111-1111-1111-1111-111111111111",
  userId: 42n,
  assignmentId: 21n,
  // D20 — cùng `cohortId` với `ENROLLMENT_BEFORE_DEADLINE`/`ENROLLMENT_AFTER_DEADLINE` bên dưới
  // (12n), để test hiện có không đổi hành vi: `verifyUploads` giờ so field này với
  // `enrollment.cohortId` của lượt nộp.
  cohortId: 12n,
  fileName: "bai-1.pdf",
  expectedMime: "application/pdf",
  expectedSizeBytes: 204800n,
  storageKey: "uploads/c12/u42/bai-1.pdf",
  status: "verified",
  expiresAt: DEADLINE_IN_FUTURE,
};

describe("SubmissionsService.submitAssignment", () => {
  it("assignment chưa release cho lớp của enrollment -> NOT_ENROLLED, kiểm bằng đường đọc R-05 của đúng lớp, không đếm lượt, không INSERT", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findAssignmentContext: jest.fn().mockResolvedValue(ASSIGNMENT),
      findActiveEnrollmentForAssignment: jest.fn().mockResolvedValue(ENROLLMENT_BEFORE_DEADLINE),
      findOpenAssignmentsForUser: jest.fn().mockResolvedValue([{ assignmentId: 22n }]),
    });
    const service = new SubmissionsService(prisma, repo, makeStorage(), makeOutbox(), makeAudit());

    await expect(
      service.submitAssignment(21n, 42n, { uploadIds: [], submissionText: "bài", externalUrl: null }),
    ).rejects.toMatchObject({ code: "NOT_ENROLLED" });
    expect(repo.findOpenAssignmentsForUser).toHaveBeenCalledWith(
      42n,
      ENROLLMENT_BEFORE_DEADLINE.cohortId,
      ["active"],
      {},
    );
    expect(repo.findAttemptsSummary).not.toHaveBeenCalled();
    expect(repo.createSubmission).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("text-only, trước deadline -> INSERT submission, is_late=false, không gọi StorageService, emit submission.created", async () => {
    const { prisma, tx } = makePrisma();
    const repo = makeRepo({
      findAssignmentContext: jest.fn().mockResolvedValue(ASSIGNMENT),
      findActiveEnrollmentForAssignment: jest
        .fn()
        .mockResolvedValue(ENROLLMENT_BEFORE_DEADLINE),
      createSubmission: jest.fn().mockResolvedValue({
        id: 501n,
        attemptNo: 1,
        status: "submitted",
        isLate: false,
        submittedAt: new Date("2026-08-20T10:00:00.000Z"),
      }),
    });
    const storage = makeStorage();
    const outbox = makeOutbox();
    const service = new SubmissionsService(prisma, repo, storage, outbox, makeAudit());

    const result = await service.submitAssignment(
      21n,
      42n,
      { uploadIds: [], submissionText: "bài làm của em", externalUrl: null },
      "cid-1",
    );

    expect(result).toEqual({
      submissionId: "501",
      attemptNo: 1,
      status: "submitted",
      isLate: false,
      submittedAt: "2026-08-20T10:00:00.000Z",
    });
    expect(repo.createSubmission).toHaveBeenCalledWith(
      expect.objectContaining({
        enrollmentId: 5n,
        assignmentId: 21n,
        attemptNo: 1,
        submissionText: "bài làm của em",
        externalUrl: null,
        filesMeta: null,
        isLate: false,
      }),
      { tx },
    );
    expect(storage.attachUploadsToSubmission).not.toHaveBeenCalled();
    expect(outbox.emit).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        eventType: "submission.created",
        aggregateId: 501n,
        correlationId: "cid-1",
      }),
    );
    // CONTRACT-EVENT-01 (`docs/spec/10. SPEC-testing.md §6`): validate ĐÚNG args
    // THẬT mà `SubmissionsService.writeSubmission` (code thật, không phải
    // literal tự soạn) truyền vào `outbox.emit()` — đóng gap "chỉ kiểm
    // literal tự soạn" của review độc lập vòng 1 (2026-08-25).
    expect(() =>
      submissionCreatedEmitSchema.parse((outbox.emit as jest.Mock).mock.calls[0][1]),
    ).not.toThrow();
  });

  /**
   * D27 (`.ai/DR-web-hoc-vien-v1.md` §9, `.ai/PLAN-web-hoc-vien-H.md` Task H1) — nộp bài THÀNH
   * CÔNG xoá nháp của ĐÚNG `(enrollment, assignment)` TRONG CÙNG `tx`, SAU khi `createSubmission`
   * đã ghi (không phải trước — thứ tự này là điều review bar H1 đòi: "nộp thất bại giữ nháp" chỉ
   * đúng nếu xoá nháp đứng SAU mọi write có thể throw). Test đơn vị này khoá tham số + `tx` +
   * thứ tự gọi; ca "R2 báo thiếu file -> nháp còn" (throw TRƯỚC `createSubmission`) là integration
   * test thật trên Postgres (đọc lại row nháp), không phải mock.
   */
  it("D27 — writeSubmission xoá nháp ĐÚNG (enrollment, assignment) trong CÙNG tx, SAU khi createSubmission ghi xong", async () => {
    const { prisma, tx } = makePrisma();
    const callOrder: string[] = [];
    const repo = makeRepo({
      findAssignmentContext: jest.fn().mockResolvedValue(ASSIGNMENT),
      findActiveEnrollmentForAssignment: jest
        .fn()
        .mockResolvedValue(ENROLLMENT_BEFORE_DEADLINE),
      createSubmission: jest.fn().mockImplementation(async () => {
        callOrder.push("create-submission");
        return {
          id: 504n,
          attemptNo: 1,
          status: "submitted",
          isLate: false,
          submittedAt: new Date("2026-09-12T10:00:00.000Z"),
        };
      }),
      deleteDraft: jest.fn().mockImplementation(async () => {
        callOrder.push("delete-draft");
      }),
    });
    const service = new SubmissionsService(
      prisma,
      repo,
      makeStorage(),
      makeOutbox(),
      makeAudit(),
    );

    await service.submitAssignment(
      21n,
      42n,
      { uploadIds: [], submissionText: "xoá nháp sau khi nộp", externalUrl: null },
      undefined,
    );

    expect(repo.deleteDraft).toHaveBeenCalledWith(5n, 21n, { tx });
    // Mutation "xoá nháp trước khi ghi bài" đảo ngược thứ tự này ⇒ đỏ.
    expect(callOrder).toEqual(["create-submission", "delete-draft"]);
  });

  it("external_url-only (CONTRA-10 đóng, Panda duyệt B10) -> persist thật, không bị chặn", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findAssignmentContext: jest.fn().mockResolvedValue(ASSIGNMENT),
      findActiveEnrollmentForAssignment: jest
        .fn()
        .mockResolvedValue(ENROLLMENT_BEFORE_DEADLINE),
      createSubmission: jest.fn().mockResolvedValue({
        id: 502n,
        attemptNo: 1,
        status: "submitted",
        isLate: false,
        submittedAt: new Date(),
      }),
    });
    const service = new SubmissionsService(
      prisma,
      repo,
      makeStorage(),
      makeOutbox(),
      makeAudit(),
    );

    await service.submitAssignment(
      21n,
      42n,
      {
        uploadIds: [],
        submissionText: null,
        externalUrl: "https://docs.google.com/document/d/abc",
      },
      undefined,
    );

    expect(repo.createSubmission).toHaveBeenCalledWith(
      expect.objectContaining({
        externalUrl: "https://docs.google.com/document/d/abc",
        submissionText: null,
      }),
      expect.anything(),
    );
  });

  it("sau deadline -> is_late=true", async () => {
    const { prisma, tx } = makePrisma();
    const repo = makeRepo({
      findAssignmentContext: jest.fn().mockResolvedValue(ASSIGNMENT),
      findActiveEnrollmentForAssignment: jest
        .fn()
        .mockResolvedValue(ENROLLMENT_AFTER_DEADLINE),
      createSubmission: jest.fn().mockResolvedValue({
        id: 503n,
        attemptNo: 1,
        status: "submitted",
        isLate: true,
        submittedAt: new Date(),
      }),
    });
    const service = new SubmissionsService(
      prisma,
      repo,
      makeStorage(),
      makeOutbox(),
      makeAudit(),
    );

    await service.submitAssignment(
      21n,
      42n,
      { uploadIds: [], submissionText: "trễ hạn", externalUrl: null },
      undefined,
    );

    expect(repo.createSubmission).toHaveBeenCalledWith(
      expect.objectContaining({ isLate: true }),
      { tx },
    );
  });

  it("có upload verified -> build files_meta, gọi StorageService.attachUploadsToSubmission với đúng submissionId", async () => {
    const { prisma, tx } = makePrisma();
    const repo = makeRepo({
      findAssignmentContext: jest.fn().mockResolvedValue(ASSIGNMENT),
      findActiveEnrollmentForAssignment: jest
        .fn()
        .mockResolvedValue(ENROLLMENT_BEFORE_DEADLINE),
      findUploadsForVerification: jest
        .fn()
        .mockResolvedValue([VERIFIED_UPLOAD]),
      createSubmission: jest.fn().mockResolvedValue({
        id: 504n,
        attemptNo: 1,
        status: "submitted",
        isLate: false,
        submittedAt: new Date(),
      }),
    });
    const storage = makeStorage();
    const service = new SubmissionsService(
      prisma,
      repo,
      storage,
      makeOutbox(),
      makeAudit(),
    );

    await service.submitAssignment(
      21n,
      42n,
      {
        uploadIds: [VERIFIED_UPLOAD.uploadId],
        submissionText: null,
        externalUrl: null,
      },
      undefined,
    );

    expect(repo.createSubmission).toHaveBeenCalledWith(
      expect.objectContaining({
        filesMeta: {
          files: [
            {
              upload_id: VERIFIED_UPLOAD.uploadId,
              file_name: "bai-1.pdf",
              mime_type: "application/pdf",
              size_bytes: "204800",
              storage_key: "uploads/c12/u42/bai-1.pdf",
            },
          ],
        },
      }),
      { tx },
    );
    expect(storage.attachUploadsToSubmission).toHaveBeenCalledWith(tx, {
      uploadIds: [VERIFIED_UPLOAD.uploadId],
      userId: 42n,
      submissionId: 504n,
    });
  });

  it("assignment không tồn tại -> ASSIGNMENT_NOT_FOUND", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({ findAssignmentContext: jest.fn().mockResolvedValue(null) });
    const service = new SubmissionsService(
      prisma,
      repo,
      makeStorage(),
      makeOutbox(),
      makeAudit(),
    );

    await expect(
      service.submitAssignment(
        999n,
        42n,
        { uploadIds: [], submissionText: "x", externalUrl: null },
        undefined,
      ),
    ).rejects.toMatchObject({ code: "ASSIGNMENT_NOT_FOUND" });
  });

  it("không có enrollment active khớp curriculum_version -> NOT_ENROLLED", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findAssignmentContext: jest.fn().mockResolvedValue(ASSIGNMENT),
      findActiveEnrollmentForAssignment: jest.fn().mockResolvedValue(null),
    });
    const service = new SubmissionsService(
      prisma,
      repo,
      makeStorage(),
      makeOutbox(),
      makeAudit(),
    );

    await expect(
      service.submitAssignment(
        21n,
        42n,
        { uploadIds: [], submissionText: "x", externalUrl: null },
        undefined,
      ),
    ).rejects.toMatchObject({ code: "NOT_ENROLLED" });
  });

  it("bản đang chờ chấm, đã dùng lượt cuối -> nộp lại: CAS bản cũ sang superseded trong tx, bản mới cùng attempt_no", async () => {
    const { prisma, tx } = makePrisma();
    const callOrder: string[] = [];
    const pendingSummary = { attemptsCount: 3, rowsCount: 3, hasPendingReview: true, hasPassed: false, pending: { id: 900n, attemptNo: 3 } };
    const repo = makeRepo({
      findAssignmentContext: jest.fn().mockResolvedValue(ASSIGNMENT),
      findActiveEnrollmentForAssignment: jest
        .fn()
        .mockResolvedValue(ENROLLMENT_BEFORE_DEADLINE),
      findAttemptsSummary: jest.fn().mockResolvedValue(pendingSummary),
      lockAssignmentSubmissionDraft: jest.fn().mockImplementation(async () => {
        callOrder.push("lock");
      }),
      supersedeSubmissionCas: jest.fn().mockImplementation(async () => {
        callOrder.push("supersede");
        return 1;
      }),
      createSubmission: jest.fn().mockImplementation(async () => {
        callOrder.push("insert");
        return { id: 901n, attemptNo: 3, status: "submitted", isLate: false, submittedAt: new Date("2026-08-20T10:00:00.000Z") };
      }),
    });
    const service = new SubmissionsService(prisma, repo, makeStorage(), makeOutbox(), makeAudit());

    const result = await service.submitAssignment(
      21n,
      42n,
      { uploadIds: [], submissionText: "bản sửa", externalUrl: null },
      undefined,
    );

    expect(result.attemptNo).toBe(3);
    expect(callOrder.slice(0, 3)).toEqual(["lock", "supersede", "insert"]);
    expect(repo.supersedeSubmissionCas).toHaveBeenCalledWith(900n, { tx });
    expect(repo.createSubmission).toHaveBeenCalledWith(expect.objectContaining({ attemptNo: 3 }), { tx });
  });

  it("nộp lại thua CAS vì giảng viên vừa chấm needs_revision -> đọc lại, thành lượt mới", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findAssignmentContext: jest.fn().mockResolvedValue(ASSIGNMENT),
      findActiveEnrollmentForAssignment: jest
        .fn()
        .mockResolvedValue(ENROLLMENT_BEFORE_DEADLINE),
      findAttemptsSummary: jest
        .fn()
        .mockResolvedValueOnce({ attemptsCount: 1, rowsCount: 1, hasPendingReview: true, hasPassed: false, pending: { id: 900n, attemptNo: 1 } })
        .mockResolvedValueOnce({ attemptsCount: 1, rowsCount: 1, hasPendingReview: true, hasPassed: false, pending: { id: 900n, attemptNo: 1 } })
        .mockResolvedValueOnce({ attemptsCount: 1, rowsCount: 1, hasPendingReview: false, hasPassed: false, pending: null }),
      supersedeSubmissionCas: jest.fn().mockResolvedValue(0),
      createSubmission: jest.fn().mockResolvedValue({
        id: 902n, attemptNo: 2, status: "submitted", isLate: false, submittedAt: new Date("2026-08-20T10:00:00.000Z"),
      }),
    });
    const service = new SubmissionsService(prisma, repo, makeStorage(), makeOutbox(), makeAudit());

    await service.submitAssignment(21n, 42n, { uploadIds: [], submissionText: "x", externalUrl: null }, undefined);

    expect(repo.createSubmission).toHaveBeenCalledWith(expect.objectContaining({ attemptNo: 2 }), expect.anything());
  });

  it("nộp lại thua CAS và đã hết lượt -> MAX_ATTEMPTS_REACHED, không INSERT", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findAssignmentContext: jest.fn().mockResolvedValue(ASSIGNMENT),
      findActiveEnrollmentForAssignment: jest
        .fn()
        .mockResolvedValue(ENROLLMENT_BEFORE_DEADLINE),
      findAttemptsSummary: jest
        .fn()
        .mockResolvedValueOnce({ attemptsCount: 3, rowsCount: 3, hasPendingReview: true, hasPassed: false, pending: { id: 900n, attemptNo: 3 } })
        .mockResolvedValueOnce({ attemptsCount: 3, rowsCount: 3, hasPendingReview: true, hasPassed: false, pending: { id: 900n, attemptNo: 3 } })
        .mockResolvedValueOnce({ attemptsCount: 3, rowsCount: 3, hasPendingReview: false, hasPassed: false, pending: null }),
      supersedeSubmissionCas: jest.fn().mockResolvedValue(0),
    });
    const service = new SubmissionsService(prisma, repo, makeStorage(), makeOutbox(), makeAudit());

    await expect(
      service.submitAssignment(21n, 42n, { uploadIds: [], submissionText: "x", externalUrl: null }, undefined),
    ).rejects.toMatchObject({ code: "MAX_ATTEMPTS_REACHED" });
    expect(repo.createSubmission).not.toHaveBeenCalled();
  });

  it("attemptsCount >= maxAttempts -> MAX_ATTEMPTS_REACHED", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findAssignmentContext: jest.fn().mockResolvedValue(ASSIGNMENT),
      findActiveEnrollmentForAssignment: jest
        .fn()
        .mockResolvedValue(ENROLLMENT_BEFORE_DEADLINE),
      findAttemptsSummary: jest
        .fn()
        .mockResolvedValue({ attemptsCount: 3, rowsCount: 3, hasPendingReview: false, hasPassed: false, pending: null }),
    });
    const service = new SubmissionsService(
      prisma,
      repo,
      makeStorage(),
      makeOutbox(),
      makeAudit(),
    );

    await expect(
      service.submitAssignment(
        21n,
        42n,
        { uploadIds: [], submissionText: "x", externalUrl: null },
        undefined,
      ),
    ).rejects.toMatchObject({ code: "MAX_ATTEMPTS_REACHED" });
  });

  it("upload sai chủ (foreign) -> UPLOAD_INTENT_UNVERIFIED, không phân biệt lý do (SUB-IDOR-01)", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findAssignmentContext: jest.fn().mockResolvedValue(ASSIGNMENT),
      findActiveEnrollmentForAssignment: jest
        .fn()
        .mockResolvedValue(ENROLLMENT_BEFORE_DEADLINE),
      findUploadsForVerification: jest
        .fn()
        .mockResolvedValue([{ ...VERIFIED_UPLOAD, userId: 999n }]),
    });
    const service = new SubmissionsService(
      prisma,
      repo,
      makeStorage(),
      makeOutbox(),
      makeAudit(),
    );

    await expect(
      service.submitAssignment(
        21n,
        42n,
        {
          uploadIds: [VERIFIED_UPLOAD.uploadId],
          submissionText: null,
          externalUrl: null,
        },
        undefined,
      ),
    ).rejects.toMatchObject({ code: "UPLOAD_INTENT_UNVERIFIED" });
  });

  /**
   * Remediation (review job 71c3c8fecca4 trên `3f6f445`, finding "Important") — Plan T3 Verification
   * đòi "vé của người khác/bài khác/lớp khác ⇒ từ chối"; bản trước chỉ có ca "người khác" (test
   * trên) và "lớp khác" (`cohort-scoped-submission.integration.spec.ts`) — thiếu ca "BÀI KHÁC": vé
   * xin cho assignment X đem nộp vào assignment Y. Cùng mã gộp `UPLOAD_INTENT_UNVERIFIED`, cùng lý
   * do SUB-IDOR-01 (không phân biệt lý do "vé không hợp lệ" với client).
   */
  it("upload đúng chủ nhưng xin cho assignment KHÁC (vé của assignmentId 21n, nộp vào assignmentId 22n) -> UPLOAD_INTENT_UNVERIFIED", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findAssignmentContext: jest.fn().mockResolvedValue({ ...ASSIGNMENT, id: 22n }),
      findActiveEnrollmentForAssignment: jest
        .fn()
        .mockResolvedValue(ENROLLMENT_BEFORE_DEADLINE),
      findUploadsForVerification: jest
        .fn()
        .mockResolvedValue([VERIFIED_UPLOAD]), // VERIFIED_UPLOAD.assignmentId === 21n
    });
    const service = new SubmissionsService(
      prisma,
      repo,
      makeStorage(),
      makeOutbox(),
      makeAudit(),
    );

    await expect(
      service.submitAssignment(
        22n, // nộp vào assignment KHÁC với assignment vé được cấp cho (21n)
        42n,
        {
          uploadIds: [VERIFIED_UPLOAD.uploadId],
          submissionText: null,
          externalUrl: null,
        },
        undefined,
      ),
    ).rejects.toMatchObject({ code: "UPLOAD_INTENT_UNVERIFIED" });
  });

  /**
   * D21 (`.ai/DR-web-hoc-vien-v1.md` §8, Plan G task 3) THAY hành vi test này: bản TRƯỚC D21 kỳ
   * vọng `status='uploaded'` bị từ chối (chờ ai đó flip `verified` — giả định sai của D5, không
   * ai từng làm việc đó). D21 SỬA: vé `pending`/`uploaded`/`verified` đều CHẤP NHẬN được, miễn R2
   * HEAD xác nhận đúng file (`makeStorage()` mặc định đã khớp `VERIFIED_UPLOAD`) — đây chính là
   * ca "xác nhận file lúc nộp bài" mà D21 sinh ra để thay giả định cũ.
   */
  it("D21 — upload đúng chủ, status='uploaded' (chưa ai flip 'verified'), R2 HEAD xác nhận đúng file -> ĐƯỢC nộp", async () => {
    const { prisma, tx } = makePrisma();
    const repo = makeRepo({
      findAssignmentContext: jest.fn().mockResolvedValue(ASSIGNMENT),
      findActiveEnrollmentForAssignment: jest
        .fn()
        .mockResolvedValue(ENROLLMENT_BEFORE_DEADLINE),
      findUploadsForVerification: jest
        .fn()
        .mockResolvedValue([{ ...VERIFIED_UPLOAD, status: "uploaded" }]),
      createSubmission: jest.fn().mockResolvedValue({
        id: 505n,
        attemptNo: 1,
        status: "submitted",
        isLate: false,
        submittedAt: new Date(),
      }),
    });
    const storage = makeStorage();
    const service = new SubmissionsService(
      prisma,
      repo,
      storage,
      makeOutbox(),
      makeAudit(),
    );

    const result = await service.submitAssignment(
      21n,
      42n,
      {
        uploadIds: [VERIFIED_UPLOAD.uploadId],
        submissionText: null,
        externalUrl: null,
      },
      undefined,
    );

    expect(result.status).toBe("submitted");
    expect(storage.attachUploadsToSubmission).toHaveBeenCalledWith(tx, {
      uploadIds: [VERIFIED_UPLOAD.uploadId],
      userId: 42n,
      submissionId: 505n,
    });
  });

  it("D21 — upload status='attached' (đã dùng cho submission khác) -> UPLOAD_INTENT_UNVERIFIED, KHÔNG gọi R2", async () => {
    const { prisma } = makePrisma();
    const storage = makeStorage();
    const repo = makeRepo({
      findAssignmentContext: jest.fn().mockResolvedValue(ASSIGNMENT),
      findActiveEnrollmentForAssignment: jest
        .fn()
        .mockResolvedValue(ENROLLMENT_BEFORE_DEADLINE),
      findUploadsForVerification: jest
        .fn()
        .mockResolvedValue([{ ...VERIFIED_UPLOAD, status: "attached" }]),
    });
    const service = new SubmissionsService(
      prisma,
      repo,
      storage,
      makeOutbox(),
      makeAudit(),
    );

    await expect(
      service.submitAssignment(
        21n,
        42n,
        {
          uploadIds: [VERIFIED_UPLOAD.uploadId],
          submissionText: null,
          externalUrl: null,
        },
        undefined,
      ),
    ).rejects.toMatchObject({ code: "UPLOAD_INTENT_UNVERIFIED" });
    expect(storage.headObject).not.toHaveBeenCalled();
  });

  it("D21 — upload status='rejected' -> UPLOAD_INTENT_UNVERIFIED, KHÔNG gọi R2", async () => {
    const { prisma } = makePrisma();
    const storage = makeStorage();
    const repo = makeRepo({
      findAssignmentContext: jest.fn().mockResolvedValue(ASSIGNMENT),
      findActiveEnrollmentForAssignment: jest
        .fn()
        .mockResolvedValue(ENROLLMENT_BEFORE_DEADLINE),
      findUploadsForVerification: jest
        .fn()
        .mockResolvedValue([{ ...VERIFIED_UPLOAD, status: "rejected" }]),
    });
    const service = new SubmissionsService(
      prisma,
      repo,
      storage,
      makeOutbox(),
      makeAudit(),
    );

    await expect(
      service.submitAssignment(
        21n,
        42n,
        {
          uploadIds: [VERIFIED_UPLOAD.uploadId],
          submissionText: null,
          externalUrl: null,
        },
        undefined,
      ),
    ).rejects.toMatchObject({ code: "UPLOAD_INTENT_UNVERIFIED" });
    expect(storage.headObject).not.toHaveBeenCalled();
  });

  /**
   * D21 — bốn ca R2 HEAD, mutation target đúng nguyên văn dispatch ("bỏ kiểm dung lượng / bỏ HEAD
   * ⇒ đỏ"): mỗi test dưới đây tự đứng vững nếu tắt riêng lẻ MỘT điều kiện trong
   * `verifyUploadedFileOnStorage` (bỏ hẳn lời gọi HEAD ⇒ ca "object thiếu" xanh SAI; bỏ so sánh
   * `expectedSizeBytes` ⇒ ca "sai dung lượng" xanh SAI; bỏ so sánh `expectedMime` ⇒ ca "sai loại"
   * xanh SAI).
   */
  describe("D21 — xác nhận file thật trên R2 lúc nộp (SubmissionsService.verifyUploadedFileOnStorage)", () => {
    it("R2 HEAD báo KHÔNG có object (trả null) -> FILE_NOT_VERIFIED_ON_STORAGE, KHÔNG tạo submission, KHÔNG attach", async () => {
      const { prisma } = makePrisma();
      const repo = makeRepo({
        findAssignmentContext: jest.fn().mockResolvedValue(ASSIGNMENT),
        findActiveEnrollmentForAssignment: jest
          .fn()
          .mockResolvedValue(ENROLLMENT_BEFORE_DEADLINE),
        findUploadsForVerification: jest.fn().mockResolvedValue([VERIFIED_UPLOAD]),
      });
      const storage = makeStorage({ headObject: jest.fn().mockResolvedValue(null) });
      const service = new SubmissionsService(
        prisma,
        repo,
        storage,
        makeOutbox(),
        makeAudit(),
      );

      await expect(
        service.submitAssignment(
          21n,
          42n,
          { uploadIds: [VERIFIED_UPLOAD.uploadId], submissionText: null, externalUrl: null },
          undefined,
        ),
      ).rejects.toMatchObject({ code: "FILE_NOT_VERIFIED_ON_STORAGE" });
      expect(repo.createSubmission).not.toHaveBeenCalled();
      expect(storage.attachUploadsToSubmission).not.toHaveBeenCalled();
    });

    it("R2 HEAD trả dung lượng thật KHÁC expected_size_bytes -> FILE_NOT_VERIFIED_ON_STORAGE", async () => {
      const { prisma } = makePrisma();
      const repo = makeRepo({
        findAssignmentContext: jest.fn().mockResolvedValue(ASSIGNMENT),
        findActiveEnrollmentForAssignment: jest
          .fn()
          .mockResolvedValue(ENROLLMENT_BEFORE_DEADLINE),
        findUploadsForVerification: jest.fn().mockResolvedValue([VERIFIED_UPLOAD]),
      });
      const storage = makeStorage({
        headObject: jest
          .fn()
          .mockResolvedValue({ sizeBytes: 1, contentType: "application/pdf" }),
      });
      const service = new SubmissionsService(
        prisma,
        repo,
        storage,
        makeOutbox(),
        makeAudit(),
      );

      await expect(
        service.submitAssignment(
          21n,
          42n,
          { uploadIds: [VERIFIED_UPLOAD.uploadId], submissionText: null, externalUrl: null },
          undefined,
        ),
      ).rejects.toMatchObject({ code: "FILE_NOT_VERIFIED_ON_STORAGE" });
      expect(repo.createSubmission).not.toHaveBeenCalled();
    });

    it("R2 HEAD trả Content-Type KHÁC expected_mime -> FILE_NOT_VERIFIED_ON_STORAGE", async () => {
      const { prisma } = makePrisma();
      const repo = makeRepo({
        findAssignmentContext: jest.fn().mockResolvedValue(ASSIGNMENT),
        findActiveEnrollmentForAssignment: jest
          .fn()
          .mockResolvedValue(ENROLLMENT_BEFORE_DEADLINE),
        findUploadsForVerification: jest.fn().mockResolvedValue([VERIFIED_UPLOAD]),
      });
      const storage = makeStorage({
        headObject: jest
          .fn()
          .mockResolvedValue({ sizeBytes: 204800, contentType: "application/zip" }),
      });
      const service = new SubmissionsService(
        prisma,
        repo,
        storage,
        makeOutbox(),
        makeAudit(),
      );

      await expect(
        service.submitAssignment(
          21n,
          42n,
          { uploadIds: [VERIFIED_UPLOAD.uploadId], submissionText: null, externalUrl: null },
          undefined,
        ),
      ).rejects.toMatchObject({ code: "FILE_NOT_VERIFIED_ON_STORAGE" });
      expect(repo.createSubmission).not.toHaveBeenCalled();
    });

    it("R2 HEAD KHÔNG trả Content-Type (null) -> KHÔNG so khớp mime, vẫn ĐƯỢC nộp (D21: \"nếu R2 trả\")", async () => {
      const { prisma } = makePrisma();
      const repo = makeRepo({
        findAssignmentContext: jest.fn().mockResolvedValue(ASSIGNMENT),
        findActiveEnrollmentForAssignment: jest
          .fn()
          .mockResolvedValue(ENROLLMENT_BEFORE_DEADLINE),
        findUploadsForVerification: jest.fn().mockResolvedValue([VERIFIED_UPLOAD]),
        createSubmission: jest.fn().mockResolvedValue({
          id: 506n,
          attemptNo: 1,
          status: "submitted",
          isLate: false,
          submittedAt: new Date(),
        }),
      });
      const storage = makeStorage({
        headObject: jest
          .fn()
          .mockResolvedValue({ sizeBytes: 204800, contentType: null }),
      });
      const service = new SubmissionsService(
        prisma,
        repo,
        storage,
        makeOutbox(),
        makeAudit(),
      );

      const result = await service.submitAssignment(
        21n,
        42n,
        { uploadIds: [VERIFIED_UPLOAD.uploadId], submissionText: null, externalUrl: null },
        undefined,
      );
      expect(result.status).toBe("submitted");
    });

    it("R2 HEAD ném lỗi mạng -> 503 UPSTREAM_UNAVAILABLE, KHÔNG tạo submission, vé KHÔNG bị đụng tới", async () => {
      const { prisma } = makePrisma();
      const repo = makeRepo({
        findAssignmentContext: jest.fn().mockResolvedValue(ASSIGNMENT),
        findActiveEnrollmentForAssignment: jest
          .fn()
          .mockResolvedValue(ENROLLMENT_BEFORE_DEADLINE),
        findUploadsForVerification: jest.fn().mockResolvedValue([VERIFIED_UPLOAD]),
      });
      const storage = makeStorage({
        headObject: jest.fn().mockRejectedValue(new Error("ETIMEDOUT: R2 unreachable")),
      });
      const service = new SubmissionsService(
        prisma,
        repo,
        storage,
        makeOutbox(),
        makeAudit(),
      );

      await expect(
        service.submitAssignment(
          21n,
          42n,
          { uploadIds: [VERIFIED_UPLOAD.uploadId], submissionText: null, externalUrl: null },
          undefined,
        ),
      ).rejects.toMatchObject({ code: "UPSTREAM_UNAVAILABLE" });
      expect(repo.createSubmission).not.toHaveBeenCalled();
      expect(storage.attachUploadsToSubmission).not.toHaveBeenCalled();
    });

    /**
     * Control ruling (`.dely-dispatch/prompt-G-T3.md`) — route Web PHẢI gọi R2 TRƯỚC KHI mở
     * transaction ghi ("không giữ khoá dòng trong lúc chờ mạng"). Test bằng THỨ TỰ lời gọi thật:
     * `prisma.$transaction` (đại diện transaction ghi) phải CHƯA được gọi tại thời điểm
     * `storage.headObject` chạy.
     */
    it("route Web: R2 HEAD chạy TRƯỚC khi prisma.$transaction mở (Control ruling D21)", async () => {
      const { prisma } = makePrisma();
      const callOrder: string[] = [];
      (prisma.$transaction as jest.Mock).mockImplementation(
        async (fn: (tx: unknown) => Promise<unknown>) => {
          callOrder.push("transaction-open");
          return fn(makeProgressTx("fake-tx"));
        },
      );
      const repo = makeRepo({
        findAssignmentContext: jest.fn().mockResolvedValue(ASSIGNMENT),
        findActiveEnrollmentForAssignment: jest
          .fn()
          .mockResolvedValue(ENROLLMENT_BEFORE_DEADLINE),
        findUploadsForVerification: jest.fn().mockResolvedValue([VERIFIED_UPLOAD]),
        createSubmission: jest.fn().mockResolvedValue({
          id: 507n,
          attemptNo: 1,
          status: "submitted",
          isLate: false,
          submittedAt: new Date(),
        }),
      });
      const storage = makeStorage({
        headObject: jest.fn().mockImplementation(async () => {
          callOrder.push("head-object");
          return { sizeBytes: 204800, contentType: "application/pdf" };
        }),
      });
      const service = new SubmissionsService(
        prisma,
        repo,
        storage,
        makeOutbox(),
        makeAudit(),
      );

      await service.submitAssignment(
        21n,
        42n,
        { uploadIds: [VERIFIED_UPLOAD.uploadId], submissionText: null, externalUrl: null },
        undefined,
      );

      expect(callOrder).toEqual(["head-object", "transaction-open"]);
    });
  });

  it("upload đúng chủ, verified, nhưng đã hết hạn -> UPLOAD_INTENT_EXPIRED", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findAssignmentContext: jest.fn().mockResolvedValue(ASSIGNMENT),
      findActiveEnrollmentForAssignment: jest
        .fn()
        .mockResolvedValue(ENROLLMENT_BEFORE_DEADLINE),
      findUploadsForVerification: jest
        .fn()
        .mockResolvedValue([{ ...VERIFIED_UPLOAD, expiresAt: DEADLINE_IN_PAST }]),
    });
    const service = new SubmissionsService(
      prisma,
      repo,
      makeStorage(),
      makeOutbox(),
      makeAudit(),
    );

    await expect(
      service.submitAssignment(
        21n,
        42n,
        {
          uploadIds: [VERIFIED_UPLOAD.uploadId],
          submissionText: null,
          externalUrl: null,
        },
        undefined,
      ),
    ).rejects.toMatchObject({ code: "UPLOAD_INTENT_EXPIRED" });
  });

  it("race: unique violation (P2002) khi INSERT assignment_submissions (2 request cùng attemptNo) -> SUBMISSION_PENDING_REVIEW", async () => {
    const p2002 = new Prisma.PrismaClientKnownRequestError(
      "unique violation",
      { code: "P2002", clientVersion: "6.19.3" },
    );
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findAssignmentContext: jest.fn().mockResolvedValue(ASSIGNMENT),
      findActiveEnrollmentForAssignment: jest
        .fn()
        .mockResolvedValue(ENROLLMENT_BEFORE_DEADLINE),
      createSubmission: jest.fn().mockRejectedValue(p2002),
    });
    const service = new SubmissionsService(
      prisma,
      repo,
      makeStorage(),
      makeOutbox(),
      makeAudit(),
    );

    await expect(
      service.submitAssignment(
        21n,
        42n,
        { uploadIds: [], submissionText: "x", externalUrl: null },
        undefined,
      ),
    ).rejects.toMatchObject({ code: "SUBMISSION_PENDING_REVIEW" });
  });
});

describe("SubmissionsService.reviewSubmission", () => {
  const SUBMITTED: SubmissionForReviewRecord = {
    id: 501n,
    status: "submitted",
    enrollmentId: 5n,
    lessonId: 7n,
  };

  it("trainer được gán cohort, submission 'submitted' -> INSERT review, CAS update status, emit submission.reviewed", async () => {
    const { prisma, tx } = makePrisma();
    const repo = makeRepo({
      findSubmissionForReview: jest.fn().mockResolvedValue(SUBMITTED),
    });
    const outbox = makeOutbox();
    const service = new SubmissionsService(
      prisma,
      repo,
      makeStorage(),
      outbox,
      makeAudit(),
    );

    const result = await service.reviewSubmission(
      501n,
      77n,
      {
        status: "passed",
        feedbackText: "Làm tốt lắm!",
        score: new Prisma.Decimal("9.50"),
      },
      AUDIT_CTX,
      "cid-2",
    );

    expect(result).toEqual({ id: "501", status: "passed" });
    expect(repo.createReview).toHaveBeenCalledWith(
      expect.objectContaining({
        submissionId: 501n,
        reviewerId: 77n,
        status: "passed",
        feedbackText: "Làm tốt lắm!",
      }),
      { tx },
    );
    expect(repo.updateSubmissionStatusCas).toHaveBeenCalledWith(
      501n,
      "passed",
      { tx },
    );
    expect(outbox.emit).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        eventType: "submission.reviewed",
        aggregateId: 501n,
        correlationId: "cid-2",
        payload: expect.objectContaining({
          submission_id: "501",
          review_id: "800",
          status: "passed",
          score: "9.50",
          reviewer_id: "77",
        }),
      }),
    );
    // CONTRACT-EVENT-02 — xem comment CONTRACT-EVENT-01 phía trên.
    expect(() =>
      submissionReviewedEmitSchema.parse((outbox.emit as jest.Mock).mock.calls[0][1]),
    ).not.toThrow();
  });

  it("predicate §12.3 0 row (không tồn tại hoặc không được gán) -> NOT_ASSIGNED", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findSubmissionForReview: jest.fn().mockResolvedValue(null),
    });
    const service = new SubmissionsService(
      prisma,
      repo,
      makeStorage(),
      makeOutbox(),
      makeAudit(),
    );

    await expect(
      service.reviewSubmission(
        999n,
        77n,
        { status: "passed", feedbackText: "x", score: null },
        AUDIT_CTX,
        undefined,
      ),
    ).rejects.toMatchObject({ code: "NOT_ASSIGNED" });
  });

  it("submission không còn status='submitted' -> SUBMISSION_ALREADY_REVIEWED", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findSubmissionForReview: jest
        .fn()
        .mockResolvedValue({ ...SUBMITTED, status: "passed" }),
    });
    const service = new SubmissionsService(
      prisma,
      repo,
      makeStorage(),
      makeOutbox(),
      makeAudit(),
    );

    await expect(
      service.reviewSubmission(
        501n,
        77n,
        { status: "needs_revision", feedbackText: "x", score: null },
        AUDIT_CTX,
        undefined,
      ),
    ).rejects.toMatchObject({ code: "SUBMISSION_ALREADY_REVIEWED" });
  });

  it("race: unique violation (P2002) khi INSERT submission_reviews -> SUBMISSION_ALREADY_REVIEWED", async () => {
    const p2002 = new Prisma.PrismaClientKnownRequestError(
      "unique violation",
      { code: "P2002", clientVersion: "6.19.3" },
    );
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findSubmissionForReview: jest.fn().mockResolvedValue(SUBMITTED),
      createReview: jest.fn().mockRejectedValue(p2002),
    });
    const service = new SubmissionsService(
      prisma,
      repo,
      makeStorage(),
      makeOutbox(),
      makeAudit(),
    );

    await expect(
      service.reviewSubmission(
        501n,
        77n,
        { status: "passed", feedbackText: "x", score: null },
        AUDIT_CTX,
        undefined,
      ),
    ).rejects.toMatchObject({ code: "SUBMISSION_ALREADY_REVIEWED" });
  });

  it("race: CAS UPDATE affected 0 -> SUBMISSION_ALREADY_REVIEWED", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findSubmissionForReview: jest.fn().mockResolvedValue(SUBMITTED),
      updateSubmissionStatusCas: jest.fn().mockResolvedValue(0),
    });
    const service = new SubmissionsService(
      prisma,
      repo,
      makeStorage(),
      makeOutbox(),
      makeAudit(),
    );

    await expect(
      service.reviewSubmission(
        501n,
        77n,
        { status: "passed", feedbackText: "x", score: null },
        AUDIT_CTX,
        undefined,
      ),
    ).rejects.toMatchObject({ code: "SUBMISSION_ALREADY_REVIEWED" });
  });
});

/**
 * Phase 3 lô 3b — audit trail (`docs/spec/08. SPEC-security.md` §7.3/§7.4,
 * `.ai/PLAN-audit-trail-phase3.md` §3). Cùng pattern
 * `curriculum.service.spec.ts` (SEC-AUDIT-01, lô 3a).
 */
describe("SubmissionsService audit trail (SEC-AUDIT-01/02)", () => {
  const SUBMITTED: SubmissionForReviewRecord = {
    id: 501n,
    status: "submitted",
    enrollmentId: 5n,
    lessonId: 7n,
  };

  it("reviewSubmission -> đúng 1 row audit, action/resource_type khớp hằng số", async () => {
    const { prisma, tx } = makePrisma();
    const audit = makeAudit();
    const repo = makeRepo({
      findSubmissionForReview: jest.fn().mockResolvedValue(SUBMITTED),
    });
    const service = new SubmissionsService(
      prisma,
      repo,
      makeStorage(),
      makeOutbox(),
      audit,
    );

    await service.reviewSubmission(
      501n,
      77n,
      { status: "passed", feedbackText: "Làm tốt lắm!", score: null },
      AUDIT_CTX,
      "cid-2",
    );

    expect(audit.write).toHaveBeenCalledTimes(1);
    expect(audit.write).toHaveBeenCalledWith(tx, {
      actorId: 77n,
      kenh: "web",
      action: "web.assignment_submission.review",
      resourceType: "assignment_submission",
      resourceId: 501n,
      beforeState: { status: "submitted" },
      afterState: { status: "passed" },
      reason: "Làm tốt lắm!",
      ipAddress: "203.0.113.7",
      userAgent: "Mozilla/5.0 (jest)",
    });
  });

  it("reviewSubmission command fail (NOT_ASSIGNED) -> 0 row audit", async () => {
    const { prisma } = makePrisma();
    const audit = makeAudit();
    const repo = makeRepo({
      findSubmissionForReview: jest.fn().mockResolvedValue(null),
    });
    const service = new SubmissionsService(
      prisma,
      repo,
      makeStorage(),
      makeOutbox(),
      audit,
    );

    await expect(
      service.reviewSubmission(
        999n,
        77n,
        { status: "passed", feedbackText: "x", score: null },
        AUDIT_CTX,
      ),
    ).rejects.toMatchObject({ code: "NOT_ASSIGNED" });
    expect(audit.write).not.toHaveBeenCalled();
  });

  it("SEC-AUDIT-02: student submitAssignment (self-service) KHÔNG ghi audit_logs", async () => {
    const { prisma } = makePrisma();
    const audit = makeAudit();
    const repo = makeRepo({
      findAssignmentContext: jest.fn().mockResolvedValue(ASSIGNMENT),
      findActiveEnrollmentForAssignment: jest
        .fn()
        .mockResolvedValue(ENROLLMENT_BEFORE_DEADLINE),
      createSubmission: jest.fn().mockResolvedValue({
        id: 501n,
        attemptNo: 1,
        status: "submitted",
        isLate: false,
        submittedAt: new Date(),
      }),
    });
    const service = new SubmissionsService(
      prisma,
      repo,
      makeStorage(),
      makeOutbox(),
      audit,
    );

    await service.submitAssignment(
      21n,
      42n,
      { uploadIds: [], submissionText: "bài làm", externalUrl: null },
      undefined,
    );

    expect(audit.write).not.toHaveBeenCalled();
  });
});

/**
 * D23 (`.ai/DR-web-hoc-vien-v1.md` §8, `.ai/PLAN-web-hoc-vien-G.md` task 4, sửa 12/09/2026) —
 * `submitAssignmentInTx` (hàm gộp đọc+HEAD+ghi trong MỘT `tx`, dùng cho bot) đã bị XOÁ. Bot
 * (`BotGatewayIngressService.submitAssignmentViaBot`) giờ gọi hai hàm PUBLIC tách rời theo ranh
 * giới transaction — CHÍNH XÁC như route Web: `resolveSubmissionContext` (đọc + HEAD R2, KHÔNG
 * tx, luôn đọc bằng `this.prisma` thẳng) rồi `writeSubmission(tx, ...)` (ghi, nhận `tx` từ
 * ngoài). Bộ test dưới gọi trực tiếp hai hàm đó, mô phỏng ĐÚNG thứ tự
 * `BotGatewayIngressService.submitAssignmentViaBot` dùng (resolve TRƯỚC khi ingress mở
 * `this.prisma.$transaction`, write TRONG transaction đó).
 */
describe("SubmissionsService.resolveSubmissionContext + writeSubmission (bot path, D23 — hai bước tách tx)", () => {
  it("resolveSubmissionContext (KHÔNG tx) rồi writeSubmission(tx TỪ NGOÀI) — chạy TRỌN business logic giống submitAssignment", async () => {
    const { prisma } = makePrisma();
    const externalTx = makeProgressTx("external-tx-from-bot-gateway");
    const repo = makeRepo({
      findAssignmentContext: jest.fn().mockResolvedValue(ASSIGNMENT),
      findActiveEnrollmentForAssignment: jest
        .fn()
        .mockResolvedValue(ENROLLMENT_BEFORE_DEADLINE),
      createSubmission: jest.fn().mockResolvedValue({
        id: 501n,
        attemptNo: 1,
        status: "submitted",
        isLate: false,
        submittedAt: new Date("2026-08-21T09:00:00.000Z"),
      }),
    });
    const outbox = makeOutbox();
    const service = new SubmissionsService(
      prisma,
      repo,
      makeStorage(),
      outbox,
      makeAudit(),
    );

    const input = { uploadIds: [], submissionText: "bài làm", externalUrl: null };
    const resolved = await service.resolveSubmissionContext(21n, 42n, input);
    const result = await service.writeSubmission(
      externalTx as never,
      21n,
      42n,
      input,
      "corr-1",
      resolved,
    );

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(result).toEqual({
      submissionId: "501",
      attemptNo: 1,
      status: "submitted",
      isLate: false,
      submittedAt: "2026-08-21T09:00:00.000Z",
    });
    // resolveSubmissionContext KHÔNG BAO GIỜ nhận tx — đọc bằng `ctx = {}` (D23: không giữ khoá
    // dòng nào trong lúc chờ mạng, kể cả trên đường bot).
    expect(repo.findAssignmentContext).toHaveBeenCalledWith(21n, {});
    // writeSubmission dùng ĐÚNG `externalTx` truyền vào (không phải tx nội bộ nào khác) — chứng
    // minh transaction thật sự do CALLER (bot-gateway) sở hữu, không phải service tự mở.
    expect(outbox.emit).toHaveBeenCalledWith(
      externalTx,
      expect.objectContaining({ eventType: "submission.created" }),
    );
  });

  it("assignment không tồn tại -> resolveSubmissionContext throw ASSIGNMENT_NOT_FOUND (cùng lỗi với submitAssignment), KHÔNG cần tx nào", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findAssignmentContext: jest.fn().mockResolvedValue(null),
    });
    const service = new SubmissionsService(
      prisma,
      repo,
      makeStorage(),
      makeOutbox(),
      makeAudit(),
    );

    await expect(
      service.resolveSubmissionContext(999n, 42n, {
        uploadIds: [],
        submissionText: "x",
        externalUrl: null,
      }),
    ).rejects.toMatchObject({ code: "ASSIGNMENT_NOT_FOUND" });
  });

  /**
   * D21/D23 (Acceptance row "Bot hưởng cùng sửa đổi") — đường Bot gọi CHÍNH
   * `verifyUploads`/`verifyUploadedFileOnStorage` DÙNG CHUNG với Web (không có bản sao riêng) —
   * hai test dưới khoá: (1) HEAD chạy TRONG `resolveSubmissionContext`, HOÀN TẤT TRƯỚC KHI
   * `writeSubmission` (write) được GỌI — hai lời gọi hàm TÁCH RỜI, không phải thứ tự bên trong
   * một `tx` như bản trước D23, (2) HEAD hỏng ⇒ `resolveSubmissionContext` từ chối CÙNG mã
   * `FILE_NOT_VERIFIED_ON_STORAGE` như Web, KHÔNG BAO GIỜ tới được `writeSubmission`/tạo submission
   * trên đường Bot.
   */
  it("D23 — R2 HEAD chạy TRONG resolveSubmissionContext, HOÀN TẤT TRƯỚC KHI writeSubmission được gọi; cùng mã lỗi với Web khi HEAD hỏng", async () => {
    const { prisma } = makePrisma();
    const externalTx = makeProgressTx("external-tx-from-bot-gateway");
    const callOrder: string[] = [];
    const repo = makeRepo({
      findAssignmentContext: jest.fn().mockResolvedValue(ASSIGNMENT),
      findActiveEnrollmentForAssignment: jest
        .fn()
        .mockResolvedValue(ENROLLMENT_BEFORE_DEADLINE),
      findUploadsForVerification: jest.fn().mockResolvedValue([VERIFIED_UPLOAD]),
      createSubmission: jest.fn().mockImplementation(async () => {
        callOrder.push("create-submission");
        return {
          id: 508n,
          attemptNo: 1,
          status: "submitted",
          isLate: false,
          submittedAt: new Date(),
        };
      }),
    });
    const storage = makeStorage({
      headObject: jest.fn().mockImplementation(async () => {
        callOrder.push("head-object");
        return { sizeBytes: 204800, contentType: "application/pdf" };
      }),
    });
    const service = new SubmissionsService(
      prisma,
      repo,
      storage,
      makeOutbox(),
      makeAudit(),
    );

    const input = {
      uploadIds: [VERIFIED_UPLOAD.uploadId],
      submissionText: null,
      externalUrl: null,
    };
    const resolved = await service.resolveSubmissionContext(21n, 42n, input);
    // HEAD đã chạy XONG khi resolve trả về — TRƯỚC KHI writeSubmission được gọi lần nào.
    expect(callOrder).toEqual(["head-object"]);
    await service.writeSubmission(externalTx as never, 21n, 42n, input, undefined, resolved);

    expect(callOrder).toEqual(["head-object", "create-submission"]);

    // HEAD hỏng trên đường Bot -> CÙNG mã lỗi Web dùng, không phải một nhánh riêng — và không bao
    // giờ tới được write (vì `resolveSubmissionContext` throw trước khi caller có `resolved` để
    // truyền vào `writeSubmission`).
    const repoWithBadHead = makeRepo({
      findAssignmentContext: jest.fn().mockResolvedValue(ASSIGNMENT),
      findActiveEnrollmentForAssignment: jest
        .fn()
        .mockResolvedValue(ENROLLMENT_BEFORE_DEADLINE),
      findUploadsForVerification: jest.fn().mockResolvedValue([VERIFIED_UPLOAD]),
    });
    const storageWithBadHead = makeStorage({ headObject: jest.fn().mockResolvedValue(null) });
    const serviceWithBadHead = new SubmissionsService(
      prisma,
      repoWithBadHead,
      storageWithBadHead,
      makeOutbox(),
      makeAudit(),
    );

    await expect(
      serviceWithBadHead.resolveSubmissionContext(21n, 42n, input),
    ).rejects.toMatchObject({ code: "FILE_NOT_VERIFIED_ON_STORAGE" });
    expect(repoWithBadHead.createSubmission).not.toHaveBeenCalled();
  });
});

describe("SubmissionsService.getOpenAssignments", () => {
  it("repo trả null (cohortId khác null, user không có enrollment active) -> throw NOT_ENROLLED", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findOpenAssignmentsForUser: jest.fn().mockResolvedValue(null),
    });
    const service = new SubmissionsService(
      prisma,
      repo,
      makeStorage(),
      makeOutbox(),
      makeAudit(),
    );

    await expect(
      service.getOpenAssignments(42n, 7n),
    ).rejects.toMatchObject({ code: "NOT_ENROLLED" });
  });

  it("hợp lệ -> map snake_case DTO, is_overdue chỉ true khi chưa nộp và đã qua hạn", async () => {
    const { prisma } = makePrisma();
    const PAST_DEADLINE = new Date(Date.now() - ONE_DAY_MS);
    const FUTURE_DEADLINE = new Date(Date.now() + ONE_DAY_MS);
    const repo = makeRepo({
      findOpenAssignmentsForUser: jest.fn().mockResolvedValue([
        {
          assignmentId: 201n,
          cohortId: 7n,
          title: "BTVN Buổi 2",
          deadline: PAST_DEADLINE,
          maxAttempts: 3,
          currentAttempts: 1,
          status: "not_submitted",
        },
        {
          assignmentId: 202n,
          cohortId: 7n,
          title: "BTVN Buổi 3",
          deadline: FUTURE_DEADLINE,
          maxAttempts: 3,
          currentAttempts: 0,
          status: "not_submitted",
        },
        {
          assignmentId: 203n,
          cohortId: 7n,
          title: "BTVN Buổi 4",
          deadline: null,
          maxAttempts: 3,
          currentAttempts: 0,
          status: "not_submitted",
        },
        // §13.2 Response Field Provenance Matrix: is_overdue chỉ true khi chưa nộp lần nào và
        // đã qua hạn — bài đã nộp (passed / submitted / needs_revision) qua hạn vẫn KHÔNG overdue.
        {
          assignmentId: 204n,
          cohortId: 7n,
          title: "BTVN Buổi 5",
          deadline: PAST_DEADLINE,
          maxAttempts: 3,
          currentAttempts: 1,
          status: "passed",
        },
        {
          assignmentId: 205n,
          cohortId: 7n,
          title: "BTVN Buổi 6",
          deadline: PAST_DEADLINE,
          maxAttempts: 3,
          currentAttempts: 1,
          status: "submitted",
        },
        {
          assignmentId: 206n,
          cohortId: 7n,
          title: "BTVN Buổi 7",
          deadline: PAST_DEADLINE,
          maxAttempts: 3,
          currentAttempts: 1,
          status: "needs_revision",
        },
      ]),
    });
    const service = new SubmissionsService(
      prisma,
      repo,
      makeStorage(),
      makeOutbox(),
      makeAudit(),
    );

    const result = await service.getOpenAssignments(42n, 7n);

    // Remediation A-T2 — Bot truyền tường minh `["active"]` xuống repository (không còn hardcode
    // trong câu SQL), hành vi Bot giữ nguyên byte-for-byte.
    expect(repo.findOpenAssignmentsForUser).toHaveBeenCalledWith(42n, 7n, ["active"]);
    expect(result).toEqual([
      {
        assignment_id: 201,
        cohort_id: 7,
        title: "BTVN Buổi 2",
        deadline: PAST_DEADLINE.toISOString(),
        is_overdue: true,
        max_attempts: 3,
        current_attempts: 1,
        status: "not_submitted",
      },
      {
        assignment_id: 202,
        cohort_id: 7,
        title: "BTVN Buổi 3",
        deadline: FUTURE_DEADLINE.toISOString(),
        is_overdue: false,
        max_attempts: 3,
        current_attempts: 0,
        status: "not_submitted",
      },
      {
        assignment_id: 203,
        cohort_id: 7,
        title: "BTVN Buổi 4",
        deadline: null,
        is_overdue: false,
        max_attempts: 3,
        current_attempts: 0,
        status: "not_submitted",
      },
      {
        assignment_id: 204,
        cohort_id: 7,
        title: "BTVN Buổi 5",
        deadline: PAST_DEADLINE.toISOString(),
        is_overdue: false,
        max_attempts: 3,
        current_attempts: 1,
        status: "passed",
      },
      {
        assignment_id: 205,
        cohort_id: 7,
        title: "BTVN Buổi 6",
        deadline: PAST_DEADLINE.toISOString(),
        is_overdue: false,
        max_attempts: 3,
        current_attempts: 1,
        status: "submitted",
      },
      {
        assignment_id: 206,
        cohort_id: 7,
        title: "BTVN Buổi 7",
        deadline: PAST_DEADLINE.toISOString(),
        is_overdue: false,
        max_attempts: 3,
        current_attempts: 1,
        status: "needs_revision",
      },
    ]);
  });

  it("cohortId=null -> truyền thẳng null xuống repo (không filter theo cohort cụ thể)", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findOpenAssignmentsForUser: jest.fn().mockResolvedValue([]),
    });
    const service = new SubmissionsService(
      prisma,
      repo,
      makeStorage(),
      makeOutbox(),
      makeAudit(),
    );

    await service.getOpenAssignments(42n, null);

    expect(repo.findOpenAssignmentsForUser).toHaveBeenCalledWith(42n, null, ["active"]);
  });
});

/**
 * Remediation A-T2 (finding "Important" — enrollment statuses lệch P-STUDENT): R-05/R-06 phải
 * truyền `P_STUDENT_ENROLLMENT_STATUSES` (`active|completed|suspended`, `SPEC-web.md` §8b dòng
 * ~1381), KHÔNG phải `["active"]` của Bot/luồng nộp bài — hai unit test dưới khoá đúng THAM SỐ
 * gọi xuống repository (integration test — cùng thư mục — khoá HÀNH VI thật trên DB).
 */
describe("SubmissionsService.getMyAssignments — enrollment statuses (remediation A-T2)", () => {
  it("truyền P_STUDENT_ENROLLMENT_STATUSES xuống findOpenAssignmentsForUser, KHÔNG phải ['active'] của Bot", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findOpenAssignmentsForUser: jest.fn().mockResolvedValue([]),
    });
    const service = new SubmissionsService(
      prisma,
      repo,
      makeStorage(),
      makeOutbox(),
      makeAudit(),
    );

    await service.getMyAssignments(42n, 7n, null);

    expect(repo.findOpenAssignmentsForUser).toHaveBeenCalledWith(
      42n,
      7n,
      ["active", "completed", "suspended"],
    );
  });
});

describe("SubmissionsService.getMySubmissionHistory — enrollment statuses (remediation A-T2)", () => {
  it("truyền P_STUDENT_ENROLLMENT_STATUSES xuống findActiveEnrollmentForAssignment", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findAssignmentContext: jest.fn().mockResolvedValue({
        id: 21n,
        maxAttempts: 3,
        lessonId: 7n,
        curriculumVersionId: 1n,
      }),
      findActiveEnrollmentForAssignment: jest.fn().mockResolvedValue({
        enrollmentId: 5n,
        cohortId: 7n,
        assignmentDeadline: null,
      }),
      findMySubmissionsForAssignment: jest.fn().mockResolvedValue([]),
    });
    const service = new SubmissionsService(
      prisma,
      repo,
      makeStorage(),
      makeOutbox(),
      makeAudit(),
    );

    await service.getMySubmissionHistory(42n, 21n, null);

    expect(repo.findActiveEnrollmentForAssignment).toHaveBeenCalledWith(
      42n,
      1n,
      7n,
      null,
      ["active", "completed", "suspended"],
    );
  });

  it("D20 — truyền cohortId xuống findActiveEnrollmentForAssignment khi client khai ?cohort_id=", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findAssignmentContext: jest.fn().mockResolvedValue({
        id: 21n,
        maxAttempts: 3,
        lessonId: 7n,
        curriculumVersionId: 1n,
      }),
      findActiveEnrollmentForAssignment: jest.fn().mockResolvedValue({
        enrollmentId: 5n,
        cohortId: 9n,
        assignmentDeadline: null,
      }),
      findMySubmissionsForAssignment: jest.fn().mockResolvedValue([]),
    });
    const service = new SubmissionsService(
      prisma,
      repo,
      makeStorage(),
      makeOutbox(),
      makeAudit(),
    );

    await service.getMySubmissionHistory(42n, 21n, 9n);

    expect(repo.findActiveEnrollmentForAssignment).toHaveBeenCalledWith(
      42n,
      1n,
      7n,
      9n,
      ["active", "completed", "suspended"],
    );
  });
});

/**
 * D29 (`.ai/DR-web-hoc-vien-v1.md` §10, `.ai/PLAN-web-hoc-vien-H.md` Task H4, 12/09/2026 tối) —
 * `putMyAssignmentDraft` giữ khoá advisory rồi đếm lượt nộp thật TRONG cùng `tx`, SAU khi đã giữ
 * khoá, không phải "kiểm-rồi-ghi ở hai lệnh rời". Test ĐƠN VỊ này khoá THỨ TỰ gọi + tham số `tx` —
 * khoá THẬT có thực sự chặn được một PUT khác hay không là integration test thật trên Postgres
 * (`draft-submit-lock.integration.spec.ts`), không phải mock.
 */
describe("SubmissionsService.putMyAssignmentDraft (D29 — khoá TRƯỚC, đếm+ghi TRONG cùng tx SAU khi khoá)", () => {
  const OPEN_ASSIGNMENT_21: OpenAssignmentRecord = {
    assignmentId: 21n,
    cohortId: 12n,
    title: "H4 unit fixture",
    deadline: null,
    maxAttempts: 3,
    currentAttempts: 0,
    status: "not_submitted",
    sessionId: 1n,
    latestSubmission: null,
  };

  function makeGateRepo(overrides: Partial<Record<keyof SubmissionsRepository, jest.Mock>> = {}) {
    return makeRepo({
      findAssignmentContext: jest.fn().mockResolvedValue(ASSIGNMENT),
      findActiveEnrollmentForAssignment: jest.fn().mockResolvedValue(ENROLLMENT_BEFORE_DEADLINE),
      findOpenAssignmentsForUser: jest.fn().mockResolvedValue([OPEN_ASSIGNMENT_21]),
      findDraft: jest.fn().mockResolvedValue({
        submissionText: "Bản nháp",
        externalUrl: null,
        updatedAt: new Date("2026-09-12T10:00:00.000Z"),
      }),
      upsertDraft: jest.fn().mockResolvedValue(undefined),
      ...overrides,
    });
  }

  it("thứ tự ĐÚNG D29: khoá TRƯỚC, đếm SAU (trong CÙNG tx) TRƯỚC KHI ghi — có nội dung ⇒ upsert", async () => {
    const { prisma, tx } = makePrisma();
    const callOrder: string[] = [];
    const repo = makeGateRepo({
      lockAssignmentSubmissionDraft: jest.fn().mockImplementation(async () => {
        callOrder.push("lock");
      }),
      findAttemptsSummary: jest.fn().mockImplementation(async () => {
        callOrder.push("count");
        return { attemptsCount: 0, rowsCount: 0, hasPendingReview: false, hasPassed: false, pending: null };
      }),
      upsertDraft: jest.fn().mockImplementation(async () => {
        callOrder.push("upsert");
      }),
    });
    const service = new SubmissionsService(prisma, repo, makeStorage(), makeOutbox(), makeAudit());

    await service.putMyAssignmentDraft(42n, 21n, 12n, {
      submissionText: "Bản nháp",
      externalUrl: null,
      attemptsSeen: 0,
    });

    // Mutation "đếm trước khi giữ khoá" hoặc "khoá/đếm ngoài tx" đảo thứ tự hoặc đổi `{ tx }`
    // dưới đây ⇒ đỏ.
    expect(callOrder).toEqual(["lock", "count", "upsert"]);
    expect(repo.lockAssignmentSubmissionDraft).toHaveBeenCalledWith(5n, 21n, { tx });
    expect(repo.findAttemptsSummary).toHaveBeenCalledWith(5n, 21n, { tx });
    expect(repo.upsertDraft).toHaveBeenCalledWith(
      { enrollmentId: 5n, assignmentId: 21n, submissionText: "Bản nháp", externalUrl: null },
      { tx },
    );
    expect(repo.deleteDraft).not.toHaveBeenCalled();
  });

  it("cả hai trường rỗng, attempts_seen khớp ⇒ khoá, đếm, RỒI xoá (không phải upsert)", async () => {
    const { prisma, tx } = makePrisma();
    const callOrder: string[] = [];
    const repo = makeGateRepo({
      lockAssignmentSubmissionDraft: jest.fn().mockImplementation(async () => {
        callOrder.push("lock");
      }),
      findAttemptsSummary: jest.fn().mockImplementation(async () => {
        callOrder.push("count");
        return { attemptsCount: 2, rowsCount: 2, hasPendingReview: false, hasPassed: false, pending: null };
      }),
      deleteDraft: jest.fn().mockImplementation(async () => {
        callOrder.push("delete");
      }),
    });
    const service = new SubmissionsService(prisma, repo, makeStorage(), makeOutbox(), makeAudit());

    const result = await service.putMyAssignmentDraft(42n, 21n, 12n, {
      submissionText: null,
      externalUrl: null,
      attemptsSeen: 2,
    });

    expect(result).toBeNull();
    expect(callOrder).toEqual(["lock", "count", "delete"]);
    expect(repo.deleteDraft).toHaveBeenCalledWith(5n, 21n, { tx });
    expect(repo.upsertDraft).not.toHaveBeenCalled();
  });

  it("attempts_seen LỆCH số lượt thật ⇒ 409 DRAFT_STALE, KHÔNG upsert/xoá gì (không ghi)", async () => {
    const { prisma } = makePrisma();
    const repo = makeGateRepo({
      findAttemptsSummary: jest.fn().mockResolvedValue({ attemptsCount: 1, rowsCount: 1, hasPendingReview: false, hasPassed: false, pending: null }),
    });
    const service = new SubmissionsService(prisma, repo, makeStorage(), makeOutbox(), makeAudit());

    await expect(
      service.putMyAssignmentDraft(42n, 21n, 12n, {
        submissionText: "Bản nháp cũ — client chưa biết đã có lượt nộp mới",
        externalUrl: null,
        attemptsSeen: 0, // client vẫn thấy 0 lượt, nhưng thật ra đã có 1
      }),
    ).rejects.toMatchObject({ code: "DRAFT_STALE" });

    expect(repo.upsertDraft).not.toHaveBeenCalled();
    expect(repo.deleteDraft).not.toHaveBeenCalled();
  });

  /**
   * Mutation "bỏ so `attempts_seen`" (Method H4) — nếu bản triển khai bỏ nhánh so sánh hoàn toàn,
   * test NGAY TRÊN ("attempts_seen LỆCH...") đỏ vì không còn ném `DRAFT_STALE` nữa. Test này thêm
   * chiều ngược lại: khớp đúng vẫn phải ghi được (không bị chặn nhầm bởi một so sánh sai dấu).
   */
  it("attempts_seen KHỚP đúng số lượt thật ⇒ ghi được, không bị chặn nhầm", async () => {
    const { prisma } = makePrisma();
    const repo = makeGateRepo({
      findAttemptsSummary: jest.fn().mockResolvedValue({ attemptsCount: 3, rowsCount: 3, hasPendingReview: false, hasPassed: false, pending: null }),
    });
    const service = new SubmissionsService(prisma, repo, makeStorage(), makeOutbox(), makeAudit());

    const result = await service.putMyAssignmentDraft(42n, 21n, 12n, {
      submissionText: "Bản nháp",
      externalUrl: null,
      attemptsSeen: 3,
    });

    expect(result).not.toBeNull();
    expect(repo.upsertDraft).toHaveBeenCalledTimes(1);
  });
});
