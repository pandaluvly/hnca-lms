import { PrismaClient } from "@prisma/client";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { AuditContext } from "../audit/audit.types";
import { AuditWriterService } from "../audit/audit-writer.service";
import type { OutboxWriterService } from "../events/outbox-writer.service";
import { CohortsRepository } from "./cohorts.repository";
import { CohortsService } from "./cohorts.service";
import { computeCheckinCode, checkinWindowIndex, CHECKIN_WINDOW_SECONDS } from "./cohorts.types";

/**
 * Check-in QR xoay vòng (T3) — DR-web-hoc-vien-v1 §7 D17, PLAN-web-hoc-vien-F-offline Task 3
 * (`.dely-dispatch/prompt-F-T3.md`).
 *
 * Integration test THẬT trên Postgres (không mock DB) — cùng pattern
 * `cohort-session-location.integration.spec.ts` / `cohort-session-recording.integration.spec.ts`:
 * dựng `CohortsRepository`/`CohortsService` bằng tay với `PrismaClient` thật, `AuditWriterService`
 * cũng THẬT (chỉ `tx.auditLog.create`, không có gì để giả) để kiểm "audit đúng một dòng"/"KHÔNG có
 * audit nào" bằng cách đọc lại `he_thong.audit_logs`. `fakeOutbox` — check-in KHÔNG phát event nào
 * (khác D16/location task 1), gọi `emit` thật ở đây chỉ là round-trip thừa.
 *
 * "Time in tests: inject the clock (service-level `now`) so window tests are deterministic —
 * never `sleep`" (Control notes plan F) — MỌI test cửa sổ/khung giờ dưới đây gọi
 * `service.selfCheckIn(...)`/`service.getCheckinCode(...)` với `now` là một `Date` CỐ ĐỊNH tính
 * tay, không có `setTimeout`/`sleep` nào chờ đồng hồ thật chạy qua ranh giới cửa sổ 30 giây.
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
    "cohort-session-checkin.integration.spec.ts requires DATABASE_URL; do not skip this test.",
  );
}
assertNotProductionDatabase(DATABASE_URL);

const fakeOutbox = {
  emit: async () => undefined,
} as unknown as OutboxWriterService;

const AUDIT_CTX: AuditContext = {
  actorId: null, // gán lại đúng actor thật trong từng test trước khi gọi service
  kenh: "web",
  ipAddress: "203.0.113.13",
  userAgent: "Mozilla/5.0 (jest-integration)",
};

const MINUTE_MS = 60_000;
const WINDOW_MS = CHECKIN_WINDOW_SECONDS * 1000;

/**
 * `checkin_secret`/`checkin_opened_at`/`location_*` chưa có mặt trong Prisma Client hiện có cho
 * MỌI field cần thiết ở đây — đọc lại giá trị THẬT bằng SQL thô (cùng lý do
 * `cohort-session-location.integration.spec.ts` đọc `location_*` bằng `$queryRaw`).
 */
async function readCheckinColumns(
  prisma: PrismaClient,
  sessionId: bigint,
): Promise<{ secret: string | null; openedAt: Date | null; locationName: string | null }> {
  const rows = await prisma.$queryRaw<
    Array<{ checkin_secret: string | null; checkin_opened_at: Date | null; location_name: string | null }>
  >`
    SELECT checkin_secret, checkin_opened_at, location_name
    FROM lop_hoc.cohort_sessions WHERE id = ${sessionId}
  `;
  const row = rows[0];
  return {
    secret: row?.checkin_secret ?? null,
    openedAt: row?.checkin_opened_at ?? null,
    locationName: row?.location_name ?? null,
  };
}

/** Quét TOÀN BỘ JSON của một response cho một chuỗi con — dùng để kiểm "checkin_secret không
 * bao giờ xuất hiện trong bất kỳ response nào" (Acceptance row "Secret không lộ", T3) bằng cách
 * đưa chính giá trị secret THẬT (đọc lại từ DB) vào đây, không phải đoán tên field. */
function assertJsonDoesNotContain(value: unknown, forbiddenSubstring: string): void {
  const json = JSON.stringify(value);
  expect(json).not.toContain(forbiddenSubstring);
}

