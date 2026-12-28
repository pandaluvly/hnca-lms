import "reflect-metadata";
import { Module, type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaClient } from "@prisma/client";
import { Client } from "pg";
import { PrismaService } from "../../common/database/prisma.service";
import { HncaExceptionFilter } from "../../common/filters/hnca-exception.filter";
import { AuditWriterService } from "../audit/audit-writer.service";
import { AuthService } from "../auth/auth.service";
import { HNCA_AUTH } from "../auth/auth.tokens";
import { EnrollmentService } from "../enrollment/enrollment.service";
import type { OutboxWriterService } from "../events/outbox-writer.service";
import { CohortSessionsController } from "./cohort-sessions.controller";
import { CohortsRepository } from "./cohorts.repository";
import { CohortsService } from "./cohorts.service";

/**
 * `PATCH /v1/cohort-sessions/:id/bai-tap-bat-buoc` qua route HTTP thật, ghi bằng quyền thật của
 * `hnca_api_user` (fixture và đọc kiểm dùng `DATABASE_URL`).
 */

const DATABASE_URL = process.env.DATABASE_URL;
const API_DATABASE_URL = process.env.TEST_HNCA_API_USER_URL;

function assertTestDatabase(url: string | undefined, name: string): string {
  const dbName = /\/([^/?]+)(\?.*)?$/.exec(url ?? "")?.[1];
  if (!url || !dbName || dbName === "hnca" || !dbName.toLowerCase().includes("test")) {
    throw new Error(`${name} must point at a test database; refusing integration test.`);
  }
  return url;
}
const fixtureUrl = assertTestDatabase(DATABASE_URL, "DATABASE_URL");
const apiUrl = assertTestDatabase(API_DATABASE_URL, "TEST_HNCA_API_USER_URL");

const actor = { userId: 0n, email: "admin@example.test", roles: ["academic_admin"] as string[] };
const fakeAuth = { $context: Promise.resolve({ authCookies: { sessionToken: { name: "hnca-test-session" } } }) };
const fakeAuthService = { resolveSessionActor: async () => ({ ...actor }) };
const fakeOutbox = { emit: async () => undefined } as unknown as OutboxWriterService;
const apiPrisma = new PrismaClient({ datasources: { db: { url: apiUrl } } });

@Module({
  controllers: [CohortSessionsController],
  providers: [
    { provide: PrismaService, useValue: apiPrisma },
    CohortsRepository,
    AuditWriterService,
    {
      provide: CohortsService,
      inject: [PrismaService, CohortsRepository, AuditWriterService],
      useFactory: (prisma: PrismaService, repo: CohortsRepository, audit: AuditWriterService) =>
        new CohortsService(prisma, repo, fakeOutbox, audit),
    },
    { provide: EnrollmentService, useValue: {} },
    { provide: AuthService, useValue: fakeAuthService },
    { provide: HNCA_AUTH, useValue: fakeAuth },
  ],
})
class HarnessModule {}


