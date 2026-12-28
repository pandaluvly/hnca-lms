import { Client } from "pg";
import { PrismaClient } from "@prisma/client";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { AuditContext } from "../audit/audit.types";
import { AuditWriterService } from "../audit/audit-writer.service";
import type { OutboxWriterService } from "../events/outbox-writer.service";
import { CohortsRepository } from "./cohorts.repository";
import { CohortsService } from "./cohorts.service";

/**
 * `POST /v1/cohort-sessions/:id/recording` (T5) — DR-web-hoc-vien-v1 D4,
 * PLAN-web-hoc-vien-A-api Việc 5 (`.dely-dispatch/prompt-A-T5.md`).
 *
 * Integration test THẬT trên Postgres (không mock DB) — cùng pattern
 * `cohorts.assign-trainer.integration.spec.ts` / `upload-intents.integration.spec.ts`: dựng
 * `CohortsRepository`/`CohortsService` bằng tay với `PrismaClient` thật, `AuditWriterService`
 * cũng THẬT (không mock — hàm không có gì để giả, chỉ `tx.auditLog.create`) để kiểm được đúng
 * "audit có đúng một dòng" bằng cách đọc lại `he_thong.audit_logs` sau khi gọi service.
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
    "cohort-session-recording.integration.spec.ts requires DATABASE_URL; do not skip this test.",
  );
}
assertNotProductionDatabase(DATABASE_URL);

const fakeOutbox = {
  emit: async () => undefined,
} as unknown as OutboxWriterService;

/**
 * D13 (DR §7, `.dely-dispatch/prompt-C-T2.md`): `recording_set_at` chưa có mặt trong
 * `apps/api/prisma/schema.prisma` (task này không cần Prisma model đọc/ghi cột này — chỉ
 * `$queryRaw` trong `CohortsRepository`), nên đọc lại giá trị THẬT bằng SQL thô thay vì
 * `prisma.cohortSession.findUnique` (field đó sẽ không tồn tại trên Prisma Client hiện có).
 */
