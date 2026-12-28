import { PrismaClient } from "@prisma/client";
import { SubmissionsRepository } from "./submissions.repository";
import { SubmissionsService } from "./submissions.service";
import { StorageRepository } from "../storage/storage.repository";
import { StorageService } from "../storage/storage.service";
import type { R2Client } from "../storage/r2.client";
import type { OutboxWriterService } from "../events/outbox-writer.service";
import { HncaException } from "../../common/exceptions/hnca.exception";

/**
 * D29 (`.ai/DR-web-hoc-vien-v1.md` §10, `.ai/PLAN-web-hoc-vien-H.md` Task H4, 12/09/2026 tối) —
 * khoá chung nháp ↔ nộp bài, `attempts_seen`, `409 DRAFT_STALE`. Integration test THẬT trên
 * Postgres, HAI kết nối thật (`prismaA`/`prismaB`, cùng khuôn
 * `cohort-session-release.integration.spec.ts`) — chứng minh khoá advisory THẬT chặn được một PUT
 * nháp khác, không phải giả lập bằng mock (một câu ghi/một lần đếm không có nghĩa là an toàn nếu
 * không có khoá THẬT giữ hai bước đó atomically — xem `assignment-draft.integration.spec.ts` cho
 * các ca không cần đua tranh: PUT/GET cơ bản, "PUT trước POST ⇒ nháp bị xoá", trần 20.000 ký tự).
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
    "draft-submit-lock.integration.spec.ts requires DATABASE_URL; do not skip this test.",
  );
}
assertNotProductionDatabase(DATABASE_URL);

const fakeR2Client = {
  createPresignedPutUrl: async (input: { storageKey: string }) =>
    `https://r2.test.local/put/${encodeURIComponent(input.storageKey)}`,
  createPresignedGetUrl: async (input: { storageKey: string }) =>
    `https://r2.test.local/get/${encodeURIComponent(input.storageKey)}`,
  headObject: async () => null,
} as unknown as R2Client;

const fakeOutbox = { emit: async () => undefined } as unknown as OutboxWriterService;

/** Dựng một `SubmissionsService` trên MỘT `PrismaClient` (kết nối) riêng — cùng khuôn `assignment-draft.integration.spec.ts`. */
function makeServiceOnOwnConnection(): {
  prisma: PrismaClient;
  repo: SubmissionsRepository;
  service: SubmissionsService;
} {
  const prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
  const repo = new SubmissionsRepository(prisma as never);
  const storageRepo = new StorageRepository(prisma as never);
  const storageService = new StorageService(storageRepo, fakeR2Client);
  const service = new SubmissionsService(
    prisma as never,
    repo,
    storageService,
    fakeOutbox,
    {} as never,
  );
  return { prisma, repo, service };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** `Promise.race` với một mốc thời gian — dùng để CHỨNG MINH một promise CÒN ĐANG CHỜ (không phải chỉ "chưa xong tình cờ"). */
async function isStillPending(p: Promise<unknown>, withinMs: number): Promise<boolean> {
  const sentinel = Symbol("still-pending");
  const raced = await Promise.race([p.then(() => "resolved" as const).catch(() => "rejected" as const), delay(withinMs).then(() => sentinel)]);
  return raced === sentinel;
}

describe("D29 — khoá chung nháp ↔ nộp bài trên Postgres THẬT, hai kết nối thật", () => {
  let prisma: PrismaClient;

  let courseId: bigint;
  let versionId: bigint;
  let cohortId: bigint;
  let studentId: bigint;
  let enrollmentId: bigint;

  let assignmentRaceId: bigint; // Acceptance row 1: PUT sau POST không tạo nháp ma
  let assignmentStaleId: bigint; // Acceptance row 3: attempts_seen lệch/khớp, không đua tranh
  let assignmentM1Id: bigint; // Review H4 Important #1: writeSubmission phải khoá TRƯỚC khi xoá

  const DAY_MS = 24 * 60 * 60 * 1000;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const fixedNow = Date.now();
    const pastReleasedAt = new Date(fixedNow - DAY_MS);

    const course = await prisma.course.create({
      data: { slug: `h4-course-${suffix}`, title: "H4 draft-submit lock" },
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

    const raceFixture = await mkLessonWithAssignment(1, "H4 Race");
    assignmentRaceId = raceFixture.assignmentId;
    const staleFixture = await mkLessonWithAssignment(2, "H4 Stale");
    assignmentStaleId = staleFixture.assignmentId;
    const m1Fixture = await mkLessonWithAssignment(3, "H4 M1");
    assignmentM1Id = m1Fixture.assignmentId;

    const cohort = await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionId,
        code: `H4-${suffix}`,
        title: "Cohort H4",
        startDate: new Date(),
      },
    });
    cohortId = cohort.id;

    const student = await prisma.nguoiDung.create({
      data: {
        email: `h4-student-${suffix}@example.test`,
        hoTen: "Student H4 (draft-submit lock)",
        roles: { create: { role: "student" } },
      },
    });
    studentId = student.id;

    const enrollment = await prisma.enrollment.create({
      data: { userId: studentId, cohortId, status: "active", activatedAt: new Date() },
    });
    enrollmentId = enrollment.id;

    for (const [lessonId, tag] of [
      [raceFixture.lessonId, "race"],
      [staleFixture.lessonId, "stale"],
      [m1Fixture.lessonId, "m1"],
    ] as const) {
      await prisma.cohortSession.create({
        data: {
          cohortId,
          lessonId,
          sessionDate: new Date(fixedNow - 3 * 60 * 60 * 1000),
          durationMinutes: 120,
          releasePolicy: "manual_open",
          releasedAt: pastReleasedAt,
          calendarEventUid: `h4-${suffix}-${tag}@hnca.test`,
        },
      });
    }
  }, 60_000);

  afterAll(async () => {
    await prisma.assignmentSubmissionDraft.deleteMany({ where: { enrollmentId } });
    await prisma.assignmentSubmission.deleteMany({ where: { enrollmentId } });
    await prisma.cohortSession.deleteMany({ where: { cohortId } });
    await prisma.enrollment.deleteMany({ where: { userId: studentId } });
    await prisma.cohort.deleteMany({ where: { id: cohortId } });
    await prisma.assignment.deleteMany({
      where: { id: { in: [assignmentRaceId, assignmentStaleId, assignmentM1Id] } },
    });
    await prisma.lesson.deleteMany({ where: { curriculumVersionId: versionId } });
    await prisma.curriculumVersion.deleteMany({ where: { id: versionId } });
    await prisma.course.deleteMany({ where: { id: courseId } });
    await prisma.userRole.deleteMany({ where: { userId: studentId } });
    await prisma.nguoiDung.deleteMany({ where: { id: studentId } });
    await prisma.$disconnect();
  });

  /**
   * Acceptance row (H4) "PUT sau POST không tạo nháp ma" — Counterexample nêu ở PLAN: "Khoá chỉ
   * một đường; đếm lượt trước khi giữ khoá".
   *
   * Kịch bản ĐÚNG nguyên văn dispatch: tx A (nộp bài, `serviceA` trên `prismaA` riêng) dừng GIỮA
   * CHỪNG ngay SAU khi đã giữ khoá (hook test — `jest.spyOn` bọc `repoA.lockAssignmentSubmissionDraft`
   * THẬT, gọi implementation thật rồi mới chờ tín hiệu) — tx B (PUT nháp, `serviceB` trên
   * `prismaB` riêng) với `attempts_seen` CŨ (0, từ trước khi A nộp) phải CHỜ (khoá THẬT trên
   * Postgres, không phải giả lập); thả A commit ⇒ B nhận `409 DRAFT_STALE`, không có dòng nháp nào
   * được tạo/còn lại.
   *
   * MUTATION đỏ đúng chỗ:
   *  - "bỏ khoá ở đường PUT" ⇒ B không hề gọi `pg_advisory_xact_lock` nào ⇒ B chạy xong GẦN NHƯ
   *    NGAY LẬP TỨC (không chờ A) ⇒ assertion `isStillPending(txB, ...)` đỏ.
   *  - "bỏ khoá ở writeSubmission" ⇒ `repoA.lockAssignmentSubmissionDraft` KHÔNG BAO GIỜ được gọi
   *    ⇒ tín hiệu "đã giữ khoá" không bao giờ tới ⇒ `Promise.race` chờ tín hiệu đó hết hạn, throw
   *    tường minh ("A did not acquire the advisory lock...") — đỏ có tên rõ ràng, không phải Jest
   *    timeout mơ hồ.
   *  - "đếm lượt trước khi giữ khoá hoặc ngoài transaction" ⇒ B đếm được `attemptsCount=0` (chưa
   *    thấy commit của A, do A chưa commit lúc B đếm) NGAY CẢ KHI B đã "chờ" ở bước khoá (nếu thứ
   *    tự vẫn đếm trước khoá thì B không hề chờ ở bước khoá) ⇒ B ghi THÀNH CÔNG thay vì
   *    `DRAFT_STALE` ⇒ assertion cuối (`rejects.toMatchObject({ code: "DRAFT_STALE" })`) đỏ.
   */
  test("tx A giữ khoá (nộp bài) khiến tx B (PUT nháp, attempts_seen cũ) phải CHỜ; A commit xong B nhận 409 DRAFT_STALE, không có dòng nháp", async () => {
    const a = makeServiceOnOwnConnection();
    const b = makeServiceOnOwnConnection();

    try {
      // Nháp có sẵn TRƯỚC cuộc đua — nếu B (mutant) ghi đè được, nó sẽ để lại một nháp còn sống;
      // hành vi ĐÚNG là B bị từ chối và nháp gốc bị writeSubmission (A) xoá sạch.
      await a.service.putMyAssignmentDraft(studentId, assignmentRaceId, cohortId, {
        submissionText: "Nháp TRƯỚC cuộc đua — phải bị writeSubmission xoá, KHÔNG được PUT B tạo lại",
        externalUrl: null,
        attemptsSeen: 0,
      });

      let resolveLockAcquired!: () => void;
      const lockAcquired = new Promise<void>((resolve) => {
        resolveLockAcquired = resolve;
      });
      let releaseA!: () => void;
      const releaseGate = new Promise<void>((resolve) => {
        releaseA = resolve;
      });

      const originalLock = a.repo.lockAssignmentSubmissionDraft.bind(a.repo);
      const lockSpy = jest
        .spyOn(a.repo, "lockAssignmentSubmissionDraft")
        .mockImplementation(async (enrollmentIdArg, assignmentIdArg, ctx) => {
          // Gọi THẬT trước (khoá advisory THẬT được giữ trên connection của `prismaA`) — rồi mới
          // báo hiệu và dừng lại TRONG transaction đang mở, y hệt khuôn
          // `assignment-draft.integration.spec.ts` remediation H1 (`jest.spyOn` gọi lại
          // implementation thật trước khi thêm hành vi test-only).
          await originalLock(enrollmentIdArg, assignmentIdArg, ctx);
          resolveLockAcquired();
          await releaseGate;
        });

      const txA = a.service.submitAssignment(
        assignmentRaceId,
        studentId,
        { uploadIds: [], submissionText: "Bài nộp thật — attempt #1", externalUrl: null, cohortId },
        undefined,
      );

      const LOCK_WAIT_MS = 5000;
      await Promise.race([
        lockAcquired,
        delay(LOCK_WAIT_MS).then(() => {
          throw new Error(
            "A did not acquire the advisory lock within " +
              `${LOCK_WAIT_MS}ms — writeSubmission's lock call may be missing (D29).`,
          );
        }),
      ]);

      // B gửi PUT với attempts_seen CŨ (0) — client của B chưa hề biết A vừa nộp bài.
      const txB = b.service.putMyAssignmentDraft(studentId, assignmentRaceId, cohortId, {
        submissionText: "PUT CŨ — về server sau khi A đã nộp, KHÔNG được phép tạo nháp ma",
        externalUrl: null,
        attemptsSeen: 0,
      });
      // Bịt promise rejection chưa xử lý trong lúc B đang (đáng lẽ) còn chờ khoá — assertion thật
      // ở dưới, `.catch` này chỉ tránh Node cảnh báo unhandledRejection giữa chừng.
      txB.catch(() => undefined);

      const stillPending = await isStillPending(txB, 300);
      expect(stillPending).toBe(true); // B PHẢI còn đang chờ khoá — chưa chạy xong dù A chưa nhả.

      releaseA(); // A tiếp tục: xoá nháp, commit — advisory lock được Postgres tự giải phóng.
      const submitResult = await txA;
      expect(submitResult.status).toBe("submitted");
      lockSpy.mockRestore();

      await expect(txB).rejects.toMatchObject({ code: "DRAFT_STALE" } satisfies Partial<HncaException>);

      const rows = await prisma.assignmentSubmissionDraft.findMany({
        where: { enrollmentId, assignmentId: assignmentRaceId },
      });
      expect(rows).toHaveLength(0);
    } finally {
      await a.prisma.$disconnect();
      await b.prisma.$disconnect();
    }
  }, 20_000);

  /**
   * Review H4 (Important #1) — test ngay TRÊN không bắt được mutant "đảo thứ tự trong
   * `writeSubmission`: xoá nháp TRƯỚC, giữ khoá SAU" (M1), vì hook của test đó bám vào lời gọi
   * `lockAssignmentSubmissionDraft` — dưới M1, lời gọi đó (dù trễ) VẪN xảy ra SAU `deleteDraft` đã
   * chạy xong (no-op, chưa có gì để xoá ở kịch bản đó), nên tín hiệu "đã giữ khoá" vẫn tới, và B
   * (đã bị từ chối do lệch `attempts_seen`) vẫn cho kết quả quan sát được giống hệt bản ĐÚNG.
   *
   * Kịch bản này ĐẢO VAI: **B (PUT) giữ khoá TRƯỚC**, dừng lại; **A (nộp bài) khởi động SAU** khi
   * B đã giữ khoá. Đây là kịch bản DUY NHẤT phân biệt được thứ tự bên trong `writeSubmission`:
   *  - **HEAD (khoá TRƯỚC, xoá SAU — ĐÚNG D29):** A phải giữ được khoá TRƯỚC KHI được phép gọi
   *    `deleteDraft` — B đang giữ khoá nên A bị CHẶN HOÀN TOÀN, chưa chạm bảng nháp gì cả. Khi B
   *    nhả khoá (đếm khớp, ghi nháp, commit), A mới giữ được khoá rồi xoá ĐÚNG nháp B vừa ghi ⇒
   *    **0 dòng nháp còn lại**.
   *  - **M1 (xoá TRƯỚC, khoá SAU — mutant):** `deleteDraft` của A KHÔNG cần khoá nên chạy NGAY LẬP
   *    TỨC, ngay cả khi B đang giữ khoá — tại thời điểm đó B CHƯA ghi gì (còn đang dừng ở bước giữ
   *    khoá), nên `deleteDraft` của A là no-op (0 dòng, không có gì để xoá). A rồi mới đi xin khoá
   *    (bị B chặn). Khi B nhả khoá, B tiếp tục ghi nháp + commit; A giữ được khoá (giờ mới, quá
   *    trễ) nhưng KHÔNG còn bước xoá nào chạy nữa (đã chạy — no-op — ở trên) ⇒ nháp B vừa ghi
   *    **SỐNG SÓT** — "nháp ma" đúng nghĩa: vừa có một attempt mới (A), vừa có một nháp còn treo.
   */
  test("M1 regression (review H4) — writeSubmission PHẢI giữ khoá TRƯỚC khi xoá nháp, không phải xoá trước rồi mới khoá", async () => {
    const a = makeServiceOnOwnConnection(); // nộp bài
    const b = makeServiceOnOwnConnection(); // PUT — giữ khoá TRƯỚC lần này (đảo vai so với test trên)

    try {
      let resolveBLockAcquired!: () => void;
      const bLockAcquired = new Promise<void>((resolve) => {
        resolveBLockAcquired = resolve;
      });
      let releaseB!: () => void;
      const releaseBGate = new Promise<void>((resolve) => {
        releaseB = resolve;
      });

      const originalLockB = b.repo.lockAssignmentSubmissionDraft.bind(b.repo);
      const lockSpyB = jest
        .spyOn(b.repo, "lockAssignmentSubmissionDraft")
        .mockImplementation(async (enrollmentIdArg, assignmentIdArg, ctx) => {
          await originalLockB(enrollmentIdArg, assignmentIdArg, ctx);
          resolveBLockAcquired();
          await releaseBGate;
        });

      // B (PUT) khởi động TRƯỚC, chưa từng có nháp nào cho assignment này — attempts_seen=0 khớp
      // số lượt thật (chưa nộp lần nào) TẠI THỜI ĐIỂM B đếm (sau khi B đã giữ khoá, A chưa chạy).
      const txB = b.service.putMyAssignmentDraft(studentId, assignmentM1Id, cohortId, {
        submissionText: "Nháp B — phải bị A xoá SAU khi B nhả khoá (HEAD đúng); M1 làm nó sống sót",
        externalUrl: null,
        attemptsSeen: 0,
      });
      txB.catch(() => undefined);

      const B_LOCK_WAIT_MS = 5000;
      await Promise.race([
        bLockAcquired,
        delay(B_LOCK_WAIT_MS).then(() => {
          throw new Error(
            "B did not acquire the advisory lock within " +
              `${B_LOCK_WAIT_MS}ms — putMyAssignmentDraft's lock call may be missing.`,
          );
        }),
      ]);

      // A (nộp bài) khởi động SAU khi B đã giữ khoá — dưới HEAD, A phải bị chặn HOÀN TOÀN trước
      // khi chạm `deleteDraft`; dưới M1, `deleteDraft` của A chạy ngay (no-op) rồi A mới xin khoá.
      const txA = a.service.submitAssignment(
        assignmentM1Id,
        studentId,
        { uploadIds: [], submissionText: "Bài nộp thật — attempt #1 (M1 regression)", externalUrl: null, cohortId },
        undefined,
      );
      txA.catch(() => undefined);

      const aStillPendingWhileBHoldsLock = await isStillPending(txA, 300);
      expect(aStillPendingWhileBHoldsLock).toBe(true); // A chưa xong — vẫn còn kẹt ở đâu đó chờ B.

      releaseB(); // B tiếp tục: đếm (0, khớp), ghi nháp, commit — nhả khoá.
      const putResult = await txB;
      expect(putResult).toMatchObject({ submission_text: expect.stringContaining("Nháp B") });
      lockSpyB.mockRestore();

      const submitResult = await txA;
      expect(submitResult.status).toBe("submitted");

      // Phân biệt HEAD khỏi M1: HEAD xoá ĐÚNG nháp B vừa ghi (0 dòng còn lại); M1 để nháp B SỐNG
      // SÓT vì `deleteDraft` của A đã chạy (no-op) TRƯỚC KHI B kịp ghi gì.
      const rows = await prisma.assignmentSubmissionDraft.findMany({
        where: { enrollmentId, assignmentId: assignmentM1Id },
      });
      expect(rows).toHaveLength(0);
    } finally {
      await a.prisma.$disconnect();
      await b.prisma.$disconnect();
    }
  }, 20_000);

  /**
   * Acceptance row (H4) "`attempts_seen` đúng ⇒ ghi được; lệch ⇒ 409, DB không đổi" — không cần
   * đua tranh, MỘT kết nối đủ để chứng minh, nhưng vẫn Postgres THẬT (đếm lượt nộp THẬT bằng
   * `findAttemptsSummary`, không phải giá trị đưa sẵn qua mock).
   */
  describe("attempts_seen đúng/lệch — không đua tranh", () => {
    test("attempts_seen KHỚP (0, chưa nộp lần nào) ⇒ ghi được", async () => {
      const { service, prisma: p } = makeServiceOnOwnConnection();
      try {
        const result = await service.putMyAssignmentDraft(studentId, assignmentStaleId, cohortId, {
          submissionText: "Nháp đầu tiên, attempts_seen khớp",
          externalUrl: null,
          attemptsSeen: 0,
        });
        expect(result).toMatchObject({ submission_text: "Nháp đầu tiên, attempts_seen khớp" });
      } finally {
        await p.$disconnect();
      }
    });

    /**
     * Review H4 (Minor #1) — bản trước chạy `before`/`after` trên một bảng RỖNG (submit đã tự xoá
     * nháp trước đó trong CÙNG describe): "DB không đổi" khi không có gì để mất thì không chứng
     * minh được gì, và KHÔNG bao giờ chạm nhánh XOÁ của `putMyAssignmentDraft` (mutant "kiểm 'cả
     * hai trường rỗng' TRƯỚC khi so `attempts_seen`" sống sót — nó chỉ lộ ra khi PUT lệch gửi CẢ
     * HAI TRƯỜNG RỖNG, đi vào đúng nhánh xoá). Bản này seed một nháp THẬT ở đúng số lượt (1) rồi
     * gửi PUT lệch **rỗng cả hai trường** — draft đã seed phải SỐNG SÓT.
     */
    test("nộp một lần THẬT, seed nháp THẬT, rồi PUT XOÁ (cả hai trường rỗng) với attempts_seen CŨ (0) ⇒ 409 DRAFT_STALE, nháp đã seed KHÔNG bị xoá; PUT lại với attempts_seen ĐÚNG (1) ⇒ ghi được", async () => {
      const { service, prisma: p } = makeServiceOnOwnConnection();
      try {
        await service.submitAssignment(
          assignmentStaleId,
          studentId,
          { uploadIds: [], submissionText: "Attempt #1 thật", externalUrl: null, cohortId },
          undefined,
        );

        // Seed một nháp THẬT, attempts_seen ĐÚNG số lượt hiện tại (1) — có gì đó để MẤT nếu mutant
        // xoá nhầm ở bước dưới.
        await service.putMyAssignmentDraft(studentId, assignmentStaleId, cohortId, {
          submissionText: "Nháp ĐÃ SEED — phải sống sót qua PUT lệch (cả hai trường rỗng) bên dưới",
          externalUrl: null,
          attemptsSeen: 1,
        });

        const before = await prisma.assignmentSubmissionDraft.findMany({
          where: { enrollmentId, assignmentId: assignmentStaleId },
        });
        expect(before).toHaveLength(1); // có thật một dòng để chứng minh "không mất".

        // PUT LỆCH, CẢ HAI TRƯỜNG RỖNG (đi vào đúng nhánh XOÁ nếu attempts_seen từng bị bỏ qua) —
        // đã có 1 attempt thật, client vẫn tưởng 0.
        await expect(
          service.putMyAssignmentDraft(studentId, assignmentStaleId, cohortId, {
            submissionText: null,
            externalUrl: null,
            attemptsSeen: 0,
          }),
        ).rejects.toMatchObject({ code: "DRAFT_STALE" } satisfies Partial<HncaException>);

        // KHÔNG xoá gì — nháp đã seed PHẢI CÒN NGUYÊN, không phải "rỗng vẫn hoàn rỗng".
        const after = await prisma.assignmentSubmissionDraft.findMany({
          where: { enrollmentId, assignmentId: assignmentStaleId },
        });
        expect(after).toEqual(before);

        const result = await service.putMyAssignmentDraft(studentId, assignmentStaleId, cohortId, {
          submissionText: "PUT với attempts_seen ĐÚNG (1) — phải ghi được",
          externalUrl: null,
          attemptsSeen: 1,
        });
        expect(result).toMatchObject({
          submission_text: "PUT với attempts_seen ĐÚNG (1) — phải ghi được",
        });
      } finally {
        await p.$disconnect();
      }
    });
  });
});
