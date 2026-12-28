import { PrismaClient } from "@prisma/client";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { AuditContext } from "../audit/audit.types";
import { AuditWriterService } from "../audit/audit-writer.service";
import { OutboxWriterService } from "../events/outbox-writer.service";
import { sessionLocationChangedEmitSchema } from "../events/dto/outbox-event-emit.schemas";
import { CohortsRepository } from "./cohorts.repository";
import { CohortsService } from "./cohorts.service";
import { CurriculumService } from "../curriculum/curriculum.service";
import type { StorageService } from "../storage/storage.service";

/**
 * `PUT /v1/cohort-sessions/:id/location` + `location` trên R-03/R-40 (T1) — DR-web-hoc-vien-v1
 * §7 D16, PLAN-web-hoc-vien-F-offline Task 1 (`.dely-dispatch/prompt-F-T1.md`).
 *
 * Integration test THẬT trên Postgres (không mock DB) — cùng pattern
 * `cohort-session-recording.integration.spec.ts` (D4) / `cohort-sessions-list-recording.integration.spec.ts`
 * (D13): dựng `CohortsRepository`/`CohortsService` bằng tay với `PrismaClient` thật, `AuditWriterService`
 * và `OutboxWriterService` cũng THẬT (không mock — cả hai không có gì để giả, chỉ `tx.*.create`) để
 * kiểm được đúng "audit có đúng một dòng" / "event đúng một dòng outbox" bằng cách đọc lại
 * `he_thong.audit_logs`/`he_thong.outbox_events` sau khi gọi service.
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
    "cohort-session-location.integration.spec.ts requires DATABASE_URL; do not skip this test.",
  );
}
assertNotProductionDatabase(DATABASE_URL);

const AUDIT_CTX: AuditContext = {
  actorId: null, // gán lại đúng actor thật trong từng test trước khi gọi service
  kenh: "web",
  ipAddress: "203.0.113.11",
  userAgent: "Mozilla/5.0 (jest-integration)",
};

interface OutboxEventRow {
  event_id: string;
  event_type: string;
  aggregate_type: string;
  aggregate_id: string;
  payload_json: unknown;
  correlation_id: string | null;
}

/**
 * `location_name`/`location_address`/`location_map_url` chưa có mặt trong
 * `apps/api/prisma/schema.prisma` (task này không cần Prisma model đọc/ghi ba cột này — chỉ
 * `$queryRaw` trong `CohortsRepository`, cùng lý do `recording_set_at` ở
 * `cohort-session-recording.integration.spec.ts`), nên đọc lại giá trị THẬT bằng SQL thô thay vì
 * `prisma.cohortSession.findUnique` (ba field đó sẽ không tồn tại trên Prisma Client hiện có).
 */
async function readLocation(
  prisma: PrismaClient,
  sessionId: bigint,
): Promise<{ name: string | null; address: string | null; mapUrl: string | null }> {
  const rows = await prisma.$queryRaw<
    Array<{ location_name: string | null; location_address: string | null; location_map_url: string | null }>
  >`
    SELECT location_name, location_address, location_map_url
    FROM lop_hoc.cohort_sessions WHERE id = ${sessionId}
  `;
  const row = rows[0];
  return { name: row?.location_name ?? null, address: row?.location_address ?? null, mapUrl: row?.location_map_url ?? null };
}

async function readOutboxEventsFor(
  prisma: PrismaClient,
  sessionId: bigint,
): Promise<OutboxEventRow[]> {
  return prisma.$queryRaw<OutboxEventRow[]>`
    SELECT event_id, event_type, aggregate_type, aggregate_id::text AS aggregate_id, payload_json, correlation_id
    FROM he_thong.outbox_events
    WHERE event_type = 'session.location_changed' AND aggregate_id = ${sessionId}
    ORDER BY id ASC
  `;
}