describe("Check-in QR xoay vòng (T3) — integration thật trên PostgreSQL", () => {
  let prisma: PrismaClient;
  let repo: CohortsRepository;
  let audit: AuditWriterService;
  let service: CohortsService;

  let courseId: bigint;
  let versionId: bigint;
  let cohortId: bigint;
  let otherCohortId: bigint;

  let adminId: bigint;
  let trainerAssignedId: bigint;
  let trainerUnassignedId: bigint;

  let studentOtherCohortId: bigint;
  let studentNoLocationId: bigint;
  let studentNotOpenedId: bigint;
  let studentAcceptCurrentId: bigint;
  let studentAcceptPreviousId: bigint;
  let studentRejectTwoAgoId: bigint;
  let studentBeforeWindowId: bigint;
  let studentAfterWindowId: bigint;
  let studentLateId: bigint;
  let studentDoubleAId: bigint;
  let studentFullFlowId: bigint;
  let studentProgressCheckinId: bigint;
  let studentSuspendedId: bigint;
  let studentWithdrawnId: bigint;

  const allUserIds: bigint[] = [];
  const allSessionIds: bigint[] = [];
  const allLessonIds: bigint[] = [];

  let sessionNoLocationId: bigint;
  let sessionNotOpenedId: bigint;
  let sessionWindowId: bigint;
  let sessionFullFlowId: bigint;
  let lessonWindowId: bigint;

  // Hoisted ra ngoài `beforeAll` (Remediation F-T3) — cần đọc lại trong test body để dựng chuỗi
  // email THẬT của `studentFullFlowId`, quét JSON attendees xác nhận email KHÔNG lộ (Control
  // ruling: "no user id/email appears").
  let suffix: string;

  const WINDOW_SECRET = "f-t3-window-secret-0123456789abcdef";
  // Anchor KHÔNG cần canh biên cửa sổ 30s — mọi so lệch cửa sổ ở dưới đều tính bằng cộng/trừ bội
  // số ĐÚNG của WINDOW_MS, luôn dịch chỉ số cửa sổ đúng số lượng mong muốn bất kể anchor rơi ở
  // đâu trong một cửa sổ (docstring `checkinWindowIndex`: `floor(t/30)` luôn lệch đúng 1 mỗi khi
  // t lệch đúng 30s, không phụ thuộc số dư ban đầu).
  const WINDOW_ANCHOR = new Date("2026-09-15T02:00:00.000Z");
  const WINDOW_DURATION_MINUTES = 120;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    repo = new CohortsRepository(prisma as never);
    audit = new AuditWriterService();
    service = new CohortsService(prisma as never, repo, fakeOutbox, audit);

    suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const now = Date.now();

    const course = await prisma.course.create({
      data: { slug: `f-t3-course-${suffix}`, title: "F-T3 integration course" },
    });
    courseId = course.id;
    const version = await prisma.curriculumVersion.create({
      data: { courseId, versionCode: `f-t3-${suffix}`, title: "F-T3 version" },
    });
    versionId = version.id;
    const cohort = await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionId,
        code: `FT3-${suffix}`,
        title: "F-T3 cohort",
        startDate: new Date(),
      },
    });
    cohortId = cohort.id;
    const otherCohort = await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionId,
        code: `FT3-OTHER-${suffix}`,
        title: "F-T3 cohort khác",
        startDate: new Date(),
      },
    });
    otherCohortId = otherCohort.id;

    async function makeUser(label: string): Promise<bigint> {
      const user = await prisma.nguoiDung.create({
        data: { email: `f-t3-${label}-${suffix}@example.test`, hoTen: `F-T3 ${label}` },
      });
      allUserIds.push(user.id);
      return user.id;
    }

    adminId = await makeUser("admin");
    trainerAssignedId = await makeUser("trainer-assigned");
    trainerUnassignedId = await makeUser("trainer-unassigned");
    studentOtherCohortId = await makeUser("student-other-cohort");
    studentNoLocationId = await makeUser("student-no-location");
    studentNotOpenedId = await makeUser("student-not-opened");
    studentAcceptCurrentId = await makeUser("student-accept-current");
    studentAcceptPreviousId = await makeUser("student-accept-previous");
    studentRejectTwoAgoId = await makeUser("student-reject-two-ago");
    studentBeforeWindowId = await makeUser("student-before-window");
    studentAfterWindowId = await makeUser("student-after-window");
    studentLateId = await makeUser("student-late");
    studentDoubleAId = await makeUser("student-double");
    studentFullFlowId = await makeUser("student-full-flow");
    studentProgressCheckinId = await makeUser("student-progress-checkin");
    studentSuspendedId = await makeUser("student-suspended");
    studentWithdrawnId = await makeUser("student-withdrawn");

    await prisma.trainerAssignment.create({
      data: { trainerId: trainerAssignedId, cohortId, role: "lead_trainer" },
    });
    // trainerUnassignedId CỐ Ý không có row trainer_assignments — ca "trainer lớp khác" (cùng
    // pattern cohort-session-location.integration.spec.ts).

    async function enroll(userId: bigint, targetCohortId: bigint): Promise<void> {
      await prisma.enrollment.create({
        data: { userId, cohortId: targetCohortId, status: "active", activatedAt: new Date() },
      });
    }
    await enroll(studentOtherCohortId, otherCohortId);
    // Ghi danh KHÔNG còn `active` ở đúng lớp của buổi — cổng check-in chỉ nhận `active`.
    for (const [id, status] of [
      [studentSuspendedId, "suspended"],
      [studentWithdrawnId, "withdrawn"],
    ] as const) {
      await prisma.enrollment.create({
        data: { userId: id, cohortId, status, activatedAt: new Date() },
      });
    }
    for (const id of [
      studentNoLocationId,
      studentNotOpenedId,
      studentAcceptCurrentId,
      studentAcceptPreviousId,
      studentRejectTwoAgoId,
      studentBeforeWindowId,
      studentAfterWindowId,
      studentLateId,
      studentDoubleAId,
      studentFullFlowId,
      studentProgressCheckinId,
    ]) {
      await enroll(id, cohortId);
    }

    async function makeLesson(orderIndex: number, title: string): Promise<bigint> {
      const lesson = await prisma.lesson.create({
        data: { curriculumVersionId: versionId, orderIndex, title },
      });
      allLessonIds.push(lesson.id);
      return lesson.id;
    }

    const lessonNoLocation = await makeLesson(1, "F-T3 buổi không địa điểm");
    const lessonNotOpened = await makeLesson(2, "F-T3 buổi chưa mở check-in");
    const lessonWindow = await makeLesson(4, "F-T3 buổi kiểm khung giờ/cửa sổ");
    lessonWindowId = lessonWindow;
    const lessonFullFlow = await makeLesson(5, "F-T3 buổi luồng đầy đủ");

    // 1. CÓ checkin_secret nhưng KHÔNG có địa điểm — self-checkin phải 409 SESSION_NO_LOCATION
    //    TRƯỚC khi chạm tới việc kiểm secret/mã (docstring `selfCheckIn`: location là bước 2,
    //    trước bước 3 kiểm secret).
    const sessionNoLocation = await prisma.cohortSession.create({
      data: {
        cohortId,
        lessonId: lessonNoLocation,
        sessionDate: new Date(now + 2 * 60 * 60 * 1000),
        durationMinutes: 60,
        calendarEventUid: `f-t3-${suffix}-no-location@hnca.test`,
      },
    });
    sessionNoLocationId = sessionNoLocation.id;
    allSessionIds.push(sessionNoLocationId);
    await prisma.$executeRaw`
      UPDATE lop_hoc.cohort_sessions SET checkin_secret = 'irrelevant-never-reached'
      WHERE id = ${sessionNoLocationId}
    `;

    // 2. CÓ địa điểm, checkin_secret NULL (staff chưa từng "open") — self-checkin 409
    //    CHECKIN_NOT_OPENED; TÁI DÙNG session này cho staff GET code -> 409 CHECKIN_NOT_OPENED.
    const sessionNotOpened = await prisma.cohortSession.create({
      data: {
        cohortId,
        lessonId: lessonNotOpened,
        sessionDate: new Date(now + 2 * 60 * 60 * 1000),
        durationMinutes: 60,
        calendarEventUid: `f-t3-${suffix}-not-opened@hnca.test`,
      },
    });
    sessionNotOpenedId = sessionNotOpened.id;
    allSessionIds.push(sessionNotOpenedId);
    await prisma.$executeRaw`
      UPDATE lop_hoc.cohort_sessions
      SET location_name = 'Văn phòng F-T3', location_address = '1 Đường F-T3',
          location_map_url = 'https://maps.google.com/?q=f-t3'
      WHERE id = ${sessionNotOpenedId}
    `;

    // 3. Buổi dùng CHUNG cho mọi test cửa sổ/khung giờ/trễ/check-in hai lần — mỗi kịch bản một
    //    học viên RIÊNG (UNIQUE(enrollment_id, cohort_session_id) chỉ khoá theo CẶP, nhiều học
    //    viên khác nhau trên CÙNG session không đụng nhau) để test này độc lập với test kia.
    const sessionWindow = await prisma.cohortSession.create({
      data: {
        cohortId,
        lessonId: lessonWindow,
        sessionDate: WINDOW_ANCHOR,
        durationMinutes: WINDOW_DURATION_MINUTES,
        calendarEventUid: `f-t3-${suffix}-window@hnca.test`,
      },
    });
    sessionWindowId = sessionWindow.id;
    allSessionIds.push(sessionWindowId);
    await prisma.$executeRaw`
      UPDATE lop_hoc.cohort_sessions
      SET location_name = 'Văn phòng F-T3 (khung giờ)', checkin_secret = ${WINDOW_SECRET}
      WHERE id = ${sessionWindowId}
    `;

    // 4. Buổi luồng đầy đủ — checkin_secret NULL lúc bắt đầu, staff mở THẬT qua service trong
    //    chính test case (không set tay qua SQL) để kiểm cả `openCheckin`/`getCheckinCode` chạy
    //    đúng bằng code path thật, không chỉ `selfCheckIn` đứng một mình.
    const sessionFullFlow = await prisma.cohortSession.create({
      data: {
        cohortId,
        lessonId: lessonFullFlow,
        sessionDate: new Date(now + 2 * 60 * 60 * 1000), // sẽ được ghi đè bằng SQL thô bên dưới
        durationMinutes: 60,
        calendarEventUid: `f-t3-${suffix}-full-flow@hnca.test`,
      },
    });
    sessionFullFlowId = sessionFullFlow.id;
    allSessionIds.push(sessionFullFlowId);
    await prisma.$executeRaw`
      UPDATE lop_hoc.cohort_sessions
      SET location_name = 'Văn phòng F-T3 (luồng đầy đủ)', location_address = '5 Đường F-T3',
          location_map_url = 'https://maps.google.com/?q=f-t3-full-flow'
      WHERE id = ${sessionFullFlowId}
    `;
  }, 60_000);

  afterAll(async () => {
    // `he_thong.audit_logs` KHÔNG xoá được (append-only) — cùng pattern hai file integration
    // khác của module này, mọi lệnh `.catch(() => undefined)`.
    await prisma.attendanceRecord
      .deleteMany({ where: { cohortSessionId: { in: allSessionIds } } })
      .catch(() => undefined);
    await prisma.enrollment
      .deleteMany({ where: { cohortId: { in: [cohortId, otherCohortId] } } })
      .catch(() => undefined);
    await prisma.cohortSession
      .deleteMany({ where: { id: { in: allSessionIds } } })
      .catch(() => undefined);
    await prisma.trainerAssignment.deleteMany({ where: { cohortId } }).catch(() => undefined);
    await prisma.cohort
      .deleteMany({ where: { id: { in: [cohortId, otherCohortId] } } })
      .catch(() => undefined);
    await prisma.lesson.deleteMany({ where: { id: { in: allLessonIds } } }).catch(() => undefined);
    await prisma.curriculumVersion.deleteMany({ where: { id: versionId } }).catch(() => undefined);
    await prisma.course.deleteMany({ where: { id: courseId } }).catch(() => undefined);
    await prisma.nguoiDung.deleteMany({ where: { id: { in: allUserIds } } }).catch(() => undefined);
    await prisma.$disconnect();
  });

  describe("POST /v1/me/cohort-sessions/:id/check-in — gate địa điểm/secret/enrollment", () => {
    test("buổi không có địa điểm -> 409 SESSION_NO_LOCATION", async () => {
      await expect(
        service.selfCheckIn(studentNoLocationId, sessionNoLocationId, "any-token", new Date()),
      ).rejects.toMatchObject({ code: "SESSION_NO_LOCATION" } satisfies Partial<HncaException>);
    });

    test("có địa điểm nhưng staff CHƯA mở check-in (checkin_secret NULL) -> 409 CHECKIN_NOT_OPENED", async () => {
      await expect(
        service.selfCheckIn(studentNotOpenedId, sessionNotOpenedId, "any-token", new Date()),
      ).rejects.toMatchObject({ code: "CHECKIN_NOT_OPENED" } satisfies Partial<HncaException>);
    });

    test("học viên lớp khác -> 404 NOT_FOUND (buổi đủ điều kiện — có địa điểm, đã mở — nhưng KHÔNG lộ)", async () => {
      await expect(
        service.selfCheckIn(studentOtherCohortId, sessionWindowId, "any-token", new Date()),
      ).rejects.toMatchObject({ code: "NOT_FOUND" } satisfies Partial<HncaException>);

      // REPOSITORY thật trả null — cùng lý do `findStudentSessionDetail` MUTATION CHECK ở file
      // location: gate KHÔNG lộ dù chỉ một cột, không chỉ "Service quyết định không trả".
      const gate = await repo.findCheckinGate(studentOtherCohortId, sessionWindowId);
      expect(gate).toBeNull();
    });

    test.each([
      ["suspended", () => studentSuspendedId],
      ["withdrawn", () => studentWithdrawnId],
    ])(
      "ghi danh %s ở đúng lớp của buổi (mã đúng, trong khung giờ) -> 404 NOT_FOUND, không có attendance_records",
      async (status, getUserId) => {
        const userId = getUserId();
        const enrollment = await prisma.enrollment.findFirstOrThrow({
          where: { userId, cohortId },
          select: { id: true, status: true },
        });
        expect(enrollment.status).toBe(status);

        const now = new Date(WINDOW_ANCHOR.getTime() + 5 * MINUTE_MS);
        const token = computeCheckinCode(WINDOW_SECRET, sessionWindowId, checkinWindowIndex(now));

        await expect(
          service.selfCheckIn(userId, sessionWindowId, token, now),
        ).rejects.toMatchObject({ code: "NOT_FOUND" } satisfies Partial<HncaException>);

        expect(await repo.findCheckinGate(userId, sessionWindowId)).toBeNull();
        const rows = await prisma.attendanceRecord.findMany({
          where: { enrollmentId: enrollment.id, cohortSessionId: sessionWindowId },
        });
        expect(rows).toHaveLength(0);
      },
    );

    test("session không tồn tại -> 404 NOT_FOUND", async () => {
      await expect(
        service.selfCheckIn(studentAcceptCurrentId, 999999999n, "any-token", new Date()),
      ).rejects.toMatchObject({ code: "NOT_FOUND" } satisfies Partial<HncaException>);
    });
  });

  describe("POST /v1/me/cohort-sessions/:id/check-in — cửa sổ 30 giây (Acceptance row 'Mã cũ không dùng lại được')", () => {
    test("mã đúng cửa sổ HIỆN TẠI -> nhận, status 'present' (chưa trễ 15 phút)", async () => {
      const now = new Date(WINDOW_ANCHOR.getTime() + 5 * MINUTE_MS);
      const token = computeCheckinCode(WINDOW_SECRET, sessionWindowId, checkinWindowIndex(now));

      const result = await service.selfCheckIn(studentAcceptCurrentId, sessionWindowId, token, now);
      expect(result.status).toBe("present");
      expect(new Date(result.checked_in_at).getTime()).not.toBeNaN();
    });

    test("mã đúng cửa sổ NGAY TRƯỚC (staff vừa chiếu mã cũ, học viên quét trễ vài giây) -> VẪN nhận", async () => {
      const codeGenTime = new Date(WINDOW_ANCHOR.getTime() + 10 * MINUTE_MS);
      const windowOfCode = checkinWindowIndex(codeGenTime);
      const token = computeCheckinCode(WINDOW_SECRET, sessionWindowId, windowOfCode);

      // `now` LỆCH ĐÚNG một cửa sổ (30s) so với lúc mã được "sinh" — mã đó giờ là "cửa sổ ngay
      // trước" so với cửa sổ hiện tại của `now`.
      const now = new Date(codeGenTime.getTime() + WINDOW_MS);
      expect(checkinWindowIndex(now)).toBe(windowOfCode + 1);

      const result = await service.selfCheckIn(
        studentAcceptPreviousId,
        sessionWindowId,
        token,
        now,
      );
      expect(result.status).toBe("present");
    });

    test("Counterexample bảng Acceptance: mã HAI cửa sổ trước (60 giây) -> 400 INVALID_CHECKIN_CODE — 'chấp nhận mọi mã từng sinh cho buổi' là sai", async () => {
      const codeGenTime = new Date(WINDOW_ANCHOR.getTime() + 10 * MINUTE_MS);
      const windowOfCode = checkinWindowIndex(codeGenTime);
      const token = computeCheckinCode(WINDOW_SECRET, sessionWindowId, windowOfCode);

      const now = new Date(codeGenTime.getTime() + 2 * WINDOW_MS);
      expect(checkinWindowIndex(now)).toBe(windowOfCode + 2);

      await expect(
        service.selfCheckIn(studentRejectTwoAgoId, sessionWindowId, token, now),
      ).rejects.toMatchObject({ code: "INVALID_CHECKIN_CODE" } satisfies Partial<HncaException>);

      // Attendance KHÔNG được ghi cho lượt bị từ chối — mã sai thì KHÔNG được chạm tới
      // `recordSelfCheckin` (kiểm mã đứng TRƯỚC bước ghi trong `selfCheckIn`).
      const gate = await repo.findCheckinGate(studentRejectTwoAgoId, sessionWindowId);
      expect(gate).not.toBeNull();
      const rows = await prisma.attendanceRecord.findMany({
        where: { enrollmentId: gate?.enrollmentId, cohortSessionId: sessionWindowId },
      });
      expect(rows).toHaveLength(0);
    });

    test("mã đúng nhưng SAI (chuỗi bất kỳ, không khớp cửa sổ nào) -> 400 INVALID_CHECKIN_CODE", async () => {
      const now = new Date(WINDOW_ANCHOR.getTime() + 5 * MINUTE_MS);
      await expect(
        service.selfCheckIn(studentRejectTwoAgoId, sessionWindowId, "0000000000000000", now),
      ).rejects.toMatchObject({ code: "INVALID_CHECKIN_CODE" } satisfies Partial<HncaException>);
    });
  });

  describe("POST /v1/me/cohort-sessions/:id/check-in — khung giờ [bắt đầu-30', kết thúc] (Acceptance row 'Không check-in ngoài giờ')", () => {
    test("Counterexample: TRƯỚC giờ mở 1 phút (mã HỢP LỆ cho đúng cửa sổ đó) -> VẪN 409 CHECKIN_WINDOW_CLOSED — 'chỉ kiểm mã, không kiểm khung giờ' là sai", async () => {
      const now = new Date(WINDOW_ANCHOR.getTime() - 31 * MINUTE_MS); // mở lúc anchor-30'
      const token = computeCheckinCode(WINDOW_SECRET, sessionWindowId, checkinWindowIndex(now));

      await expect(
        service.selfCheckIn(studentBeforeWindowId, sessionWindowId, token, now),
      ).rejects.toMatchObject({ code: "CHECKIN_WINDOW_CLOSED" } satisfies Partial<HncaException>);
    });

    test("Counterexample: SAU giờ kết thúc 1 phút (mã HỢP LỆ cho đúng cửa sổ đó) -> VẪN 409 CHECKIN_WINDOW_CLOSED", async () => {
      const now = new Date(
        WINDOW_ANCHOR.getTime() + (WINDOW_DURATION_MINUTES + 1) * MINUTE_MS,
      );
      const token = computeCheckinCode(WINDOW_SECRET, sessionWindowId, checkinWindowIndex(now));

      await expect(
        service.selfCheckIn(studentAfterWindowId, sessionWindowId, token, now),
      ).rejects.toMatchObject({ code: "CHECKIN_WINDOW_CLOSED" } satisfies Partial<HncaException>);
    });

    test("trễ hơn giờ bắt đầu 15 phút -> status 'late'", async () => {
      const now = new Date(WINDOW_ANCHOR.getTime() + 16 * MINUTE_MS);
      const token = computeCheckinCode(WINDOW_SECRET, sessionWindowId, checkinWindowIndex(now));

      const result = await service.selfCheckIn(studentLateId, sessionWindowId, token, now);
      expect(result.status).toBe("late");
      const enrollment = await prisma.enrollment.findFirstOrThrow({
        where: { userId: studentLateId, cohortId },
        select: { id: true },
      });
      expect(await prisma.lessonProgress.findUnique({
        where: { enrollmentId_lessonId: { enrollmentId: enrollment.id, lessonId: lessonWindowId } },
      })).toEqual(expect.objectContaining({ status: "completed", completedAt: expect.any(Date) }));
    });
  });

  describe("POST /v1/me/cohort-sessions/:id/check-in — check-in hai lần (Acceptance row 'Check-in hai lần không đổi giờ')", () => {
    test("Counterexample: lần hai (cửa sổ KHÁC, đáng lẽ 'late' nếu là INSERT mới) -> giữ NGUYÊN status/giờ của lần đầu — 'ON CONFLICT DO UPDATE' là sai", async () => {
      const now1 = new Date(WINDOW_ANCHOR.getTime() + 3 * MINUTE_MS); // present
      const token1 = computeCheckinCode(WINDOW_SECRET, sessionWindowId, checkinWindowIndex(now1));
      const first = await service.selfCheckIn(studentDoubleAId, sessionWindowId, token1, now1);
      expect(first.status).toBe("present");

      const now2 = new Date(WINDOW_ANCHOR.getTime() + 20 * MINUTE_MS); // sẽ là 'late' NẾU insert mới
      const token2 = computeCheckinCode(WINDOW_SECRET, sessionWindowId, checkinWindowIndex(now2));
      const second = await service.selfCheckIn(studentDoubleAId, sessionWindowId, token2, now2);

      expect(second.status).toBe("present"); // KHÔNG đổi thành 'late'
      expect(second.checked_in_at).toBe(first.checked_in_at); // KHÔNG đổi giờ

      // Đọc thẳng DB — chỉ ĐÚNG MỘT dòng attendance_records cho cặp (enrollment, session) này.
      const gate = await repo.findCheckinGate(studentDoubleAId, sessionWindowId);
      expect(gate).not.toBeNull();
      const rows = await prisma.attendanceRecord.findMany({
        where: { enrollmentId: gate?.enrollmentId, cohortSessionId: sessionWindowId },
      });
      expect(rows).toHaveLength(1);
      expect(rows[0]?.status).toBe("present");
      expect(rows[0]?.source).toBe("self_checkin");
    });
  });

  describe("C1 T3 — self check-in recompute cùng transaction", () => {
    test("học viên check-in present hoàn tất bài live", async () => {
      const now = new Date(WINDOW_ANCHOR.getTime() + 5 * MINUTE_MS);
      const token = computeCheckinCode(WINDOW_SECRET, sessionWindowId, checkinWindowIndex(now));

      await service.selfCheckIn(studentProgressCheckinId, sessionWindowId, token, now);

      const enrollment = await prisma.enrollment.findFirstOrThrow({
        where: { userId: studentProgressCheckinId, cohortId },
        select: { id: true },
      });
      expect(await prisma.lessonProgress.findUnique({
        where: { enrollmentId_lessonId: { enrollmentId: enrollment.id, lessonId: lessonWindowId } },
      })).toEqual(expect.objectContaining({ status: "completed", completedAt: expect.any(Date) }));
    });
  });

  describe("Staff — POST .../check-in/open, GET .../check-in/code, GET .../check-in/attendees, rồi học viên quét mã THẬT", () => {
    test("trainer KHÔNG được gán -> 403 NOT_ASSIGNED (open + code), checkin_secret vẫn NULL", async () => {
      await expect(
        service.openCheckin(sessionFullFlowId, trainerUnassignedId, false, {
          ...AUDIT_CTX,
          actorId: trainerUnassignedId,
        }),
      ).rejects.toMatchObject({ code: "NOT_ASSIGNED" } satisfies Partial<HncaException>);

      expect((await readCheckinColumns(prisma, sessionFullFlowId)).secret).toBeNull();

      await expect(
        service.getCheckinCode(sessionFullFlowId, trainerUnassignedId, false, new Date()),
      ).rejects.toMatchObject({ code: "NOT_ASSIGNED" } satisfies Partial<HncaException>);
    });

    test("session không tồn tại -> 404 SESSION_NOT_FOUND cho cả ba route staff", async () => {
      await expect(
        service.openCheckin(999999999n, adminId, true, { ...AUDIT_CTX, actorId: adminId }),
      ).rejects.toMatchObject({ code: "SESSION_NOT_FOUND" } satisfies Partial<HncaException>);
      await expect(
        service.getCheckinCode(999999999n, adminId, true, new Date()),
      ).rejects.toMatchObject({ code: "SESSION_NOT_FOUND" } satisfies Partial<HncaException>);
      await expect(
        service.getCheckinAttendees(999999999n, adminId, true),
      ).rejects.toMatchObject({ code: "SESSION_NOT_FOUND" } satisfies Partial<HncaException>);
    });

    test("buổi có địa điểm nhưng chưa mở -> GET code 409 CHECKIN_NOT_OPENED (tái dùng sessionNotOpenedId)", async () => {
      await expect(
        service.getCheckinCode(sessionNotOpenedId, adminId, true, new Date()),
      ).rejects.toMatchObject({ code: "CHECKIN_NOT_OPENED" } satisfies Partial<HncaException>);
    });

    test("GET attendees TRƯỚC khi ai check-in -> count 0, mảng rỗng, ĐÚNG hai khoá count/names (Remediation F-T3)", async () => {
      const result = await service.getCheckinAttendees(sessionFullFlowId, adminId, true);
      // `toEqual` (không `objectContaining`) — một field lạ được thêm vào response (mutation
      // Control ruling nêu: "add an extra field") sẽ làm assertion này ĐỎ, không lọt qua.
      expect(result).toEqual({ count: 0, names: [] });
    });

    test("LUỒNG ĐẦY ĐỦ: trainer được gán mở check-in (sinh secret) -> admin mở lại (secret KHÔNG đổi, checkin_opened_at CẬP NHẬT) -> GET code khớp computeCheckinCode -> học viên quét ĐÚNG mã đó -> GET attendees thấy tên; secret KHÔNG lộ trong bất kỳ response nào; KHÔNG audit nào ghi cho lượt tự check-in của học viên", async () => {
      // 1. Trainer được gán mở check-in lần đầu — sinh secret mới (cột đang NULL).
      const opened = await service.openCheckin(
        sessionFullFlowId,
        trainerAssignedId,
        false,
        { ...AUDIT_CTX, actorId: trainerAssignedId },
      );
      expect(opened.id).toBe(sessionFullFlowId.toString());

      const afterFirstOpen = await readCheckinColumns(prisma, sessionFullFlowId);
      expect(afterFirstOpen.secret).not.toBeNull();
      const realSecret = afterFirstOpen.secret as string;
      assertJsonDoesNotContain(opened, realSecret);

      const auditAfterFirstOpen = await prisma.auditLog.findMany({
        where: { resourceId: sessionFullFlowId, action: "web.cohort_session.open_checkin" },
      });
      expect(auditAfterFirstOpen).toHaveLength(1);
      expect(auditAfterFirstOpen[0]?.actorId).toBe(trainerAssignedId);
      // Audit KHÔNG mang secret — chỉ `checkin_opened_at`.
      assertJsonDoesNotContain(auditAfterFirstOpen[0]?.beforeState, realSecret);
      assertJsonDoesNotContain(auditAfterFirstOpen[0]?.afterState, realSecret);

      // 2. Admin mở LẠI — secret GIỮ NGUYÊN (D17 "sinh NẾU CHƯA CÓ"), checkin_opened_at đổi, audit
      //    ghi thêm MỘT dòng (thao tác quản trị thật, không phải no-op im lặng — cùng tinh thần D16 clear).
      await new Promise((resolve) => setTimeout(resolve, 5)); // đảm bảo `now()` DB nhích tới (checkin_opened_at đổi thật)
      const reopened = await service.openCheckin(
        sessionFullFlowId,
        adminId,
        true,
        { ...AUDIT_CTX, actorId: adminId },
      );
      const afterReopen = await readCheckinColumns(prisma, sessionFullFlowId);
      expect(afterReopen.secret).toBe(realSecret); // KHÔNG đổi
      expect(afterReopen.openedAt?.getTime()).toBeGreaterThan(
        afterFirstOpen.openedAt?.getTime() ?? 0,
      );
      assertJsonDoesNotContain(reopened, realSecret);

      const auditAfterReopen = await prisma.auditLog.findMany({
        where: { resourceId: sessionFullFlowId, action: "web.cohort_session.open_checkin" },
      });
      expect(auditAfterReopen).toHaveLength(2);

      // 3. GET code — khớp ĐÚNG `computeCheckinCode(realSecret, id, window(now))`, secret KHÔNG lộ.
      const fixedNow = new Date(Date.now() + 2 * 60 * 60 * 1000); // đủ xa "bây giờ thật" để không rơi vào race hiếm giữa hai lệnh liền nhau khi test chạy chậm — nhưng vẫn là một giá trị CỐ ĐỊNH truyền tay, không đọc `Date.now()` lần hai ở đâu khác trong test này ngoài dòng này.
      const codeResult = await service.getCheckinCode(sessionFullFlowId, adminId, true, fixedNow);
      const expectedCode = computeCheckinCode(
        realSecret,
        sessionFullFlowId,
        checkinWindowIndex(fixedNow),
      );
      expect(codeResult.code).toBe(expectedCode);
      assertJsonDoesNotContain(codeResult, realSecret);

      // 4. Học viên quét ĐÚNG mã đó — nhưng `fixedNow` ở bước 3 nằm NGOÀI khung giờ của
      //    `sessionFullFlowId` (session_date đặt ở +2h lúc dựng fixture, khung giờ chỉ tới
      //    session_date + 60'). Đặt lại session_date về SÁT `fixedNow` để học viên check-in được
      //    trong khung giờ — vẫn CÙNG một `fixedNow`/mã đã tính ở bước 3, không tính lại.
      await prisma.$executeRaw`
        UPDATE lop_hoc.cohort_sessions
        SET session_date = ${new Date(fixedNow.getTime() - 5 * MINUTE_MS)}
        WHERE id = ${sessionFullFlowId}
      `;
      const checkinResult = await service.selfCheckIn(
        studentFullFlowId,
        sessionFullFlowId,
        codeResult.code,
        fixedNow,
      );
      expect(checkinResult.status).toBe("present");
      assertJsonDoesNotContain(checkinResult, realSecret);

      // 5. GET attendees — ĐÚNG một tên, ĐÚNG hai khoá count/names (Remediation F-T3, Control
      //    ruling trên `80bc345`: contract chỉ "số + tên", KHÔNG id/status/thời gian check-in).
      //    `toEqual` (không `objectContaining`) tự làm mutation "thêm field lạ" đỏ.
      const attendees = await service.getCheckinAttendees(sessionFullFlowId, adminId, true);
      expect(attendees).toEqual({ count: 1, names: ["F-T3 student-full-flow"] });
      assertJsonDoesNotContain(attendees, realSecret);
      // Quét JSON — không id lẫn email của học viên nào lộ ra (Control ruling: "no user id/email
      // appears"). id numeric của user vẫn còn Ở NƠI KHÁC (fixture khác) nên so ĐÚNG con số của
      // CHÍNH học viên vừa check-in ở đây, không phải một placeholder chung chung.
      assertJsonDoesNotContain(attendees, studentFullFlowId.toString());
      assertJsonDoesNotContain(attendees, `f-t3-student-full-flow-${suffix}@example.test`);

      // 6. KHÔNG audit nào được ghi cho lượt TỰ check-in của học viên — vẫn đúng 2 dòng (hai lần
      //    staff "open" ở bước 1-2), không phải 3.
      const auditAfterSelfCheckin = await prisma.auditLog.findMany({
        where: { resourceId: sessionFullFlowId, action: "web.cohort_session.open_checkin" },
      });
      expect(auditAfterSelfCheckin).toHaveLength(2);
    }, 30_000);
  });
});
