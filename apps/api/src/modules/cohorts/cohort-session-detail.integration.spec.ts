import { PrismaClient } from "@prisma/client";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { CohortsRepository } from "./cohorts.repository";
import { CohortsService } from "./cohorts.service";
import { CurriculumRepository } from "../curriculum/curriculum.repository";
import { CurriculumService } from "../curriculum/curriculum.service";
import type { StorageService } from "../storage/storage.service";

/**
 * `GET /v1/me/cohort-sessions/:id` (DR-web-hoc-vien-v1 D2/D11, PLAN-web-hoc-vien-A-api Việc 1) —
 * integration test THẬT trên Postgres (không mock DB). Dựng ban đầu cho Acceptance rows (T1) của
 * dispatch `.dely-dispatch/prompt-A-T1.md`; sửa theo D11 (DR §7, Panda DUYỆT 11/09/2026) ở
 * dispatch `.dely-dispatch/prompt-C-T1.md` — enrollment `completed` giờ xem lại được, `suspended`
 * vẫn không.
 *
 * Gọi thẳng `CohortsRepository`/`CohortsService` (kèm `CurriculumRepository`/`CurriculumService`
 * thật, `StorageService` FAKE chỉ ký URL tất định — "Cannot be observed": R2 thật cần biến
 * `R2_*` trên prod) — cùng pattern `cohort-session-release.integration.spec.ts`: build service
 * bằng tay với `PrismaClient` thật, không boot `AppModule`/Better Auth (route đã có 1 unit test
 * riêng qua `me.controller.spec.ts` cho tầng HTTP/guard, ngoài scope test này).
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
    "cohort-session-detail.integration.spec.ts requires DATABASE_URL; do not skip this test.",
  );
}
assertNotProductionDatabase(DATABASE_URL);

const fakeStorageService = {
  signDownloadUrl: async (storageKey: string, expiresInSeconds: number) =>
    `https://r2.test.local/signed/${encodeURIComponent(storageKey)}?ttl=${expiresInSeconds}`,
} as unknown as StorageService;

describe("GET /v1/me/cohort-sessions/:id — D2 (integration thật trên PostgreSQL)", () => {
  let prisma: PrismaClient;
  let cohortsRepo: CohortsRepository;
  let cohortsService: CohortsService;

  // Entities dùng chung cho cả suite — dựng MỘT lần ở `beforeAll` (không phải mỗi `it`) vì
  // scenario cần nhiều cohort/session/enrollment phối hợp với nhau, dựng lại mỗi test tốn thời
  // gian và không cần thiết (không có test nào ghi/đổi state của test khác — toàn bộ route là
  // READ-only).
  let courseId: bigint;
  let versionV1Id: bigint;
  let versionV2Id: bigint;
  // Ba lesson RIÊNG trong V1 — `UNIQUE(cohort_id, lesson_id)` (migration 003) cấm hai buổi của
  // CÙNG một cohort trỏ chung một lesson, nên ba session của cohortA (released+ended,
  // released+ongoing, chưa release) phải dùng ba lesson khác nhau.
  let lessonV1EndedId: bigint;
  let lessonV1OngoingId: bigint;
  let lessonV1NotReleasedId: bigint;
  let lessonV1PastNotReleasedId: bigint;
  let lessonV1FutureReleaseId: bigint;
  let lessonV2Id: bigint;
  let cohortAId: bigint; // version V1 — studentA enrolled
  let cohortBId: bigint; // version V1 — studentB enrolled (lớp KHÁC của studentA)
  let studentAId: bigint;
  let studentBId: bigint;
  // R-40 vẫn hẹp hơn P-STUDENT của R-03 nhưng KHÔNG còn trùng khít `status='active'` — D11 (DR §7,
  // Panda DUYỆT 11/09/2026) NỚI thêm `completed` (học viên đã học xong xem lại được), giữ nguyên
  // chặn `suspended`. Hai actor này CÙNG enrolled cohortA (như studentA) NHƯNG với status khác
  // `active`, để kiểm CHÍNH biến trạng thái đó, không lẫn với "không enroll" (đã có
  // `sessionOtherCohortId`/studentB) hay "lớp khác".
  let studentCompletedId: bigint; // enrolled cohortA, status='completed' — D11: R-40 giờ CHẤP NHẬN (trước đây KHÔNG)
  let studentSuspendedId: bigint; // enrolled cohortA, status='suspended' — R-40 vẫn KHÔNG chấp nhận (D11 không đổi)

  let sessionReleasedEndedId: bigint; // released, đã kết thúc — full content + recording
  let sessionReleasedOngoingId: bigint; // released, CHƯA kết thúc — recording phải ẩn
  let sessionNotReleasedId: bigint; // chưa release — mọi nội dung phải null/[]
  let sessionNotReleasedPastEndId: bigint; // CHƯA release nhưng end_time đã QUA — recording vẫn phải ẩn
  let sessionFutureReleaseId: bigint; // released_at là MỘT GIỜ SAU — `released_at IS NOT NULL` nhưng chưa tới hạn
  let sessionOtherCohortId: bigint; // thuộc cohortB — studentA không được đọc
  let sessionVersionMismatchId: bigint; // cohortA nhưng lesson thuộc versionV2 (dữ liệu hỏng mô phỏng)

  const STORAGE_KEY = "slides/v1-lesson/deck.pdf";
  const RECORDING_VIDEO_ID = "dQw4w9WgXcQ"; // 11 ký tự, dạng id YouTube hợp lệ (D3/A-1)
  const LESSON_VIDEO_ID = "abcdEFGH123"; // 11 ký tự
  // Remediation round 2 (đo được TRONG lúc chạy mutation check thủ công của chính phiên này):
  // gate `meeting_recording_id` là `is_released AND is_ended` — hai vế ĐỘC LẬP, cần MỘT fixture
  // riêng cho từng vế mới bắt được cả hai. Fixture "chưa release" (session_date tương lai) chỉ
  // bắt được mất vế `is_ended` (dropped `is_released`, giữ `is_ended` → is_ended vẫn false ở đó
  // nên không leak, đo thật bằng cách gỡ tay: KHÔNG test nào đỏ). Thêm buổi đã QUA end_time từ
  // lâu nhưng CHƯA từng release để bắt riêng vế `is_released`.
  const PAST_NOT_RELEASED_RECORDING_ID = "pppNNNeee77"; // 11 ký tự

  // Remediation (review độc lập `34fba98` finding "Important"): fixture "chưa release" TRƯỚC
  // ĐÂY không mang dữ liệu thật ở BẤT KỲ field bị gate nào (không resource, không assignment,
  // không video, không recording, không meeting_*) — nên gỡ từng vệ đơn lẻ trong SQL không hề
  // làm test đỏ (mọi field vốn đã `null`/`[]` vì KHÔNG CÓ GÌ để lộ). Nạp dữ liệu THẬT vào MỌI
  // field bị gate của buổi CHƯA release, dùng giá trị RIÊNG (khác hẳn buổi đã release) để không
  // thể nhầm "đang đọc đúng field" với "đang đọc field của buổi khác".
  const NOT_RELEASED_STORAGE_KEY = "slides/v1-lesson-not-released/deck-mat.pdf";
  const NOT_RELEASED_VIDEO_ID = "zzzYYYxxx99"; // 11 ký tự
  const NOT_RELEASED_RECORDING_ID = "qqqWWWeee88"; // 11 ký tự

  // Buổi có `released_at` ở tương lai: giá trị RIÊNG cho mọi field bị gate.
  const FUTURE_RELEASE_STORAGE_KEY = "slides/v1-lesson-future-release/deck-hen-gio.pdf";
  const FUTURE_RELEASE_VIDEO_ID = "fffRRReee55"; // 11 ký tự
  const FUTURE_RELEASE_RECORDING_ID = "ggg777Hhh66"; // 11 ký tự

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    cohortsRepo = new CohortsRepository(prisma as never);
    const curriculumRepo = new CurriculumRepository(prisma as never);
    const curriculumService = new CurriculumService(
      prisma as never,
      curriculumRepo,
      {} as never, // OutboxWriterService — không lệnh nào trong đường đọc này emit outbox
      {} as never, // AuditWriterService — không lệnh nào trong đường đọc này ghi audit
      fakeStorageService,
    );
    cohortsService = new CohortsService(
      prisma as never,
      cohortsRepo,
      {} as never,
      {} as never,
      undefined,
      undefined,
      curriculumService,
    );

    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const course = await prisma.course.create({
      data: { slug: `d2-course-${suffix}`, title: "D2 integration course" },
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

    const lessonV1Ended = await prisma.lesson.create({
      data: {
        curriculumVersionId: versionV1Id,
        orderIndex: 1,
        title: "Buổi 1 — Nội dung thật (V1)",
        description: "Mô tả chi tiết buổi 1 — CHỈ được lộ khi đã release.",
        videoId: LESSON_VIDEO_ID,
        resources: {
          create: [
            {
              title: "Slide buổi 1",
              resourceType: "slide_pdf",
              storageKey: STORAGE_KEY,
              fileSizeBytes: 2048000n,
            },
            {
              title: "Tài liệu tham khảo",
              resourceType: "external_link",
              externalUrl: "https://example.test/tai-lieu",
            },
          ],
        },
        assignment: {
          create: {
            title: "BTVN buổi 1",
            promptMarkdown: "Làm bài tập 1-5.",
            maxAttempts: 3,
          },
        },
      },
    });
    lessonV1EndedId = lessonV1Ended.id;

    const lessonV1Ongoing = await prisma.lesson.create({
      data: {
        curriculumVersionId: versionV1Id,
        orderIndex: 2,
        title: "Buổi 2 — đang diễn ra",
        description: "Mô tả buổi 2.",
      },
    });
    lessonV1OngoingId = lessonV1Ongoing.id;

    const lessonV1NotReleased = await prisma.lesson.create({
      data: {
        curriculumVersionId: versionV1Id,
        orderIndex: 3,
        title: "Buổi 3 — chưa release",
        description: "Mô tả buổi 3 — không được lộ vì chưa release.",
        videoId: NOT_RELEASED_VIDEO_ID,
        resources: {
          create: [
            {
              title: "Slide buổi 3 (mật, chưa release)",
              resourceType: "slide_pdf",
              storageKey: NOT_RELEASED_STORAGE_KEY,
              fileSizeBytes: 1024000n,
            },
            {
              title: "Tài liệu buổi 3 (mật, chưa release)",
              resourceType: "external_link",
              externalUrl: "https://example.test/tai-lieu-buoi-3-mat",
            },
          ],
        },
        assignment: {
          create: {
            title: "BTVN buổi 3 (mật, chưa release)",
            promptMarkdown: "Đề bài buổi 3 — không được lộ trước khi release.",
            maxAttempts: 2,
          },
        },
      },
    });
    lessonV1NotReleasedId = lessonV1NotReleased.id;

    const lessonV1PastNotReleased = await prisma.lesson.create({
      data: {
        curriculumVersionId: versionV1Id,
        orderIndex: 4,
        title: "Buổi 4 — đã qua giờ, vẫn chưa release",
      },
    });
    lessonV1PastNotReleasedId = lessonV1PastNotReleased.id;

    const lessonV1FutureRelease = await prisma.lesson.create({
      data: {
        curriculumVersionId: versionV1Id,
        orderIndex: 5,
        title: "Buổi 5 — hẹn giờ mở, chưa tới giờ",
        description: "Mô tả buổi 5 — không được lộ trước giờ hẹn.",
        videoId: FUTURE_RELEASE_VIDEO_ID,
        resources: {
          create: [
            {
              title: "Slide buổi 5 (hẹn giờ mở)",
              resourceType: "slide_pdf",
              storageKey: FUTURE_RELEASE_STORAGE_KEY,
              fileSizeBytes: 512000n,
            },
          ],
        },
        assignment: {
          create: {
            title: "BTVN buổi 5 (hẹn giờ mở)",
            promptMarkdown: "Đề bài buổi 5 — không được lộ trước giờ hẹn.",
            maxAttempts: 2,
          },
        },
      },
    });
    lessonV1FutureReleaseId = lessonV1FutureRelease.id;

    const lessonV2 = await prisma.lesson.create({
      data: {
        curriculumVersionId: versionV2Id,
        orderIndex: 1,
        title: "Buổi 1 — Nội dung version KHÁC (V2), KHÔNG được lộ cho lớp V1",
        description: "Mô tả V2 — nếu lộ ở lớp V1 là rò rỉ giữa curriculum version.",
      },
    });
    lessonV2Id = lessonV2.id;

    const cohortA = await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionV1Id,
        code: `D2-A-${suffix}`,
        title: "Cohort A (V1)",
        startDate: new Date(),
      },
    });
    cohortAId = cohortA.id;

    const cohortB = await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionV1Id,
        code: `D2-B-${suffix}`,
        title: "Cohort B (V1, lớp khác)",
        startDate: new Date(),
      },
    });
    cohortBId = cohortB.id;

    const studentA = await prisma.nguoiDung.create({
      data: {
        email: `d2-student-a-${suffix}@example.test`,
        hoTen: "Student A",
        roles: { create: { role: "student" } },
      },
    });
    studentAId = studentA.id;
    const studentB = await prisma.nguoiDung.create({
      data: {
        email: `d2-student-b-${suffix}@example.test`,
        hoTen: "Student B",
        roles: { create: { role: "student" } },
      },
    });
    studentBId = studentB.id;
    const studentCompleted = await prisma.nguoiDung.create({
      data: {
        email: `d2-student-completed-${suffix}@example.test`,
        hoTen: "Student Completed",
        roles: { create: { role: "student" } },
      },
    });
    studentCompletedId = studentCompleted.id;
    const studentSuspended = await prisma.nguoiDung.create({
      data: {
        email: `d2-student-suspended-${suffix}@example.test`,
        hoTen: "Student Suspended",
        roles: { create: { role: "student" } },
      },
    });
    studentSuspendedId = studentSuspended.id;

    await prisma.enrollment.create({
      data: { userId: studentAId, cohortId: cohortAId, status: "active", activatedAt: new Date() },
    });
    await prisma.enrollment.create({
      data: { userId: studentBId, cohortId: cohortBId, status: "active", activatedAt: new Date() },
    });
    // CÙNG cohortA với studentA (active) — chỉ khác status, để cô lập đúng biến "trạng thái
    // enrollment" (không lẫn với "cohort khác"/"không enroll").
    await prisma.enrollment.create({
      data: {
        userId: studentCompletedId,
        cohortId: cohortAId,
        status: "completed",
        activatedAt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
        completedAt: new Date(),
      },
    });
    await prisma.enrollment.create({
      data: {
        userId: studentSuspendedId,
        cohortId: cohortAId,
        status: "suspended",
        activatedAt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
      },
    });

    const now = Date.now();
    const past = new Date(now - 3 * 60 * 60 * 1000); // 3h trước
    const deadline = new Date(now + 7 * 24 * 60 * 60 * 1000);

    // 1) Đã release, đã kết thúc (bắt đầu 3h trước, 120 phút -> end_time 1h trước < now).
    const sessionReleasedEnded = await prisma.cohortSession.create({
      data: {
        cohortId: cohortAId,
        lessonId: lessonV1EndedId,
        sessionDate: past,
        durationMinutes: 120,
        releasePolicy: "scheduled",
        releasedAt: new Date(now - 24 * 60 * 60 * 1000),
        meetingRecordingId: RECORDING_VIDEO_ID,
        assignmentDeadline: deadline,
        calendarEventUid: `d2-${suffix}-ended@hnca.test`,
      },
    });
    sessionReleasedEndedId = sessionReleasedEnded.id;

    // 2) Đã release nhưng ĐANG diễn ra (bắt đầu bây giờ, 120 phút -> end_time trong tương lai).
    const sessionReleasedOngoing = await prisma.cohortSession.create({
      data: {
        cohortId: cohortAId,
        lessonId: lessonV1OngoingId,
        sessionDate: new Date(now - 5 * 60 * 1000), // bắt đầu 5 phút trước
        durationMinutes: 120,
        releasePolicy: "scheduled",
        releasedAt: new Date(now - 60 * 60 * 1000),
        meetingRecordingId: RECORDING_VIDEO_ID,
        assignmentDeadline: deadline,
        calendarEventUid: `d2-${suffix}-ongoing@hnca.test`,
      },
    });
    sessionReleasedOngoingId = sessionReleasedOngoing.id;

    // 3) Chưa release (released_at NULL) — MỌI field bị gate mang dữ liệu THẬT (xem comment ở
    // khai báo hằng số phía trên): meeting_provider/url/passcode/recording_id đều có giá trị.
    const sessionNotReleased = await prisma.cohortSession.create({
      data: {
        cohortId: cohortAId,
        lessonId: lessonV1NotReleasedId,
        sessionDate: new Date(now + 24 * 60 * 60 * 1000),
        durationMinutes: 120,
        releasePolicy: "scheduled",
        releasedAt: null,
        meetingProvider: "zoom",
        meetingUrl: "https://zoom.us/j/999999999",
        meetingPasscode: "mat-khau-mat",
        meetingRecordingId: NOT_RELEASED_RECORDING_ID,
        assignmentDeadline: deadline,
        calendarEventUid: `d2-${suffix}-not-released@hnca.test`,
      },
    });
    sessionNotReleasedId = sessionNotReleased.id;

    // 3b) CHƯA release VÀ đã qua `end_time` từ lâu (session_date 48h trước, duration 120 phút).
    // Khác session (3): session (3) không bắt được nếu mất vế `is_released` của gate recording vì
    // `is_ended` của nó vốn đã `false` (session_date ở tương lai) — cần buổi này để `is_ended` là
    // `true` mà `is_released` vẫn `false`, cô lập đúng vế còn lại.
    const sessionNotReleasedPastEnd = await prisma.cohortSession.create({
      data: {
        cohortId: cohortAId,
        lessonId: lessonV1PastNotReleasedId,
        sessionDate: new Date(now - 48 * 60 * 60 * 1000),
        durationMinutes: 120,
        releasePolicy: "scheduled",
        releasedAt: null,
        meetingRecordingId: PAST_NOT_RELEASED_RECORDING_ID,
        calendarEventUid: `d2-${suffix}-not-released-past-end@hnca.test`,
      },
    });
    sessionNotReleasedPastEndId = sessionNotReleasedPastEnd.id;

    // 3c) `released_at` KHÔNG null nhưng ở TƯƠNG LAI (một giờ sau), buổi đã kết thúc (bắt đầu 3h
    // trước, 60 phút) để cả vế `is_ended` của gate recording đều đúng — chỉ `released_at <= now()`
    // giữ buổi này đóng. Mọi field bị gate mang dữ liệu thật.
    const sessionFutureRelease = await prisma.cohortSession.create({
      data: {
        cohortId: cohortAId,
        lessonId: lessonV1FutureReleaseId,
        sessionDate: past,
        durationMinutes: 60,
        releasePolicy: "scheduled",
        releasedAt: new Date(now + 60 * 60 * 1000),
        meetingProvider: "zoom",
        meetingUrl: "https://zoom.us/j/555000555",
        meetingPasscode: "hen-gio-mat",
        meetingRecordingId: FUTURE_RELEASE_RECORDING_ID,
        assignmentDeadline: deadline,
        calendarEventUid: `d2-${suffix}-future-release@hnca.test`,
      },
    });
    sessionFutureReleaseId = sessionFutureRelease.id;

    // 4) Thuộc cohortB — studentA (chỉ enroll cohortA) KHÔNG được đọc.
    const sessionOtherCohort = await prisma.cohortSession.create({
      data: {
        cohortId: cohortBId,
        lessonId: lessonV1EndedId,
        sessionDate: past,
        durationMinutes: 120,
        releasePolicy: "scheduled",
        releasedAt: new Date(now - 24 * 60 * 60 * 1000),
        calendarEventUid: `d2-${suffix}-other-cohort@hnca.test`,
      },
    });
    sessionOtherCohortId = sessionOtherCohort.id;

    // 5) Dữ liệu hỏng mô phỏng: cohortA (version V1) nhưng lesson_id trỏ vào lesson của V2 —
    // KHÔNG đi qua `CohortsService.createSessions` (hàm đó kiểm INV-002) nên chèn thẳng bằng
    // Prisma `create` (tương đương raw INSERT, KHÔNG có CHECK/FK nào ở DB ép version phải khớp
    // — chỉ predicate ở query đọc mới chặn được, đúng thứ Acceptance row "Không đọc được nội
    // dung của version khác" cần quan sát đỏ).
    const sessionVersionMismatch = await prisma.cohortSession.create({
      data: {
        cohortId: cohortAId,
        lessonId: lessonV2Id,
        sessionDate: past,
        durationMinutes: 120,
        releasePolicy: "scheduled",
        releasedAt: new Date(now - 24 * 60 * 60 * 1000),
        calendarEventUid: `d2-${suffix}-version-mismatch@hnca.test`,
      },
    });
    sessionVersionMismatchId = sessionVersionMismatch.id;
  }, 60_000);

  afterAll(async () => {
    await prisma.cohortSession.deleteMany({ where: { cohortId: { in: [cohortAId, cohortBId] } } });
    await prisma.enrollment.deleteMany({
      where: { userId: { in: [studentAId, studentBId, studentCompletedId, studentSuspendedId] } },
    });
    await prisma.cohort.deleteMany({ where: { id: { in: [cohortAId, cohortBId] } } });
    await prisma.assignment.deleteMany({
      where: {
        lessonId: { in: [lessonV1EndedId, lessonV1NotReleasedId, lessonV1FutureReleaseId] },
      },
    });
    await prisma.lessonResource.deleteMany({
      where: {
        lessonId: { in: [lessonV1EndedId, lessonV1NotReleasedId, lessonV1FutureReleaseId] },
      },
    });
    await prisma.lesson.deleteMany({
      where: {
        id: {
          in: [
            lessonV1EndedId,
            lessonV1OngoingId,
            lessonV1NotReleasedId,
            lessonV1PastNotReleasedId,
            lessonV1FutureReleaseId,
            lessonV2Id,
          ],
        },
      },
    });
    await prisma.curriculumVersion.deleteMany({ where: { id: { in: [versionV1Id, versionV2Id] } } });
    await prisma.course.deleteMany({ where: { id: courseId } });
    await prisma.userRole.deleteMany({
      where: { userId: { in: [studentAId, studentBId, studentCompletedId, studentSuspendedId] } },
    });
    await prisma.nguoiDung.deleteMany({
      where: { id: { in: [studentAId, studentBId, studentCompletedId, studentSuspendedId] } },
    });
    await prisma.$disconnect();
  });

  test("buổi ĐÃ release + ĐÃ kết thúc: đủ description/resources/assignment/recording/video, KHÔNG lộ storage_key", async () => {
    const dto = await cohortsService.getStudentSessionDetail(
      studentAId,
      sessionReleasedEndedId,
    );

    const cohortA = await prisma.cohort.findUniqueOrThrow({ where: { id: cohortAId } });
    expect(dto.cohort).toEqual({
      id: Number(cohortAId),
      code: cohortA.code,
      title: "Cohort A (V1)",
    });
    expect(dto.is_released).toBe(true);
    expect(dto.lesson.title).toBe("Buổi 1 — Nội dung thật (V1)");
    expect(dto.lesson.description).toBe(
      "Mô tả chi tiết buổi 1 — CHỈ được lộ khi đã release.",
    );
    expect(dto.assignment).toEqual({
      id: expect.any(Number),
      title: "BTVN buổi 1",
      prompt_markdown: "Làm bài tập 1-5.",
      max_attempts: 3,
      deadline: expect.any(String),
    });
    expect(dto.resources).toHaveLength(2);
    const privateResource = dto.resources.find((r) => r.resource_type === "slide_pdf");
    const externalResource = dto.resources.find((r) => r.resource_type === "external_link");
    expect(privateResource?.download_url).toContain("signed");
    expect(privateResource?.expires_at).toEqual(expect.any(String));
    expect(externalResource?.external_url).toBe("https://example.test/tai-lieu");
    expect(dto.recording).toEqual({ provider: "youtube", video_id: RECORDING_VIDEO_ID });
    expect(dto.video).toEqual({ provider: "youtube", video_id: LESSON_VIDEO_ID });

    // §8b.3 — `storage_key` không bao giờ được rời server. Quét TOÀN BỘ response JSON, không
    // chỉ field `resources[].download_url` (Counterexample: "Trả nguyên `files_meta` JSONB").
    const serialized = JSON.stringify(dto);
    expect(serialized).not.toContain(STORAGE_KEY);
    expect(serialized).not.toContain("storage_key");
  });

  test("buổi ĐÃ release nhưng CHƯA kết thúc: recording vẫn ẩn dù meeting_recording_id có giá trị", async () => {
    const dto = await cohortsService.getStudentSessionDetail(
      studentAId,
      sessionReleasedOngoingId,
    );

    expect(dto.is_released).toBe(true);
    expect(dto.recording).toBeNull();
    // Nội dung khác VẪN lộ đúng luật (chỉ recording bị chặn thêm bởi `end_time`).
    expect(dto.lesson.description).not.toBeNull();
  });

  test("buổi CHƯA release: description/resources/assignment/recording/video và meeting_* đều null/[] — không lộ nội dung (fixture mang dữ liệu THẬT ở mọi field bị gate)", async () => {
    const dto = await cohortsService.getStudentSessionDetail(
      studentAId,
      sessionNotReleasedId,
    );

    expect(dto.is_released).toBe(false);
    expect(dto.lesson.title).toBe("Buổi 3"); // rút gọn theo order_index, cùng luật R-03
    expect(dto.lesson.description).toBeNull();
    expect(dto.resources).toEqual([]);
    expect(dto.assignment).toBeNull();
    expect(dto.recording).toBeNull();
    expect(dto.video).toBeNull();
    expect(dto.meeting_provider).toBeNull();
    expect(dto.meeting_url).toBeNull();
    expect(dto.meeting_passcode).toBeNull();

    // Fixture này CÓ dữ liệu thật ở mọi field trên (xem `beforeAll`) — quét response để chắc
    // chắn không giá trị nào trong số đó lọt ra dưới bất kỳ tên field nào, không chỉ field mà
    // ta nghĩ tới đầu tiên.
    const serialized = JSON.stringify(dto);
    expect(serialized).not.toContain("Mô tả buổi 3");
    expect(serialized).not.toContain("Slide buổi 3");
    expect(serialized).not.toContain("Tài liệu buổi 3");
    expect(serialized).not.toContain("BTVN buổi 3");
    expect(serialized).not.toContain("Đề bài buổi 3");
    expect(serialized).not.toContain(NOT_RELEASED_STORAGE_KEY);
    expect(serialized).not.toContain("storage_key");
    expect(serialized).not.toContain(NOT_RELEASED_VIDEO_ID);
    expect(serialized).not.toContain(NOT_RELEASED_RECORDING_ID);
    expect(serialized).not.toContain("zoom.us");
    expect(serialized).not.toContain("mat-khau-mat");
  });

  // Remediation round 3 (scoped re-review `34fba98..3c7b09d`, finding còn lại): mọi test phía
  // trên kiểm qua `cohortsService.getStudentSessionDetail` — tức qua CẢ `toSessionDetailDto`.
  // `toSessionDetailDto` chỉ dựng `dto.video` khi `row.lesson.videoId` khác null (xem
  // `cohorts.service.ts`), nên nếu RIÊNG cột `lesson_video_provider` rò ở SQL (còn `videoId` vẫn
  // gate đúng), `dto.video` vẫn là `null` như thường — không assertion nào ở tầng DTO phát hiện
  // được. Test dưới đây gọi THẲNG `cohortsRepo.findStudentSessionDetail` (bỏ qua
  // `toSessionDetailDto`) để kiểm ĐÚNG tầng mà gate thật sự nằm — raw row của repository — cho
  // MỌI field bị gate, không chỉ field DTO tình cờ có dùng tới.
  test("REPOSITORY: raw row của findStudentSessionDetail cho buổi CHƯA release — MỌI field bị gate = null/[] (kể cả lesson.videoProvider, field DTO không bao giờ đọc riêng)", async () => {
    const row = await cohortsRepo.findStudentSessionDetail(studentAId, sessionNotReleasedId);

    expect(row).not.toBeNull();
    if (!row) return; // narrow cho TypeScript — `expect` phía trên đã fail test nếu null

    expect(row.isReleased).toBe(false);
    expect(row.meetingProvider).toBeNull();
    expect(row.meetingUrl).toBeNull();
    expect(row.meetingPasscode).toBeNull();
    expect(row.meetingRecordingId).toBeNull();
    expect(row.lesson.description).toBeNull();
    // Cột trọng tâm của finding này — DTO không bao giờ đọc riêng cột này (chỉ đọc khi
    // `videoId` cũng có giá trị), nên đây là assertion DUY NHẤT trong toàn bộ file bắt được nếu
    // gate của CHÍNH cột này (không phải `lesson_video_id`) bị gỡ.
    expect(row.lesson.videoProvider).toBeNull();
    expect(row.lesson.videoId).toBeNull();
    expect(row.resources).toEqual([]);
    expect(row.assignment).toBeNull();
  });

  test("buổi ĐÃ QUA end_time từ lâu nhưng CHƯA release: recording vẫn ẩn (is_released là vế bắt buộc riêng, không suy được từ is_ended)", async () => {
    const dto = await cohortsService.getStudentSessionDetail(
      studentAId,
      sessionNotReleasedPastEndId,
    );

    expect(dto.is_released).toBe(false);
    expect(dto.recording).toBeNull();
    const serialized = JSON.stringify(dto);
    expect(serialized).not.toContain(PAST_NOT_RELEASED_RECORDING_ID);
  });

  test("buổi có released_at ở TƯƠNG LAI (đã kết thúc, release_policy='scheduled'): chưa mở — không lộ nội dung, meeting_*, recording", async () => {
    const dto = await cohortsService.getStudentSessionDetail(studentAId, sessionFutureReleaseId);

    expect(dto.is_released).toBe(false);
    expect(dto.lesson.title).toBe("Buổi 5");
    expect(dto.lesson.description).toBeNull();
    expect(dto.resources).toEqual([]);
    expect(dto.assignment).toBeNull();
    expect(dto.recording).toBeNull();
    expect(dto.video).toBeNull();
    expect(dto.meeting_provider).toBeNull();
    expect(dto.meeting_url).toBeNull();
    expect(dto.meeting_passcode).toBeNull();

    const serialized = JSON.stringify(dto);
    expect(serialized).not.toContain("Mô tả buổi 5");
    expect(serialized).not.toContain("Slide buổi 5");
    expect(serialized).not.toContain("BTVN buổi 5");
    expect(serialized).not.toContain("Đề bài buổi 5");
    expect(serialized).not.toContain(FUTURE_RELEASE_STORAGE_KEY);
    expect(serialized).not.toContain(FUTURE_RELEASE_VIDEO_ID);
    expect(serialized).not.toContain(FUTURE_RELEASE_RECORDING_ID);
    expect(serialized).not.toContain("zoom.us");
    expect(serialized).not.toContain("hen-gio-mat");
  });

  test("REPOSITORY: raw row của findStudentSessionDetail cho buổi released_at ở TƯƠNG LAI — isReleased=false, mọi field bị gate = null/[]", async () => {
    const row = await cohortsRepo.findStudentSessionDetail(studentAId, sessionFutureReleaseId);

    expect(row).not.toBeNull();
    if (!row) return;

    expect(row.isReleased).toBe(false);
    expect(row.meetingProvider).toBeNull();
    expect(row.meetingUrl).toBeNull();
    expect(row.meetingPasscode).toBeNull();
    expect(row.meetingRecordingId).toBeNull();
    expect(row.lesson.description).toBeNull();
    expect(row.lesson.videoProvider).toBeNull();
    expect(row.lesson.videoId).toBeNull();
    expect(row.resources).toEqual([]);
    expect(row.assignment).toBeNull();
  });

  test("buổi thuộc lớp KHÁC (studentA không enroll cohortB) -> 404 NOT_FOUND", async () => {
    await expect(
      cohortsService.getStudentSessionDetail(studentAId, sessionOtherCohortId),
    ).rejects.toMatchObject({ code: "NOT_FOUND" } satisfies Partial<HncaException>);
  });

  // D11 (DR §7, Panda DUYỆT 11/09/2026 — sửa D2/D3, thay thế finding cũ của review tích hợp plan
  // A): học viên đã học xong (`completed`) giờ xem lại được buổi + recording của lớp mình.
  // `studentCompletedId`/`studentSuspendedId` CÙNG enrolled cohortA (chủ của
  // `sessionReleasedEndedId`, ĐÃ release + ĐÃ kết thúc) như studentA — chỉ khác `status` — nên
  // kết quả ở đây CHỈ có thể do đúng biến trạng thái enrollment, không lẫn với "cohort khác"/"buổi
  // chưa release"/"không tồn tại" (đã có test riêng cho từng ca đó).
  //
  // Counterexample quan sát ĐỎ thật (Acceptance row "Học viên đã học xong xem lại được"): sửa tạm
  // predicate repository về lại `e.status = 'active'` (bản trước D11) rồi chạy đúng test này —
  // assertion `expect(dto.is_released).toBe(true)` (dòng ngay dưới) ném `HncaException {code:
  // "NOT_FOUND"}` thay vì trả dto, vì `getStudentSessionDetail` throw 404 khi repository trả
  // `null` — test ĐỎ ở lệnh gọi `await cohortsService.getStudentSessionDetail(...)`, đúng dòng
  // guard mà D11 nới ra. Đã phục hồi predicate đúng (`IN ('active', 'completed')`) sau khi quan
  // sát.
  test("học viên completed đọc lại được buổi ĐÃ release + ĐÃ kết thúc — đủ nội dung + recording (D11)", async () => {
    const dto = await cohortsService.getStudentSessionDetail(
      studentCompletedId,
      sessionReleasedEndedId,
    );

    expect(dto.is_released).toBe(true);
    expect(dto.lesson.description).toBe(
      "Mô tả chi tiết buổi 1 — CHỈ được lộ khi đã release.",
    );
    expect(dto.recording).toEqual({ provider: "youtube", video_id: RECORDING_VIDEO_ID });
    expect(dto.video).toEqual({ provider: "youtube", video_id: LESSON_VIDEO_ID });

    const row = await cohortsRepo.findStudentSessionDetail(
      studentCompletedId,
      sessionReleasedEndedId,
    );
    expect(row).not.toBeNull();
  });

  test("học viên suspended (P-STUDENT chấp nhận, R-40 thì KHÔNG — D11 không đổi phần này) -> 404 NOT_FOUND ở SERVICE, null ở REPOSITORY", async () => {
    await expect(
      cohortsService.getStudentSessionDetail(studentSuspendedId, sessionReleasedEndedId),
    ).rejects.toMatchObject({ code: "NOT_FOUND" } satisfies Partial<HncaException>);

    const row = await cohortsRepo.findStudentSessionDetail(
      studentSuspendedId,
      sessionReleasedEndedId,
    );
    expect(row).toBeNull();
  });

  test("buổi trỏ lesson của curriculum version KHÁC (dữ liệu hỏng mô phỏng) -> 404 NOT_FOUND, KHÔNG lộ nội dung V2", async () => {
    await expect(
      cohortsService.getStudentSessionDetail(studentAId, sessionVersionMismatchId),
    ).rejects.toMatchObject({ code: "NOT_FOUND" } satisfies Partial<HncaException>);
  });

  test("session id không tồn tại -> 404 NOT_FOUND", async () => {
    await expect(
      cohortsService.getStudentSessionDetail(studentAId, 999_999_999_999n),
    ).rejects.toMatchObject({ code: "NOT_FOUND" } satisfies Partial<HncaException>);
  });

  // -------------------------------------------------------------------------
  // Observed-red trực tiếp trên REPOSITORY — kiểm CHÍNH predicate SQL bằng cách chạy lại câu
  // query THIẾU vế `l.curriculum_version_id = c.curriculum_version_id` (Counterexample của
  // Acceptance row "Không đọc được nội dung của version khác") và xác nhận nó SẼ lộ dữ liệu nếu
  // thiếu vế đó — chứng minh vế đó thật sự là thứ chặn, không phải test giả đỏ vì lý do khác.
  // -------------------------------------------------------------------------
  test("MUTATION CHECK: bỏ `l.curriculum_version_id = c.curriculum_version_id` khỏi JOIN sẽ làm buổi version-mismatch LỘ RA (chứng minh predicate thật đang chặn)", async () => {
    const rowsWithoutVersionGuard = await prisma.$queryRaw<
      Array<{ id: bigint; lesson_title: string }>
    >`
      SELECT cs.id, l.title AS lesson_title
      FROM lop_hoc.cohort_sessions cs
      JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id
      JOIN lop_hoc.lessons l ON l.id = cs.lesson_id
      WHERE cs.id = ${sessionVersionMismatchId}
        AND EXISTS (
          SELECT 1 FROM lop_hoc.enrollments e
           WHERE e.user_id = ${studentAId}
             AND e.cohort_id = cs.cohort_id
             AND e.status IN ('active', 'completed', 'suspended')
        )
    `;
    // Nếu predicate KHÔNG có vế version, buổi này LỘ RA với title của lesson V2 — đúng cái mà
    // `findStudentSessionDetail` (CÓ vế version) không bao giờ được để lọt.
    expect(rowsWithoutVersionGuard).toHaveLength(1);
    expect(rowsWithoutVersionGuard[0]?.lesson_title).toContain("version KHÁC");

    // Câu query THẬT của repository (CÓ vế version) trên đúng session này phải rỗng.
    const guarded = await cohortsRepo.findStudentSessionDetail(
      studentAId,
      sessionVersionMismatchId,
    );
    expect(guarded).toBeNull();
  });

  test("MUTATION CHECK: bỏ `EXISTS(enrollments active)` khỏi WHERE sẽ làm buổi lớp khác LỘ RA (chứng minh P-STUDENT thật đang chặn)", async () => {
    const rowsWithoutEnrollmentGuard = await prisma.$queryRaw<
      Array<{ id: bigint }>
    >`
      SELECT cs.id
      FROM lop_hoc.cohort_sessions cs
      JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id
      JOIN lop_hoc.lessons l
        ON l.id = cs.lesson_id
       AND l.curriculum_version_id = c.curriculum_version_id
      WHERE cs.id = ${sessionOtherCohortId}
    `;
    // Nếu WHERE không kiểm enrollment, buổi của cohortB VẪN lộ ra (studentA không hề liên quan).
    expect(rowsWithoutEnrollmentGuard).toHaveLength(1);

    const guarded = await cohortsRepo.findStudentSessionDetail(
      studentAId,
      sessionOtherCohortId,
    );
    expect(guarded).toBeNull();
  });
});