describe("PUT /v1/cohort-sessions/:id/location + location trên R-03/R-40 (T1) — integration thật trên PostgreSQL", () => {
  let prisma: PrismaClient;
  let repo: CohortsRepository;
  let service: CohortsService;

  let courseId: bigint;
  let versionId: bigint;
  let cohortId: bigint;
  let otherCohortId: bigint;
  let adminId: bigint;
  let trainerAssignedId: bigint;
  let trainerUnassignedId: bigint;
  let studentId: bigint;
  let studentOtherCohortId: bigint;

  let lessonId: bigint;
  let lessonOtherCohortId: bigint;
  let lessonWriteTargetId: bigint;
  let lessonClearTargetId: bigint;
  let lessonPartialTargetId: bigint;
  let lessonSetNoMapUrlTargetId: bigint;
  let sessionNotReleasedId: bigint; // chưa release — vẫn phải thấy location (T1 row 1)
  let sessionOtherCohortId: bigint; // lớp khác — studentId KHÔNG được thấy (T1 row 2)
  let sessionWriteTargetId: bigint; // dùng riêng cho các test PUT (không đụng hai session trên)
  // Remediation (Control ruling, review CHANGES_REQUESTED trên 56b070e) — ba session RIÊNG cho
  // "clear"/"partial"/"set không map_url", không đụng sessionWriteTargetId (memory "một câu ghi
  // không có nghĩa là an toàn" áp cả cho fixture dùng chung).
  let sessionClearTargetId: bigint; // đã CÓ location — dùng cho lệnh "clear"
  let sessionPartialTargetId: bigint; // chưa có location — dùng cho tổ hợp "nửa vời" bị từ chối
  let sessionSetNoMapUrlTargetId: bigint; // chưa có location — dùng cho "set" không kèm map_url

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    repo = new CohortsRepository(prisma as never);
    const audit = new AuditWriterService();
    const outbox = new OutboxWriterService();
    // `getStudentSessionDetail` (R-40) cần `CurriculumService.signSessionResources` — mọi fixture
    // ở đây có `resources: []` nên `fakeStorageService` không bao giờ thật sự được gọi, chỉ cần
    // khác `undefined` để service không tự throw `INTERNAL_SERVER_ERROR` sớm (cùng pattern
    // `cohort-session-detail.integration.spec.ts`).
    const fakeStorageService = {
      signDownloadUrl: async () => {
        throw new Error("fakeStorageService.signDownloadUrl should not be called — no fixture has resources");
      },
    } as unknown as StorageService;
    const curriculumService = new CurriculumService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      fakeStorageService,
    );
    service = new CohortsService(
      prisma as never,
      repo,
      outbox,
      audit,
      undefined,
      undefined,
      curriculumService,
    );

    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const now = Date.now();

    const course = await prisma.course.create({
      data: { slug: `f-t1-course-${suffix}`, title: "F-T1 integration course" },
    });
    courseId = course.id;
    const version = await prisma.curriculumVersion.create({
      data: { courseId, versionCode: `f-t1-${suffix}`, title: "F-T1 version" },
    });
    versionId = version.id;
    const cohort = await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionId,
        code: `FT1-${suffix}`,
        title: "F-T1 cohort",
        startDate: new Date(),
      },
    });
    cohortId = cohort.id;
    const otherCohort = await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionId,
        code: `FT1-OTHER-${suffix}`,
        title: "F-T1 cohort khác",
        startDate: new Date(),
      },
    });
    otherCohortId = otherCohort.id;

    const admin = await prisma.nguoiDung.create({
      data: { email: `f-t1-admin-${suffix}@example.test`, hoTen: "F-T1 Admin" },
    });
    adminId = admin.id;
    const trainerAssigned = await prisma.nguoiDung.create({
      data: { email: `f-t1-trainer-assigned-${suffix}@example.test`, hoTen: "F-T1 Trainer Assigned" },
    });
    trainerAssignedId = trainerAssigned.id;
    const trainerUnassigned = await prisma.nguoiDung.create({
      data: { email: `f-t1-trainer-unassigned-${suffix}@example.test`, hoTen: "F-T1 Trainer Unassigned" },
    });
    trainerUnassignedId = trainerUnassigned.id;
    const student = await prisma.nguoiDung.create({
      data: { email: `f-t1-student-${suffix}@example.test`, hoTen: "F-T1 Student" },
    });
    studentId = student.id;
    const studentOtherCohort = await prisma.nguoiDung.create({
      data: { email: `f-t1-student-other-${suffix}@example.test`, hoTen: "F-T1 Student Other Cohort" },
    });
    studentOtherCohortId = studentOtherCohort.id;

    await prisma.trainerAssignment.create({
      data: { trainerId: trainerAssignedId, cohortId, role: "lead_trainer" },
    });
    // trainerUnassignedId CỐ Ý không có row trainer_assignments nào — đúng ca "trainer lớp khác"
    // (Acceptance row T1 counterexample tương ứng D4: kiểm role KHÔNG ĐỦ, thiếu vế
    // trainer_assignments là lỗ hổng thật).

    await prisma.enrollment.create({
      data: { userId: studentId, cohortId, status: "active", activatedAt: new Date() },
    });
    await prisma.enrollment.create({
      data: { userId: studentOtherCohortId, cohortId: otherCohortId, status: "active", activatedAt: new Date() },
    });

    const lesson = await prisma.lesson.create({
      data: { curriculumVersionId: versionId, orderIndex: 1, title: "F-T1 buổi offline" },
    });
    lessonId = lesson.id;
    const lessonOtherCohort = await prisma.lesson.create({
      data: { curriculumVersionId: versionId, orderIndex: 2, title: "F-T1 buổi lớp khác" },
    });
    lessonOtherCohortId = lessonOtherCohort.id;
    const lessonWriteTarget = await prisma.lesson.create({
      data: { curriculumVersionId: versionId, orderIndex: 3, title: "F-T1 buổi dùng cho PUT" },
    });
    lessonWriteTargetId = lessonWriteTarget.id;
    const lessonClearTarget = await prisma.lesson.create({
      data: { curriculumVersionId: versionId, orderIndex: 4, title: "F-T1 buổi dùng cho clear" },
    });
    lessonClearTargetId = lessonClearTarget.id;
    const lessonPartialTarget = await prisma.lesson.create({
      data: { curriculumVersionId: versionId, orderIndex: 5, title: "F-T1 buổi dùng cho tổ hợp nửa vời" },
    });
    lessonPartialTargetId = lessonPartialTarget.id;
    const lessonSetNoMapUrlTarget = await prisma.lesson.create({
      data: { curriculumVersionId: versionId, orderIndex: 6, title: "F-T1 buổi dùng cho set không map_url" },
    });
    lessonSetNoMapUrlTargetId = lessonSetNoMapUrlTarget.id;

    // 1. CHƯA release — location vẫn phải lộ (khác meeting_url — T1 row 1).
    const sessionNotReleased = await prisma.cohortSession.create({
      data: {
        cohortId,
        lessonId,
        sessionDate: new Date(now + 2 * 60 * 60 * 1000),
        durationMinutes: 60,
        calendarEventUid: `f-t1-${suffix}-not-released@hnca.test`,
        releasePolicy: "scheduled",
        releasedAt: null,
        meetingUrl: "https://zoom.us/j/hidden-until-release",
      },
    });
    sessionNotReleasedId = sessionNotReleased.id;
    await prisma.$executeRaw`
      UPDATE lop_hoc.cohort_sessions
      SET location_name = 'Văn phòng HNCA Q1', location_address = '123 Đường ABC, Q1, TP.HCM',
          location_map_url = 'https://maps.google.com/?q=hnca-q1'
      WHERE id = ${sessionNotReleasedId}
    `;

    // 2. Buổi thuộc lớp KHÁC — studentId (chỉ enrolled cohortId) không được thấy (T1 row 2).
    const sessionOtherCohort = await prisma.cohortSession.create({
      data: {
        cohortId: otherCohortId,
        lessonId: lessonOtherCohortId,
        sessionDate: new Date(now + 2 * 60 * 60 * 1000),
        durationMinutes: 60,
        calendarEventUid: `f-t1-${suffix}-other-cohort@hnca.test`,
        releasePolicy: "manual_open",
        releasedAt: new Date(now - 60 * 1000),
      },
    });
    sessionOtherCohortId = sessionOtherCohort.id;
    await prisma.$executeRaw`
      UPDATE lop_hoc.cohort_sessions
      SET location_name = 'Văn phòng lớp khác — KHÔNG được lộ', location_address = 'Địa chỉ bí mật',
          location_map_url = 'https://maps.google.com/?q=other-cohort'
      WHERE id = ${sessionOtherCohortId}
    `;

    // 3. Riêng cho các test PUT — không đụng hai session trên (memory "một câu ghi không có
    //    nghĩa là an toàn" áp cả cho fixture dùng chung, cùng lý do cohort-session-recording
    //    integration spec tách riêng session cho test ghi đè).
    const sessionWriteTarget = await prisma.cohortSession.create({
      data: {
        cohortId,
        lessonId: lessonWriteTargetId,
        sessionDate: new Date(now + 2 * 60 * 60 * 1000),
        durationMinutes: 60,
        calendarEventUid: `f-t1-${suffix}-write-target@hnca.test`,
      },
    });
    sessionWriteTargetId = sessionWriteTarget.id;

    // 4. Remediation (Control ruling) — đã CÓ location thật, dùng cho lệnh "clear".
    const sessionClearTarget = await prisma.cohortSession.create({
      data: {
        cohortId,
        lessonId: lessonClearTargetId,
        sessionDate: new Date(now + 2 * 60 * 60 * 1000),
        durationMinutes: 60,
        calendarEventUid: `f-t1-${suffix}-clear-target@hnca.test`,
      },
    });
    sessionClearTargetId = sessionClearTarget.id;
    await prisma.$executeRaw`
      UPDATE lop_hoc.cohort_sessions
      SET location_name = 'Văn phòng sắp bị xoá', location_address = 'Địa chỉ sắp bị xoá',
          location_map_url = 'https://maps.google.com/?q=to-be-cleared'
      WHERE id = ${sessionClearTargetId}
    `;

    // 5. Remediation — chưa có location, dùng cho tổ hợp "nửa vời" (phải bị từ chối, cột không đổi).
    const sessionPartialTarget = await prisma.cohortSession.create({
      data: {
        cohortId,
        lessonId: lessonPartialTargetId,
        sessionDate: new Date(now + 2 * 60 * 60 * 1000),
        durationMinutes: 60,
        calendarEventUid: `f-t1-${suffix}-partial-target@hnca.test`,
      },
    });
    sessionPartialTargetId = sessionPartialTarget.id;

    // 6. Remediation — chưa có location, dùng cho "set" không kèm map_url (map_url tuỳ chọn).
    const sessionSetNoMapUrlTarget = await prisma.cohortSession.create({
      data: {
        cohortId,
        lessonId: lessonSetNoMapUrlTargetId,
        sessionDate: new Date(now + 2 * 60 * 60 * 1000),
        durationMinutes: 60,
        calendarEventUid: `f-t1-${suffix}-set-no-map-url-target@hnca.test`,
      },
    });
    sessionSetNoMapUrlTargetId = sessionSetNoMapUrlTarget.id;
  }, 60_000);

  afterAll(async () => {
    const allSessionIds = [
      sessionNotReleasedId,
      sessionOtherCohortId,
      sessionWriteTargetId,
      sessionClearTargetId,
      sessionPartialTargetId,
      sessionSetNoMapUrlTargetId,
    ];
    const allLessonIds = [
      lessonId,
      lessonOtherCohortId,
      lessonWriteTargetId,
      lessonClearTargetId,
      lessonPartialTargetId,
      lessonSetNoMapUrlTargetId,
    ];
    const allUserIds = [adminId, trainerAssignedId, trainerUnassignedId, studentId, studentOtherCohortId];
    const allCohortIds = [cohortId, otherCohortId];

    // `he_thong.audit_logs`/`outbox_events` KHÔNG xoá được (append-only / để nguyên cho Control
    // đóng run) — mọi lệnh dưới đây `.catch(() => undefined)`, cùng pattern
    // `cohort-session-recording.integration.spec.ts`.
    await prisma.enrollment.deleteMany({ where: { cohortId: { in: allCohortIds } } }).catch(() => undefined);
    await prisma.cohortSession
      .deleteMany({ where: { id: { in: allSessionIds } } })
      .catch(() => undefined);
    await prisma.trainerAssignment.deleteMany({ where: { cohortId } }).catch(() => undefined);
    await prisma.cohort.deleteMany({ where: { id: { in: allCohortIds } } }).catch(() => undefined);
    await prisma.lesson.deleteMany({ where: { id: { in: allLessonIds } } }).catch(() => undefined);
    await prisma.curriculumVersion.deleteMany({ where: { id: versionId } }).catch(() => undefined);
    await prisma.course.deleteMany({ where: { id: courseId } }).catch(() => undefined);
    await prisma.nguoiDung.deleteMany({ where: { id: { in: allUserIds } } }).catch(() => undefined);
    await prisma.$disconnect();
  });

  describe("R-03 GET /v1/me/cohorts/:id/sessions — location KHÔNG qua cổng release", () => {
    test("buổi CHƯA release VẪN lộ location đúng giá trị ở tầng repository/service, còn meeting_url đã null từ SQL", async () => {
      const { rows } = await service.listStudentSessions(studentId, cohortId, 50, null);
      const row = rows.find((r) => r.id === sessionNotReleasedId);
      expect(row).toBeDefined();
      expect(row?.isReleased).toBe(false);
      // Đối chứng: `meeting_*` bị che NGAY TRONG SQL của `findStudentSessions` (buổi chưa
      // release ⇒ null, không rời Postgres). `location` thì KHÔNG có gate đó ở BẤT KỲ tầng
      // nào — đúng điều D16 đòi.
      expect(row?.meetingUrl).toBeNull();
      expect(row?.locationName).toBe("Văn phòng HNCA Q1");
      expect(row?.locationAddress).toBe("123 Đường ABC, Q1, TP.HCM");
      expect(row?.locationMapUrl).toBe("https://maps.google.com/?q=hnca-q1");
    });

    test("học viên lớp khác không thấy buổi (và do đó không thấy location của buổi đó) — cả ở SERVICE lẫn REPOSITORY", async () => {
      // SERVICE: studentId không có enrollment nào ở otherCohortId ⇒ trang đầu rỗng ⇒
      // 404 COHORT_NOT_FOUND (§8b.2 nguyên tắc 2 — không phân biệt "lớp không tồn tại" với "lớp
      // của người khác", docstring `listStudentSessions`).
      await expect(
        service.listStudentSessions(studentId, otherCohortId, 50, null),
      ).rejects.toMatchObject({ code: "COHORT_NOT_FOUND" } satisfies Partial<HncaException>);

      // REPOSITORY thật (không phải chỉ Service throw sớm): 0 dòng, location của buổi lớp khác
      // không hề rời khỏi câu SQL. MUTATION CHECK ở khối R-40 dưới chứng minh predicate thật
      // đang chặn, không phải vì không có gì để tìm.
      const rows = await repo.findStudentSessions(studentId, otherCohortId, 50, null);
      expect(rows).toHaveLength(0);
    });
  });

  describe("R-40 GET /v1/me/cohort-sessions/:id — location KHÔNG qua cổng release", () => {
    test("buổi CHƯA release VẪN lộ location đúng giá trị, trong khi meeting_url ẩn", async () => {
      const dto = await service.getStudentSessionDetail(studentId, sessionNotReleasedId);
      expect(dto.is_released).toBe(false);
      expect(dto.meeting_url).toBeNull();
      expect(dto.location).toEqual({
        name: "Văn phòng HNCA Q1",
        address: "123 Đường ABC, Q1, TP.HCM",
        map_url: "https://maps.google.com/?q=hnca-q1",
      });
    });

    test("học viên lớp khác -> 404 NOT_FOUND, location KHÔNG rời repository", async () => {
      await expect(
        service.getStudentSessionDetail(studentId, sessionOtherCohortId),
      ).rejects.toMatchObject({ code: "NOT_FOUND" } satisfies Partial<HncaException>);

      // REPOSITORY thật trả null — location của buổi lớp khác không hề rời khỏi câu SQL, không
      // chỉ "Service quyết định không trả" (§8b.2 nguyên tắc 1).
      const row = await repo.findStudentSessionDetail(studentId, sessionOtherCohortId);
      expect(row).toBeNull();
    });

    test("MUTATION CHECK: bỏ EXISTS(enrollments active) khỏi WHERE sẽ làm location của buổi lớp khác LỘ RA — chứng minh predicate thật đang chặn", async () => {
      // Câu SQL viết tay, KHÔNG dùng repository — cố ý bỏ điều kiện enrollment để mô phỏng mutant
      // (cùng kỹ thuật `cohort-session-detail.integration.spec.ts` MUTATION CHECK).
      const rows = await prisma.$queryRaw<Array<{ location_name: string | null }>>`
        SELECT cs.location_name
        FROM lop_hoc.cohort_sessions cs
        JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id
        JOIN lop_hoc.lessons l ON l.id = cs.lesson_id AND l.curriculum_version_id = c.curriculum_version_id
        WHERE cs.id = ${sessionOtherCohortId}
      `;
      // Không có EXISTS(enrollments) ⇒ row LỘ RA — đúng là "chuẩn danh" bug mà predicate thật
      // (repository) đang chặn; nếu assertion này ĐỎ (không lộ), câu mutant tự nó đã sai, không
      // chứng minh được gì.
      expect(rows[0]?.location_name).toBe("Văn phòng lớp khác — KHÔNG được lộ");
    });
  });

  describe("PUT /v1/cohort-sessions/:id/location", () => {
    test("trainer KHÔNG được gán vào cohort -> 403 NOT_ASSIGNED, cột vẫn NULL", async () => {
      await expect(
        service.setSessionLocation(
          sessionWriteTargetId,
          trainerUnassignedId,
          false,
          { name: "Tên", address: "Địa chỉ", mapUrl: "https://maps.google.com/?q=x" },
          { ...AUDIT_CTX, actorId: trainerUnassignedId },
        ),
      ).rejects.toMatchObject({ code: "NOT_ASSIGNED" } satisfies Partial<HncaException>);

      expect((await readLocation(prisma, sessionWriteTargetId)).name).toBeNull();
    });

    test.each([
      ["javascript: URI", "javascript:alert(1)"],
      ["http:// thay vì https://", "http://maps.google.com/?q=x"],
      ["thiếu scheme hoàn toàn", "maps.google.com/?q=x"],
    ])("%s -> 400 INVALID_LOCATION_MAP_URL, cột vẫn NULL, KHÔNG mở transaction", async (_label, badUrl) => {
      await expect(
        service.setSessionLocation(
          sessionWriteTargetId,
          adminId,
          true,
          { name: "Tên", address: "Địa chỉ", mapUrl: badUrl },
          { ...AUDIT_CTX, actorId: adminId },
        ),
      ).rejects.toMatchObject({ code: "INVALID_LOCATION_MAP_URL" } satisfies Partial<HncaException>);

      expect((await readLocation(prisma, sessionWriteTargetId)).name).toBeNull();
      // Không có dòng outbox nào được ghi cho session này — từ chối TRƯỚC khi mở transaction.
      expect(await readOutboxEventsFor(prisma, sessionWriteTargetId)).toHaveLength(0);
    });

    test("session không tồn tại -> 404 SESSION_NOT_FOUND", async () => {
      await expect(
        service.setSessionLocation(
          999999999n,
          adminId,
          true,
          { name: "Tên", address: "Địa chỉ", mapUrl: "https://maps.google.com/?q=x" },
          { ...AUDIT_CTX, actorId: adminId },
        ),
      ).rejects.toMatchObject({ code: "SESSION_NOT_FOUND" } satisfies Partial<HncaException>);
    });

    test("trainer ĐÃ được gán ghi được; audit đúng một dòng; event đúng một dòng outbox đúng payload; ghi đè bằng admin cập nhật lại cả ba field", async () => {
      const first = await service.setSessionLocation(
        sessionWriteTargetId,
        trainerAssignedId,
        false,
        {
          name: "Văn phòng HNCA Q1",
          address: "123 Đường ABC, Q1, TP.HCM",
          mapUrl: "https://maps.google.com/?q=hnca-q1",
        },
        { ...AUDIT_CTX, actorId: trainerAssignedId },
        "cid-f-t1-location-1",
      );
      expect(first.location).toEqual({
        name: "Văn phòng HNCA Q1",
        address: "123 Đường ABC, Q1, TP.HCM",
        map_url: "https://maps.google.com/?q=hnca-q1",
      });

      const locationAfterFirst = await readLocation(prisma, sessionWriteTargetId);
      expect(locationAfterFirst.name).toBe("Văn phòng HNCA Q1");
      expect(locationAfterFirst.address).toBe("123 Đường ABC, Q1, TP.HCM");
      expect(locationAfterFirst.mapUrl).toBe("https://maps.google.com/?q=hnca-q1");

      const auditAfterFirst = await prisma.auditLog.findMany({
        where: { resourceId: sessionWriteTargetId, action: "web.cohort_session.set_location" },
      });
      expect(auditAfterFirst).toHaveLength(1);
      expect(auditAfterFirst[0]?.actorId).toBe(trainerAssignedId);
      expect(auditAfterFirst[0]?.beforeState).toEqual({
        location_name: null,
        location_address: null,
        location_map_url: null,
      });
      expect(auditAfterFirst[0]?.afterState).toEqual({
        location_name: "Văn phòng HNCA Q1",
        location_address: "123 Đường ABC, Q1, TP.HCM",
        location_map_url: "https://maps.google.com/?q=hnca-q1",
      });

      // Event: ĐÚNG một dòng outbox, ĐÚNG payload {cohort_id, cohort_session_id} — "layer 2"
      // real-capture của CONTRACT-EVENT-19 (đọc row THẬT từ Postgres, không phải jest.Mock).
      const eventsAfterFirst = await readOutboxEventsFor(prisma, sessionWriteTargetId);
      expect(eventsAfterFirst).toHaveLength(1);
      const evt = eventsAfterFirst[0];
      expect(evt?.aggregate_type).toBe("session");
      expect(evt?.correlation_id).toBe("cid-f-t1-location-1");
      expect(() =>
        sessionLocationChangedEmitSchema.parse({
          eventType: evt?.event_type,
          aggregateId: BigInt(evt?.aggregate_id ?? "0"),
          payload: evt?.payload_json,
          correlationId: evt?.correlation_id ?? undefined,
        }),
      ).not.toThrow();
      expect(evt?.payload_json).toEqual({
        cohort_id: cohortId.toString(),
        cohort_session_id: sessionWriteTargetId.toString(),
      });

      // Ghi đè bằng ADMIN — "Đổi được" (D16), cả ba field cập nhật lại cùng lúc.
      const second = await service.setSessionLocation(
        sessionWriteTargetId,
        adminId,
        true,
        {
          name: "Văn phòng HNCA Q3 (dời)",
          address: "456 Đường XYZ, Q3, TP.HCM",
          mapUrl: "https://maps.google.com/?q=hnca-q3",
        },
        { ...AUDIT_CTX, actorId: adminId },
        "cid-f-t1-location-2",
      );
      expect(second.location).toEqual({
        name: "Văn phòng HNCA Q3 (dời)",
        address: "456 Đường XYZ, Q3, TP.HCM",
        map_url: "https://maps.google.com/?q=hnca-q3",
      });

      const auditAfterSecond = await prisma.auditLog.findMany({
        where: { resourceId: sessionWriteTargetId, action: "web.cohort_session.set_location" },
        orderBy: { id: "asc" },
      });
      expect(auditAfterSecond).toHaveLength(2);
      expect(auditAfterSecond[1]?.beforeState).toEqual({
        location_name: "Văn phòng HNCA Q1",
        location_address: "123 Đường ABC, Q1, TP.HCM",
        location_map_url: "https://maps.google.com/?q=hnca-q1",
      });
      expect(auditAfterSecond[1]?.afterState).toEqual({
        location_name: "Văn phòng HNCA Q3 (dời)",
        location_address: "456 Đường XYZ, Q3, TP.HCM",
        location_map_url: "https://maps.google.com/?q=hnca-q3",
      });

      // Ghi đè cũng phát một dòng outbox MỚI (tổng nay 2, không mất/lặp dòng nào).
      const eventsAfterSecond = await readOutboxEventsFor(prisma, sessionWriteTargetId);
      expect(eventsAfterSecond).toHaveLength(2);
    });

    // -------------------------------------------------------------------------------------
    // Remediation (Control ruling, review độc lập CHANGES_REQUESTED trên 56b070e) — D16 "đổi
    // được" phải bao gồm XOÁ (buổi chuyển hẳn sang online-only), và map_url phải tuỳ chọn.
    // -------------------------------------------------------------------------------------

    test("set không kèm map_url (mapUrl: null) -> OK, location.map_url = null, cột location_map_url NULL trong DB", async () => {
      const result = await service.setSessionLocation(
        sessionSetNoMapUrlTargetId,
        adminId,
        true,
        { name: "Văn phòng không có link bản đồ", address: "789 Đường không tên", mapUrl: null },
        { ...AUDIT_CTX, actorId: adminId },
      );

      expect(result.location).toEqual({
        name: "Văn phòng không có link bản đồ",
        address: "789 Đường không tên",
        map_url: null,
      });

      const location = await readLocation(prisma, sessionSetNoMapUrlTargetId);
      expect(location.name).toBe("Văn phòng không có link bản đồ");
      expect(location.address).toBe("789 Đường không tên");
      expect(location.mapUrl).toBeNull();
    });

    test("clear (cả ba null) -> location về NULL, R-03/R-40 trả location:null, audit + event VẪN ghi (Control ruling: học viên phải được báo)", async () => {
      // Trước khi clear: xác nhận fixture THẬT sự có location (không phải đã null sẵn).
      expect((await readLocation(prisma, sessionClearTargetId)).name).toBe("Văn phòng sắp bị xoá");

      const result = await service.setSessionLocation(
        sessionClearTargetId,
        adminId,
        true,
        { name: null, address: null, mapUrl: null },
        { ...AUDIT_CTX, actorId: adminId },
        "cid-f-t1-location-clear-1",
      );

      expect(result.location).toBeNull();

      const location = await readLocation(prisma, sessionClearTargetId);
      expect(location.name).toBeNull();
      expect(location.address).toBeNull();
      expect(location.mapUrl).toBeNull();

      // R-03/R-40 (repository thật) cũng trả location null sau khi clear — không phải chỉ response
      // của chính lệnh PUT nói vậy.
      const detail = await service.getStudentSessionDetail(studentId, sessionClearTargetId);
      expect(detail.location).toBeNull();
      const { rows } = await service.listStudentSessions(studentId, cohortId, 50, null);
      const row = rows.find((r) => r.id === sessionClearTargetId);
      expect(row?.locationName).toBeNull();

      // Audit VẪN ghi (before mang giá trị cũ, after toàn null) — clear là một thao tác quản trị
      // như bất kỳ lệnh ghi nào khác, không phải no-op im lặng.
      const audit = await prisma.auditLog.findMany({
        where: { resourceId: sessionClearTargetId, action: "web.cohort_session.set_location" },
      });
      expect(audit).toHaveLength(1);
      expect(audit[0]?.beforeState).toEqual({
        location_name: "Văn phòng sắp bị xoá",
        location_address: "Địa chỉ sắp bị xoá",
        location_map_url: "https://maps.google.com/?q=to-be-cleared",
      });
      expect(audit[0]?.afterState).toEqual({
        location_name: null,
        location_address: null,
        location_map_url: null,
      });

      // Event VẪN phát — Control ruling: "so students are told" (địa điểm đổi, kể cả đổi thành
      // "không còn địa điểm", vẫn là một thay đổi học viên cần biết).
      const events = await readOutboxEventsFor(prisma, sessionClearTargetId);
      expect(events).toHaveLength(1);
      expect(events[0]?.correlation_id).toBe("cid-f-t1-location-clear-1");
      expect(events[0]?.payload_json).toEqual({
        cohort_id: cohortId.toString(),
        cohort_session_id: sessionClearTargetId.toString(),
      });
    });

    test.each([
      ["name null, address có giá trị", { name: null, address: "Địa chỉ", mapUrl: null }],
      ["name có giá trị, address null", { name: "Tên", address: null, mapUrl: null }],
      ["name rỗng sau trim (khoảng trắng), address hợp lệ", { name: "   ", address: "Địa chỉ", mapUrl: null }],
      ["address rỗng sau trim, name hợp lệ", { name: "Tên", address: "   ", mapUrl: null }],
      ["cả ba null trừ map_url có giá trị (không phải 'clear' thật)", { name: null, address: null, mapUrl: "https://maps.google.com/?q=x" }],
    ])(
      "tổ hợp nửa vời (%s) -> 400 VALIDATION_FAILED, cột KHÔNG đổi",
      async (_label, badInput) => {
        await expect(
          service.setSessionLocation(
            sessionPartialTargetId,
            adminId,
            true,
            badInput,
            { ...AUDIT_CTX, actorId: adminId },
          ),
        ).rejects.toMatchObject({ code: "VALIDATION_FAILED" } satisfies Partial<HncaException>);

        const location = await readLocation(prisma, sessionPartialTargetId);
        expect(location.name).toBeNull();
        expect(location.address).toBeNull();
        expect(location.mapUrl).toBeNull();
        // Không mở transaction cho tổ hợp chắc chắn sai hình dạng — không dòng outbox nào.
        expect(await readOutboxEventsFor(prisma, sessionPartialTargetId)).toHaveLength(0);
      },
    );
  });
});
