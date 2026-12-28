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

/**
 * `.ai/DC-zoom-buoc-1.md` QĐ5 + nghiệm thu 4 và 13 — chặn trùng giờ buổi Zoom (một host) qua route HTTP
 * thật, ghi bằng quyền thật của `hnca_api_user`. Hai test đồng thời chèn độ trễ GIỮA bước kiểm và bước
 * ghi (bọc `createSessions` / `rescheduleSessionCas` của repository thật) để thiếu khoá advisory là đỏ.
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

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type ApiResponse = { status: number; json: { success: boolean; data?: unknown; error?: { code: string; message: string } } };

describe("Chặn trùng giờ buổi Zoom — HTTP thật, Postgres thật, role hnca_api_user", () => {
  let app: INestApplication;
  let baseUrl: string;
  let db: Client;
  let repo: CohortsRepository;
  const marker = `zl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let courseId = "";
  let versionId = "";
  const lessonIds: string[] = [];
  const cohortIds: string[] = [];
  let nextLesson = 0;
  // Ngày xa trong tương lai để lệnh "bật cờ" (chỉ xét buổi sau now()) luôn thấy buổi fixture.
  const day = (offsetDays: number, hhmm: string) => `2031-03-${String(10 + offsetDays).padStart(2, "0")}T${hhmm}:00.000Z`;

  async function newCohort(label: string, zoomAuto: boolean): Promise<string> {
    const id = (await db.query<{ id: string }>(
      "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, zoom_auto) VALUES ($1, $2, $3, $4, DATE '2031-03-01', $5) RETURNING id",
      [courseId, versionId, `${marker}-${label}`, `${marker}-${label}`, zoomAuto],
    )).rows[0]!.id;
    cohortIds.push(id);
    return id;
  }

  async function seedSession(cohortId: string, startsAt: string, minutes: number, status = "scheduled"): Promise<string> {
    const lessonId = lessonIds[nextLesson % lessonIds.length]!;
    nextLesson += 1;
    return (await db.query<{ id: string }>(
      "INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, status, calendar_event_uid) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
      [cohortId, lessonId, startsAt, minutes, status, `${marker}-${nextLesson}`],
    )).rows[0]!.id;
  }

  /** Mỗi cohort cần bài chưa dùng: UNIQUE(cohort_id, lesson_id). */
  async function freshLesson(): Promise<string> {
    const order = 1000 + lessonIds.length + 1;
    const id = (await db.query<{ id: string }>(
      "INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, $2, $3) RETURNING id",
      [versionId, order, `B${order}`],
    )).rows[0]!.id;
    lessonIds.push(id);
    return id;
  }

  beforeAll(async () => {
    db = new Client({ connectionString: fixtureUrl });
    await db.connect();
    actor.userId = BigInt(
      (await db.query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Admin Zoom') RETURNING id", [`${marker}@example.test`])).rows[0]!.id,
    );
    courseId = (await db.query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $2) RETURNING id", [`${marker}-course`, marker])).rows[0]!.id;
    versionId = (await db.query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, $3) RETURNING id", [courseId, `${marker}-v1`, marker])).rows[0]!.id;
    for (let i = 0; i < 40; i += 1) await freshLesson();

    const moduleRef = await Test.createTestingModule({ imports: [HarnessModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new HncaExceptionFilter());
    app.setGlobalPrefix("v1");
    await app.listen(0);
    repo = app.get(CohortsRepository);
    const address = app.getHttpServer().address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : address}`;
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await app?.close();
    await apiPrisma.$disconnect();
    await db.query("DELETE FROM lop_hoc.session_schedule_changes WHERE session_id IN (SELECT id FROM lop_hoc.cohort_sessions WHERE cohort_id = ANY($1::bigint[]))", [cohortIds]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.session_staff WHERE cohort_session_id IN (SELECT id FROM lop_hoc.cohort_sessions WHERE cohort_id = ANY($1::bigint[]))", [cohortIds]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.cohort_sessions WHERE cohort_id = ANY($1::bigint[])", [cohortIds]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.cohorts WHERE id = ANY($1::bigint[])", [cohortIds]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.lessons WHERE curriculum_version_id = $1", [versionId]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [versionId]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.courses WHERE id = $1", [courseId]).catch(() => undefined);
    await db.end();
  });

  beforeEach(() => {
    actor.roles = ["academic_admin"];
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  async function call(method: string, path: string, body?: unknown): Promise<ApiResponse> {
    const response = await fetch(`${baseUrl}/v1${path}`, {
      method,
      headers: { "Content-Type": "application/json", Cookie: "hnca-test-session=session" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, json: (await response.json()) as ApiResponse["json"] };
  }

  const createSession = (cohortId: string, startsAt: string, minutes: number, lessonId: string) =>
    call("POST", `/cohorts/${cohortId}/sessions`, [{ lessonId, sessionDate: startsAt, durationMinutes: minutes }]);

  async function sessionCount(cohortId: string): Promise<number> {
    return Number((await db.query<{ n: string }>("SELECT count(*) AS n FROM lop_hoc.cohort_sessions WHERE cohort_id = $1", [cohortId])).rows[0]!.n);
  }

  async function sessionDate(sessionId: string): Promise<string> {
    return (await db.query<{ d: Date }>("SELECT session_date AS d FROM lop_hoc.cohort_sessions WHERE id = $1", [sessionId])).rows[0]!.d.toISOString();
  }

  describe("POST /v1/cohorts/:id/sessions", () => {
    it("lớp zoom_auto: trùng giờ ⇒ 409 ZOOM_LICENSE_CONFLICT nêu lớp + giờ VN, không ghi buổi nào", async () => {
      const a = await newCohort("a1", true);
      const b = await newCohort("b1", true);
      await seedSession(a, day(0, "02:00"), 90); // 02:00–03:30 UTC = 09:00–10:30 giờ VN
      const res = await createSession(b, day(0, "03:00"), 60, await freshLesson());
      expect(res.status).toBe(409);
      expect(res.json.error?.code).toBe("ZOOM_LICENSE_CONFLICT");
      expect(res.json.error?.message).toContain(`${marker}-a1`);
      expect(res.json.error?.message).toContain("10/03/2031 09:00");
      expect(res.json.error?.message).toContain("cần thêm license Zoom");
      expect(await sessionCount(b)).toBe(0);
    });

    it("đệm 15 phút hai đầu: cách 14 phút ⇒ trùng; cách đúng 15 phút ⇒ được; trước buổi cũng đối xứng", async () => {
      const a = await newCohort("a2", true);
      const b = await newCohort("b2", true);
      await seedSession(a, day(1, "02:00"), 90); // kết thúc 03:30
      expect((await createSession(b, day(1, "03:44"), 30, await freshLesson())).status).toBe(409);
      expect((await createSession(b, day(1, "03:45"), 30, await freshLesson())).status).toBe(201);
      // buổi mới kết thúc 01:46 ⇒ cách buổi a (02:00) chỉ 14 phút ⇒ trùng
      expect((await createSession(b, day(1, "01:16"), 30, await freshLesson())).status).toBe(409);
      // kết thúc 01:45 ⇒ cách đúng 15 phút ⇒ được
      expect((await createSession(b, day(1, "01:15"), 30, await freshLesson())).status).toBe(201);
    });

    it("buổi đã huỷ không chiếm host", async () => {
      const a = await newCohort("a3", true);
      const b = await newCohort("b3", true);
      await seedSession(a, day(2, "02:00"), 90, "cancelled");
      expect((await createSession(b, day(2, "02:00"), 90, await freshLesson())).status).toBe(201);
    });

    it("hai buổi chồng nhau trong cùng một yêu cầu ⇒ 409, không buổi nào được ghi", async () => {
      const b = await newCohort("b4", true);
      const res = await call("POST", `/cohorts/${b}/sessions`, [
        { lessonId: await freshLesson(), sessionDate: day(3, "02:00"), durationMinutes: 90 },
        { lessonId: await freshLesson(), sessionDate: day(3, "03:00"), durationMinutes: 90 },
      ]);
      expect(res.status).toBe(409);
      expect(res.json.error?.code).toBe("ZOOM_LICENSE_CONFLICT");
      expect(await sessionCount(b)).toBe(0);
    });

    it("lớp không bật zoom_auto: trùng giờ vẫn tạo được (nghiệm thu 13)", async () => {
      const a = await newCohort("a5", true);
      const c = await newCohort("c5", false);
      await seedSession(a, day(4, "02:00"), 90);
      expect((await createSession(c, day(4, "02:00"), 90, await freshLesson())).status).toBe(201);
      // Và buổi của lớp không bật cờ không chặn lớp bật cờ.
      const b = await newCohort("b5", true);
      expect((await createSession(b, day(4, "02:00"), 90, await freshLesson())).status).toBe(409);
    });

    it("lớp không bật zoom_auto không lấy khoá host (không chờ khi khoá đang bị giữ); lớp bật cờ phải chờ", async () => {
      const holder = new Client({ connectionString: fixtureUrl });
      await holder.connect();
      await holder.query("BEGIN");
      await holder.query("SELECT pg_advisory_xact_lock(hashtext('zoom_host'), 0)");
      try {
        const c = await newCohort("c6", false);
        const started = Date.now();
        expect((await createSession(c, day(5, "02:00"), 90, await freshLesson())).status).toBe(201);
        expect(Date.now() - started).toBeLessThan(3_000);

        const b = await newCohort("b6", true);
        let settled = false;
        const blocked = createSession(b, day(5, "10:00"), 60, await freshLesson()).then((res) => {
          settled = true;
          return res;
        });
        await sleep(600);
        expect(settled).toBe(false);
        await holder.query("COMMIT");
        expect((await blocked).status).toBe(201);
      } finally {
        await holder.query("ROLLBACK").catch(() => undefined);
        await holder.end();
      }
    });

    it("hai yêu cầu tạo buổi trùng giờ chạy ĐỒNG THỜI ⇒ đúng một thành công, một ZOOM_LICENSE_CONFLICT (nghiệm thu 4)", async () => {
      const b = await newCohort("b7", true);
      const d = await newCohort("d7", true);
      const original = repo.createSessions.bind(repo);
      // Độ trễ nằm giữa bước kiểm (đã xong) và bước ghi: thiếu khoá advisory thì cả hai cùng thấy host rảnh.
      jest.spyOn(repo, "createSessions").mockImplementation(async (...args) => {
        await sleep(400);
        return original(...args);
      });
      const [first, second] = await Promise.all([
        createSession(b, day(6, "02:00"), 90, await freshLesson()),
        createSession(d, day(6, "02:30"), 90, await freshLesson()),
      ]);
      const statuses = [first.status, second.status].sort();
      expect(statuses).toEqual([201, 409]);
      const loser = first.status === 409 ? first : second;
      expect(loser.json.error?.code).toBe("ZOOM_LICENSE_CONFLICT");
      expect((await sessionCount(b)) + (await sessionCount(d))).toBe(1);
    });
  });

  describe("POST /v1/cohort-sessions/:id/reschedule", () => {
    it("dời lên giờ trùng buổi Zoom khác ⇒ 409 và giờ cũ giữ nguyên; dời sang giờ rảnh ⇒ 200", async () => {
      const a = await newCohort("a8", true);
      const b = await newCohort("b8", true);
      await seedSession(a, day(7, "02:00"), 90);
      const own = await seedSession(b, day(7, "08:00"), 60);

      const conflict = await call("POST", `/cohort-sessions/${own}/reschedule`, { newSessionDate: day(7, "03:00"), reason: "thử" });
      expect(conflict.status).toBe(409);
      expect(conflict.json.error?.code).toBe("ZOOM_LICENSE_CONFLICT");
      expect(await sessionDate(own)).toBe(day(7, "08:00"));

      const free = await call("POST", `/cohort-sessions/${own}/reschedule`, { newSessionDate: day(7, "09:00"), reason: "dời" });
      expect(free.status).toBe(200);
      expect(await sessionDate(own)).toBe(day(7, "09:00"));
    });

    it("dời chồng lên chính khung cũ của mình không phải xung đột với bản thân", async () => {
      const b = await newCohort("b9", true);
      const own = await seedSession(b, day(8, "02:00"), 90);
      const res = await call("POST", `/cohort-sessions/${own}/reschedule`, { newSessionDate: day(8, "02:30"), reason: "xê 30 phút" });
      expect(res.status).toBe(200);
    });

    it("lớp không bật zoom_auto: dời lên giờ trùng vẫn được (nghiệm thu 13)", async () => {
      const a = await newCohort("a10", true);
      const c = await newCohort("c10", false);
      await seedSession(a, day(9, "02:00"), 90);
      const own = await seedSession(c, day(9, "08:00"), 60);
      const res = await call("POST", `/cohort-sessions/${own}/reschedule`, { newSessionDate: day(9, "02:00"), reason: "dời" });
      expect(res.status).toBe(200);
    });

    it("hai yêu cầu dời đồng thời về cùng một khung ⇒ đúng một thành công", async () => {
      const b = await newCohort("b11", true);
      const d = await newCohort("d11", true);
      const s1 = await seedSession(b, day(10, "05:00"), 90);
      const s2 = await seedSession(d, day(10, "08:00"), 90);
      const original = repo.rescheduleSessionCas.bind(repo);
      jest.spyOn(repo, "rescheduleSessionCas").mockImplementation(async (...args) => {
        await sleep(400);
        return original(...args);
      });
      const [first, second] = await Promise.all([
        call("POST", `/cohort-sessions/${s1}/reschedule`, { newSessionDate: day(10, "02:00"), reason: "dời" }),
        call("POST", `/cohort-sessions/${s2}/reschedule`, { newSessionDate: day(10, "02:30"), reason: "dời" }),
      ]);
      expect([first.status, second.status].sort()).toEqual([200, 409]);
      const loser = first.status === 409 ? first : second;
      expect(loser.json.error?.code).toBe("ZOOM_LICENSE_CONFLICT");
    });
  });

  describe("PATCH /v1/cohorts/:id/zoom-auto", () => {
    async function flag(id: string): Promise<boolean> {
      return (await db.query<{ v: boolean }>("SELECT zoom_auto AS v FROM lop_hoc.cohorts WHERE id = $1", [id])).rows[0]!.v;
    }

    it("bật cờ khi buổi tương lai của lớp trùng buổi Zoom khác ⇒ 409, cờ giữ nguyên; hết trùng ⇒ bật được + audit", async () => {
      const a = await newCohort("a12", true);
      const c = await newCohort("c12", false);
      await seedSession(a, day(11, "02:00"), 90);
      const clash = await seedSession(c, day(11, "03:00"), 60);

      const refused = await call("PATCH", `/cohorts/${c}/zoom-auto`, { zoom_auto: true });
      expect(refused.status).toBe(409);
      expect(refused.json.error?.code).toBe("ZOOM_LICENSE_CONFLICT");
      expect(await flag(c)).toBe(false);

      await db.query("UPDATE lop_hoc.cohort_sessions SET session_date = $2 WHERE id = $1", [clash, day(11, "08:00")]);
      const ok = await call("PATCH", `/cohorts/${c}/zoom-auto`, { zoom_auto: true });
      expect(ok.status).toBe(200);
      expect(ok.json.data).toEqual({ zoom_auto: true });
      expect(await flag(c)).toBe(true);
      const audit = (await db.query<{ before_state: unknown; after_state: unknown; actor_id: string }>(
        "SELECT actor_id, before_state, after_state FROM he_thong.audit_logs WHERE action = 'web.cohort.set_zoom_auto' AND resource_id = $1",
        [c],
      )).rows;
      expect(audit).toHaveLength(1);
      expect(audit[0]!.before_state).toEqual({ zoom_auto: false });
      expect(audit[0]!.after_state).toEqual({ zoom_auto: true });
      expect(audit[0]!.actor_id).toBe(actor.userId.toString());
    });

    it("hai buổi tương lai chồng nhau ngay trong lớp ⇒ không bật được", async () => {
      const c = await newCohort("c13", false);
      await seedSession(c, day(12, "02:00"), 90);
      await seedSession(c, day(12, "03:00"), 90);
      const res = await call("PATCH", `/cohorts/${c}/zoom-auto`, { zoom_auto: true });
      expect(res.status).toBe(409);
      expect(await flag(c)).toBe(false);
    });

    it("tắt cờ chỉ đổi cờ, không đụng buổi; bật lại lớp đã bật không kiểm lại", async () => {
      const c = await newCohort("c14", true);
      const s = await seedSession(c, day(13, "02:00"), 90);
      expect((await call("PATCH", `/cohorts/${c}/zoom-auto`, { zoom_auto: false })).status).toBe(200);
      expect(await flag(c)).toBe(false);
      expect(await sessionDate(s)).toBe(day(13, "02:00"));
    });

    it("ghi cờ phải chờ khoá zoom_cohort mà job worker giữ (bản chia sẻ) khi đang ghi meeting mới", async () => {
      const c = await newCohort("c17", true);
      const worker = new Client({ connectionString: fixtureUrl });
      await worker.connect();
      await worker.query("BEGIN");
      await worker.query("SELECT pg_advisory_xact_lock_shared(hashtext('zoom_cohort'), hashtext($1::text))", [c]);
      try {
        let settled = false;
        const pending = call("PATCH", `/cohorts/${c}/zoom-auto`, { zoom_auto: false }).then((res) => {
          settled = true;
          return res;
        });
        await sleep(600);
        expect(settled).toBe(false);
        expect(await flag(c)).toBe(true);
        await worker.query("COMMIT");
        expect((await pending).status).toBe(200);
        expect(await flag(c)).toBe(false);
      } finally {
        await worker.query("ROLLBACK").catch(() => undefined);
        await worker.end();
      }
    });

    it("404 lớp không có, 400 body lạ, 403 sai quyền", async () => {
      expect((await call("PATCH", "/cohorts/999999999/zoom-auto", { zoom_auto: true })).status).toBe(404);
      const c = await newCohort("c15", false);
      expect((await call("PATCH", `/cohorts/${c}/zoom-auto`, { zoom_auto: "yes" })).status).toBe(400);
      expect((await call("PATCH", `/cohorts/${c}/zoom-auto`, { zoom_auto: true, extra: 1 })).status).toBe(400);
      actor.roles = ["student"];
      expect((await call("PATCH", `/cohorts/${c}/zoom-auto`, { zoom_auto: true })).status).toBe(403);
      expect(await flag(c)).toBe(false);
    });

    it("đồng thời: bật cờ lớp C và tạo buổi trùng ở lớp B ⇒ không để cả hai cùng thành công", async () => {
      const b = await newCohort("b16", true);
      const c = await newCohort("c16", false);
      await seedSession(c, day(14, "02:00"), 90);
      const original = repo.createSessions.bind(repo);
      jest.spyOn(repo, "createSessions").mockImplementation(async (...args) => {
        await sleep(400);
        return original(...args);
      });
      const [create, enable] = await Promise.all([
        createSession(b, day(14, "03:00"), 60, await freshLesson()),
        call("PATCH", `/cohorts/${c}/zoom-auto`, { zoom_auto: true }),
      ]);
      const bothOk = create.status === 201 && enable.status === 200;
      expect(bothOk).toBe(false);
      expect([create.status, enable.status].filter((s) => s === 409)).toHaveLength(1);
    });
  });
});
