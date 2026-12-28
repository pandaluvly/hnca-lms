import { PrismaClient } from "@prisma/client";
import { type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { CohortResourceGuard } from "../../common/guards/cohort-resource.guard";
import { AuditWriterService } from "../audit/audit-writer.service";
import { EnrollmentService } from "../enrollment/enrollment.service";
import { SubmissionsService } from "../submissions/submissions.service";
import { EscalationsRepository } from "../escalations/escalations.repository";
import { EscalationsService } from "../escalations/escalations.service";
import { UsersRepository } from "../users/users.repository";
import { UsersService } from "../users/users.service";
import { CohortsRepository } from "./cohorts.repository";
import { CohortsService } from "./cohorts.service";
import { CohortSessionsController } from "./cohort-sessions.controller";
import { CohortsController } from "./cohorts.controller";
import { StaffController } from "./staff.controller";

const DATABASE_URL = process.env.DATABASE_URL;

function assertNotProductionDatabase(databaseUrl: string | undefined): void {
  const dbName = /\/([^/?]+)(\?.*)?$/.exec(databaseUrl ?? "")?.[1];
  if (!dbName || dbName === "hnca" || !dbName.toLowerCase().includes("test")) {
    throw new Error(`DATABASE_URL ("${dbName ?? "?"}") is not an unambiguous test database.`);
  }
}

if (!DATABASE_URL) throw new Error("cohort-staffing.integration.spec.ts requires DATABASE_URL.");
assertNotProductionDatabase(DATABASE_URL);

describe("T-b cohort/session staffing — real PostgreSQL", () => {
  let prisma: PrismaClient;
  let repo: CohortsRepository;
  let service: CohortsService;
  let app: INestApplication;
  let appUrl: string;
  let cohortResourceGuardSpy: jest.SpyInstance;
  let courseId: bigint;
  let versionId: bigint;
  let cohortId: bigint;
  let adminId: bigint;
  let leadId: bigint;
  let replacementLeadId: bigint;
  let assistantId: bigint;
  let technicianId: bigint;
  let outsiderId: bigint;
  let candidateTrainerId: bigint;
  let candidateAcademicAdminId: bigint;
  let studentId: bigint;
  let sessionOneId: bigint;
  let sessionTwoId: bigint;
  let sessionCancelledId: bigint;
  let sessionCreationFixtureSequence = 0;

  async function createSessionCreationFixture(defaults: {
    leadId: bigint | null;
    assistantId: bigint | null;
    technicianId: bigint | null;
  }): Promise<{ cohortId: bigint; lessonId: bigint; cleanup: () => Promise<void> }> {
    const sequence = sessionCreationFixtureSequence++;
    const suffix = `${Date.now()}-${sequence}-${Math.random().toString(36).slice(2, 8)}`;
    const cohort = await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionId,
        code: `SESSION-DEFAULT-${suffix}`,
        title: "Session default fixture",
        startDate: new Date(),
      },
    });
    const lesson = await prisma.lesson.create({
      data: {
        curriculumVersionId: versionId,
        orderIndex: 1_000 + sequence,
        title: `Session default lesson ${suffix}`,
      },
    });
    const assignments = [
      { trainerId: defaults.leadId, role: "lead_trainer" },
      { trainerId: defaults.assistantId, role: "assistant" },
      { trainerId: defaults.technicianId, role: "technician" },
    ].filter((assignment): assignment is { trainerId: bigint; role: string } => assignment.trainerId !== null);
    if (assignments.length > 0) {
      await prisma.trainerAssignment.createMany({
        data: assignments.map(({ trainerId, role }) => ({ trainerId, cohortId: cohort.id, role })),
      });
    }
    await service.setCohortStaffDefaults(cohort.id, adminId, defaults);
    return {
      cohortId: cohort.id,
      lessonId: lesson.id,
      cleanup: async () => {
        await prisma.sessionStaff.deleteMany({ where: { cohortSession: { cohortId: cohort.id } } });
        await prisma.cohortSession.deleteMany({ where: { cohortId: cohort.id } });
        await prisma.trainerAssignment.deleteMany({ where: { cohortId: cohort.id } });
        await prisma.cohort.delete({ where: { id: cohort.id } });
        await prisma.lesson.delete({ where: { id: lesson.id } });
      },
    };
  }

  async function createSessionThroughHttp(cohortIdForSession: bigint, lessonId: bigint): Promise<Response> {
    return fetch(`${appUrl}/cohorts/${cohortIdForSession}/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify([{
        lessonId: lessonId.toString(),
        sessionDate: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
        durationMinutes: 60,
      }]),
    });
  }

  async function withSessionStaffInsertFailure(run: () => Promise<void>): Promise<void> {
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const functionName = `test_session_staff_failure_${suffix}`;
    const triggerName = `test_session_staff_failure_trigger_${suffix}`;
    await prisma.$executeRawUnsafe(`
      CREATE FUNCTION lop_hoc.${functionName}()
      RETURNS trigger
      LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'test-only session_staff insert failure'; END; $$
    `);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER ${triggerName}
      BEFORE INSERT ON lop_hoc.session_staff
      FOR EACH ROW EXECUTE FUNCTION lop_hoc.${functionName}()
    `);
    try {
      await run();
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${triggerName} ON lop_hoc.session_staff`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS lop_hoc.${functionName}()`);
    }
  }

  async function waitForWaitingLock(observer: PrismaClient, queryFragment: string, failureMessage: string): Promise<void> {
    for (let i = 0; i < 250; i += 1) {
      const rows = await observer.$queryRaw<Array<{ n: number }>>`
        SELECT count(*)::int AS n
        FROM pg_stat_activity
        WHERE datname = current_database()
          AND wait_event_type = 'Lock'
          AND query ILIKE ${`%${queryFragment}%`}
      `;
      if ((rows[0]?.n ?? 0) > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(failureMessage);
  }

  function holdRemovalAfterAssignmentLock(trainerId: bigint, targetCohortId = cohortId): {
    removal: Promise<{ removed: boolean }>;
    lockHeld: Promise<void>;
    release: () => void;
    restore: () => void;
  } {
    const originalLock = repo.lockTrainerAssignmentForStaffRemoval.bind(repo);
    let announceLock!: () => void;
    let releaseLock!: () => void;
    const lockHeld = new Promise<void>((resolve) => { announceLock = resolve; });
    const releaseLockHeld = new Promise<void>((resolve) => { releaseLock = resolve; });
    const lockSpy = jest.spyOn(repo, "lockTrainerAssignmentForStaffRemoval").mockImplementation(async (...args) => {
      const locked = await originalLock(...args);
      announceLock();
      await releaseLockHeld;
      return locked;
    });
    return {
      removal: service.removeTrainerFromCohort(targetCohortId, trainerId),
      lockHeld,
      release: () => releaseLock(),
      restore: () => lockSpy.mockRestore(),
    };
  }

  beforeAll(async () => {
    cohortResourceGuardSpy = jest.spyOn(CohortResourceGuard.prototype, "canActivate");
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    repo = new CohortsRepository(prisma as never);
    service = new CohortsService(
      prisma as never,
      repo,
      { emit: async () => undefined } as never,
      new AuditWriterService(),
      new EscalationsService(new EscalationsRepository(prisma as never), {} as never, new AuditWriterService()),
      new UsersService(new UsersRepository(prisma as never), prisma as never),
    );
    const testingModule = Test.createTestingModule({
      controllers: [CohortSessionsController, CohortsController, StaffController],
      providers: [
        { provide: CohortsService, useValue: service },
        { provide: EnrollmentService, useValue: {} },
        { provide: SubmissionsService, useValue: {} },
        CohortResourceGuard,
        RbacGuard,
      ],
    });
    const moduleRef = await testingModule
      .overrideGuard(AuthGuard)
      .useValue({
        canActivate: (context: { switchToHttp(): { getRequest(): { headers: Record<string, string | undefined>; user?: unknown } } }) => {
          const req = context.switchToHttp().getRequest();
          const role = req.headers["x-test-role"] ?? "academic_admin";
          const userId = req.headers["x-test-user-id"] ?? adminId.toString();
          req.user = { userId, roles: [role] };
          return true;
        },
      })
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
    await app.listen(0);
    appUrl = await app.getUrl();
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const course = await prisma.course.create({ data: { slug: `staffing-${suffix}`, title: "Staffing integration" } });
    courseId = course.id;
    const version = await prisma.curriculumVersion.create({ data: { courseId, versionCode: `staffing-${suffix}`, title: "Staffing version" } });
    versionId = version.id;
    const cohort = await prisma.cohort.create({
      data: { courseId, curriculumVersionId: versionId, code: `STAFF-${suffix}`, title: "Staffing cohort", startDate: new Date() },
    });
    cohortId = cohort.id;
    const users = await Promise.all([
      "admin", "lead", "replacement-lead", "assistant", "technician", "outsider", "candidate-trainer", "candidate-academic-admin", "student",
    ].map((kind) => prisma.nguoiDung.create({ data: { email: `staffing-${kind}-${suffix}@example.test`, hoTen: kind } })));
    [adminId, leadId, replacementLeadId, assistantId, technicianId, outsiderId, candidateTrainerId, candidateAcademicAdminId, studentId] = users.map((user) => user.id) as [bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint];
    await prisma.userRole.createMany({
      data: [
        { userId: leadId, role: "trainer" },
        { userId: replacementLeadId, role: "trainer" },
        { userId: assistantId, role: "mentor" },
        { userId: technicianId, role: "trainer" },
        { userId: candidateTrainerId, role: "trainer" },
        { userId: candidateAcademicAdminId, role: "academic_admin" },
        { userId: studentId, role: "student" },
      ],
    });
    await prisma.trainerAssignment.createMany({
      data: [
        { trainerId: leadId, cohortId, role: "lead_trainer" },
        { trainerId: replacementLeadId, cohortId, role: "lead_trainer" },
        { trainerId: assistantId, cohortId, role: "assistant" },
        { trainerId: technicianId, cohortId, role: "technician" },
      ],
    });
    const lessons = await Promise.all([1, 2, 3].map((orderIndex) => prisma.lesson.create({
      data: { curriculumVersionId: versionId, orderIndex, title: `Staffing lesson ${orderIndex}` },
    })));
    const sessions = await Promise.all(lessons.map((lesson, index) => prisma.cohortSession.create({
      data: {
        cohortId,
        lessonId: lesson.id,
        sessionDate: new Date(Date.now() + (index + 1) * 60 * 60 * 1000),
        durationMinutes: 60,
        calendarEventUid: `staffing-${suffix}-${index}@example.test`,
        ...(index === 2 ? { status: "cancelled" } : {}),
      },
    })));
    [sessionOneId, sessionTwoId, sessionCancelledId] = sessions.map((session) => session.id) as [bigint, bigint, bigint];
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    cohortResourceGuardSpy?.mockRestore();
    await prisma.sessionStaff.deleteMany({ where: { cohortSessionId: { in: [sessionOneId, sessionTwoId, sessionCancelledId] } } }).catch(() => undefined);
    await prisma.cohortSession.deleteMany({ where: { id: { in: [sessionOneId, sessionTwoId, sessionCancelledId] } } }).catch(() => undefined);
    await prisma.lesson.deleteMany({ where: { curriculumVersionId: versionId } }).catch(() => undefined);
    await prisma.trainerAssignment.deleteMany({ where: { cohortId } }).catch(() => undefined);
    await prisma.cohort.delete({ where: { id: cohortId } }).catch(() => undefined);
    await prisma.curriculumVersion.delete({ where: { id: versionId } }).catch(() => undefined);
    await prisma.course.delete({ where: { id: courseId } }).catch(() => undefined);
    await prisma.nguoiDung.deleteMany({ where: { id: { in: [adminId, leadId, replacementLeadId, assistantId, technicianId, outsiderId, candidateTrainerId, candidateAcademicAdminId, studentId] } } }).catch(() => undefined);
    await prisma.$disconnect();
  });

  test("session creation fills every valid cohort default in the same transaction", async () => {
    const fixture = await createSessionCreationFixture({
      leadId: candidateTrainerId,
      assistantId,
      technicianId: candidateAcademicAdminId,
    });
    try {
      const response = await createSessionThroughHttp(fixture.cohortId, fixture.lessonId);
      expect(response.status).toBe(201);
      const payload = await response.json() as { data: Array<{ id: string }> };
      const sessionId = BigInt(payload.data[0]!.id);
      await expect(prisma.sessionStaff.findMany({
        where: { cohortSessionId: sessionId },
        select: { role: true, userId: true, assignedBy: true },
        orderBy: { role: "asc" },
      })).resolves.toEqual([
        { role: "assistant", userId: assistantId, assignedBy: adminId },
        { role: "lead", userId: candidateTrainerId, assignedBy: adminId },
        { role: "technician", userId: candidateAcademicAdminId, assignedBy: adminId },
      ]);
    } finally {
      await fixture.cleanup();
    }
  });

  test("session creation with no cohort defaults creates no staffing rows", async () => {
    const fixture = await createSessionCreationFixture({ leadId: null, assistantId: null, technicianId: null });
    try {
      const response = await createSessionThroughHttp(fixture.cohortId, fixture.lessonId);
      expect(response.status).toBe(201);
      const payload = await response.json() as { data: Array<{ id: string }> };
      expect(await prisma.sessionStaff.count({ where: { cohortSessionId: BigInt(payload.data[0]!.id) } })).toBe(0);
    } finally {
      await fixture.cleanup();
    }
  });

  test("session creation rolls back its new session and staffing when default staffing insert fails", async () => {
    const fixture = await createSessionCreationFixture({
      leadId: candidateTrainerId,
      assistantId: null,
      technicianId: null,
    });
    try {
      await withSessionStaffInsertFailure(async () => {
        await expect(service.createSessions(fixture.cohortId, adminId, [{
          lessonId: fixture.lessonId.toString(),
          sessionDate: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
          durationMinutes: 60,
        }])).rejects.toBeDefined();
        expect(await prisma.cohortSession.count({ where: { cohortId: fixture.cohortId } })).toBe(0);
        expect(await prisma.sessionStaff.count({ where: { cohortSession: { cohortId: fixture.cohortId } } })).toBe(0);
      });
    } finally {
      await fixture.cleanup();
    }
  });

  test("mutation control: committing the session outside staffing transaction leaves an orphan", async () => {
    const fixture = await createSessionCreationFixture({
      leadId: candidateTrainerId,
      assistantId: null,
      technicianId: null,
    });
    const originalCreateSessions = repo.createSessions.bind(repo);
    const lockSpy = jest.spyOn(repo, "lockCohortForStaffRemoval").mockResolvedValue(true);
    const createSpy = jest.spyOn(repo, "createSessions").mockImplementation((inputs) => originalCreateSessions(inputs));
    try {
      await withSessionStaffInsertFailure(async () => {
        await expect(service.createSessions(fixture.cohortId, adminId, [{
          lessonId: fixture.lessonId.toString(),
          sessionDate: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
          durationMinutes: 60,
        }])).rejects.toBeDefined();
        expect(await prisma.cohortSession.count({ where: { cohortId: fixture.cohortId } })).toBe(1);
        expect(await prisma.sessionStaff.count({ where: { cohortSession: { cohortId: fixture.cohortId } } })).toBe(0);
      });
    } finally {
      createSpy.mockRestore();
      lockSpy.mockRestore();
      await fixture.cleanup();
    }
  });

  test("rescheduling an empty-staffed session does not apply cohort defaults", async () => {
    const fixture = await createSessionCreationFixture({
      leadId: candidateTrainerId,
      assistantId: null,
      technicianId: null,
    });
    let sessionId: bigint | undefined;
    try {
      const session = await prisma.cohortSession.create({
        data: {
          cohortId: fixture.cohortId,
          lessonId: fixture.lessonId,
          sessionDate: new Date(Date.now() + 24 * 60 * 60 * 1000),
          durationMinutes: 60,
          calendarEventUid: `reschedule-empty-staff-${Date.now()}@example.test`,
        },
      });
      sessionId = session.id;
      const response = await fetch(`${appUrl}/cohort-sessions/${sessionId}/reschedule`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          newSessionDate: new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString(),
          reason: "Integration test reschedule",
        }),
      });
      expect(response.status).toBe(200);
      expect(await prisma.sessionStaff.count({ where: { cohortSessionId: sessionId } })).toBe(0);
    } finally {
      if (sessionId !== undefined) {
        await prisma.sessionStaff.deleteMany({ where: { cohortSessionId: sessionId } });
        await prisma.sessionScheduleChange.deleteMany({ where: { sessionId } });
        await prisma.cohortSession.deleteMany({ where: { id: sessionId } });
      }
      await fixture.cleanup();
    }
  });

  test("session creation skips a stale default whose trainer assignment was removed", async () => {
    const fixture = await createSessionCreationFixture({
      leadId: candidateTrainerId,
      assistantId: null,
      technicianId: null,
    });
    try {
      await prisma.trainerAssignment.delete({
        where: { trainerId_cohortId: { trainerId: candidateTrainerId, cohortId: fixture.cohortId } },
      });
      const response = await createSessionThroughHttp(fixture.cohortId, fixture.lessonId);
      expect(response.status).toBe(201);
      const payload = await response.json() as { data: Array<{ id: string }> };
      expect(await prisma.sessionStaff.count({ where: { cohortSessionId: BigInt(payload.data[0]!.id) } })).toBe(0);
      await expect(prisma.cohort.findUniqueOrThrow({
        where: { id: fixture.cohortId },
        select: { defaultLeadId: true },
      })).resolves.toEqual({ defaultLeadId: candidateTrainerId });
    } finally {
      await fixture.cleanup();
    }
  });

  test("session creation waits for removal and does not restore the removed default", async () => {
    const fixture = await createSessionCreationFixture({
      leadId: candidateTrainerId,
      assistantId: null,
      technicianId: null,
    });
    const observer = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    let heldRemoval: ReturnType<typeof holdRemovalAfterAssignmentLock> | undefined;
    try {
      heldRemoval = holdRemovalAfterAssignmentLock(candidateTrainerId, fixture.cohortId);
      await heldRemoval.lockHeld;
      const creation = service.createSessions(fixture.cohortId, adminId, [{
        lessonId: fixture.lessonId.toString(),
        sessionDate: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
        durationMinutes: 60,
      }]);
      await waitForWaitingLock(observer, "FROM lop_hoc.cohorts WHERE id", "Session creation did not wait on the cohort removal lock.");
      heldRemoval.release();
      await expect(heldRemoval.removal).resolves.toEqual({ removed: true });
      const [created] = await creation;
      expect(await prisma.sessionStaff.count({ where: { cohortSessionId: BigInt(created!.id) } })).toBe(0);
    } finally {
      heldRemoval?.release();
      await heldRemoval?.removal.catch(() => undefined);
      heldRemoval?.restore();
      await observer.$disconnect();
      await fixture.cleanup();
    }
  }, 30_000);

  test("row 5: two concurrent PUT requests to one empty role yield one 200 and one 409", async () => {
    const putStaffing = (userId: bigint) => fetch(
      `${appUrl}/cohort-sessions/${sessionOneId}/staff/lead`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ user_id: userId.toString() }),
      },
    );
    const results = await Promise.all([
      putStaffing(leadId),
      putStaffing(replacementLeadId),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    const staffing = await service.getSessionStaffing(sessionOneId, adminId, true);
    expect([leadId.toString(), replacementLeadId.toString()]).toContain(staffing.lead);
    await expect(service.setSessionStaff(sessionOneId, adminId, "assistant", BigInt(staffing.lead!))).rejects.toMatchObject({
      code: "SESSION_STAFF_CONFLICT",
    });
  });

  test("row 6: unassigned assignee is 422 and leaves no row", async () => {
    await expect(service.setSessionStaff(sessionOneId, adminId, "assistant", outsiderId)).rejects.toMatchObject({ code: "STAFF_NOT_ASSIGNED_TO_COHORT" });
    expect(await prisma.sessionStaff.count({ where: { cohortSessionId: sessionOneId, role: "assistant" } })).toBe(0);
    await service.setCohortStaffDefaults(cohortId, adminId, {
      leadId, assistantId: null, technicianId: null,
    });
    await expect(service.setCohortStaffDefaults(cohortId, adminId, {
      leadId: outsiderId, assistantId: null, technicianId: null,
    })).rejects.toMatchObject({ code: "STAFF_NOT_ASSIGNED_TO_COHORT" });
    await expect(service.getCohortStaffDefaults(cohortId, adminId, true)).resolves.toEqual({
      lead_id: leadId.toString(), assistant_id: null, technician_id: null,
    });
  });

  test("row 7: trainer writer request receives 403", async () => {
    const response = await fetch(`${appUrl}/cohort-sessions/${sessionOneId}/staff/assistant`, {
      method: "PUT",
      headers: { "content-type": "application/json", "x-test-role": "trainer" },
      body: JSON.stringify({ user_id: assistantId.toString() }),
    });
    expect(response.status).toBe(403);
  });

  test("row 8: applying defaults fills only empty roles and skips cancelled sessions", async () => {
    await service.setCohortStaffDefaults(cohortId, adminId, {
      leadId: replacementLeadId, assistantId, technicianId,
    });
    await service.setSessionStaff(sessionTwoId, adminId, "lead", leadId);
    await expect(service.applyCohortStaffDefaults(cohortId, adminId)).resolves.toEqual({ applied: 4 });
    await expect(service.getSessionStaffing(sessionTwoId, adminId, true)).resolves.toMatchObject({
      lead: leadId.toString(), assistant: assistantId.toString(), technician: technicianId.toString(),
      missingLead: false, missingAssistant: false,
    });
    expect(await prisma.sessionStaff.count({ where: { cohortSessionId: sessionCancelledId } })).toBe(0);
  });

  test("row 8a: a session cancelled after selection but before insert receives no staffing", async () => {
    const raceLesson = await prisma.lesson.create({
      data: {
        curriculumVersionId: versionId,
        orderIndex: 4,
        title: "Staffing cancellation race lesson",
      },
    });
    let raceSessionId: bigint | null = null;
    try {
      const raceSession = await prisma.cohortSession.create({
        data: {
          cohortId,
          lessonId: raceLesson.id,
          sessionDate: new Date(Date.now() + 5 * 60 * 60 * 1000),
          durationMinutes: 60,
          calendarEventUid: `staffing-cancel-race-${Date.now()}@example.test`,
        },
      });
      raceSessionId = raceSession.id;
      expect(await repo.findNonCancelledSessionIds(cohortId)).toContain(raceSession.id);
      await prisma.cohortSession.update({ where: { id: raceSession.id }, data: { status: "cancelled" } });
      await expect(repo.insertSessionStaffIfRoleVacant(
        raceSession.id, leadId, "lead", adminId,
      )).resolves.toBe(0);
      expect(await prisma.sessionStaff.count({ where: { cohortSessionId: raceSession.id } })).toBe(0);
    } finally {
      if (raceSessionId !== null) {
        await prisma.sessionStaff.deleteMany({ where: { cohortSessionId: raceSessionId } });
        await prisma.cohortSession.delete({ where: { id: raceSessionId } });
      }
      await prisma.lesson.delete({ where: { id: raceLesson.id } });
    }
  });

  test("row 9: CohortResourceGuard allows technician-assigned trainer and rejects unassigned trainer", async () => {
    cohortResourceGuardSpy.mockClear();
    const allowed = await fetch(`${appUrl}/cohorts/${cohortId}/staffing-defaults`, {
      headers: { "x-test-role": "trainer", "x-test-user-id": technicianId.toString() },
    });
    expect(allowed.status).toBe(200);
    const denied = await fetch(`${appUrl}/cohorts/${cohortId}/staffing-defaults`, {
      headers: { "x-test-role": "trainer", "x-test-user-id": outsiderId.toString() },
    });
    expect(denied.status).toBe(403);
    expect(cohortResourceGuardSpy).toHaveBeenCalledTimes(2);
    await service.setSessionStaff(sessionTwoId, adminId, "lead", null);
    await service.setSessionStaff(sessionTwoId, adminId, "assistant", null);
    await expect(service.getSessionStaffing(sessionTwoId, technicianId, false)).resolves.toMatchObject({
      missingLead: true, missingAssistant: true,
    });
  });

  test("row 10: staffing IDs outside the PostgreSQL bigint boundary receive HTTP 400", async () => {
    const invalidPathIds = ["0", "-1", "9223372036854775808"];
    for (const id of invalidPathIds) {
      const cohortResponse = await fetch(`${appUrl}/cohorts/${id}/staffing-defaults`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ lead_id: null, assistant_id: null, technician_id: null }),
      });
      expect(cohortResponse.status).toBe(400);
      const sessionResponse = await fetch(`${appUrl}/cohort-sessions/${id}/staff/lead`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ user_id: null }),
      });
      expect(sessionResponse.status).toBe(400);
    }

    const invalidBodyIds: Array<string | number> = [0, -1, "9223372036854775808", Number.MAX_SAFE_INTEGER + 1];
    for (const id of invalidBodyIds) {
      const cohortResponse = await fetch(`${appUrl}/cohorts/${cohortId}/staffing-defaults`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ lead_id: id, assistant_id: null, technician_id: null }),
      });
      expect(cohortResponse.status).toBe(400);
      const sessionResponse = await fetch(`${appUrl}/cohort-sessions/${sessionTwoId}/staff/lead`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ user_id: id }),
      });
      expect(sessionResponse.status).toBe(400);
    }
  });

  test("row 11: roster returns only assigned people with their names and public cohort roles", async () => {
    const response = await fetch(`${appUrl}/cohorts/${cohortId}/staff`, {
      headers: { "x-test-role": "trainer", "x-test-user-id": leadId.toString() },
    });
    expect(response.status).toBe(200);
    const payload = await response.json() as { data: Array<{ user_id: string; ho_ten: string; role: string }> };
    expect(payload.data).toEqual(expect.arrayContaining([
      { user_id: leadId.toString(), ho_ten: "lead", role: "trainer" },
      { user_id: assistantId.toString(), ho_ten: "assistant", role: "assistant" },
      { user_id: technicianId.toString(), ho_ten: "technician", role: "technician" },
    ]));
    expect(payload.data.map((row) => row.user_id)).not.toContain(studentId.toString());
  });

  test("row 12: candidates are admin-only and exclude assigned staff and students", async () => {
    const denied = await fetch(`${appUrl}/cohorts/${cohortId}/staff/candidates`, {
      headers: { "x-test-role": "trainer", "x-test-user-id": leadId.toString() },
    });
    expect(denied.status).toBe(403);
    const allowed = await fetch(`${appUrl}/cohorts/${cohortId}/staff/candidates`);
    expect(allowed.status).toBe(200);
    const payload = await allowed.json() as { data: Array<{ user_id: string; ho_ten: string }> };
    expect(payload.data).toEqual(expect.arrayContaining([
      { user_id: candidateTrainerId.toString(), ho_ten: "candidate-trainer" },
      { user_id: candidateAcademicAdminId.toString(), ho_ten: "candidate-academic-admin" },
    ]));
    expect(payload.data.map((row) => row.user_id)).not.toEqual(expect.arrayContaining([leadId.toString(), studentId.toString()]));
  });

  test("rows 13 and 15: removal clears only scheduled future staffing/defaults and immediately loses staff HTTP access", async () => {
    const sessionCases = [
      { name: "scheduled future", status: "scheduled", sessionDate: new Date(Date.now() + 6 * 60 * 60 * 1000), removed: true },
      { name: "scheduled past", status: "scheduled", sessionDate: new Date(Date.now() - 120 * 60 * 1000), removed: false },
      { name: "live future", status: "live", sessionDate: new Date(Date.now() + 7 * 60 * 60 * 1000), removed: false },
      { name: "completed future", status: "completed", sessionDate: new Date(Date.now() + 8 * 60 * 60 * 1000), removed: false },
      { name: "cancelled future", status: "cancelled", sessionDate: new Date(Date.now() + 9 * 60 * 60 * 1000), removed: false },
    ] as const;
    const fixtures = await Promise.all(sessionCases.map(async (sessionCase, index) => {
      const lesson = await prisma.lesson.create({
        data: { curriculumVersionId: versionId, orderIndex: 49 + index, title: `Removal ${sessionCase.name}` },
      });
      const session = await prisma.cohortSession.create({
        data: {
          cohortId,
          lessonId: lesson.id,
          status: sessionCase.status,
          sessionDate: sessionCase.sessionDate,
          durationMinutes: 60,
          calendarEventUid: `remove-${sessionCase.name.replaceAll(" ", "-")}-${Date.now()}@example.test`,
        },
      });
      return { ...sessionCase, lessonId: lesson.id, sessionId: session.id };
    }));
    try {
      for (const fixture of fixtures) {
        await service.setSessionStaff(fixture.sessionId, adminId, "lead", leadId);
      }
      await service.setCohortStaffDefaults(cohortId, adminId, { leadId, assistantId, technicianId });
      const removed = await fetch(`${appUrl}/cohorts/${cohortId}/trainers/${leadId}`, { method: "DELETE" });
      expect(removed.status).toBe(200);
      for (const fixture of fixtures) {
        expect(await prisma.sessionStaff.count({ where: { cohortSessionId: fixture.sessionId, userId: leadId } }))
          .toBe(fixture.removed ? 0 : 1);
      }
      expect(await prisma.cohort.findUnique({ where: { id: cohortId }, select: { defaultLeadId: true } })).toEqual({ defaultLeadId: null });
      expect(await prisma.trainerAssignment.count({ where: { cohortId, trainerId: leadId } })).toBe(0);
      const denied = await fetch(`${appUrl}/staff/cohorts/${cohortId}/sessions`, {
        headers: { "x-test-role": "trainer", "x-test-user-id": leadId.toString() },
      });
      expect(denied.status).toBe(403);
    } finally {
      await prisma.sessionStaff.deleteMany({ where: { cohortSessionId: { in: fixtures.map((fixture) => fixture.sessionId) } } });
      await prisma.cohortSession.deleteMany({ where: { id: { in: fixtures.map((fixture) => fixture.sessionId) } } });
      await prisma.lesson.deleteMany({ where: { id: { in: fixtures.map((fixture) => fixture.lessonId) } } });
    }
  });

  test("row 14: open assigned escalation blocks removal atomically", async () => {
    await prisma.escalationTicket.create({
      data: { userId: studentId, cohortId, question: "Need help", status: "assigned", assignedTo: replacementLeadId },
    });
    const response = await fetch(`${appUrl}/cohorts/${cohortId}/trainers/${replacementLeadId}`, { method: "DELETE" });
    expect(response.status).toBe(409);
    expect(await prisma.trainerAssignment.count({ where: { cohortId, trainerId: replacementLeadId } })).toBe(1);
    expect(await prisma.escalationTicket.count({ where: { cohortId, assignedTo: replacementLeadId, status: "assigned" } })).toBe(1);
    await prisma.escalationTicket.deleteMany({ where: { cohortId, assignedTo: replacementLeadId } });
  });

  test("row 14a: removal lock makes escalation assignment wait, then reject after removal; assignment first blocks removal", async () => {
    const assignmentPrisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    const observerPrisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    const assignmentService = new EscalationsService(
      new EscalationsRepository(assignmentPrisma as never),
      { emit: async () => undefined } as never,
      new AuditWriterService(),
    );
    const ticket = await prisma.escalationTicket.create({
      data: { userId: studentId, cohortId, question: "Race assignment", status: "open" },
    });
    let reverseTicketId: bigint | null = null;
    const originalLock = repo.lockTrainerAssignmentForStaffRemoval.bind(repo);
    let announceRemovalLock!: () => void;
    let releaseRemoval!: () => void;
    let removal: Promise<{ removed: boolean }> | undefined;
    const removalLockHeld = new Promise<void>((resolve) => { announceRemovalLock = resolve; });
    const releaseRemovalLock = new Promise<void>((resolve) => { releaseRemoval = resolve; });
    const lockSpy = jest.spyOn(repo, "lockTrainerAssignmentForStaffRemoval").mockImplementation(async (...args) => {
      const locked = await originalLock(...args);
      announceRemovalLock();
      await releaseRemovalLock;
      return locked;
    });
    let assignmentBackendPid: number | undefined;
    let announceAssignmentBackend!: () => void;
    const assignmentBackendReady = new Promise<void>((resolve) => { announceAssignmentBackend = resolve; });
    const waitForAssignmentLock = async (): Promise<void> => {
      for (let i = 0; i < 250; i += 1) {
        const activity = await observerPrisma.$queryRaw<Array<{ wait_event_type: string | null; query: string | null }>>`
          SELECT wait_event_type, query FROM pg_stat_activity WHERE pid = ${assignmentBackendPid ?? 0}
        `;
        if (activity[0]?.wait_event_type === "Lock" && activity[0].query?.includes("trainer_assignments")) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error("Escalation assignment did not wait on trainer_assignments lock.");
    };

    try {
      removal = service.removeTrainerFromCohort(cohortId, replacementLeadId);
      await removalLockHeld;
      const assignment = assignmentPrisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
        assignmentBackendPid = rows[0]?.pid;
        announceAssignmentBackend();
        return assignmentService.assignTicket(tx as never, {
          ticketId: ticket.id,
          actorUserId: adminId,
          assigneeUserId: replacementLeadId,
          isAdminBypass: true,
        });
      });
      await assignmentBackendReady;
      await waitForAssignmentLock();
      releaseRemoval();
      await expect(removal).resolves.toEqual({ removed: true });
      await expect(assignment).rejects.toMatchObject({ code: "THREAD_NOT_FOUND" });
      expect(await prisma.escalationTicket.findUniqueOrThrow({ where: { id: ticket.id }, select: { assignedTo: true, status: true } }))
        .toEqual({ assignedTo: null, status: "open" });

      await prisma.trainerAssignment.create({ data: { trainerId: replacementLeadId, cohortId, role: "lead_trainer" } });
      const reverseTicket = await prisma.escalationTicket.create({
        data: { userId: studentId, cohortId, question: "Reverse race assignment", status: "open" },
      });
      reverseTicketId = reverseTicket.id;
      let announceAssignmentWrite!: () => void;
      let releaseAssignmentCommit!: () => void;
      const assignmentWritten = new Promise<void>((resolve) => { announceAssignmentWrite = resolve; });
      const releaseAssignment = new Promise<void>((resolve) => { releaseAssignmentCommit = resolve; });
      const heldAssignmentService = new EscalationsService(
        new EscalationsRepository(assignmentPrisma as never),
        { emit: async () => { announceAssignmentWrite(); await releaseAssignment; } } as never,
        new AuditWriterService(),
      );
      const heldAssignment = assignmentPrisma.$transaction((tx) => heldAssignmentService.assignTicket(tx as never, {
        ticketId: reverseTicket.id,
        actorUserId: adminId,
        assigneeUserId: replacementLeadId,
        isAdminBypass: true,
      }));
      await assignmentWritten;
      const waitForRemovalLock = async (): Promise<void> => {
        for (let i = 0; i < 250; i += 1) {
          const rows = await observerPrisma.$queryRaw<Array<{ n: number }>>`
            SELECT count(*)::int AS n
            FROM pg_stat_activity
            WHERE datname = current_database()
              AND wait_event_type = 'Lock'
              AND query ILIKE '%trainer_assignments%FOR UPDATE%'
          `;
          if ((rows[0]?.n ?? 0) > 0) return;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        throw new Error("Removal did not wait on trainer_assignments lock.");
      };
      const reverseRemoval = service.removeTrainerFromCohort(cohortId, replacementLeadId);
      await waitForRemovalLock();
      releaseAssignmentCommit();
      await expect(heldAssignment).resolves.toMatchObject({ status: "assigned" });
      await expect(reverseRemoval)
        .rejects.toMatchObject({ code: "STAFF_HAS_OPEN_ESCALATIONS" });
      expect(await prisma.trainerAssignment.count({ where: { trainerId: replacementLeadId, cohortId } })).toBe(1);
      await prisma.escalationTicket.delete({ where: { id: reverseTicket.id } });
      reverseTicketId = null;
    } finally {
      releaseRemoval();
      await removal?.catch(() => undefined);
      lockSpy.mockRestore();
      await prisma.escalationTicket.deleteMany({ where: { id: ticket.id } });
      if (reverseTicketId !== null) await prisma.escalationTicket.deleteMany({ where: { id: reverseTicketId } });
      await prisma.trainerAssignment.deleteMany({ where: { trainerId: replacementLeadId, cohortId } });
      await assignmentPrisma.$disconnect();
      await observerPrisma.$disconnect();
    }
  }, 30_000);

  test("row 14b: removal makes PUT session staffing wait, then rejects the removed person", async () => {
    const observer = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    let heldRemoval: ReturnType<typeof holdRemovalAfterAssignmentLock> | undefined;
    try {
      await prisma.trainerAssignment.create({ data: { trainerId: candidateTrainerId, cohortId, role: "lead_trainer" } });
      await service.setSessionStaff(sessionOneId, adminId, "technician", null);
      heldRemoval = holdRemovalAfterAssignmentLock(candidateTrainerId);
      await heldRemoval.lockHeld;

      const putSessionStaffing = service.setSessionStaff(sessionOneId, adminId, "technician", candidateTrainerId);
      await waitForWaitingLock(observer, "FOR UPDATE OF c, s", "PUT session staffing did not wait on the cohort lock.");
      heldRemoval.release();

      await expect(heldRemoval.removal).resolves.toEqual({ removed: true });
      await expect(putSessionStaffing).rejects.toMatchObject({ code: "STAFF_NOT_ASSIGNED_TO_COHORT" });
      expect(await prisma.sessionStaff.count({ where: { cohortSessionId: sessionOneId, userId: candidateTrainerId } })).toBe(0);
    } finally {
      heldRemoval?.release();
      await heldRemoval?.removal.catch(() => undefined);
      heldRemoval?.restore();
      await prisma.sessionStaff.deleteMany({ where: { cohortSessionId: sessionOneId, userId: candidateTrainerId } });
      await prisma.trainerAssignment.deleteMany({ where: { trainerId: candidateTrainerId, cohortId } });
      await observer.$disconnect();
    }
  }, 30_000);

  test("row 14c: removal makes PUT cohort defaults wait, then rejects the removed person", async () => {
    const observer = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    let heldRemoval: ReturnType<typeof holdRemovalAfterAssignmentLock> | undefined;
    try {
      await prisma.trainerAssignment.create({ data: { trainerId: candidateTrainerId, cohortId, role: "lead_trainer" } });
      heldRemoval = holdRemovalAfterAssignmentLock(candidateTrainerId);
      await heldRemoval.lockHeld;

      const putDefaults = service.setCohortStaffDefaults(cohortId, adminId, {
        leadId: candidateTrainerId, assistantId: null, technicianId: null,
      });
      await waitForWaitingLock(observer, "FROM lop_hoc.cohorts WHERE id", "PUT cohort defaults did not wait on the cohort lock.");
      heldRemoval.release();

      await expect(heldRemoval.removal).resolves.toEqual({ removed: true });
      await expect(putDefaults).rejects.toMatchObject({ code: "STAFF_NOT_ASSIGNED_TO_COHORT" });
      const defaults = await prisma.cohort.findUniqueOrThrow({
        where: { id: cohortId },
        select: { defaultLeadId: true, defaultAssistantId: true, defaultTechnicianId: true },
      });
      expect(Object.values(defaults)).not.toContain(candidateTrainerId);
    } finally {
      heldRemoval?.release();
      await heldRemoval?.removal.catch(() => undefined);
      heldRemoval?.restore();
      await prisma.trainerAssignment.deleteMany({ where: { trainerId: candidateTrainerId, cohortId } });
      await observer.$disconnect();
    }
  }, 30_000);

  test("row 14d: removal makes apply-defaults wait, then leaves no session staff or default for the removed person", async () => {
    const observer = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    let heldRemoval: ReturnType<typeof holdRemovalAfterAssignmentLock> | undefined;
    try {
      await prisma.trainerAssignment.create({ data: { trainerId: candidateTrainerId, cohortId, role: "lead_trainer" } });
      await service.setCohortStaffDefaults(cohortId, adminId, {
        leadId: candidateTrainerId, assistantId: null, technicianId: null,
      });
      heldRemoval = holdRemovalAfterAssignmentLock(candidateTrainerId);
      await heldRemoval.lockHeld;

      const applyDefaults = service.applyCohortStaffDefaults(cohortId, adminId);
      await waitForWaitingLock(observer, "FROM lop_hoc.cohorts WHERE id", "Apply defaults did not wait on the cohort lock.");
      heldRemoval.release();

      await expect(heldRemoval.removal).resolves.toEqual({ removed: true });
      await expect(applyDefaults).resolves.toEqual({ applied: 0 });
      expect(await prisma.sessionStaff.count({ where: { userId: candidateTrainerId } })).toBe(0);
      const defaults = await prisma.cohort.findUniqueOrThrow({
        where: { id: cohortId },
        select: { defaultLeadId: true, defaultAssistantId: true, defaultTechnicianId: true },
      });
      expect(Object.values(defaults)).not.toContain(candidateTrainerId);
    } finally {
      heldRemoval?.release();
      await heldRemoval?.removal.catch(() => undefined);
      heldRemoval?.restore();
      await prisma.sessionStaff.deleteMany({ where: { userId: candidateTrainerId } });
      await prisma.trainerAssignment.deleteMany({ where: { trainerId: candidateTrainerId, cohortId } });
      await observer.$disconnect();
    }
  }, 30_000);

  test("row 16: staff session rows expose named staffing and missing flags from session rows", async () => {
    await service.setSessionStaff(sessionTwoId, adminId, "lead", null);
    await service.setSessionStaff(sessionTwoId, adminId, "assistant", null);
    await service.setSessionStaff(sessionTwoId, adminId, "technician", null);
    await service.setSessionStaff(sessionTwoId, adminId, "lead", assistantId);
    const response = await fetch(`${appUrl}/staff/cohorts/${cohortId}/sessions`);
    expect(response.status).toBe(200);
    const payload = await response.json() as { data: Array<{ id: number; staffing: { lead: { user_id: string; ho_ten: string } | null; assistant: unknown; technician: unknown; missingLead: boolean; missingAssistant: boolean } }> };
    const row = payload.data.find((entry) => entry.id === Number(sessionTwoId));
    expect(row?.staffing).toEqual({
      lead: { user_id: assistantId.toString(), ho_ten: "assistant" },
      assistant: null,
      technician: null,
      missingLead: false,
      missingAssistant: true,
    });
  });
});
