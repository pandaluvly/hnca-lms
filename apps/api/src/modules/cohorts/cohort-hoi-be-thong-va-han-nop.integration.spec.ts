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
import { CohortsController } from "./cohorts.controller";
import { CohortsRepository } from "./cohorts.repository";
import { CohortsService } from "./cohorts.service";
import { MCP_TOOLS } from "../mcp/mcp-tools.registry";

/**
 * `.ai/DC-co-hoi-be-thong-va-han-nop-bai.md` — cờ `cho_phep_hoi_be_thong` và hạn nộp từng buổi,
 * qua route HTTP thật, ghi bằng quyền thật của `hnca_api_user` (fixture và đọc kiểm dùng
 * `DATABASE_URL`).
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
  controllers: [CohortsController, CohortSessionsController],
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

describe("Cờ hỏi Bé Thông + hạn nộp từng buổi — HTTP thật, Postgres thật, role hnca_api_user", () => {
  let app: INestApplication;
  let baseUrl: string;
  let db: Client;
  let service: CohortsService;
  const marker = `hbt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let courseId = "";
  let versionId = "";
  let cohortId = "";
  const lessonIds: string[] = [];
  let sessionId = "";
  const SESSION_DATE = "2026-10-16T12:00:00.000Z"; // 19:00 giờ VN
  const createdCohortIds: string[] = [];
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
      (await db.query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Admin HBT') RETURNING id", [`${marker}@example.test`])).rows[0]!.id,
    );
    adminUserId = actor.userId;
    async function createUser(label: string): Promise<string> {
      return (await db.query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id", [`${marker}-${label}@example.test`, `HBT ${label}`])).rows[0]!.id;
    }
    trainerUserId = await createUser("trainer");
    mentorUserId = await createUser("mentor");
    otherTrainerUserId = await createUser("other-trainer");
    courseId = (await db.query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $2) RETURNING id", [`${marker}-course`, marker])).rows[0]!.id;
    versionId = (await db.query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, $3) RETURNING id", [courseId, `${marker}-v1`, marker])).rows[0]!.id;
    for (let i = 1; i <= 4; i += 1) {
      lessonIds.push((await db.query<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, $2, $3) RETURNING id", [versionId, i, `B${i}`])).rows[0]!.id);
    }
    cohortId = (await db.query<{ id: string }>("INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date) VALUES ($1, $2, $3, $4, DATE '2026-10-16') RETURNING id", [courseId, versionId, `${marker}-C`, marker])).rows[0]!.id;
    sessionId = (await db.query<{ id: string }>("INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, calendar_event_uid) VALUES ($1, $2, $3, $4) RETURNING id", [cohortId, lessonIds[0], SESSION_DATE, `${marker}-s1`])).rows[0]!.id;
    otherCohortId = (await db.query<{ id: string }>("INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date) VALUES ($1, $2, $3, $4, DATE '2026-10-16') RETURNING id", [courseId, versionId, `${marker}-O`, marker])).rows[0]!.id;
    createdCohortIds.push(otherCohortId);
    otherSessionId = (await db.query<{ id: string }>("INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, calendar_event_uid) VALUES ($1, $2, $3, $4) RETURNING id", [otherCohortId, lessonIds[3], SESSION_DATE, `${marker}-s-other`])).rows[0]!.id;
    await db.query("INSERT INTO lop_hoc.trainer_assignments (trainer_id, cohort_id, role) VALUES ($1, $2, 'lead_trainer'), ($3, $2, 'mentor'), ($4, $5, 'lead_trainer')", [trainerUserId, cohortId, mentorUserId, otherTrainerUserId, otherCohortId]);

    const moduleRef = await Test.createTestingModule({ imports: [HarnessModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new HncaExceptionFilter());
    app.setGlobalPrefix("v1");
    await app.listen(0);
    service = app.get(CohortsService);
    const address = app.getHttpServer().address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : address}`;
  });

  afterAll(async () => {
    await app?.close();
    await apiPrisma.$disconnect();
    const allCohorts = [cohortId, ...createdCohortIds].filter(Boolean);
    await db.query("DELETE FROM lop_hoc.trainer_assignments WHERE cohort_id = ANY($1::bigint[])", [allCohorts]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.cohort_sessions WHERE cohort_id = ANY($1::bigint[])", [allCohorts]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.cohorts WHERE id = ANY($1::bigint[])", [allCohorts]).catch(() => undefined);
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

  async function auditRows(action: string, resourceId: string) {
    return (await db.query<{ actor_id: string; before_state: unknown; after_state: unknown }>(
      "SELECT actor_id, before_state, after_state FROM he_thong.audit_logs WHERE action = $1 AND resource_id = $2 ORDER BY id",
      [action, resourceId],
    )).rows;
  }

  async function flag(id: string): Promise<boolean> {
    return (await db.query<{ v: boolean }>("SELECT cho_phep_hoi_be_thong AS v FROM lop_hoc.cohorts WHERE id = $1", [id])).rows[0]!.v;
  }

  async function deadline(id: string): Promise<string | null> {
    const value = (await db.query<{ d: Date | null }>("SELECT assignment_deadline AS d FROM lop_hoc.cohort_sessions WHERE id = $1", [id])).rows[0]!.d;
    return value === null ? null : value.toISOString();
  }

  describe("PATCH /v1/cohorts/:id/hoi-be-thong", () => {
    test("tắt cờ ⇒ DB false + đúng 1 dòng audit cũ/mới; bật lại ⇒ thêm 1 dòng", async () => {
      expect(await flag(cohortId)).toBe(true);
      const off = await call("PATCH", `/cohorts/${cohortId}/hoi-be-thong`, { cho_phep_hoi_be_thong: false });
      expect(off.status).toBe(200);
      expect(off.json).toEqual({ success: true, data: { cho_phep_hoi_be_thong: false } });
      expect(await flag(cohortId)).toBe(false);
      let rows = await auditRows("web.cohort.set_hoi_be_thong", cohortId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        actor_id: actor.userId.toString(),
        before_state: { cho_phep_hoi_be_thong: true },
        after_state: { cho_phep_hoi_be_thong: false },
      });

      actor.roles = ["super_admin"];
      expect((await call("PATCH", `/cohorts/${cohortId}/hoi-be-thong`, { cho_phep_hoi_be_thong: true })).status).toBe(200);
      expect(await flag(cohortId)).toBe(true);
      rows = await auditRows("web.cohort.set_hoi_be_thong", cohortId);
      expect(rows).toHaveLength(2);
      expect(rows[1]).toMatchObject({ before_state: { cho_phep_hoi_be_thong: false }, after_state: { cho_phep_hoi_be_thong: true } });
    });

    test.each([
      ["body rỗng", {}],
      ["trường lạ", { cho_phep_hoi_be_thong: false, extra: 1 }],
      ["không phải boolean", { cho_phep_hoi_be_thong: "false" }],
    ])("%s ⇒ 400, DB và audit không đổi", async (_name, body) => {
      const before = (await auditRows("web.cohort.set_hoi_be_thong", cohortId)).length;
      const res = await call("PATCH", `/cohorts/${cohortId}/hoi-be-thong`, body);
      expect(res.status).toBe(400);
      expect(await flag(cohortId)).toBe(true);
      expect(await auditRows("web.cohort.set_hoi_be_thong", cohortId)).toHaveLength(before);
    });

    test.each([["student"], ["trainer"], ["mentor"]])("vai %s ⇒ 403, DB không đổi", async (role) => {
      actor.roles = [role];
      const res = await call("PATCH", `/cohorts/${cohortId}/hoi-be-thong`, { cho_phep_hoi_be_thong: false });
      expect(res.status).toBe(403);
      expect(await flag(cohortId)).toBe(true);
    });

    test("id không tồn tại ⇒ 404 COHORT_NOT_FOUND, không có audit", async () => {
      const res = await call("PATCH", "/cohorts/999999999/hoi-be-thong", { cho_phep_hoi_be_thong: false });
      expect(res.status).toBe(404);
      expect(res.json.error?.code).toBe("COHORT_NOT_FOUND");
      expect(await auditRows("web.cohort.set_hoi_be_thong", "999999999")).toHaveLength(0);
    });
  });

  describe("Tạo lớp nhận cờ optional (API + MCP)", () => {
    const base = () => ({ courseId, curriculumVersionId: versionId, title: "HBT", startDate: "2026-10-16" });

    test("POST /v1/cohorts: không gửi ⇒ DEFAULT true; gửi false ⇒ false", async () => {
      const a = await call("POST", "/cohorts", { ...base(), code: `${marker}-A` });
      expect(a.status).toBe(201);
      const aId = (a.json.data as { id: string; choPhepHoiBeThong: boolean }).id;
      createdCohortIds.push(aId);
      expect((a.json.data as { choPhepHoiBeThong: boolean }).choPhepHoiBeThong).toBe(true);
      expect(await flag(aId)).toBe(true);

      const b = await call("POST", "/cohorts", { ...base(), code: `${marker}-B`, choPhepHoiBeThong: false });
      expect(b.status).toBe(201);
      const bId = (b.json.data as { id: string }).id;
      createdCohortIds.push(bId);
      expect(await flag(bId)).toBe(false);
    });

    test("MCP createCohort: gửi false ⇒ false; không gửi ⇒ true", async () => {
      const tool = MCP_TOOLS.find((t) => t.name === "create_cohort");
      expect(tool).toBeDefined();
      const deps = { cohorts: service } as never;
      const off = (await tool!.handler(deps, tool!.inputSchema.parse({ ...base(), code: `${marker}-M1`, choPhepHoiBeThong: false }) as never, {} as never)) as { id: string };
      createdCohortIds.push(off.id);
      expect(await flag(off.id)).toBe(false);
      const on = (await tool!.handler(deps, tool!.inputSchema.parse({ ...base(), code: `${marker}-M2` }) as never, {} as never)) as { id: string };
      createdCohortIds.push(on.id);
      expect(await flag(on.id)).toBe(true);
    });
  });

  describe("PATCH /v1/cohort-sessions/:id/assignment-deadline", () => {
    const ACTION = "web.cohort_session.set_assignment_deadline";

    test("đặt hạn hợp lệ (+07:00) ⇒ DB + audit; hạn = giờ buổi ⇒ nhận; null ⇒ xoá hạn", async () => {
      const set = await call("PATCH", `/cohort-sessions/${sessionId}/assignment-deadline`, { assignment_deadline: "2026-10-18T23:59:00+07:00" });
      expect(set.status).toBe(200);
      expect(set.json.data).toEqual({ id: sessionId, session_date: SESSION_DATE, assignment_deadline: "2026-10-18T16:59:00.000Z" });
      expect(await deadline(sessionId)).toBe("2026-10-18T16:59:00.000Z");
      let rows = await auditRows(ACTION, sessionId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        actor_id: actor.userId.toString(),
        before_state: { assignment_deadline: null },
        after_state: { assignment_deadline: "2026-10-18T16:59:00.000Z" },
      });

      const equal = await call("PATCH", `/cohort-sessions/${sessionId}/assignment-deadline`, { assignment_deadline: "2026-10-16T19:00:00+07:00" });
      expect(equal.status).toBe(200);
      expect(await deadline(sessionId)).toBe(SESSION_DATE);

      const clear = await call("PATCH", `/cohort-sessions/${sessionId}/assignment-deadline`, { assignment_deadline: null });
      expect(clear.status).toBe(200);
      expect(await deadline(sessionId)).toBeNull();
      rows = await auditRows(ACTION, sessionId);
      expect(rows).toHaveLength(3);
      expect(rows[2]).toMatchObject({ before_state: { assignment_deadline: SESSION_DATE }, after_state: { assignment_deadline: null } });
    });

    test("hạn trước giờ buổi ⇒ 400 DEADLINE_BEFORE_SESSION, DB không đổi, không có audit", async () => {
      await db.query("UPDATE lop_hoc.cohort_sessions SET assignment_deadline = $2 WHERE id = $1", [sessionId, "2026-10-17T00:00:00.000Z"]);
      const before = (await auditRows(ACTION, sessionId)).length;
      const res = await call("PATCH", `/cohort-sessions/${sessionId}/assignment-deadline`, { assignment_deadline: "2026-10-16T18:59:59+07:00" });
      expect(res.status).toBe(400);
      expect(res.json.error?.code).toBe("DEADLINE_BEFORE_SESSION");
      expect(await deadline(sessionId)).toBe("2026-10-17T00:00:00.000Z");
      expect(await auditRows(ACTION, sessionId)).toHaveLength(before);
    });

    test("buổi đã huỷ vẫn sửa được hạn", async () => {
      await db.query("UPDATE lop_hoc.cohort_sessions SET status = 'cancelled' WHERE id = $1", [sessionId]);
      try {
        const res = await call("PATCH", `/cohort-sessions/${sessionId}/assignment-deadline`, { assignment_deadline: "2026-10-19T12:00:00+07:00" });
        expect(res.status).toBe(200);
        expect(await deadline(sessionId)).toBe("2026-10-19T05:00:00.000Z");
      } finally {
        await db.query("UPDATE lop_hoc.cohort_sessions SET status = 'scheduled' WHERE id = $1", [sessionId]);
      }
    });

    test.each([
      ["body rỗng", {}],
      ["trường lạ", { assignment_deadline: null, extra: 1 }],
      ["không có offset", { assignment_deadline: "2026-10-18T23:59:00" }],
    ])("%s ⇒ 400", async (_name, body) => {
      expect((await call("PATCH", `/cohort-sessions/${sessionId}/assignment-deadline`, body)).status).toBe(400);
    });

    test("học viên ⇒ 403 do vai, DB không đổi, không có audit", async () => {
      await db.query("UPDATE lop_hoc.cohort_sessions SET assignment_deadline = $2 WHERE id = $1", [sessionId, "2026-10-17T00:00:00.000Z"]);
      const before = (await auditRows(ACTION, sessionId)).length;
      actor.roles = ["student"];
      const res = await call("PATCH", `/cohort-sessions/${sessionId}/assignment-deadline`, { assignment_deadline: null });
      expect(res.status).toBe(403);
      expect(res.json.error?.code).toBe("FORBIDDEN");
      expect(await deadline(sessionId)).toBe("2026-10-17T00:00:00.000Z");
      expect(await auditRows(ACTION, sessionId)).toHaveLength(before);
    });

    describe("giảng viên / trợ giảng được gán vào lớp", () => {
      beforeEach(async () => {
        await db.query("UPDATE lop_hoc.cohort_sessions SET assignment_deadline = NULL WHERE id = ANY($1::bigint[])", [[sessionId, otherSessionId]]);
      });

      test("trainer được gán ⇒ 200, DB đổi, audit mang actorId của trainer", async () => {
        const before = (await auditRows(ACTION, sessionId)).length;
        actAs(trainerUserId, "trainer");
        const res = await call("PATCH", `/cohort-sessions/${sessionId}/assignment-deadline`, { assignment_deadline: "2026-10-18T23:59:00+07:00" });
        expect(res.status).toBe(200);
        expect(await deadline(sessionId)).toBe("2026-10-18T16:59:00.000Z");
        const rows = await auditRows(ACTION, sessionId);
        expect(rows).toHaveLength(before + 1);
        expect(rows[before]).toMatchObject({
          actor_id: trainerUserId,
          before_state: { assignment_deadline: null },
          after_state: { assignment_deadline: "2026-10-18T16:59:00.000Z" },
        });
      });

      test("mentor được gán ⇒ 200, DB đổi", async () => {
        actAs(mentorUserId, "mentor");
        const res = await call("PATCH", `/cohort-sessions/${sessionId}/assignment-deadline`, { assignment_deadline: "2026-10-19T12:00:00+07:00" });
        expect(res.status).toBe(200);
        expect(await deadline(sessionId)).toBe("2026-10-19T05:00:00.000Z");
      });

      test.each([["trainer"], ["mentor"]])("%s chỉ được gán lớp khác ⇒ 403 NOT_ASSIGNED, DB không đổi, không có audit", async (role) => {
        const before = (await auditRows(ACTION, sessionId)).length;
        actAs(otherTrainerUserId, role);
        const res = await call("PATCH", `/cohort-sessions/${sessionId}/assignment-deadline`, { assignment_deadline: "2026-10-18T23:59:00+07:00" });
        expect(res.status).toBe(403);
        expect(res.json.error?.code).toBe("NOT_ASSIGNED");
        expect(await deadline(sessionId)).toBeNull();
        expect(await auditRows(ACTION, sessionId)).toHaveLength(before);
      });

      test("trainer được gán lớp này không sửa được buổi của lớp khác", async () => {
        actAs(trainerUserId, "trainer");
        const res = await call("PATCH", `/cohort-sessions/${otherSessionId}/assignment-deadline`, { assignment_deadline: "2026-10-18T23:59:00+07:00" });
        expect(res.status).toBe(403);
        expect(res.json.error?.code).toBe("NOT_ASSIGNED");
        expect(await deadline(otherSessionId)).toBeNull();
        expect(await auditRows(ACTION, otherSessionId)).toHaveLength(0);
      });

      test("academic_admin không được gán lớp nào ⇒ 200 (bypass)", async () => {
        const assigned = await db.query("SELECT 1 FROM lop_hoc.trainer_assignments WHERE trainer_id = $1", [adminUserId.toString()]);
        expect(assigned.rowCount).toBe(0);
        const res = await call("PATCH", `/cohort-sessions/${otherSessionId}/assignment-deadline`, { assignment_deadline: "2026-10-18T23:59:00+07:00" });
        expect(res.status).toBe(200);
        expect(await deadline(otherSessionId)).toBe("2026-10-18T16:59:00.000Z");
      });

      test("trainer được gán + hạn trước giờ buổi ⇒ vẫn 400 DEADLINE_BEFORE_SESSION, DB không đổi", async () => {
        actAs(trainerUserId, "trainer");
        const res = await call("PATCH", `/cohort-sessions/${sessionId}/assignment-deadline`, { assignment_deadline: "2026-10-16T18:59:59+07:00" });
        expect(res.status).toBe(400);
        expect(res.json.error?.code).toBe("DEADLINE_BEFORE_SESSION");
        expect(await deadline(sessionId)).toBeNull();
      });

      test("trainer không được gán + hạn trước giờ buổi ⇒ NOT_ASSIGNED đi trước kiểm hạn", async () => {
        const before = (await auditRows(ACTION, sessionId)).length;
        actAs(otherTrainerUserId, "trainer");
        const res = await call("PATCH", `/cohort-sessions/${sessionId}/assignment-deadline`, { assignment_deadline: "2026-10-16T18:59:59+07:00" });
        expect(res.status).toBe(403);
        expect(res.json.error?.code).toBe("NOT_ASSIGNED");
        expect(await deadline(sessionId)).toBeNull();
        expect(await auditRows(ACTION, sessionId)).toHaveLength(before);
      });
    });

    test("buổi không tồn tại ⇒ 404", async () => {
      const res = await call("PATCH", "/cohort-sessions/999999999/assignment-deadline", { assignment_deadline: null });
      expect(res.status).toBe(404);
      expect(res.json.error?.code).toBe("SESSION_NOT_FOUND");
    });
  });

  describe("Hai đường ghi có sẵn đổi vi phạm CHECK thành 400", () => {
    test("POST /v1/cohorts/:id/sessions: một buổi có hạn < giờ buổi ⇒ 400 DEADLINE_BEFORE_SESSION, không buổi nào được ghi", async () => {
      const res = await call("POST", `/cohorts/${cohortId}/sessions`, [
        { lessonId: lessonIds[1], sessionDate: "2026-10-23T19:00:00+07:00", assignmentDeadline: "2026-10-25T23:59:00+07:00" },
        { lessonId: lessonIds[2], sessionDate: "2026-10-30T19:00:00+07:00", assignmentDeadline: "2026-10-30T18:00:00+07:00" },
      ]);
      expect(res.status).toBe(400);
      expect(res.json.error?.code).toBe("DEADLINE_BEFORE_SESSION");
      const count = await db.query("SELECT 1 FROM lop_hoc.cohort_sessions WHERE cohort_id = $1 AND lesson_id = ANY($2::bigint[])", [cohortId, [lessonIds[1], lessonIds[2]]]);
      expect(count.rowCount).toBe(0);

      const ok = await call("POST", `/cohorts/${cohortId}/sessions`, [
        { lessonId: lessonIds[1], sessionDate: "2026-10-23T19:00:00+07:00", assignmentDeadline: "2026-10-23T19:00:00+07:00" },
      ]);
      expect(ok.status).toBe(201);
    });

    test("POST /v1/cohort-sessions/:id/reschedule qua hạn nộp ⇒ 400 DEADLINE_BEFORE_SESSION, buổi không đổi", async () => {
      await db.query("UPDATE lop_hoc.cohort_sessions SET assignment_deadline = $2 WHERE id = $1", [sessionId, "2026-10-17T00:00:00.000Z"]);
      const before = (await db.query<{ calendar_sequence: number }>("SELECT calendar_sequence FROM lop_hoc.cohort_sessions WHERE id = $1", [sessionId])).rows[0]!;
      const res = await call("POST", `/cohort-sessions/${sessionId}/reschedule`, { newSessionDate: "2026-10-17T19:00:00+07:00", reason: "dời" });
      expect(res.status).toBe(400);
      expect(res.json.error?.code).toBe("DEADLINE_BEFORE_SESSION");
      const after = (await db.query<{ session_date: Date; calendar_sequence: number }>("SELECT session_date, calendar_sequence FROM lop_hoc.cohort_sessions WHERE id = $1", [sessionId])).rows[0]!;
      expect(after.session_date.toISOString()).toBe(SESSION_DATE);
      expect(after.calendar_sequence).toBe(before.calendar_sequence);
      const changes = await db.query("SELECT 1 FROM lop_hoc.session_schedule_changes WHERE session_id = $1", [sessionId]);
      expect(changes.rowCount).toBe(0);
    });
  });
});
