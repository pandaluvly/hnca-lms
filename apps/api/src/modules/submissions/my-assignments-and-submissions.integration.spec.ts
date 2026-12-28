import { Prisma, PrismaClient } from "@prisma/client";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { SubmissionsRepository } from "./submissions.repository";
import { SubmissionsService } from "./submissions.service";
import type { StorageService } from "../storage/storage.service";

/**
 * `GET /v1/me/assignments` (R-05) + `GET /v1/me/assignments/:id/submissions` (R-06) —
 * DR-web-hoc-vien-v1 D6, PLAN-web-hoc-vien-A-api Việc 2 (`.dely-dispatch/prompt-A-T2.md`),
 * remediation `.dely-dispatch/prompt-A-T2-rem.md` sau review CHANGES_REQUESTED.
 *
 * Integration test THẬT trên Postgres (không mock DB) — cùng pattern
 * `cohort-session-detail.integration.spec.ts` (T1): dựng `SubmissionsRepository`/
 * `SubmissionsService` bằng tay với `PrismaClient` thật + `StorageService` FAKE chỉ ký URL tất
 * định ("Cannot be observed" của dispatch: R2 thật cần biến `R2_*` trên prod).
 * `OutboxWriterService`/`AuditWriterService` không cần thật — cả hai method dưới test (R-05, R-06)
 * đều READ-only, không mở transaction, không ghi audit/outbox.
 *
 * Remediation finding "Important" (hand-written raw-SQL "MUTATION CHECK" chỉ chứng minh CHÍNH
 * bản sao SQL viết tay trong test, không chứng minh câu query THẬT của repository): file này
 * KHÔNG còn `prisma.$queryRaw` nào để "chứng minh" guard — mọi guard được cô lập bằng MỘT
 * fixture riêng, mang dữ liệu THẬT/phân biệt được, và kiểm qua đúng đường sản xuất
 * (`service.getMyAssignments`/`service.getMySubmissionHistory`/`repo.findOpenAssignmentsForUser`).
 * Bằng chứng "mutate production code, quan sát đỏ" cho từng guard được làm THỦ CÔNG một lần khi
 * remediation (sửa tạm `submissions.repository.ts`, chạy lại đúng file test này, ghi lại
 * test+assertion đỏ, revert) — chép lại trong `.dely-dispatch/handoff-A-T2-rem.md`, không lặp lại
 * dưới dạng code vĩnh viễn trong file test (đó chính là thứ bị chặn ở review này).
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
    "my-assignments-and-submissions.integration.spec.ts requires DATABASE_URL; do not skip this test.",
  );
}
assertNotProductionDatabase(DATABASE_URL);

const fakeStorageService = {
  signDownloadUrl: async (storageKey: string, expiresInSeconds: number) =>
    `https://r2.test.local/signed/${encodeURIComponent(storageKey)}?ttl=${expiresInSeconds}`,
} as unknown as StorageService;

describe("R-05/R-06 (B-WEB-T2) — integration thật trên PostgreSQL", () => {
  let prisma: PrismaClient;
  let repo: SubmissionsRepository;
  let service: SubmissionsService;

  let courseId: bigint;
  let versionV1Id: bigint;
  let versionV2Id: bigint;
  let lessonReleasedId: bigint;
  let lessonNotReleasedId: bigint;
  let lessonLockedId: bigint;
  let lessonFutureReleaseId: bigint;
  let lessonV2Id: bigint;
  let assignmentReleasedId: bigint; // của lessonReleased — DÙNG CHUNG bởi cohortA VÀ cohortB (cùng curriculum version)
  let assignmentNotReleasedId: bigint;
  let assignmentLockedId: bigint; // release_policy='locked' dù released_at có giá trị QUÁ KHỨ
  let assignmentFutureReleaseId: bigint; // release_policy='scheduled' nhưng released_at TƯƠNG LAI
  let assignmentV2Id: bigint; // curriculum version KHÁC — studentA không enroll version này

  let cohortAId: bigint; // studentA/C/D/E — session lessonReleased deadline ĐÃ QUA (overdue)
  let cohortBId: bigint; // studentB — session lessonReleased deadline CHƯA tới (không overdue)
  let studentAId: bigint; // enrollment status='active'
  let studentBId: bigint; // enrollment status='active', cohort KHÁC
  let studentCId: bigint; // enrollment status='completed' — P-STUDENT, vẫn phải ĐỌC được
  let studentDId: bigint; // enrollment status='suspended' — P-STUDENT, vẫn phải ĐỌC được
  let studentEId: bigint; // enrollment status='withdrawn' — KHÔNG phải P-STUDENT, KHÔNG được đọc
  let mentorId: bigint;

  // D19 (`.ai/DR-web-hoc-vien-v1.md` §8, Plan G task 1) THAY THẾ fixture "Ordering" cũ của
  // remediation A-T2-split (`ORDER BY e.id ASC, a.id ASC`, nhóm theo enrollment) — D19 chốt thứ tự
  // MỚI: hạn hiệu lực (`EFFECTIVE_ASSIGNMENT_DEADLINE_SQL`) tăng dần, không hạn xếp SAU CÙNG, rồi
  // `lessons.order_index`, rồi `assignment.id`. MỘT cohort/MỘT enrollment CHO PHẦN CHÍNH (studentG
  // trên cohortG) — cố ý cô lập khỏi việc "nhóm theo enrollment" (đó là phạm vi D20/task 2, không
  // lặp ở đây); G6/G7 (xem dưới) THÊM một enrollment thứ hai trên MỘT curriculum version khác chỉ
  // để tạo được hai assignment CÙNG `order_index` (constraint `UNIQUE(curriculum_version_id,
  // order_index)` — migration 002 — không cho hai lesson cùng order_index trong CÙNG version), việc
  // này KHÔNG chạm `cohort_id` param của D20 (findOpenAssignmentsForUser vẫn gọi với `cohortId=
  // null` như trước giờ, hành vi "gộp mọi enrollment active" là hành vi CŨ, không phải D20 mới).
  //
  // remediation G-T1-rem (finding "Important" #2, review job d739cfec0b82) — G4/G5 bản trước cùng
  // CHIỀU giữa `order_index` và `a.id` (order_index NHỎ hơn ĐI KÈM a.id NHỎ hơn) nên nếu ai đổi
  // tie-break từ `l.order_index` sang `a.id` thì HAI test dưới VẪN xanh — không phân biệt được. Bản
  // này đảo NGƯỢC chiều: `lessonG5` (order_index LỚN hơn, 24) được TẠO TRƯỚC `lessonG4` (order_index
  // NHỎ hơn, 23), nên `a.id(G5) < a.id(G4)` NHƯNG `order_index(G4) < order_index(G5)` — tie-break
  // ĐÚNG (order_index) cho ra [G4, G5], tie-break SAI (a.id) sẽ cho ra [G5, G4] — phân biệt được.
  //
  // finding "Important" #2 còn đòi thêm "một cặp CÙNG hạn VÀ CÙNG order_index" để chứng minh khoá
  // tie-break CUỐI CÙNG (`a.id ASC`) — G6 (order_index=26, curriculum V1) và G7 (order_index=26,
  // curriculum V2, cohort/enrollment RIÊNG cho studentG) CÙNG hạn +7 ngày VÀ CÙNG order_index (hợp
  // lệ vì UNIQUE constraint chỉ áp dụng TRONG một curriculum version, không xuyên version) — mọi
  // khoá tie-break trước đó (hạn, order_index) đều HOÀ, chỉ `a.id` phân biệt được: `lessonG6` tạo
  // TRƯỚC `lessonG7` nên `a.id(G6) < a.id(G7)`, thứ tự ĐÚNG = [G6, G7]. Đây là phép kiểm DUY NHẤT
  // trong fixture này mà việc gỡ `a.id ASC` (hoặc đảo `DESC`) làm lệch kết quả — G1-G5 không có cặp
  // nào hoà đủ CẢ hai khoá trên nên không nhạy với khoá thứ ba.
  //
  // Thứ tự tạo thô (a.id tăng dần, đúng thứ tự các lệnh `prisma.lesson.create` bên dưới):
  // [G1, G2, G3, G5, G4, G6, G7]. Thứ tự ĐÚNG theo D19 (hạn ASC NULLS LAST, order_index ASC, a.id
  // ASC) = [G2, G4, G5, G6, G7, G1, G3] — khác HOÀN TOÀN thứ tự tạo thô, nên phép kiểm dưới không
  // thể tình cờ xanh nếu ai gỡ nhánh hạn/order_index/a.id khỏi ORDER BY.
  let cohortGId: bigint;
  let cohortG2Id: bigint; // curriculum V2 — CHỈ để G7 có order_index trùng G6 (khác version)
  let studentGId: bigint;
  let assignmentG1Id: bigint;
  let assignmentG2Id: bigint;
  let assignmentG3Id: bigint;
  let assignmentG4Id: bigint; // order_index=23 (NHỎ hơn G5) nhưng a.id LỚN hơn G5 (tạo SAU G5)
  let assignmentG5Id: bigint; // order_index=24 (LỚN hơn G4) nhưng a.id NHỎ hơn G4 (tạo TRƯỚC G4)
  let assignmentG6Id: bigint; // order_index=26 (curriculum V1), hạn +7 ngày, tạo TRƯỚC G7
  let assignmentG7Id: bigint; // order_index=26 (curriculum V2, TRÙNG G6), hạn +7 ngày TRÙNG G6

  const STORAGE_KEY_A1 = "btvn/a/attempt1/deck.pdf";
  const STORAGE_KEY_A2 = "btvn/a/attempt2/deck.pdf";
  const STORAGE_KEY_B1 = "btvn/b/attempt1/deck.pdf";

  // "now cố định" (Acceptance row Việc 2: "dùng now cố định") — một mốc DUY NHẤT tính TẠI
  // beforeAll, mọi deadline lệch khỏi mốc này bằng offset rõ ràng, không phụ thuộc đồng hồ máy
  // tại thời điểm assertion chạy.
  let fixedNow: number;
  let pastDeadline: Date;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    repo = new SubmissionsRepository(prisma as never);
    service = new SubmissionsService(
      prisma as never,
      repo,
      fakeStorageService,
      {} as never, // OutboxWriterService — getMyAssignments/getMySubmissionHistory không emit outbox
      {} as never, // AuditWriterService — không ghi audit
    );

    fixedNow = Date.now();
    pastDeadline = new Date(fixedNow - 60_000); // 1 phút TRƯỚC now — đã quá hạn
    const futureDeadline = new Date(fixedNow + 24 * 60 * 60 * 1000); // 1 ngày SAU now
    const pastReleasedAt = new Date(fixedNow - 24 * 60 * 60 * 1000); // 1 ngày TRƯỚC now
    const futureReleasedAt = new Date(fixedNow + 48 * 60 * 60 * 1000); // 2 ngày SAU now

    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const course = await prisma.course.create({
      data: { slug: `t2-course-${suffix}`, title: "T2 integration course" },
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
          create: {
            title: "BTVN Buổi 1",
            promptMarkdown: "Làm bài tập 1-5.",
            maxAttempts: 1, // CỐ Ý nhỏ hơn số attempt sẽ chèn tay — kiểm `attempts_remaining` kẹp sàn 0
          },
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
            title: "BTVN Buổi 2 (chưa release, không được lộ)",
            promptMarkdown: "Đề bài buổi 2.",
            maxAttempts: 3,
          },
        },
      },
      include: { assignment: true },
    });
    lessonNotReleasedId = lessonNotReleased.id;
    assignmentNotReleasedId = lessonNotReleased.assignment!.id;

    // Remediation finding "Important" — guard `release_policy <> 'locked'` là MỘT MỆNH ĐỀ RIÊNG,
    // độc lập với `released_at`. Fixture này CÓ `released_at` hợp lệ trong quá khứ (trông như
    // "đã release" nếu chỉ đọc released_at) nhưng `release_policy='locked'` — nếu ai gỡ đúng vế
    // này khỏi câu SQL, assignment sẽ lộ dù test "buổi chưa release" (released_at=null) vẫn xanh.
    const lessonLocked = await prisma.lesson.create({
      data: {
        curriculumVersionId: versionV1Id,
        orderIndex: 3,
        title: "Buổi 3 — locked",
        assignment: {
          create: {
            title: "BTVN Buổi Locked (release_policy=locked, không được lộ)",
            promptMarkdown: "Đề bài buổi locked.",
            maxAttempts: 3,
          },
        },
      },
      include: { assignment: true },
    });
    lessonLockedId = lessonLocked.id;
    assignmentLockedId = lessonLocked.assignment!.id;

    // Remediation finding "Important" — guard `released_at IS NOT NULL AND released_at <= now()`
    // có HAI vế; fixture "chưa release" hiện có (`released_at=null`) chỉ bắt được vế `IS NOT
    // NULL`. Thêm buổi có `released_at` THẬT nhưng còn ở TƯƠNG LAI để cô lập vế `<= now()`.
    const lessonFutureRelease = await prisma.lesson.create({
      data: {
        curriculumVersionId: versionV1Id,
        orderIndex: 4,
        title: "Buổi 4 — released_at tương lai",
        assignment: {
          create: {
            title: "BTVN Buổi Future-release (released_at tương lai, không được lộ)",
            promptMarkdown: "Đề bài buổi future-release.",
            maxAttempts: 3,
          },
        },
      },
      include: { assignment: true },
    });
    lessonFutureReleaseId = lessonFutureRelease.id;
    assignmentFutureReleaseId = lessonFutureRelease.assignment!.id;

    const lessonV2 = await prisma.lesson.create({
      data: {
        curriculumVersionId: versionV2Id,
        orderIndex: 1,
        title: "Buổi 1 — version KHÁC",
        assignment: {
          create: {
            title: "BTVN version khác",
            promptMarkdown: "Đề bài version khác.",
            maxAttempts: 3,
          },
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
        code: `T2-A-${suffix}`,
        title: "Cohort A (V1) — deadline đã qua",
        startDate: new Date(),
      },
    });
    cohortAId = cohortA.id;
    const cohortB = await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionV1Id,
        code: `T2-B-${suffix}`,
        title: "Cohort B (V1) — deadline chưa tới",
        startDate: new Date(),
      },
    });
    cohortBId = cohortB.id;

    const studentA = await prisma.nguoiDung.create({
      data: {
        email: `t2-student-a-${suffix}@example.test`,
        hoTen: "Student A",
        roles: { create: { role: "student" } },
      },
    });
    studentAId = studentA.id;
    const studentB = await prisma.nguoiDung.create({
      data: {
        email: `t2-student-b-${suffix}@example.test`,
        hoTen: "Student B",
        roles: { create: { role: "student" } },
      },
    });
    studentBId = studentB.id;
    const studentC = await prisma.nguoiDung.create({
      data: {
        email: `t2-student-c-${suffix}@example.test`,
        hoTen: "Student C (completed)",
        roles: { create: { role: "student" } },
      },
    });
    studentCId = studentC.id;
    const studentD = await prisma.nguoiDung.create({
      data: {
        email: `t2-student-d-${suffix}@example.test`,
        hoTen: "Student D (suspended)",
        roles: { create: { role: "student" } },
      },
    });
    studentDId = studentD.id;
    const studentE = await prisma.nguoiDung.create({
      data: {
        email: `t2-student-e-${suffix}@example.test`,
        hoTen: "Student E (withdrawn)",
        roles: { create: { role: "student" } },
      },
    });
    studentEId = studentE.id;
    const mentor = await prisma.nguoiDung.create({
      data: {
        email: `t2-mentor-${suffix}@example.test`,
        hoTen: "Mentor A",
        roles: { create: { role: "mentor" } },
      },
    });
    mentorId = mentor.id;

    const enrollmentA = await prisma.enrollment.create({
      data: { userId: studentAId, cohortId: cohortAId, status: "active", activatedAt: new Date() },
    });
    const enrollmentB = await prisma.enrollment.create({
      data: { userId: studentBId, cohortId: cohortBId, status: "active", activatedAt: new Date() },
    });
    // P-STUDENT (`SPEC-web.md` §8b dòng ~1381: "e.status IN ('active','completed','suspended')")
    // — cùng danh sách `CohortsRepository.findStudentSessionDetail` (T1, R-40) đã dùng ở EXISTS
    // enrollment. `completed`/`suspended` VẪN đọc được R-05/R-06 của chính mình.
    const enrollmentC = await prisma.enrollment.create({
      data: { userId: studentCId, cohortId: cohortAId, status: "completed", activatedAt: new Date() },
    });
    await prisma.enrollment.create({
      data: { userId: studentDId, cohortId: cohortAId, status: "suspended", activatedAt: new Date() },
    });
    // `withdrawn` KHÔNG nằm trong P-STUDENT — enrollment tồn tại (không phải "không có enrollment
    // nào") nhưng KHÔNG được đọc R-05/R-06, đúng khác biệt cần cô lập với studentC/D.
    await prisma.enrollment.create({
      data: { userId: studentEId, cohortId: cohortAId, status: "withdrawn", activatedAt: new Date() },
    });

    // Session RELEASED của cohortA — deadline ĐÃ QUA (overdue case). studentA/C/D/E đều CHUNG
    // cohortA nên chung session/assignment này — khác biệt DUY NHẤT giữa chúng là
    // `enrollments.status`.
    await prisma.cohortSession.create({
      data: {
        cohortId: cohortAId,
        lessonId: lessonReleasedId,
        sessionDate: new Date(fixedNow - 3 * 60 * 60 * 1000),
        durationMinutes: 120,
        releasePolicy: "scheduled",
        releasedAt: pastReleasedAt,
        assignmentDeadline: pastDeadline,
        calendarEventUid: `t2-${suffix}-a-released@hnca.test`,
      },
    });
    // Session CHƯA release của cohortA — assignment của nó KHÔNG được lộ trong R-05.
    await prisma.cohortSession.create({
      data: {
        cohortId: cohortAId,
        lessonId: lessonNotReleasedId,
        sessionDate: new Date(fixedNow + 48 * 60 * 60 * 1000),
        durationMinutes: 120,
        releasePolicy: "scheduled",
        releasedAt: null,
        calendarEventUid: `t2-${suffix}-a-not-released@hnca.test`,
      },
    });
    // Session LOCKED của cohortA — `released_at` có giá trị QUÁ KHỨ nhưng `release_policy=
    // 'locked'`. Guard vế `release_policy` phải TỰ chặn, không dựa vào `released_at`.
    await prisma.cohortSession.create({
      data: {
        cohortId: cohortAId,
        lessonId: lessonLockedId,
        sessionDate: new Date(fixedNow - 3 * 60 * 60 * 1000),
        durationMinutes: 120,
        releasePolicy: "locked",
        releasedAt: pastReleasedAt,
        calendarEventUid: `t2-${suffix}-a-locked@hnca.test`,
      },
    });
    // Session của cohortA có `released_at` THẬT nhưng TƯƠNG LAI — guard vế `released_at <=
    // now()` phải TỰ chặn, độc lập với vế `release_policy`.
    await prisma.cohortSession.create({
      data: {
        cohortId: cohortAId,
        lessonId: lessonFutureReleaseId,
        sessionDate: new Date(fixedNow + 72 * 60 * 60 * 1000),
        durationMinutes: 120,
        releasePolicy: "scheduled",
        releasedAt: futureReleasedAt,
        calendarEventUid: `t2-${suffix}-a-future-release@hnca.test`,
      },
    });
    // Session của cohortA (version V1) nhưng TRỎ VÀO lesson của versionV2, "released" đầy đủ
    // (release_policy hợp lệ, released_at quá khứ) — dữ liệu hỏng mô phỏng, KHÔNG đi qua
    // `CohortsService.createSessions` (hàm đó kiểm khớp version) nên chèn thẳng bằng Prisma,
    // cùng precedent `cohort-session-detail.integration.spec.ts` (T1). Guard
    // `l.curriculum_version_id = c.curriculum_version_id` phải TỰ chặn, độc lập với release.
    await prisma.cohortSession.create({
      data: {
        cohortId: cohortAId,
        lessonId: lessonV2Id,
        sessionDate: new Date(fixedNow - 3 * 60 * 60 * 1000),
        durationMinutes: 120,
        releasePolicy: "scheduled",
        releasedAt: pastReleasedAt,
        calendarEventUid: `t2-${suffix}-a-cross-version@hnca.test`,
      },
    });
    // Session RELEASED của cohortB, CÙNG lesson (cùng assignment_id với cohortA) — deadline CHƯA
    // tới (không overdue case).
    await prisma.cohortSession.create({
      data: {
        cohortId: cohortBId,
        lessonId: lessonReleasedId,
        sessionDate: new Date(fixedNow - 3 * 60 * 60 * 1000),
        durationMinutes: 120,
        releasePolicy: "scheduled",
        releasedAt: pastReleasedAt,
        assignmentDeadline: futureDeadline,
        calendarEventUid: `t2-${suffix}-b-released@hnca.test`,
      },
    });

    // studentA nộp 2 attempt cho assignmentReleased dù `max_attempts = 1` (chèn tay, bỏ qua
    // `SubmissionsService.submitAssignment` — mô phỏng dữ liệu tồn đọng/race để kiểm
    // `attempts_remaining` kẹp sàn 0, KHÔNG ra số âm).
    await prisma.assignmentSubmission.create({
      data: {
        enrollmentId: enrollmentA.id,
        assignmentId: assignmentReleasedId,
        attemptNo: 1,
        submissionText: "Bài làm attempt 1 của A",
        externalUrl: null,
        filesMeta: {
          files: [
            {
              upload_id: "up-a1",
              file_name: "bai-a1.pdf",
              mime_type: "application/pdf",
              size_bytes: "204800",
              storage_key: STORAGE_KEY_A1,
            },
          ],
        },
        isLate: false,
        status: "needs_revision",
      },
    });
    const submissionA1 = await prisma.assignmentSubmission.findFirstOrThrow({
      where: { enrollmentId: enrollmentA.id, assignmentId: assignmentReleasedId, attemptNo: 1 },
    });
    await prisma.submissionReview.create({
      data: {
        submissionId: submissionA1.id,
        reviewerId: mentorId,
        status: "needs_revision",
        score: new Prisma.Decimal("6.50"),
        feedbackText: "Cần sửa lại phần 3.",
      },
    });
    await prisma.assignmentSubmission.create({
      data: {
        enrollmentId: enrollmentA.id,
        assignmentId: assignmentReleasedId,
        attemptNo: 2,
        submissionText: "Bài làm attempt 2 của A (sau khi sửa)",
        externalUrl: "https://docs.google.com/document/d/a2",
        filesMeta: {
          files: [
            {
              upload_id: "up-a2",
              file_name: "bai-a2.pdf",
              mime_type: "application/pdf",
              size_bytes: "300000",
              storage_key: STORAGE_KEY_A2,
            },
          ],
        },
        isLate: true,
        status: "submitted",
      },
    });

    // studentB nộp 1 attempt cho CÙNG assignmentReleased — enrollment KHÁC hẳn (cohortB).
    await prisma.assignmentSubmission.create({
      data: {
        enrollmentId: enrollmentB.id,
        assignmentId: assignmentReleasedId,
        attemptNo: 1,
        submissionText: "Bài làm của B",
        externalUrl: null,
        filesMeta: {
          files: [
            {
              upload_id: "up-b1",
              file_name: "bai-b1.pdf",
              mime_type: "application/pdf",
              size_bytes: "150000",
              storage_key: STORAGE_KEY_B1,
            },
          ],
        },
        isLate: false,
        status: "passed",
      },
    });

    // studentC (completed) nộp 1 attempt của CHÍNH MÌNH — kiểm R-06 vẫn đọc được lịch sử cũ.
    await prisma.assignmentSubmission.create({
      data: {
        enrollmentId: enrollmentC.id,
        assignmentId: assignmentReleasedId,
        attemptNo: 1,
        submissionText: "Bài làm của C (đã completed)",
        externalUrl: null,
        filesMeta: Prisma.JsonNull,
        isLate: false,
        status: "passed",
      },
    });

    // -----------------------------------------------------------------------
    // D19 (Plan G task 1) — fixture RIÊNG cho studentG, xem comment ở khai báo biến phía trên cho
    // lý do thứ tự tạo CỐ Ý xáo trộn so với thứ tự hạn mong đợi.
    // -----------------------------------------------------------------------

    const cohortG = await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionV1Id,
        code: `G-T1-${suffix}`,
        title: "Cohort G (D19 order test)",
        startDate: new Date(),
      },
    });
    cohortGId = cohortG.id;

    const studentG = await prisma.nguoiDung.create({
      data: {
        email: `g-t1-student-g-${suffix}@example.test`,
        hoTen: "Student G (D19 order test)",
        roles: { create: { role: "student" } },
      },
    });
    studentGId = studentG.id;

    await prisma.enrollment.create({
      data: { userId: studentGId, cohortId: cohortGId, status: "active", activatedAt: new Date() },
    });

    const deadlinePlus1Day = new Date(fixedNow + 1 * 24 * 60 * 60 * 1000);
    const deadlinePlus5Days = new Date(fixedNow + 5 * 24 * 60 * 60 * 1000);
    const deadlinePlus7Days = new Date(fixedNow + 7 * 24 * 60 * 60 * 1000);
    const deadlinePlus10Days = new Date(fixedNow + 10 * 24 * 60 * 60 * 1000);

    // G1 tạo ĐẦU TIÊN (a.id nhỏ nhất trong 5) nhưng hạn MUỘN NHẤT (+10 ngày) -> phải xếp GẦN CUỐI.
    const lessonG1 = await prisma.lesson.create({
      data: {
        curriculumVersionId: versionV1Id,
        orderIndex: 20,
        title: "Order G1",
        assignment: {
          create: { title: "BTVN Order G1", promptMarkdown: "Đề G1.", maxAttempts: 3 },
        },
      },
      include: { assignment: true },
    });
    assignmentG1Id = lessonG1.assignment!.id;

    // G2 tạo THỨ HAI nhưng hạn SỚM NHẤT (+1 ngày) -> phải xếp ĐẦU TIÊN.
    const lessonG2 = await prisma.lesson.create({
      data: {
        curriculumVersionId: versionV1Id,
        orderIndex: 21,
        title: "Order G2",
        assignment: {
          create: { title: "BTVN Order G2", promptMarkdown: "Đề G2.", maxAttempts: 3 },
        },
      },
      include: { assignment: true },
    });
    assignmentG2Id = lessonG2.assignment!.id;

    // G3 tạo THỨ BA, KHÔNG có hạn (`assignmentDeadline` bỏ trống -> null) -> phải xếp SAU CÙNG
    // (NULLS LAST), dù `a.id` của nó nhỏ hơn G4/G5.
    const lessonG3 = await prisma.lesson.create({
      data: {
        curriculumVersionId: versionV1Id,
        orderIndex: 22,
        title: "Order G3 (không hạn)",
        assignment: {
          create: { title: "BTVN Order G3 (không hạn)", promptMarkdown: "Đề G3.", maxAttempts: 3 },
        },
      },
      include: { assignment: true },
    });
    assignmentG3Id = lessonG3.assignment!.id;

    // G4/G5 CÙNG hạn (+5 ngày) — tie-break bằng `l.order_index` (G4=23 < G5=24). remediation
    // G-T1-rem: `lessonG5` (order_index LỚN hơn) tạo TRƯỚC `lessonG4` (order_index NHỎ hơn) — CỐ Ý
    // NGƯỢC chiều với order_index, để `a.id(G5) < a.id(G4)` trong khi `order_index(G4) <
    // order_index(G5)`. Tie-break ĐÚNG (order_index) => [G4, G5]; tie-break SAI (a.id) => [G5, G4]
    // — hai kết quả khác nhau, phân biệt được (bản trước a.id/order_index cùng chiều nên không).
    const lessonG5 = await prisma.lesson.create({
      data: {
        curriculumVersionId: versionV1Id,
        orderIndex: 24,
        title: "Order G5 (hạn trùng G4, order_index LỚN hơn nhưng tạo TRƯỚC)",
        assignment: {
          create: { title: "BTVN Order G5", promptMarkdown: "Đề G5.", maxAttempts: 3 },
        },
      },
      include: { assignment: true },
    });
    assignmentG5Id = lessonG5.assignment!.id;

    const lessonG4 = await prisma.lesson.create({
      data: {
        curriculumVersionId: versionV1Id,
        orderIndex: 23,
        title: "Order G4 (hạn trùng G5, order_index NHỎ hơn nhưng tạo SAU)",
        assignment: {
          create: { title: "BTVN Order G4", promptMarkdown: "Đề G4.", maxAttempts: 3 },
        },
      },
      include: { assignment: true },
    });
    assignmentG4Id = lessonG4.assignment!.id;

    // G6/G7 — remediation G-T1-rem finding "Important" #2: CÙNG hạn (+7 ngày) VÀ CÙNG order_index
    // (26) — mọi khoá tie-break trước (hạn, order_index) đều HOÀ, chỉ `a.id ASC` phân biệt được.
    // order_index trùng nhau HỢP LỆ vì `UNIQUE(curriculum_version_id, order_index)` (migration 002)
    // chỉ áp trong CÙNG version — G6 ở versionV1Id, G7 ở versionV2Id (cohort/enrollment RIÊNG,
    // xem `cohortG2`/`studentG` enrollment thứ hai bên dưới). `lessonG6` tạo TRƯỚC `lessonG7` nên
    // `a.id(G6) < a.id(G7)` — thứ tự ĐÚNG = [G6, G7].
    const lessonG6 = await prisma.lesson.create({
      data: {
        curriculumVersionId: versionV1Id,
        orderIndex: 26,
        title: "Order G6 (hạn + order_index trùng G7, tạo TRƯỚC)",
        assignment: {
          create: { title: "BTVN Order G6", promptMarkdown: "Đề G6.", maxAttempts: 3 },
        },
      },
      include: { assignment: true },
    });
    assignmentG6Id = lessonG6.assignment!.id;

    const lessonG7 = await prisma.lesson.create({
      data: {
        curriculumVersionId: versionV2Id,
        orderIndex: 26,
        title: "Order G7 (hạn + order_index trùng G6, tạo SAU)",
        assignment: {
          create: { title: "BTVN Order G7", promptMarkdown: "Đề G7.", maxAttempts: 3 },
        },
      },
      include: { assignment: true },
    });
    assignmentG7Id = lessonG7.assignment!.id;

    // Cohort/enrollment RIÊNG cho G7 (curriculum V2) — studentG có enrollment THỨ HAI ở đây; xem
    // comment ở khai báo biến cho lý do (chỉ để tạo được order_index trùng G6 xuyên version, KHÔNG
    // liên quan `cohort_id` param của D20).
    const cohortG2 = await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionV2Id,
        code: `G-T1-G2-${suffix}`,
        title: "Cohort G2 (D19 order test — order_index trùng G6, khác version)",
        startDate: new Date(),
      },
    });
    cohortG2Id = cohortG2.id;
    await prisma.enrollment.create({
      data: { userId: studentGId, cohortId: cohortG2Id, status: "active", activatedAt: new Date() },
    });

    // Sessions — tất cả released (release_policy hợp lệ, released_at quá khứ). `assignmentDeadline`
    // set ĐÚNG theo thiết kế thứ tự phía trên; G3 CỐ Ý không set (giữ null).
    await prisma.cohortSession.create({
      data: {
        cohortId: cohortGId,
        lessonId: lessonG1.id,
        sessionDate: new Date(fixedNow - 3 * 60 * 60 * 1000),
        durationMinutes: 60,
        releasePolicy: "scheduled",
        releasedAt: pastReleasedAt,
        assignmentDeadline: deadlinePlus10Days,
        calendarEventUid: `g-t1-${suffix}-g1@hnca.test`,
      },
    });
    await prisma.cohortSession.create({
      data: {
        cohortId: cohortGId,
        lessonId: lessonG2.id,
        sessionDate: new Date(fixedNow - 3 * 60 * 60 * 1000),
        durationMinutes: 60,
        releasePolicy: "scheduled",
        releasedAt: pastReleasedAt,
        assignmentDeadline: deadlinePlus1Day,
        calendarEventUid: `g-t1-${suffix}-g2@hnca.test`,
      },
    });
    await prisma.cohortSession.create({
      data: {
        cohortId: cohortGId,
        lessonId: lessonG3.id,
        sessionDate: new Date(fixedNow - 3 * 60 * 60 * 1000),
        durationMinutes: 60,
        releasePolicy: "scheduled",
        releasedAt: pastReleasedAt,
        calendarEventUid: `g-t1-${suffix}-g3@hnca.test`,
      },
    });
    await prisma.cohortSession.create({
      data: {
        cohortId: cohortGId,
        lessonId: lessonG4.id,
        sessionDate: new Date(fixedNow - 3 * 60 * 60 * 1000),
        durationMinutes: 60,
        releasePolicy: "scheduled",
        releasedAt: pastReleasedAt,
        assignmentDeadline: deadlinePlus5Days,
        calendarEventUid: `g-t1-${suffix}-g4@hnca.test`,
      },
    });
    await prisma.cohortSession.create({
      data: {
        cohortId: cohortGId,
        lessonId: lessonG5.id,
        sessionDate: new Date(fixedNow - 3 * 60 * 60 * 1000),
        durationMinutes: 60,
        releasePolicy: "scheduled",
        releasedAt: pastReleasedAt,
        assignmentDeadline: deadlinePlus5Days,
        calendarEventUid: `g-t1-${suffix}-g5@hnca.test`,
      },
    });
    await prisma.cohortSession.create({
      data: {
        cohortId: cohortGId,
        lessonId: lessonG6.id,
        sessionDate: new Date(fixedNow - 3 * 60 * 60 * 1000),
        durationMinutes: 60,
        releasePolicy: "scheduled",
        releasedAt: pastReleasedAt,
        assignmentDeadline: deadlinePlus7Days,
        calendarEventUid: `g-t1-${suffix}-g6@hnca.test`,
      },
    });
    await prisma.cohortSession.create({
      data: {
        cohortId: cohortG2Id,
        lessonId: lessonG7.id,
        sessionDate: new Date(fixedNow - 3 * 60 * 60 * 1000),
        durationMinutes: 60,
        releasePolicy: "scheduled",
        releasedAt: pastReleasedAt,
        assignmentDeadline: deadlinePlus7Days,
        calendarEventUid: `g-t1-${suffix}-g7@hnca.test`,
      },
    });
  }, 60_000);

  afterAll(async () => {
    await prisma.submissionReview.deleteMany({
      where: { reviewerId: mentorId },
    });
    await prisma.assignmentSubmission.deleteMany({
      where: {
        assignmentId: {
          in: [
            assignmentReleasedId,
            assignmentNotReleasedId,
            assignmentLockedId,
            assignmentFutureReleaseId,
            assignmentV2Id,
          ],
        },
      },
    });
    await prisma.cohortSession.deleteMany({
      where: { cohortId: { in: [cohortAId, cohortBId, cohortGId, cohortG2Id] } },
    });
    await prisma.enrollment.deleteMany({
      where: {
        userId: { in: [studentAId, studentBId, studentCId, studentDId, studentEId, studentGId] },
      },
    });
    await prisma.cohort.deleteMany({
      where: { id: { in: [cohortAId, cohortBId, cohortGId, cohortG2Id] } },
    });
    await prisma.assignment.deleteMany({
      where: {
        id: {
          in: [
            assignmentReleasedId,
            assignmentNotReleasedId,
            assignmentLockedId,
            assignmentFutureReleaseId,
            assignmentV2Id,
            assignmentG1Id,
            assignmentG2Id,
            assignmentG3Id,
            assignmentG4Id,
            assignmentG5Id,
            assignmentG6Id,
            assignmentG7Id,
          ],
        },
      },
    });
    await prisma.lesson.deleteMany({
      where: {
        id: {
          in: [
            lessonReleasedId,
            lessonNotReleasedId,
            lessonLockedId,
            lessonFutureReleaseId,
            lessonV2Id,
          ],
        },
      },
    });
    // G1..G6 lessons không giữ id riêng (chỉ cần dọn theo curriculum version, xoá bên dưới qua
    // cascade của `curriculumVersion.deleteMany` sẽ KHÔNG cascade lesson — Prisma không tự cascade
    // theo mặc định ở quan hệ này, nên dọn tường minh bằng orderIndex + version thay vì giữ thêm
    // biến id chỉ để cleanup). G7 nằm ở versionV2Id (order_index=26, TRÙNG G6 xuyên version).
    await prisma.lesson.deleteMany({
      where: { curriculumVersionId: versionV1Id, orderIndex: { in: [20, 21, 22, 23, 24, 26] } },
    });
    await prisma.lesson.deleteMany({
      where: { curriculumVersionId: versionV2Id, orderIndex: 26 },
    });
    await prisma.curriculumVersion.deleteMany({ where: { id: { in: [versionV1Id, versionV2Id] } } });
    await prisma.course.deleteMany({ where: { id: courseId } });
    await prisma.userRole.deleteMany({
      where: {
        userId: {
          in: [studentAId, studentBId, studentCId, studentDId, studentEId, studentGId, mentorId],
        },
      },
    });
    await prisma.nguoiDung.deleteMany({
      where: {
        id: { in: [studentAId, studentBId, studentCId, studentDId, studentEId, studentGId, mentorId] },
      },
    });
    await prisma.$disconnect();
  });

  // -------------------------------------------------------------------------
  // R-05 GET /v1/me/assignments
  // -------------------------------------------------------------------------

  describe("getMyAssignments (R-05)", () => {
    test("studentA: chỉ thấy assignment của session ĐÃ release, nộp muộn qua hạn -> is_overdue=false, attempts_remaining kẹp sàn 0, latest_submission.id là SỐ", async () => {
      const rows = await service.getMyAssignments(studentAId, null, null);

      expect(rows).toHaveLength(1);
      const row = rows[0]!;
      expect(row.assignment_id).toBe(Number(assignmentReleasedId));
      // Đã nộp (attempt 2 `submitted`, `is_late`) dù hạn đã qua -> không còn là quá hạn.
      expect(row.is_overdue).toBe(false);
      expect(row.attempts_used).toBe(2);
      // `max_attempts = 1`, `attempts_used = 2` -> `max(0, 1 - 2)` PHẢI kẹp về 0, không phải -1.
      expect(row.attempts_remaining).toBe(0);
      // `latest_submission` PHẢI là attempt CAO NHẤT (2), không phải attempt đầu tiên. `id` là SỐ
      // (remediation finding "Important" — mẫu JSON `SPEC-web.md` `"id": 501` là số trần).
      expect(row.latest_submission).toEqual({
        id: expect.any(Number),
        attempt_no: 2,
        status: "submitted",
        submitted_at: expect.any(String),
        is_late: true,
      });

      // Acceptance row "R-05 không lộ đề buổi chưa release" — assignment của lessonNotReleased
      // (cùng curriculum version, cùng cohortA) TUYỆT ĐỐI không xuất hiện.
      expect(rows.some((r) => r.assignment_id === Number(assignmentNotReleasedId))).toBe(false);
    });

    test("studentB: CÙNG assignment_id (cùng curriculum version) nhưng is_overdue=false (deadline của cohortB chưa tới)", async () => {
      const rows = await service.getMyAssignments(studentBId, null, null);

      expect(rows).toHaveLength(1);
      const row = rows[0]!;
      expect(row.assignment_id).toBe(Number(assignmentReleasedId));
      // studentB đã `passed` -> is_overdue false.
      expect(row.is_overdue).toBe(false);
      expect(row.attempts_used).toBe(1);
      expect(row.attempts_remaining).toBe(0); // max_attempts=1, đã dùng 1
      expect(row.latest_submission?.status).toBe("passed");
    });

    test("?status=: studentA (đã nộp, qua hạn) chỉ khớp 'submitted'; studentD (chưa nộp, qua hạn) khớp 'overdue' với is_overdue=true", async () => {
      expect(await service.getMyAssignments(studentAId, null, "overdue")).toHaveLength(0);
      expect(await service.getMyAssignments(studentAId, null, "open")).toHaveLength(0);
      const submittedRows = await service.getMyAssignments(studentAId, null, "submitted");
      expect(submittedRows.map((r) => r.assignment_id)).toEqual([Number(assignmentReleasedId)]);

      const overdueRowsD = await service.getMyAssignments(studentDId, null, "overdue");
      expect(overdueRowsD).toHaveLength(1);
      expect(overdueRowsD[0]!.assignment_id).toBe(Number(assignmentReleasedId));
      expect(overdueRowsD[0]!.latest_submission).toBeNull();
      expect(overdueRowsD[0]!.is_overdue).toBe(true);
    });

    test("cohort_id chỉ định mà actor KHÔNG active enrollment ở đó -> 403 NOT_ENROLLED (hành vi giữ nguyên của getOpenAssignments)", async () => {
      await expect(
        service.getMyAssignments(studentAId, cohortBId, null),
      ).rejects.toMatchObject({ code: "NOT_ENROLLED" } satisfies Partial<HncaException>);
    });

    // Remediation finding "Blocking"/"Important" — mỗi guard của gate release/curriculum-version
    // được cô lập bằng MỘT session/assignment riêng (locked, released_at tương lai, cross-version
    // "released"), mang tiêu đề PHÂN BIỆT được. Gỡ đúng một vế khỏi câu SQL sản xuất (thao tác thủ
    // công lúc remediation, xem handoff) làm assertion tương ứng ở đây đỏ — không phải một bản
    // sao SQL viết tay trong chính file test.
    test("locked / released_at tương lai / cross-version 'released' đều KHÔNG lộ assignment (mỗi guard một session riêng, tách biệt)", async () => {
      const rows = await service.getMyAssignments(studentAId, null, null);
      const ids = rows.map((r) => r.assignment_id);

      expect(ids).not.toContain(Number(assignmentLockedId));
      expect(ids).not.toContain(Number(assignmentFutureReleaseId));
      expect(ids).not.toContain(Number(assignmentV2Id));
      // Sanity — guard không lỡ tay xoá luôn assignment hợp lệ của cùng cohort.
      expect(ids).toContain(Number(assignmentReleasedId));
    });

    // Remediation finding "Important" — P-STUDENT (`SPEC-web.md` §8b dòng ~1381).
    test("studentC (completed) và studentD (suspended) vẫn đọc được R-05; studentE (withdrawn — KHÔNG phải P-STUDENT) thì không", async () => {
      const rowsC = await service.getMyAssignments(studentCId, null, null);
      expect(rowsC.map((r) => r.assignment_id)).toContain(Number(assignmentReleasedId));

      const rowsD = await service.getMyAssignments(studentDId, null, null);
      expect(rowsD.map((r) => r.assignment_id)).toContain(Number(assignmentReleasedId));

      const rowsE = await service.getMyAssignments(studentEId, null, null);
      expect(rowsE).toEqual([]);
    });
  });

  // -------------------------------------------------------------------------
  // Remediation finding "Important" — chứng minh Bot (`getOpenAssignments`, API-BOT-11) giữ
  // NGUYÊN hành vi byte-for-byte sau khi `findOpenAssignmentsForUser` viết lại thành SQL: gọi
  // THẲNG repository với `["active"]` (đúng tham số Bot truyền) trên CÙNG bộ fixture P-STUDENT ở
  // trên — completed/suspended/withdrawn đều phải KHÔNG xuất hiện (khác R-05, nơi completed/
  // suspended CÓ xuất hiện), và field-for-field khớp shape Bot đã dùng trước remediation.
  // -------------------------------------------------------------------------

  describe("findOpenAssignmentsForUser(['active']) — Bot (API-BOT-11) giữ nguyên hành vi", () => {
    test("['active'] loại studentC (completed)/studentD (suspended)/studentE (withdrawn); studentA (active) vẫn ra ĐÚNG field Bot cần", async () => {
      const rowsA = await repo.findOpenAssignmentsForUser(studentAId, null, ["active"]);
      expect(rowsA).not.toBeNull();
      expect(rowsA).toHaveLength(1);
      const row = rowsA![0]!;
      expect(row.assignmentId).toBe(assignmentReleasedId);
      expect(row.cohortId).toBe(cohortAId);
      expect(row.title).toBe("BTVN Buổi 1");
      expect(row.deadline?.getTime()).toBe(pastDeadline.getTime());
      expect(row.maxAttempts).toBe(1);
      expect(row.currentAttempts).toBe(2);
      // Bot map field này thẳng vào `status` của response — phải khớp attempt MỚI NHẤT (attemptNo 2).
      expect(row.status).toBe("submitted");

      const rowsC = await repo.findOpenAssignmentsForUser(studentCId, null, ["active"]);
      expect(rowsC).toEqual([]);
      const rowsD = await repo.findOpenAssignmentsForUser(studentDId, null, ["active"]);
      expect(rowsD).toEqual([]);
      const rowsE = await repo.findOpenAssignmentsForUser(studentEId, null, ["active"]);
      expect(rowsE).toEqual([]);
    });

    test("Bot is_overdue cùng luật R-05: studentA đã nộp (muộn) qua hạn -> is_overdue=false, status='submitted'", async () => {
      const rows = await service.getOpenAssignments(studentAId, null);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        assignment_id: Number(assignmentReleasedId),
        status: "submitted",
        is_overdue: false,
      });
    });
  });

  // -------------------------------------------------------------------------
  // D19 (`.ai/DR-web-hoc-vien-v1.md` §8, Plan G task 1) — Panda chốt "theo hạn nộp gần nhất" THAY
  // THẾ hoàn toàn `ORDER BY e.id ASC, a.id ASC` của remediation A-T2-split. Fixture studentG (bảy
  // assignment, xem comment ở khai báo biến) tạo theo thứ tự chronological
  // [G1, G2, G3, G5, G4, G6, G7] (`a.id` tăng dần đúng thứ tự đó) — HOÀN TOÀN khác thứ tự hạn mong
  // đợi [G2, G4, G5, G6, G7, G1, G3], nên test này không thể tình cờ xanh nhờ trùng thứ tự tạo/id.
  //
  // remediation G-T1-rem (review job d739cfec0b82, CHANGES_REQUESTED trên 6f0d53e):
  //   finding "Important" #1 — bản trước gọi THẲNG `repo.findOpenAssignmentsForUser` cho "Bot path",
  //   không đi qua `SubmissionsService.getOpenAssignments` như plan Task 1 Verification đòi
  //   ("đúng thứ tự trên cả đường bot (`getOpenAssignments`) lẫn R-05") — sửa: gọi
  //   `service.getOpenAssignments` bên dưới.
  //   finding "Important" #2 — G4/G5 cũ có `order_index` và `a.id` CÙNG chiều nên tie-break sai
  //   (dùng a.id thay vì order_index) vẫn xanh; đã đảo chiều (xem comment ở khai báo biến) + thêm
  //   G6/G7 (cùng hạn VÀ cùng order_index) để khoá tie-break CUỐI CÙNG (`a.id ASC`) cũng được kiểm.
  // -------------------------------------------------------------------------

  describe("findOpenAssignmentsForUser — D19: thứ tự theo hạn hiệu lực (ORDER BY deadline ASC NULLS LAST, order_index ASC, a.id ASC)", () => {
    test("Bot path (SubmissionsService.getOpenAssignments — API-BOT-11): đúng dãy [G2 (+1d), G4 (+5d, order_index 23<24), G5 (+5d, order_index 24), G6 (+7d, order_index 26, a.id nhỏ), G7 (+7d, order_index 26, a.id lớn), G1 (+10d), G3 (không hạn, cuối cùng)]", async () => {
      const rows = await service.getOpenAssignments(studentGId, null);
      expect(rows.map((r) => r.assignment_id)).toEqual([
        Number(assignmentG2Id),
        Number(assignmentG4Id),
        Number(assignmentG5Id),
        Number(assignmentG6Id),
        Number(assignmentG7Id),
        Number(assignmentG1Id),
        Number(assignmentG3Id),
      ]);
    });

    // Không có spec nào freeze thứ tự R-05 (`SPEC-web.md` §8b.4 im lặng trước D19) — nhưng R-05
    // dùng CHUNG câu query với Bot path, nên khoá luôn để một thay đổi tương lai làm lệch thứ tự
    // của MỘT bên mà quên bên kia sẽ bị bắt ngay ở đây, thay vì lặng lẽ trôi.
    test("R-05 path (SubmissionsService.getMyAssignments): CÙNG dãy, cùng lý do (share chung câu query với Bot)", async () => {
      const rows = await service.getMyAssignments(studentGId, null, null);
      expect(rows.map((r) => r.assignment_id)).toEqual([
        Number(assignmentG2Id),
        Number(assignmentG4Id),
        Number(assignmentG5Id),
        Number(assignmentG6Id),
        Number(assignmentG7Id),
        Number(assignmentG1Id),
        Number(assignmentG3Id),
      ]);
    });
  });

  // -------------------------------------------------------------------------
  // R-06 GET /v1/me/assignments/:id/submissions
  // -------------------------------------------------------------------------

  describe("getMySubmissionHistory (R-06)", () => {
    test("studentA: đủ 2 attempt, đúng thứ tự attempt_no tăng dần, review có reviewer.ho_ten, id là SỐ, KHÔNG lộ storage_key", async () => {
      const rows = await service.getMySubmissionHistory(studentAId, assignmentReleasedId, null);

      expect(rows).toHaveLength(2);
      expect(rows.map((r) => r.attempt_no)).toEqual([1, 2]);

      const attempt1 = rows[0]!;
      // Remediation finding "Important" — `id` là SỐ (mẫu JSON `SPEC-web.md` R-06 `"id": 501`).
      expect(attempt1.id).toEqual(expect.any(Number));
      expect(attempt1.status).toBe("needs_revision");
      expect(attempt1.submission_text).toBe("Bài làm attempt 1 của A");
      expect(attempt1.files).toHaveLength(1);
      expect(attempt1.files[0]!.file_name).toBe("bai-a1.pdf");
      expect(attempt1.files[0]!.size_bytes).toBe(204800);
      expect(attempt1.files[0]!.download_url).toContain("signed");
      expect(attempt1.files[0]!.expires_at).toEqual(expect.any(String));
      expect(attempt1.review).toEqual({
        status: "needs_revision",
        score: "6.50",
        feedback_text: "Cần sửa lại phần 3.",
        reviewed_at: expect.any(String),
        reviewer: { ho_ten: "Mentor A" },
      });

      const attempt2 = rows[1]!;
      expect(attempt2.status).toBe("submitted");
      expect(attempt2.external_url).toBe("https://docs.google.com/document/d/a2");
      expect(attempt2.is_late).toBe(true);
      expect(attempt2.review).toBeNull();

      // §8b.3 — quét TOÀN BỘ response, không chỉ field `download_url` — `storage_key` không bao
      // giờ được rời server, dưới BẤT KỲ tên field nào.
      const serialized = JSON.stringify(rows);
      expect(serialized).not.toContain(STORAGE_KEY_A1);
      expect(serialized).not.toContain(STORAGE_KEY_A2);
      expect(serialized).not.toContain("storage_key");
      // reviewer chỉ có `ho_ten` — assertion `.toEqual` ở trên đã tự chặn field thừa (id/email
      // của mentor), không cần đoán số `mentorId` có lộ ra chuỗi hay không (số ngẫu nhiên từ
      // autoincrement có thể trùng ngẫu nhiên một chuỗi con khác trong response — không phải
      // phép kiểm đáng tin).
    });

    // Remediation finding "Important" — thay "MUTATION CHECK" bằng raw SQL trước đây: assertion
    // dưới CHÍNH LÀ thứ đỏ khi vế `enrollment_id` bị gỡ khỏi `findMySubmissionsForAssignment`
    // (đã xác nhận thủ công lúc remediation, xem handoff).
    test("studentB: CÙNG assignment_id nhưng chỉ thấy đúng 1 attempt CỦA CHÍNH MÌNH, không thấy 2 attempt của A", async () => {
      const rows = await service.getMySubmissionHistory(studentBId, assignmentReleasedId, null);

      expect(rows).toHaveLength(1);
      expect(rows[0]!.submission_text).toBe("Bài làm của B");
      expect(rows[0]!.status).toBe("passed");

      const serialized = JSON.stringify(rows);
      expect(serialized).not.toContain("của A"); // không lẫn submission_text của studentA
      expect(serialized).not.toContain(STORAGE_KEY_A1);
      expect(serialized).not.toContain(STORAGE_KEY_A2);
      expect(serialized).not.toContain(STORAGE_KEY_B1); // storage_key của chính B cũng không lộ
    });

    test("assignment thuộc curriculum version KHÁC (studentA không enroll) -> 404 ASSIGNMENT_NOT_FOUND", async () => {
      await expect(
        service.getMySubmissionHistory(studentAId, assignmentV2Id, null),
      ).rejects.toMatchObject({ code: "ASSIGNMENT_NOT_FOUND" } satisfies Partial<HncaException>);
    });

    test("assignment_id không tồn tại -> 404 ASSIGNMENT_NOT_FOUND", async () => {
      await expect(
        service.getMySubmissionHistory(studentAId, 999_999_999_999n, null),
      ).rejects.toMatchObject({ code: "ASSIGNMENT_NOT_FOUND" } satisfies Partial<HncaException>);
    });

    // Remediation finding "Important" — P-STUDENT áp dụng CẢ cho R-06.
    test("studentC (completed) đọc được submission cũ của chính mình; studentE (withdrawn) -> 404 (không phải P-STUDENT)", async () => {
      const rowsC = await service.getMySubmissionHistory(studentCId, assignmentReleasedId, null);
      expect(rowsC).toHaveLength(1);
      expect(rowsC[0]!.submission_text).toBe("Bài làm của C (đã completed)");
      expect(rowsC[0]!.status).toBe("passed");

      await expect(
        service.getMySubmissionHistory(studentEId, assignmentReleasedId, null),
      ).rejects.toMatchObject({ code: "ASSIGNMENT_NOT_FOUND" } satisfies Partial<HncaException>);
    });
  });
});