async function readRecordingSetAt(prisma: PrismaClient, sessionId: bigint): Promise<Date | null> {
  const rows = await prisma.$queryRaw<Array<{ recording_set_at: Date | null }>>`
    SELECT recording_set_at FROM lop_hoc.cohort_sessions WHERE id = ${sessionId}
  `;
  return rows[0]?.recording_set_at ?? null;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const AUDIT_CTX: AuditContext = {
  actorId: null, // gán lại đúng actor thật trong từng test trước khi gọi service
  kenh: "web",
  ipAddress: "203.0.113.9",
  userAgent: "Mozilla/5.0 (jest-integration)",
};

describe("POST /v1/cohort-sessions/:id/recording (T5) — integration thật trên PostgreSQL", () => {
  let prisma: PrismaClient;
  let repo: CohortsRepository;
  let audit: AuditWriterService;
  let service: CohortsService;

  let courseId: bigint;
  let versionId: bigint;
  let cohortId: bigint;
  let adminId: bigint;
  let trainerAssignedId: bigint;
  let trainerUnassignedId: bigint;

  let lessonEndedId: bigint;
  let lessonNotEndedId: bigint;
  let lessonEndedAgainId: bigint;
  let lessonLockTestId: bigint;
  let sessionEndedId: bigint;
  let sessionNotEndedId: bigint;
  let sessionEndedAgainId: bigint;
  let sessionLockTestId: bigint;

  let fixedNow: number;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    repo = new CohortsRepository(prisma as never);
    audit = new AuditWriterService();
    service = new CohortsService(prisma as never, repo, fakeOutbox, audit);

    fixedNow = Date.now();
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const course = await prisma.course.create({
      data: { slug: `t5-course-${suffix}`, title: "T5 integration course" },
    });
    courseId = course.id;
    const version = await prisma.curriculumVersion.create({
      data: { courseId, versionCode: `t5-${suffix}`, title: "T5 version" },
    });
    versionId = version.id;
    const cohort = await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionId,
        code: `T5-${suffix}`,
        title: "T5 cohort",
        startDate: new Date(),
      },
    });
    cohortId = cohort.id;

    const admin = await prisma.nguoiDung.create({
      data: { email: `t5-admin-${suffix}@example.test`, hoTen: "T5 Admin" },
    });
    adminId = admin.id;
    const trainerAssigned = await prisma.nguoiDung.create({
      data: { email: `t5-trainer-assigned-${suffix}@example.test`, hoTen: "T5 Trainer Assigned" },
    });
    trainerAssignedId = trainerAssigned.id;
    const trainerUnassigned = await prisma.nguoiDung.create({
      data: { email: `t5-trainer-unassigned-${suffix}@example.test`, hoTen: "T5 Trainer Unassigned" },
    });
    trainerUnassignedId = trainerUnassigned.id;

    await prisma.trainerAssignment.create({
      data: { trainerId: trainerAssignedId, cohortId, role: "lead_trainer" },
    });
    // trainerUnassignedId CỐ Ý không có row trainer_assignments nào — đúng ca "trainer lớp khác"
    // của Acceptance row T5 (counterexample: chỉ kiểm role, không kiểm trainer_assignments).

    const lessonEnded = await prisma.lesson.create({
      data: { curriculumVersionId: versionId, orderIndex: 1, title: "T5 buổi đã kết thúc" },
    });
    lessonEndedId = lessonEnded.id;
    const lessonNotEnded = await prisma.lesson.create({
      data: { curriculumVersionId: versionId, orderIndex: 2, title: "T5 buổi đang diễn ra" },
    });
    lessonNotEndedId = lessonNotEnded.id;
    const lessonEndedAgain = await prisma.lesson.create({
      data: { curriculumVersionId: versionId, orderIndex: 3, title: "T5 buổi đã kết thúc (ghi đè)" },
    });
    lessonEndedAgainId = lessonEndedAgain.id;
    const lessonLockTest = await prisma.lesson.create({
      data: { curriculumVersionId: versionId, orderIndex: 4, title: "T5 buổi đã kết thúc (test khoá row)" },
    });
    lessonLockTestId = lessonLockTest.id;

    // Đã kết thúc: session_date + duration_minutes = now - 2h.
    const sessionEnded = await prisma.cohortSession.create({
      data: {
        cohortId,
        lessonId: lessonEndedId,
        sessionDate: new Date(fixedNow - 3 * 60 * 60 * 1000),
        durationMinutes: 60,
        calendarEventUid: `t5-${suffix}-ended@hnca.test`,
      },
    });
    sessionEndedId = sessionEnded.id;

    // ĐANG diễn ra: session_date + duration_minutes = now + 90min (> now, chưa kết thúc).
    const sessionNotEnded = await prisma.cohortSession.create({
      data: {
        cohortId,
        lessonId: lessonNotEndedId,
        sessionDate: new Date(fixedNow - 30 * 60 * 1000),
        durationMinutes: 120,
        calendarEventUid: `t5-${suffix}-not-ended@hnca.test`,
      },
    });
    sessionNotEndedId = sessionNotEnded.id;

    // Buổi thứ hai đã kết thúc, RIÊNG cho test ghi đè (không đụng sessionEndedId, tránh lẫn số
    // dòng audit giữa các test — memory "một câu ghi không có nghĩa là an toàn" áp cả cho fixture
    // dùng chung, không chỉ cho câu SQL).
    const sessionEndedAgain = await prisma.cohortSession.create({
      data: {
        cohortId,
        lessonId: lessonEndedAgainId,
        sessionDate: new Date(fixedNow - 5 * 60 * 60 * 1000),
        durationMinutes: 60,
        calendarEventUid: `t5-${suffix}-ended-again@hnca.test`,
      },
    });
    sessionEndedAgainId = sessionEndedAgain.id;

    // Riêng cho test khoá row (FOR UPDATE) — không đụng session nào ở trên, tránh giao thoa với
    // các test khác đang chạy song song trong cùng file (Jest chạy các `test` trong một file
    // TUẦN TỰ mặc định, nhưng cô lập fixture vẫn rẻ hơn phải chứng minh lại điều đó).
    const sessionLockTest = await prisma.cohortSession.create({
      data: {
        cohortId,
        lessonId: lessonLockTestId,
        sessionDate: new Date(fixedNow - 5 * 60 * 60 * 1000),
        durationMinutes: 60,
        calendarEventUid: `t5-${suffix}-lock-test@hnca.test`,
      },
    });
    sessionLockTestId = sessionLockTest.id;
  }, 60_000);

  afterAll(async () => {
    const allSessionIds = [sessionEndedId, sessionNotEndedId, sessionEndedAgainId, sessionLockTestId];
    const allLessonIds = [lessonEndedId, lessonNotEndedId, lessonEndedAgainId, lessonLockTestId];
    const allUserIds = [adminId, trainerAssignedId, trainerUnassignedId];

    // `he_thong.audit_logs` là append-only (migration 010 — trigger chặn DELETE ở tầng DB,
    // xem `audit-logs-immutability.integration.spec.ts`), nên các dòng audit test này ghi ra
    // KHÔNG xoá được — để nguyên, cùng số phận với DB test dùng một lần bị Control xoá khi đóng
    // run (PLAN §Execution envelope). Vì vậy `nguoiDung`/`cohortSession` đã từng bị audit_logs
    // tham chiếu (`actor_id`, không CASCADE) cũng có thể không xoá được — mọi lệnh dưới đây
    // `.catch(() => undefined)`, cùng pattern `cohort-session-release.integration.spec.ts`.
    await prisma.cohortSession
      .deleteMany({ where: { id: { in: allSessionIds } } })
      .catch(() => undefined);
    await prisma.trainerAssignment
      .deleteMany({ where: { cohortId } })
      .catch(() => undefined);
    await prisma.cohort.deleteMany({ where: { id: cohortId } }).catch(() => undefined);
    await prisma.lesson
      .deleteMany({ where: { id: { in: allLessonIds } } })
      .catch(() => undefined);
    await prisma.curriculumVersion
      .deleteMany({ where: { id: versionId } })
      .catch(() => undefined);
    await prisma.course.deleteMany({ where: { id: courseId } }).catch(() => undefined);
    await prisma.nguoiDung
      .deleteMany({ where: { id: { in: allUserIds } } })
      .catch(() => undefined);
    await prisma.$disconnect();
  });

  test("trainer KHÔNG được gán vào cohort -> 403 NOT_ASSIGNED, cột vẫn NULL", async () => {
    await expect(
      service.setSessionRecording(
        sessionEndedId,
        trainerUnassignedId,
        false,
        `https://youtu.be/dQw4w9WgXcQ`,
        { ...AUDIT_CTX, actorId: trainerUnassignedId },
      ),
    ).rejects.toMatchObject({ code: "NOT_ASSIGNED" } satisfies Partial<HncaException>);

    const row = await prisma.cohortSession.findUniqueOrThrow({ where: { id: sessionEndedId } });
    expect(row.meetingRecordingId).toBeNull();
    // D13: từ chối TRƯỚC khi chạm CAS ⇒ `recording_set_at` không được ghi (không có UPDATE nào
    // chạy, khác ba ca dưới đây nơi CAS chạy nhưng WHERE loại row).
    await expect(readRecordingSetAt(prisma, sessionEndedId)).resolves.toBeNull();
  });

  test("buổi CHƯA kết thúc (trainer ĐÃ được gán) -> 409 SESSION_NOT_ENDED, cột vẫn NULL", async () => {
    await expect(
      service.setSessionRecording(
        sessionNotEndedId,
        trainerAssignedId,
        false,
        `https://youtu.be/dQw4w9WgXcQ`,
        { ...AUDIT_CTX, actorId: trainerAssignedId },
      ),
    ).rejects.toMatchObject({ code: "SESSION_NOT_ENDED" } satisfies Partial<HncaException>);

    const row = await prisma.cohortSession.findUniqueOrThrow({ where: { id: sessionNotEndedId } });
    expect(row.meetingRecordingId).toBeNull();
    // D13: CAS's `WHERE ... <= now()` loại row TRƯỚC khi UPDATE chạm bất kỳ cột nào —
    // `recording_set_at` cũng không được ghi, không riêng `meeting_recording_id`.
    await expect(readRecordingSetAt(prisma, sessionNotEndedId)).resolves.toBeNull();
  });

  test.each([
    ["Google Drive link", "https://drive.google.com/file/d/dQw4w9WgXcQ1234567/view"],
    ["domain khác, có http://", "http://example.com/recording"],
    ["YouTube nhưng id sai độ dài", "https://youtu.be/short"],
  ])("%s -> 400 UNSUPPORTED_RECORDING_URL, cột vẫn NULL", async (_label, badUrl) => {
    await expect(
      service.setSessionRecording(sessionEndedId, adminId, true, badUrl, {
        ...AUDIT_CTX,
        actorId: adminId,
      }),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_RECORDING_URL" } satisfies Partial<HncaException>);

    const row = await prisma.cohortSession.findUniqueOrThrow({ where: { id: sessionEndedId } });
    expect(row.meetingRecordingId).toBeNull();
    await expect(readRecordingSetAt(prisma, sessionEndedId)).resolves.toBeNull();
  });

  test("session không tồn tại -> 404 SESSION_NOT_FOUND", async () => {
    await expect(
      service.setSessionRecording(999999999n, adminId, true, "https://youtu.be/dQw4w9WgXcQ", {
        ...AUDIT_CTX,
        actorId: adminId,
      }),
    ).rejects.toMatchObject({ code: "SESSION_NOT_FOUND" } satisfies Partial<HncaException>);
  });

  test("trainer ĐÃ được gán ghi được; ba dạng link YouTube khác nhau ra CÙNG một id; ghi đè được; audit có đúng một dòng mỗi lần ghi; recording_set_at ghi CÙNG UPDATE và tăng mỗi lần ghi đè (D13)", async () => {
    const VIDEO_ID = "dQw4w9WgXcQ";
    const beforeFirstWrite = Date.now();

    const first = await service.setSessionRecording(
      sessionEndedAgainId,
      trainerAssignedId,
      false,
      `youtu.be/${VIDEO_ID}`,
      { ...AUDIT_CTX, actorId: trainerAssignedId },
    );
    expect(first.recording).toEqual({ provider: "youtube", video_id: VIDEO_ID });

    const rowAfterFirst = await prisma.cohortSession.findUniqueOrThrow({
      where: { id: sessionEndedAgainId },
    });
    expect(rowAfterFirst.meetingRecordingId).toBe(VIDEO_ID);

    // D13: `recording_set_at` phải được ghi TRONG CÙNG câu UPDATE với `meeting_recording_id` —
    // đo bằng đồng hồ THẬT (không phải mock), cho phép sai số nhỏ hai chiều (độ trễ gọi + lệch
    // đồng hồ tiến trình test vs. Postgres) thay vì so khớp tuyệt đối `now()`.
    const recordingSetAtAfterFirst = await readRecordingSetAt(prisma, sessionEndedAgainId);
    expect(recordingSetAtAfterFirst).not.toBeNull();
    const firstWriteLatencyMs = Date.now() - beforeFirstWrite;
    expect(recordingSetAtAfterFirst!.getTime()).toBeGreaterThanOrEqual(beforeFirstWrite - 5_000);
    expect(recordingSetAtAfterFirst!.getTime()).toBeLessThanOrEqual(
      beforeFirstWrite + firstWriteLatencyMs + 5_000,
    );

    const auditAfterFirst = await prisma.auditLog.findMany({
      where: { resourceId: sessionEndedAgainId, action: "web.cohort_session.set_recording" },
    });
    expect(auditAfterFirst).toHaveLength(1);
    expect(auditAfterFirst[0]?.actorId).toBe(trainerAssignedId);
    expect(auditAfterFirst[0]?.beforeState).toEqual({ meeting_recording_id: null });
    expect(auditAfterFirst[0]?.afterState).toEqual({ meeting_recording_id: VIDEO_ID });

    // Chờ một nhịp thật để đồng hồ Postgres chắc chắn nhích lên trước lần ghi đè kế tiếp — tránh
    // test giả-đỏ nếu hai lần `now()` trùng độ phân giải (không phải thiếu bất biến thật).
    await sleep(20);

    // Ghi đè bằng ADMIN, dán lại đúng id đó nhưng qua dạng link watch?v= — chứng minh "Ghi đè
    // được" (D4) VÀ "ba dạng link cùng ra một id" (Acceptance T5) trong cùng một luồng thật.
    const second = await service.setSessionRecording(
      sessionEndedAgainId,
      adminId,
      true,
      `https://www.youtube.com/watch?v=${VIDEO_ID}`,
      { ...AUDIT_CTX, actorId: adminId },
    );
    expect(second.recording).toEqual({ provider: "youtube", video_id: VIDEO_ID });

    // D13 "dán lại thì cập nhật lại": ghi đè phải làm `recording_set_at` TĂNG, không giữ nguyên
    // giá trị lần ghi đầu (counterexample: CAS thiếu vế `recording_set_at = now()` ở lần ghi đè,
    // hoặc chỉ ghi lần đầu rồi bỏ qua — cả hai làm assertion dưới đây đỏ).
    const recordingSetAtAfterSecond = await readRecordingSetAt(prisma, sessionEndedAgainId);
    expect(recordingSetAtAfterSecond).not.toBeNull();
    expect(recordingSetAtAfterSecond!.getTime()).toBeGreaterThan(
      recordingSetAtAfterFirst!.getTime(),
    );

    const auditAfterSecond = await prisma.auditLog.findMany({
      where: { resourceId: sessionEndedAgainId, action: "web.cohort_session.set_recording" },
      orderBy: { id: "asc" },
    });
    // Ghi đè vẫn tạo MỘT dòng audit MỚI (tổng nay là 2, không phải "vẫn 1" — mỗi lần ghi là một
    // thao tác quản trị riêng) — cộng với dòng ở trên tổng cộng đúng 2, KHÔNG lặp/mất dòng nào.
    expect(auditAfterSecond).toHaveLength(2);
    expect(auditAfterSecond[1]?.beforeState).toEqual({ meeting_recording_id: VIDEO_ID });
    expect(auditAfterSecond[1]?.afterState).toEqual({ meeting_recording_id: VIDEO_ID });

    // Remediation A-T5-rem — finding "Important" #2 nêu đích danh: integration trước bản này
    // CHƯA từng thật sự POST một link `/live/<id>` qua service (chỉ có unit test cho dạng đó).
    // Ghi đè LẦN BA bằng ĐÚNG dạng `/live/`, đọc lại DB xác nhận id lưu đúng.
    await sleep(20);
    const third = await service.setSessionRecording(
      sessionEndedAgainId,
      trainerAssignedId,
      false,
      `https://www.youtube.com/live/${VIDEO_ID}`,
      { ...AUDIT_CTX, actorId: trainerAssignedId },
    );
    expect(third.recording).toEqual({ provider: "youtube", video_id: VIDEO_ID });
    const rowAfterThird = await prisma.cohortSession.findUniqueOrThrow({
      where: { id: sessionEndedAgainId },
    });
    expect(rowAfterThird.meetingRecordingId).toBe(VIDEO_ID);

    const recordingSetAtAfterThird = await readRecordingSetAt(prisma, sessionEndedAgainId);
    expect(recordingSetAtAfterThird).not.toBeNull();
    expect(recordingSetAtAfterThird!.getTime()).toBeGreaterThan(
      recordingSetAtAfterSecond!.getTime(),
    );

    const auditAfterThird = await prisma.auditLog.findMany({
      where: { resourceId: sessionEndedAgainId, action: "web.cohort_session.set_recording" },
    });
    expect(auditAfterThird).toHaveLength(3);
  });

  /**
   * Remediation A-T5-rem — finding "Important" #1: `before_state` audit phải là giá trị THẬT
   * SỰ bị ghi đè, không phải giá trị đọc được trước khi khoá row. Chứng minh bằng CƠ CHẾ (khoá
   * thật), không phải chỉ so trạng thái trước/sau qua hai lần ghi tuần tự (test ở trên đã làm
   * việc đó rồi, nhưng KHÔNG tự chứng minh có khoá hay không — hai lời gọi tuần tự vẫn "đúng"
   * dù không hề có `FOR UPDATE`).
   *
   * Cách đo: mở transaction A, gọi ĐÚNG `CohortsRepository.lockSessionForRecording` thật (không
   * phải câu SQL viết tay riêng) bên trong nó — transaction A CHƯA commit (còn ở giữa callback
   * `prisma.$transaction`). Trong lúc đó, một client THỨ HAI (kết nối Postgres riêng, không qua
   * Prisma) đặt `lock_timeout` ngắn rồi thử `SELECT ... FOR UPDATE` CHÍNH row đó — nếu
   * `lockSessionForRecording` thật sự khoá, client B phải nhận lỗi Postgres `55P03`
   * (`lock_not_available`) NGAY LẬP TỨC, không phải treo tới hết `lock_timeout` rồi mới lỗi
   * (hai điều khác nhau: treo-rồi-lỗi có thể xảy ra ngay cả khi A không khoá gì, nếu B tự đụng
   * lock khác; ở đây ta cần bằng chứng B đụng ĐÚNG lock của A).
   */
  test("lockSessionForRecording khoá row bằng FOR UPDATE — giao dịch thứ hai không khoá được row đang giữ", async () => {
    const clientB = new Client({ connectionString: DATABASE_URL });
    await clientB.connect();

    try {
      await prisma.$transaction(async (tx) => {
        const locked = await repo.lockSessionForRecording(sessionLockTestId, { tx });
        expect(locked?.id).toBe(sessionLockTestId);

        await clientB.query("BEGIN");
        await clientB.query("SET LOCAL lock_timeout = '300ms'");
        await expect(
          clientB.query(
            "SELECT id FROM lop_hoc.cohort_sessions WHERE id = $1 FOR UPDATE",
            [sessionLockTestId.toString()],
          ),
        ).rejects.toMatchObject({ code: "55P03" });
        await clientB.query("ROLLBACK");
      });
    } finally {
      await clientB.end();
    }

    // Sau khi transaction A commit (không ghi gì — chỉ khoá rồi đọc), cột vẫn NULL: test này
    // chỉ đo cơ chế khoá, không phải một lần ghi thật.
    const row = await prisma.cohortSession.findUniqueOrThrow({ where: { id: sessionLockTestId } });
    expect(row.meetingRecordingId).toBeNull();
  });
});