describe("Cờ bài tập bắt buộc theo buổi — HTTP thật, Postgres thật, role hnca_api_user", () => {
  let app: INestApplication;
  let baseUrl: string;
  let db: Client;
  const marker = `btbb-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let courseId = "";
  let versionId = "";
  let cohortId = "";
  let lessonWithAssignment = "";
  let lessonWithout = "";
  let sessionId = "";
  const ACTION = "web.cohort_session.set_bai_tap_bat_buoc";
  let adminUserId = 0n;
  let trainerUserId = "";
  let mentorUserId = "";
  let otherTrainerUserId = "";
  let otherCohortId = "";
  let otherSessionId = "";

  beforeAll(async () => {
    db = new Client({ connectionString: fixtureUrl });
    await db.connect();
    actor.userId = BigInt(
      (await db.query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Admin BTBB') RETURNING id", [`${marker}@example.test`])).rows[0]!.id,
    );
    adminUserId = actor.userId;
    async function createUser(label: string): Promise<string> {
      return (await db.query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id", [`${marker}-${label}@example.test`, `BTBB ${label}`])).rows[0]!.id;
    }
    trainerUserId = await createUser("trainer");
    mentorUserId = await createUser("mentor");
    otherTrainerUserId = await createUser("other-trainer");
    courseId = (await db.query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $2) RETURNING id", [`${marker}-course`, marker])).rows[0]!.id;
    versionId = (await db.query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, $3) RETURNING id", [courseId, `${marker}-v1`, marker])).rows[0]!.id;
    lessonWithAssignment = (await db.query<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, 1, 'B1') RETURNING id", [versionId])).rows[0]!.id;
    lessonWithout = (await db.query<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, 2, 'B2') RETURNING id", [versionId])).rows[0]!.id;
    await db.query("INSERT INTO lop_hoc.assignments (lesson_id, title, prompt_markdown) VALUES ($1, 'Bài tập', 'Làm bài')", [lessonWithAssignment]);
    cohortId = (await db.query<{ id: string }>("INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date) VALUES ($1, $2, $3, $4, DATE '2026-10-16') RETURNING id", [courseId, versionId, `${marker}-C`, marker])).rows[0]!.id;
    sessionId = (await db.query<{ id: string }>("INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, calendar_event_uid) VALUES ($1, $2, '2026-10-16T12:00:00Z', $3) RETURNING id", [cohortId, lessonWithAssignment, `${marker}-s1`])).rows[0]!.id;
    otherCohortId = (await db.query<{ id: string }>("INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date) VALUES ($1, $2, $3, $4, DATE '2026-10-16') RETURNING id", [courseId, versionId, `${marker}-O`, marker])).rows[0]!.id;
    otherSessionId = (await db.query<{ id: string }>("INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, calendar_event_uid) VALUES ($1, $2, '2026-10-16T12:00:00Z', $3) RETURNING id", [otherCohortId, lessonWithAssignment, `${marker}-s-other`])).rows[0]!.id;
    await db.query("INSERT INTO lop_hoc.trainer_assignments (trainer_id, cohort_id, role) VALUES ($1, $2, 'lead_trainer'), ($3, $2, 'mentor'), ($4, $5, 'lead_trainer')", [trainerUserId, cohortId, mentorUserId, otherTrainerUserId, otherCohortId]);

    const moduleRef = await Test.createTestingModule({ imports: [HarnessModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new HncaExceptionFilter());
    app.setGlobalPrefix("v1");
    await app.listen(0);
    const address = app.getHttpServer().address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : address}`;
  });

  afterAll(async () => {
    await app?.close();
    await apiPrisma.$disconnect();
    const cohortIds = [cohortId, otherCohortId].filter(Boolean);
    await db.query("DELETE FROM lop_hoc.trainer_assignments WHERE cohort_id = ANY($1::bigint[])", [cohortIds]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.cohort_sessions WHERE cohort_id = ANY($1::bigint[])", [cohortIds]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.cohorts WHERE id = ANY($1::bigint[])", [cohortIds]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.assignments WHERE lesson_id = $1", [lessonWithAssignment]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.lessons WHERE curriculum_version_id = $1", [versionId]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [versionId]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.courses WHERE id = $1", [courseId]).catch(() => undefined);
    await db.end();
  });

  beforeEach(() => {
    actor.userId = adminUserId;
    actor.roles = ["academic_admin"];
  });

  function actAs(userId: string, role: string) {
    actor.userId = BigInt(userId);
    actor.roles = [role];
  }

  async function call(method: string, path: string, body?: unknown) {
    const response = await fetch(`${baseUrl}/v1${path}`, {
      method,
      headers: { "Content-Type": "application/json", Cookie: "hnca-test-session=session" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, json: (await response.json()) as { success: boolean; data?: unknown; error?: { code: string } } };
  }

  async function flag(id: string): Promise<boolean> {
    return (await db.query<{ v: boolean }>("SELECT bai_tap_bat_buoc AS v FROM lop_hoc.cohort_sessions WHERE id = $1", [id])).rows[0]!.v;
  }

  async function auditRows(resourceId: string) {
    return (await db.query<{ actor_id: string; before_state: unknown; after_state: unknown }>(
      "SELECT actor_id, before_state, after_state FROM he_thong.audit_logs WHERE action = $1 AND resource_id = $2 ORDER BY id",
      [ACTION, resourceId],
    )).rows;
  }

  test("buổi mới mặc định bắt buộc; tắt rồi bật lại ⇒ DB + audit cũ/mới mỗi lần", async () => {
    expect(await flag(sessionId)).toBe(true);

    const off = await call("PATCH", `/cohort-sessions/${sessionId}/bai-tap-bat-buoc`, { bat_buoc: false });
    expect(off.status).toBe(200);
    expect(off.json.data).toEqual({ id: sessionId, bai_tap_bat_buoc: false });
    expect(await flag(sessionId)).toBe(false);

    const on = await call("PATCH", `/cohort-sessions/${sessionId}/bai-tap-bat-buoc`, { bat_buoc: true });
    expect(on.status).toBe(200);
    expect(await flag(sessionId)).toBe(true);

    const rows = await auditRows(sessionId);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ actor_id: actor.userId.toString(), before_state: { bai_tap_bat_buoc: true }, after_state: { bai_tap_bat_buoc: false } });
    expect(rows[1]).toMatchObject({ before_state: { bai_tap_bat_buoc: false }, after_state: { bai_tap_bat_buoc: true } });
  });

  test("buổi đã huỷ vẫn sửa được", async () => {
    await db.query("UPDATE lop_hoc.cohort_sessions SET status = 'cancelled' WHERE id = $1", [sessionId]);
    try {
      const res = await call("PATCH", `/cohort-sessions/${sessionId}/bai-tap-bat-buoc`, { bat_buoc: false });
      expect(res.status).toBe(200);
      expect(await flag(sessionId)).toBe(false);
    } finally {
      await db.query("UPDATE lop_hoc.cohort_sessions SET status = 'scheduled', bai_tap_bat_buoc = true WHERE id = $1", [sessionId]);
    }
  });

  test.each([
    ["body rỗng", {}],
    ["trường lạ", { bat_buoc: true, extra: 1 }],
    ["không phải boolean", { bat_buoc: "true" }],
    ["null", { bat_buoc: null }],
  ])("%s ⇒ 400 và DB không đổi", async (_name, body) => {
    const before = (await auditRows(sessionId)).length;
    expect((await call("PATCH", `/cohort-sessions/${sessionId}/bai-tap-bat-buoc`, body)).status).toBe(400);
    expect(await flag(sessionId)).toBe(true);
    expect(await auditRows(sessionId)).toHaveLength(before);
  });

  test("học viên ⇒ 403 do vai, DB không đổi, không có audit", async () => {
    actor.roles = ["student"];
    const before = (await auditRows(sessionId)).length;
    const res = await call("PATCH", `/cohort-sessions/${sessionId}/bai-tap-bat-buoc`, { bat_buoc: false });
    expect(res.status).toBe(403);
    expect(res.json.error?.code).toBe("FORBIDDEN");
    expect(await flag(sessionId)).toBe(true);
    expect(await auditRows(sessionId)).toHaveLength(before);
  });

  describe("giảng viên / trợ giảng được gán vào lớp", () => {
    beforeEach(async () => {
      await db.query("UPDATE lop_hoc.cohort_sessions SET bai_tap_bat_buoc = true WHERE id = ANY($1::bigint[])", [[sessionId, otherSessionId]]);
    });

    test("trainer được gán ⇒ 200, DB đổi, audit mang actorId của trainer", async () => {
      const before = (await auditRows(sessionId)).length;
      actAs(trainerUserId, "trainer");
      const res = await call("PATCH", `/cohort-sessions/${sessionId}/bai-tap-bat-buoc`, { bat_buoc: false });
      expect(res.status).toBe(200);
      expect(await flag(sessionId)).toBe(false);
      const rows = await auditRows(sessionId);
      expect(rows).toHaveLength(before + 1);
      expect(rows[before]).toMatchObject({
        actor_id: trainerUserId,
        before_state: { bai_tap_bat_buoc: true },
        after_state: { bai_tap_bat_buoc: false },
      });
    });

    test("mentor được gán ⇒ 200, DB đổi", async () => {
      actAs(mentorUserId, "mentor");
      const res = await call("PATCH", `/cohort-sessions/${sessionId}/bai-tap-bat-buoc`, { bat_buoc: false });
      expect(res.status).toBe(200);
      expect(await flag(sessionId)).toBe(false);
    });

    test.each([["trainer"], ["mentor"]])("%s chỉ được gán lớp khác ⇒ 403 NOT_ASSIGNED, DB không đổi, không có audit", async (role) => {
      const before = (await auditRows(sessionId)).length;
      actAs(otherTrainerUserId, role);
      const res = await call("PATCH", `/cohort-sessions/${sessionId}/bai-tap-bat-buoc`, { bat_buoc: false });
      expect(res.status).toBe(403);
      expect(res.json.error?.code).toBe("NOT_ASSIGNED");
      expect(await flag(sessionId)).toBe(true);
      expect(await auditRows(sessionId)).toHaveLength(before);
    });

    test("trainer được gán lớp này không sửa được buổi của lớp khác", async () => {
      actAs(trainerUserId, "trainer");
      const res = await call("PATCH", `/cohort-sessions/${otherSessionId}/bai-tap-bat-buoc`, { bat_buoc: false });
      expect(res.status).toBe(403);
      expect(res.json.error?.code).toBe("NOT_ASSIGNED");
      expect(await flag(otherSessionId)).toBe(true);
      expect(await auditRows(otherSessionId)).toHaveLength(0);
    });

    test("academic_admin không được gán lớp nào ⇒ 200 (bypass)", async () => {
      const assigned = await db.query("SELECT 1 FROM lop_hoc.trainer_assignments WHERE trainer_id = $1", [adminUserId.toString()]);
      expect(assigned.rowCount).toBe(0);
      const res = await call("PATCH", `/cohort-sessions/${otherSessionId}/bai-tap-bat-buoc`, { bat_buoc: false });
      expect(res.status).toBe(200);
      expect(await flag(otherSessionId)).toBe(false);
    });
  });

  test("super_admin cũng được; buổi không tồn tại ⇒ 404 SESSION_NOT_FOUND", async () => {
    actor.roles = ["super_admin"];
    expect((await call("PATCH", `/cohort-sessions/${sessionId}/bai-tap-bat-buoc`, { bat_buoc: true })).status).toBe(200);
    const res = await call("PATCH", "/cohort-sessions/999999999/bai-tap-bat-buoc", { bat_buoc: false });
    expect(res.status).toBe(404);
    expect(res.json.error?.code).toBe("SESSION_NOT_FOUND");
  });

  test("danh sách buổi cho staff trả cờ và việc bài học có bài tập hay không", async () => {
    await db.query("INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, calendar_event_uid, bai_tap_bat_buoc) VALUES ($1, $2, '2026-10-23T12:00:00Z', $3, false)", [cohortId, lessonWithout, `${marker}-s2`]);
    const apiRows = await apiPrisma.$queryRaw<Array<{ id: bigint }>>`SELECT id FROM lop_hoc.cohort_sessions WHERE cohort_id = ${BigInt(cohortId)} ORDER BY session_date`;
    expect(apiRows).toHaveLength(2);
    const service = app.get(CohortsService);
    const { rows } = await service.listStaffCohortSessions(actor.userId, true, BigInt(cohortId), 10, null);
    expect(rows.map((r) => [r.lesson.order_index, r.bai_tap_bat_buoc, r.co_bai_tap])).toEqual([
      [1, true, true],
      [2, false, false],
    ]);
  });
});
