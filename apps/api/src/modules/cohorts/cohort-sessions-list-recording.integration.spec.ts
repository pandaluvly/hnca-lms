import { PrismaClient } from "@prisma/client";
import { CohortsRepository } from "./cohorts.repository";
import { CohortsService } from "./cohorts.service";
import type { AuditWriterService } from "../audit/audit-writer.service";
import type { OutboxWriterService } from "../events/outbox-writer.service";

/**
 * `GET /v1/me/cohorts/:id/sessions` (R-03) — `recording_set_at` (DR-web-hoc-vien-v1 §7 D13,
 * PLAN-web-hoc-vien-C Task 2, `.dely-dispatch/prompt-C-T2.md`).
 *
 * Integration test THẬT trên Postgres (không mock DB) — cùng pattern
 * `cohort-session-detail.integration.spec.ts` (R-40) / `cohort-session-recording.integration.spec.ts`
 * (D4): dựng `CohortsRepository`/`CohortsService` bằng tay với `PrismaClient` thật.
 *
 * D13: R-03 trả `recording_set_at` **CÙNG CỔNG** với field `recording` của R-40 — đã release
 * **và** đã kết thúc (`end_time <= now()`) **và** `meeting_recording_id` đã có; thiếu bất kỳ vế
 * nào ⇒ `null`. Bốn fixture dưới đây cô lập TỪNG vế (memory review bar: "fixture cho ca 'nên bị
 * ẩn' phải mang dữ liệu THẬT, phân biệt được ở MỌI field bị gate" — CẢ BA ca âm đều mang
 * `recording_set_at` THẬT, khác NULL, kể cả ca 3 nơi `meeting_recording_id` chính nó là NULL):
 *   1. sessionNotReleased        — released_at NULL, buổi đã kết thúc, CÓ recording thật.
 *   2. sessionReleasedNotEnded   — đã release, buổi CHƯA kết thúc, CÓ recording thật.
 *   3. sessionReleasedEndedNoRec — đã release, đã kết thúc, `meeting_recording_id` NULL (chưa
 *      staff dán) NHƯNG `recording_set_at` vẫn được set THẬT (giá trị "mồ côi" — migration `016`
 *      không có CHECK liên cột buộc hai cột này cùng NULL/NOT NULL, nên trạng thái này DB-feasible
 *      dù nghiệp vụ D4 hiện tại không tự tạo ra nó qua route). Remediation (review độc lập codex
 *      sol trên `daf31fa`, CHANGES_REQUESTED — finding "the 'no recording' fixture leaves
 *      recording_set_at NULL, so removing only the predicate meeting_recording_id IS NOT NULL
 *      stays green"): bản trước để `recording_set_at` NULL sẵn ở ca này (vì "vốn dĩ đã NULL"),
 *      nên gỡ RIÊNG vế `meeting_recording_id IS NOT NULL` khỏi gate không hề làm test đỏ — không
 *      có gì để lộ. Set tay một giá trị thật thì gỡ đúng vế đó mới bắt được, tách biệt khỏi vế
 *      `is_released`/`is_ended` mà ca 1/2 đã cô lập.
 *   4. sessionReleasedEndedWithRec — đã release, đã kết thúc, CÓ recording — ca DƯƠNG, chứng
 *      minh field thật sự lộ ra khi đủ cả ba vế (không phải luôn `null` do lỗi khác).
 *
 * `recording_set_at` chưa có mặt trong `apps/api/prisma/schema.prisma` (chỉ đọc/ghi qua
 * `$queryRaw` ở `CohortsRepository` — xem `cohorts.repository.ts` `findStudentSessions`/
 * `setRecordingCas`), nên fixture ghi giá trị này bằng `$executeRaw` sau khi tạo session qua
 * Prisma, thay vì `prisma.cohortSession.create({ data: { recordingSetAt: ... } })`.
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
    "cohort-sessions-list-recording.integration.spec.ts requires DATABASE_URL; do not skip this test.",
  );
}
assertNotProductionDatabase(DATABASE_URL);

const fakeOutbox = {
  emit: async () => undefined,
} as unknown as OutboxWriterService;
const fakeAudit = {} as unknown as AuditWriterService;

async function setRecordingSetAt(
  prisma: PrismaClient,
  sessionId: bigint,
  value: Date,
): Promise<void> {
  await prisma.$executeRaw`
    UPDATE lop_hoc.cohort_sessions SET recording_set_at = ${value} WHERE id = ${sessionId}
  `;
}

describe("GET /v1/me/cohorts/:id/sessions — recording_set_at (D13, integration thật trên PostgreSQL)", () => {
  let prisma: PrismaClient;
  let cohortsService: CohortsService;

  let courseId: bigint;
  let versionId: bigint;
  let cohortId: bigint;
  let studentId: bigint;

  let lessonNotReleasedId: bigint;
  let lessonReleasedNotEndedId: bigint;
  let lessonReleasedEndedNoRecId: bigint;
  let lessonReleasedEndedWithRecId: bigint;

  let sessionNotReleasedId: bigint;
  let sessionReleasedNotEndedId: bigint;
  let sessionReleasedEndedNoRecId: bigint;
  let sessionReleasedEndedWithRecId: bigint;

  // 11 ký tự — khớp độ dài id YouTube thật (D3/A-1), dù gate này chỉ quan tâm "có/không NULL",
  // không parse lại nội dung.
  const REC_ID_1 = "notRelease1";
  const REC_ID_2 = "notEndedRec";
  const REC_ID_4 = "endedWithRc";
  // Ca 3: `meeting_recording_id` NULL nhưng `recording_set_at` vẫn có giá trị THẬT (mốc "mồ côi",
  // khác hẳn RECORDING_SET_AT_4 để không lẫn nếu assertion nào lỡ so sai session) — bắt buộc để
  // cô lập vế `meeting_recording_id IS NOT NULL` của gate, xem docstring đầu file.
  const RECORDING_SET_AT_3 = new Date("2026-07-15T04:00:00.000Z");
  const RECORDING_SET_AT_4 = new Date("2026-08-20T09:00:00.000Z"); // mốc CỐ ĐỊNH, phân biệt được

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    const repo = new CohortsRepository(prisma as never);
    cohortsService = new CohortsService(
      prisma as never,
      repo,
      fakeOutbox,
      fakeAudit,
    );

    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const now = Date.now();

    const course = await prisma.course.create({
      data: { slug: `c-t2-course-${suffix}`, title: "C-T2 integration course" },
    });
    courseId = course.id;
    const version = await prisma.curriculumVersion.create({
      data: { courseId, versionCode: `c-t2-${suffix}`, title: "C-T2 version" },
    });
    versionId = version.id;
    const cohort = await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionId,
        code: `CT2-${suffix}`,
        title: "C-T2 cohort",
        startDate: new Date(),
      },
    });
    cohortId = cohort.id;

    const student = await prisma.nguoiDung.create({
      data: { email: `c-t2-student-${suffix}@example.test`, hoTen: "C-T2 Student" },
    });
    studentId = student.id;
    await prisma.enrollment.create({
      data: { userId: studentId, cohortId, status: "active", activatedAt: new Date() },
    });

    const lessonNotReleased = await prisma.lesson.create({
      data: { curriculumVersionId: versionId, orderIndex: 1, title: "C-T2 buổi 1 — chưa release" },
    });
    lessonNotReleasedId = lessonNotReleased.id;
    const lessonReleasedNotEnded = await prisma.lesson.create({
      data: { curriculumVersionId: versionId, orderIndex: 2, title: "C-T2 buổi 2 — chưa kết thúc" },
    });
    lessonReleasedNotEndedId = lessonReleasedNotEnded.id;
    const lessonReleasedEndedNoRec = await prisma.lesson.create({
      data: { curriculumVersionId: versionId, orderIndex: 3, title: "C-T2 buổi 3 — chưa có recording" },
    });
    lessonReleasedEndedNoRecId = lessonReleasedEndedNoRec.id;
    const lessonReleasedEndedWithRec = await prisma.lesson.create({
      data: { curriculumVersionId: versionId, orderIndex: 4, title: "C-T2 buổi 4 — đủ cả ba vế" },
    });
    lessonReleasedEndedWithRecId = lessonReleasedEndedWithRec.id;

    // 1. CHƯA release (released_at NULL) nhưng ĐÃ kết thúc từ lâu, CÓ recording thật — bắt riêng
    //    vế `is_released` (nếu code chỉ kiểm is_ended thì ca này sẽ lộ sai).
    const sessionNotReleased = await prisma.cohortSession.create({
      data: {
        cohortId,
        lessonId: lessonNotReleasedId,
        sessionDate: new Date(now - 5 * 60 * 60 * 1000),
        durationMinutes: 60,
        calendarEventUid: `c-t2-${suffix}-not-released@hnca.test`,
        releasePolicy: "scheduled",
        releasedAt: null,
        meetingRecordingId: REC_ID_1,
      },
    });
    sessionNotReleasedId = sessionNotReleased.id;
    await setRecordingSetAt(prisma, sessionNotReleasedId, new Date(now - 4 * 60 * 60 * 1000));

    // 2. ĐÃ release nhưng CHƯA kết thúc (session_date ở tương lai), CÓ recording thật — bắt riêng
    //    vế `is_ended` (nếu code chỉ kiểm is_released thì ca này sẽ lộ sai).
    const sessionReleasedNotEnded = await prisma.cohortSession.create({
      data: {
        cohortId,
        lessonId: lessonReleasedNotEndedId,
        sessionDate: new Date(now + 2 * 60 * 60 * 1000),
        durationMinutes: 60,
        calendarEventUid: `c-t2-${suffix}-not-ended@hnca.test`,
        releasePolicy: "manual_open",
        releasedAt: new Date(now - 10 * 60 * 1000),
        meetingRecordingId: REC_ID_2,
      },
    });
    sessionReleasedNotEndedId = sessionReleasedNotEnded.id;
    await setRecordingSetAt(prisma, sessionReleasedNotEndedId, new Date(now - 5 * 60 * 1000));

    // 3. ĐÃ release, ĐÃ kết thúc, `meeting_recording_id` NULL (staff chưa dán) NHƯNG
    //    `recording_set_at` set tay một giá trị THẬT (ca "mồ côi", DB-feasible — không có CHECK
    //    liên cột nào ở migration `016` cấm nó) — bắt riêng vế `meeting_recording_id IS NOT NULL`
    //    của gate (remediation, xem docstring đầu file: để NULL sẵn thì gỡ vế này khỏi gate không
    //    hề làm test đỏ, vì không có gì để lộ).
    const sessionReleasedEndedNoRec = await prisma.cohortSession.create({
      data: {
        cohortId,
        lessonId: lessonReleasedEndedNoRecId,
        sessionDate: new Date(now - 5 * 60 * 60 * 1000),
        durationMinutes: 60,
        calendarEventUid: `c-t2-${suffix}-ended-no-rec@hnca.test`,
        releasePolicy: "manual_open",
        releasedAt: new Date(now - 6 * 60 * 60 * 1000),
      },
    });
    sessionReleasedEndedNoRecId = sessionReleasedEndedNoRec.id;
    await setRecordingSetAt(prisma, sessionReleasedEndedNoRecId, RECORDING_SET_AT_3);

    // 4. Ca DƯƠNG — đủ cả ba vế: đã release, đã kết thúc, CÓ recording. `recording_set_at` phải
    //    lộ ra ĐÚNG giá trị đã ghi, không chỉ "khác null".
    const sessionReleasedEndedWithRec = await prisma.cohortSession.create({
      data: {
        cohortId,
        lessonId: lessonReleasedEndedWithRecId,
        sessionDate: new Date(now - 5 * 60 * 60 * 1000),
        durationMinutes: 60,
        calendarEventUid: `c-t2-${suffix}-ended-with-rec@hnca.test`,
        releasePolicy: "manual_open",
        releasedAt: new Date(now - 6 * 60 * 60 * 1000),
        meetingRecordingId: REC_ID_4,
      },
    });
    sessionReleasedEndedWithRecId = sessionReleasedEndedWithRec.id;
    await setRecordingSetAt(prisma, sessionReleasedEndedWithRecId, RECORDING_SET_AT_4);
  }, 60_000);

  afterAll(async () => {
    const allSessionIds = [
      sessionNotReleasedId,
      sessionReleasedNotEndedId,
      sessionReleasedEndedNoRecId,
      sessionReleasedEndedWithRecId,
    ];
    const allLessonIds = [
      lessonNotReleasedId,
      lessonReleasedNotEndedId,
      lessonReleasedEndedNoRecId,
      lessonReleasedEndedWithRecId,
    ];

    await prisma.enrollment.deleteMany({ where: { cohortId } }).catch(() => undefined);
    await prisma.cohortSession
      .deleteMany({ where: { id: { in: allSessionIds } } })
      .catch(() => undefined);
    await prisma.cohort.deleteMany({ where: { id: cohortId } }).catch(() => undefined);
    await prisma.lesson
      .deleteMany({ where: { id: { in: allLessonIds } } })
      .catch(() => undefined);
    await prisma.curriculumVersion.deleteMany({ where: { id: versionId } }).catch(() => undefined);
    await prisma.course.deleteMany({ where: { id: courseId } }).catch(() => undefined);
    await prisma.nguoiDung.deleteMany({ where: { id: studentId } }).catch(() => undefined);
    await prisma.$disconnect();
  });

  test("chưa release (dù đã kết thúc, có recording thật) -> recording_set_at null", async () => {
    const { rows } = await cohortsService.listStudentSessions(studentId, cohortId, 50, null);
    const row = rows.find((r) => r.id === sessionNotReleasedId);
    expect(row).toBeDefined();
    expect(row?.isReleased).toBe(false);
    expect(row?.recordingSetAt).toBeNull();
  });

  test("đã release nhưng chưa kết thúc (có recording thật) -> recording_set_at null", async () => {
    const { rows } = await cohortsService.listStudentSessions(studentId, cohortId, 50, null);
    const row = rows.find((r) => r.id === sessionReleasedNotEndedId);
    expect(row).toBeDefined();
    expect(row?.isReleased).toBe(true);
    expect(row?.recordingSetAt).toBeNull();
  });

  test("đã release, đã kết thúc, nhưng chưa có recording (dù recording_set_at có giá trị THẬT trong DB) -> recording_set_at null", async () => {
    // Fixture 3 mang `recording_set_at` = RECORDING_SET_AT_3 THẬT ở DB (ca "mồ côi") — assertion
    // này chỉ xanh nếu gate còn đủ vế `meeting_recording_id IS NOT NULL`, không phải vì cột vốn
    // đã NULL sẵn (remediation, xem docstring đầu file).
    const { rows } = await cohortsService.listStudentSessions(studentId, cohortId, 50, null);
    const row = rows.find((r) => r.id === sessionReleasedEndedNoRecId);
    expect(row).toBeDefined();
    expect(row?.isReleased).toBe(true);
    expect(row?.recordingSetAt).toBeNull();
  });

  test("đủ cả ba vế (release + kết thúc + có recording) -> recording_set_at lộ ĐÚNG giá trị đã ghi", async () => {
    const { rows } = await cohortsService.listStudentSessions(studentId, cohortId, 50, null);
    const row = rows.find((r) => r.id === sessionReleasedEndedWithRecId);
    expect(row).toBeDefined();
    expect(row?.isReleased).toBe(true);
    expect(row?.recordingSetAt).toEqual(RECORDING_SET_AT_4);
  });
});
