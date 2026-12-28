import "reflect-metadata";
import { Module, type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaClient } from "@prisma/client";
import { SESSION_RELEASE_LEAD_MINUTES } from "@hnca/shared";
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
 * `POST /v1/cohort-sessions/:id/reschedule` đồng bộ ngày lớp (`cohorts.start_date` / `end_date`, giờ Việt Nam)
 * và bỏ `released_at` của buổi `scheduled` dời ra sau mốc mở của cron — qua route HTTP thật, ghi bằng quyền thật
 * của `hnca_api_user`, Postgres thật.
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
const MINUTE = 60_000;

describe("Dời buổi đồng bộ ngày lớp và cờ đã mở — HTTP thật, Postgres thật, role hnca_api_user", () => {
  let app: INestApplication;
  let baseUrl: string;
  let db: Client;
  let repo: CohortsRepository;
  const marker = `rs-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let courseId = "";
  let versionId = "";
  const lessonIds: string[] = [];
  const cohortIds: string[] = [];
  let nextLesson = 0;
  let cohortSeq = 0;

  async function newCohort(startDate = "2031-03-01", endDate: string | null = null): Promise<string> {
    cohortSeq += 1;
    const id = (await db.query<{ id: string }>(
      "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, end_date, status) VALUES ($1, $2, $3, $3, $4, $5, 'draft') RETURNING id",
      [courseId, versionId, `${marker}-${cohortSeq}`, startDate, endDate],
    )).rows[0]!.id;
    cohortIds.push(id);
    return id;
  }

  async function freshLesson(): Promise<string> {
    const order = 1000 + lessonIds.length + 1;
    const id = (await db.query<{ id: string }>(
      "INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, $2, $3) RETURNING id",
      [versionId, order, `B${order}`],
    )).rows[0]!.id;
    lessonIds.push(id);
    return id;
  }

  /** `startsAt` là thời điểm ISO. */
  async function seedSession(
    cohortId: string,
    startsAt: string,
    opts: { status?: string; releasePolicy?: string; released?: boolean } = {},
  ): Promise<string> {
    const lessonId = lessonIds[nextLesson % lessonIds.length]!;
    nextLesson += 1;
    return (await db.query<{ id: string }>(
      `INSERT INTO lop_hoc.cohort_sessions
         (cohort_id, lesson_id, session_date, duration_minutes, status, calendar_event_uid, release_policy, released_at)
       VALUES ($1, $2, $3, 90, $4, $5, $6, CASE WHEN $7::boolean THEN now() ELSE NULL END) RETURNING id`,
      [cohortId, lessonId, startsAt, opts.status ?? "scheduled", `${marker}-${nextLesson}`, opts.releasePolicy ?? "scheduled", opts.released ?? false],
    )).rows[0]!.id;
  }

  const cohortDates = async (cohortId: string) =>
    (await db.query<{ start_date: string; end_date: string | null; updated_at: Date }>(
      "SELECT to_char(start_date, 'YYYY-MM-DD') AS start_date, to_char(end_date, 'YYYY-MM-DD') AS end_date, updated_at FROM lop_hoc.cohorts WHERE id = $1",
      [cohortId],
    )).rows[0]!;
  const releasedAt = async (sessionId: string) =>
    (await db.query<{ released_at: Date | null }>("SELECT released_at FROM lop_hoc.cohort_sessions WHERE id = $1", [sessionId])).rows[0]!.released_at;
  const reschedule = (sessionId: string, newSessionDate: string) =>
    call("POST", `/cohort-sessions/${sessionId}/reschedule`, { newSessionDate, reason: "Dời lịch khai giảng" });

  beforeAll(async () => {
    db = new Client({ connectionString: fixtureUrl });
    await db.connect();
    actor.userId = BigInt(
      (await db.query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Admin dời buổi') RETURNING id", [`${marker}@example.test`])).rows[0]!.id,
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

  async function call(method: string, path: string, body?: unknown) {
    const response = await fetch(`${baseUrl}/v1${path}`, {
      method,
      headers: { "Content-Type": "application/json", Cookie: "hnca-test-session=session" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, json: (await response.json()) as { success: boolean; error?: { code: string } } };
  }

  describe("ngày lớp theo giờ Việt Nam", () => {
    test("start/end = ngày VN của buổi chưa huỷ sớm nhất/muộn nhất; buổi 00:30 VN không lùi về ngày UTC", async () => {
      const cohortId = await newCohort("2031-03-01", null);
      const first = await seedSession(cohortId, "2031-04-10T12:30:00.000Z"); // 19:30 VN, 10/04
      await seedSession(cohortId, "2031-04-17T12:30:00.000Z");
      const last = await seedSession(cohortId, "2031-04-24T12:30:00.000Z");
      await seedSession(cohortId, "2031-02-01T12:30:00.000Z", { status: "cancelled" });

      // 17:30Z ngày 30/04 = 00:30 VN ngày 01/05: theo UTC sẽ ra 30/04.
      expect((await reschedule(last, "2031-04-30T17:30:00.000Z")).status).toBe(200);
      expect(await cohortDates(cohortId)).toMatchObject({ start_date: "2031-04-10", end_date: "2031-05-01" });

      // 18:00Z ngày 09/04 = 01:00 VN ngày 10/04: theo UTC sẽ ra 09/04.
      expect((await reschedule(first, "2031-04-09T18:00:00.000Z")).status).toBe(200);
      expect(await cohortDates(cohortId)).toMatchObject({ start_date: "2031-04-10", end_date: "2031-05-01" });

      // Buổi 19:30 VN (12:30Z) rơi cùng ngày UTC và VN.
      expect((await reschedule(first, "2031-04-12T12:30:00.000Z")).status).toBe(200);
      expect(await cohortDates(cohortId)).toMatchObject({ start_date: "2031-04-12", end_date: "2031-05-01" });
    });

    test("dời buổi đầu ra sau cùng thì start_date đi theo buổi sớm nhất còn lại", async () => {
      const cohortId = await newCohort("2031-03-01", "2031-03-20");
      const first = await seedSession(cohortId, "2031-04-10T12:30:00.000Z");
      await seedSession(cohortId, "2031-04-17T12:30:00.000Z");

      expect((await reschedule(first, "2031-06-01T05:00:00.000Z")).status).toBe(200);

      expect(await cohortDates(cohortId)).toMatchObject({ start_date: "2031-04-17", end_date: "2031-06-01" });
    });

    test("buổi đã huỷ không tính vào ngày lớp, kể cả khi vừa được dời", async () => {
      const cohortId = await newCohort("2031-03-01", "2031-03-20");
      await seedSession(cohortId, "2031-04-10T12:30:00.000Z");
      const cancelled = await seedSession(cohortId, "2031-04-12T12:30:00.000Z", { status: "cancelled" });

      expect((await reschedule(cancelled, "2031-09-01T12:30:00.000Z")).status).toBe(200);

      expect(await cohortDates(cohortId)).toMatchObject({ start_date: "2031-04-10", end_date: "2031-04-10" });
    });

    test("ngày đã khớp thì không ghi lại dòng lớp (updated_at giữ nguyên)", async () => {
      const cohortId = await newCohort("2031-04-10", "2031-04-24");
      const middle = await seedSession(cohortId, "2031-04-17T12:30:00.000Z");
      await seedSession(cohortId, "2031-04-10T12:30:00.000Z");
      await seedSession(cohortId, "2031-04-24T12:30:00.000Z");
      const before = await cohortDates(cohortId);

      expect((await reschedule(middle, "2031-04-18T12:30:00.000Z")).status).toBe(200);

      const after = await cohortDates(cohortId);
      expect(after).toMatchObject({ start_date: "2031-04-10", end_date: "2031-04-24" });
      expect(after.updated_at.getTime()).toBe(before.updated_at.getTime());
    });

    test("ngày lớp đổi thì updated_at của lớp tăng", async () => {
      const cohortId = await newCohort("2031-03-01", null);
      const only = await seedSession(cohortId, "2031-04-10T12:30:00.000Z");
      const before = await cohortDates(cohortId);

      expect((await reschedule(only, "2031-12-04T12:30:00.000Z")).status).toBe(200);

      const after = await cohortDates(cohortId);
      expect(after).toMatchObject({ start_date: "2031-12-04", end_date: "2031-12-04" });
      expect(after.updated_at.getTime()).toBeGreaterThan(before.updated_at.getTime());
    });

    test("audit ghi ngày lớp trước/sau và cờ đã mở", async () => {
      const cohortId = await newCohort("2031-03-01", "2031-03-20");
      const only = await seedSession(cohortId, "2031-04-10T12:30:00.000Z", { released: true });

      expect((await reschedule(only, "2031-12-04T12:30:00.000Z")).status).toBe(200);

      const audit = (await db.query<{ before_state: Record<string, unknown>; after_state: Record<string, unknown> }>(
        "SELECT before_state, after_state FROM he_thong.audit_logs WHERE action = 'web.cohort_session.reschedule' AND resource_id = $1",
        [only],
      )).rows;
      expect(audit).toHaveLength(1);
      expect(audit[0]!.before_state).toMatchObject({ cohort_start_date: "2031-03-01", cohort_end_date: "2031-03-20" });
      expect(audit[0]!.after_state).toMatchObject({
        released_at_cleared: true,
        cohort_start_date: "2031-12-04",
        cohort_end_date: "2031-12-04",
      });
    });

    test("hai lần dời đồng thời trong cùng lớp: không chết kẹt, ngày lớp phản ánh cả hai lần dời", async () => {
      const cohortId = await newCohort("2031-03-01", "2031-03-20");
      const early = await seedSession(cohortId, "2031-04-10T12:30:00.000Z");
      const late = await seedSession(cohortId, "2031-04-20T12:30:00.000Z");
      const original = repo.rescheduleSessionCas.bind(repo);
      jest.spyOn(repo, "rescheduleSessionCas").mockImplementation(async (...args) => {
        await sleep(400);
        return original(...args);
      });

      const [moveEarly, moveLate] = await Promise.all([
        reschedule(early, "2031-04-05T12:30:00.000Z"),
        reschedule(late, "2031-04-28T12:30:00.000Z"),
      ]);

      expect([moveEarly.status, moveLate.status]).toEqual([200, 200]);
      expect(await cohortDates(cohortId)).toMatchObject({ start_date: "2031-04-05", end_date: "2031-04-28" });
    });
  });

  describe("cờ đã mở của buổi dời", () => {
    const inMinutes = (minutes: number) => new Date(Date.now() + minutes * MINUTE).toISOString();

    test(`buổi scheduled đã mở, dời tới sau now()+${SESSION_RELEASE_LEAD_MINUTES} phút ⇒ released_at về NULL`, async () => {
      const cohortId = await newCohort();
      const id = await seedSession(cohortId, inMinutes(-30), { released: true });
      expect(await releasedAt(id)).not.toBeNull();

      expect((await reschedule(id, inMinutes(SESSION_RELEASE_LEAD_MINUTES + 5))).status).toBe(200);

      expect(await releasedAt(id)).toBeNull();
    });

    test("dời xa nhiều ngày ⇒ về NULL", async () => {
      const cohortId = await newCohort();
      const id = await seedSession(cohortId, inMinutes(-30), { released: true });

      expect((await reschedule(id, inMinutes(45 * 24 * 60))).status).toBe(200);

      expect(await releasedAt(id)).toBeNull();
    });

    test.each([
      ["còn trong cửa sổ lead", SESSION_RELEASE_LEAD_MINUTES - 5],
      ["vừa mới qua", -10],
      ["đã qua nhiều ngày", -3 * 24 * 60],
    ])("dời tới giờ %s ⇒ released_at giữ nguyên", async (_label, offsetMinutes) => {
      const cohortId = await newCohort();
      const id = await seedSession(cohortId, inMinutes(-30), { released: true });
      const before = await releasedAt(id);

      expect((await reschedule(id, inMinutes(offsetMinutes))).status).toBe(200);

      expect((await releasedAt(id))?.getTime()).toBe(before?.getTime());
    });

    test("buổi chưa mở dời ra xa ⇒ vẫn NULL", async () => {
      const cohortId = await newCohort();
      const id = await seedSession(cohortId, inMinutes(24 * 60), { released: false });

      expect((await reschedule(id, inMinutes(10 * 24 * 60))).status).toBe(200);

      expect(await releasedAt(id)).toBeNull();
    });

    test.each(["manual_open", "locked"])("release_policy %s ⇒ released_at giữ nguyên dù dời ra xa", async (releasePolicy) => {
      const cohortId = await newCohort();
      const id = await seedSession(cohortId, inMinutes(-30), { released: true, releasePolicy });
      const before = await releasedAt(id);

      expect((await reschedule(id, inMinutes(30 * 24 * 60))).status).toBe(200);

      expect((await releasedAt(id))?.getTime()).toBe(before?.getTime());
    });
  });
});
