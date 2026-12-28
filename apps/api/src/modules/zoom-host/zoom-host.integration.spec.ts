import "reflect-metadata";
import { createHmac } from "node:crypto";
import { Module } from "@nestjs/common";
import type { INestApplication, LoggerService } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { Client } from "pg";
import { PrismaModule } from "../../common/database/prisma.module";
import { PrismaService } from "../../common/database/prisma.service";
import { HncaExceptionFilter } from "../../common/filters/hnca-exception.filter";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { AuthService } from "../auth/auth.service";
import { HNCA_AUTH } from "../auth/auth.tokens";
import { SESSION_VERIFIER_PORT, type SessionVerifierPort, type VerifiedSession } from "../auth/session-verifier.port";
import { UsersModule } from "../users/users.module";
import { ZoomHostController } from "./zoom-host.controller";
import { ZoomHostRepository } from "./zoom-host.repository";
import { ZoomHostService } from "./zoom-host.service";
import { ZOOM_HOST_FETCH, ZoomRuntime } from "./zoom-runtime";

/**
 * Giảng viên làm host (`.ai/DC-zoom-buoc-1.md` QĐ6/QĐ7, nghiệm thu 3 và 13): HTTP + PostgreSQL thật. Ứng dụng nối DB
 * bằng role hẹp `hnca_api_user`; fixture và kiểm tra đi qua kết nối chủ sở hữu. Zoom là `fetch` giả ghi lại mọi lời gọi.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const API_DATABASE_URL = process.env.TEST_HNCA_API_USER_URL;
const COOKIE = "hnca-zoom-host-session";
const sessions = new Map<string, VerifiedSession>();
const fakeAuth = { $context: Promise.resolve({ authCookies: { sessionToken: { name: COOKIE } } }) };
const fakeVerifier: SessionVerifierPort = { verifySession: async (token) => sessions.get(token) ?? null };

function assertTestDatabase(url: string | undefined): asserts url is string {
  const name = /\/([^/?]+)(?:\?.*)?$/.exec(url ?? "")?.[1];
  if (!name || name === "hnca" || !name.toLowerCase().includes("test")) throw new Error("zoom-host integration requires explicitly named test databases.");
}
if (!DATABASE_URL || !API_DATABASE_URL) throw new Error("zoom-host integration requires DATABASE_URL and TEST_HNCA_API_USER_URL.");
assertTestDatabase(DATABASE_URL);
assertTestDatabase(API_DATABASE_URL);

jest.setTimeout(120_000);

const MINUTE = 60_000;
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

const ZOOM_ENV = {
  ZOOM_ACCOUNT_ID: "acct-test",
  ZOOM_CLIENT_ID: "client-test",
  ZOOM_CLIENT_SECRET: "client-secret-test",
  ZOOM_HOST_USER_ID: "host-user-test",
  ZOOM_SDK_KEY: "sdk-key-test",
  ZOOM_SDK_SECRET: "sdk-secret-test-0123456789",
  ZOOM_HOST_KEY: "834512",
} as const;

const ROOM_PASSCODE = "meet-pass-8d41";

interface FakeZoom {
  calls: Array<{ method: string; url: URL }>;
  zakCounter: number;
  failTokenEndpoint: boolean;
}
const zoom: FakeZoom = { calls: [], zakCounter: 0, failTokenEndpoint: false };
const zoomApiCalls = () => zoom.calls.filter((call) => call.url.hostname === "api.zoom.us");
const zakCalls = () => zoomApiCalls().filter((call) => call.url.searchParams.get("type") === "zak");

const fakeFetch: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  zoom.calls.push({ method, url });
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  if (url.hostname === "zoom.us") return json(200, { access_token: "s2s-token", token_type: "bearer", expires_in: 3600 });
  if (zoom.failTokenEndpoint && url.searchParams.get("type") === "zak") return json(500, { code: 1, message: "ZAK-LEAK-IN-ERROR-BODY" });
  if (url.pathname.endsWith("/token") && url.searchParams.get("type") === "zak") {
    zoom.zakCounter += 1;
    return json(200, { token: `zak-secret-value-${zoom.zakCounter}` });
  }
  if (/^\/v2\/meetings\/\d+$/.test(url.pathname)) {
    return json(200, { id: Number(url.pathname.split("/").pop()), uuid: "uuid-1", topic: "Buổi học", password: ROOM_PASSCODE });
  }
  return json(404, { code: 3001 });
};

/** Mọi dòng log của Nest `Logger` và console trong lúc suite chạy. */
const capturedLogs: string[] = [];
const captureArgs = (...args: unknown[]): void => {
  capturedLogs.push(args.map((a) => (typeof a === "string" ? a : a instanceof Error ? `${a.message}\n${a.stack}` : JSON.stringify(a))).join(" "));
};
const capturingLogger: LoggerService = { log: captureArgs, error: captureArgs, warn: captureArgs, debug: captureArgs, verbose: captureArgs, fatal: captureArgs };

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), PrismaModule, UsersModule],
  controllers: [ZoomHostController],
  providers: [
    AuthGuard, RbacGuard, AuthService, ZoomRuntime, ZoomHostRepository, ZoomHostService,
    { provide: ZOOM_HOST_FETCH, useValue: fakeFetch },
    { provide: HNCA_AUTH, useValue: fakeAuth },
    { provide: SESSION_VERIFIER_PORT, useValue: fakeVerifier },
  ],
})
class ZoomHostHarnessModule {}

type Json = { success?: boolean; data?: Record<string, unknown>; error?: { code?: string; message?: string } };

describe("Giảng viên làm host — HTTP + PostgreSQL thật as hnca_api_user", () => {
  let app: INestApplication;
  let service: ZoomHostService;
  let db: Client;
  let baseUrl: string;
  let savedEnv: Map<string, string | undefined>;
  const consoleSpies: jest.SpyInstance[] = [];
  const ids = {
    users: [] as string[], cohorts: [] as string[], enrollments: [] as string[], courses: [] as string[],
    versions: [] as string[], lessons: [] as string[], sessions: [] as string[],
  };
  const tokens: Record<string, string> = {};
  const userIds: Record<string, string> = {};
  let courseId = "";
  let versionId = "";
  let lessonSeq = 0;
  let zoomCohortId = "";
  let plainCohortId = "";

  async function query<T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<T[]> {
    return (await db.query<T>(text, values)).rows;
  }
  async function user(label: string, role: string | null, hoTen: string): Promise<string> {
    const authUserId = role ? `auth-zh-${label}-${suffix}` : null;
    const id = (await query<{ id: string }>(
      "INSERT INTO he_thong.nguoi_dung (email, ho_ten, auth_user_id) VALUES ($1, $2, $3) RETURNING id",
      [`zh-${label}-${suffix}@example.test`, hoTen, authUserId],
    ))[0]!.id;
    ids.users.push(id);
    userIds[label] = id;
    if (role && authUserId) {
      await query("INSERT INTO he_thong.user_roles (user_id, role) VALUES ($1, $2)", [id, role]);
      const token = `zh-${label}-${suffix}`;
      tokens[label] = token;
      sessions.set(token, { authUserId, verifiedEmail: `zh-${label}-${suffix}@example.test` });
    }
    return id;
  }
  async function cohort(label: string, zoomAuto: boolean): Promise<string> {
    const id = (await query<{ id: string }>(
      "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, status, zoom_auto) VALUES ($1, $2, $3, $4, current_date, 'in_progress', $5) RETURNING id",
      [courseId, versionId, `ZH-${label}-${suffix}`, `Lớp ${label}`, zoomAuto],
    ))[0]!.id;
    ids.cohorts.push(id);
    return id;
  }
  async function newSession(
    cohortId: string,
    startOffsetMinutes: number,
    options: { duration?: number; meetingId?: string | null; provider?: string | null; status?: string } = {},
  ): Promise<{ id: string; startsAt: Date; endsAt: Date }> {
    lessonSeq += 1;
    const lessonId = (await query<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, $2, $3) RETURNING id", [versionId, lessonSeq, `Bài ${lessonSeq}`]))[0]!.id;
    ids.lessons.push(lessonId);
    const duration = options.duration ?? 120;
    const startsAt = new Date(Date.now() + startOffsetMinutes * MINUTE);
    const meetingId = options.meetingId === undefined ? String(81_000_000_000 + lessonSeq) : options.meetingId;
    const id = (await query<{ id: string }>(
      "INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, calendar_event_uid, meeting_id, meeting_provider, status) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id",
      [cohortId, lessonId, startsAt, duration, `zh-${lessonSeq}-${suffix}`, meetingId, options.provider === undefined ? (meetingId === null ? null : "zoom") : options.provider, options.status ?? "scheduled"],
    ))[0]!.id;
    ids.sessions.push(id);
    return { id, startsAt, endsAt: new Date(startsAt.getTime() + duration * MINUTE) };
  }
  async function staff(sessionId: string, cohortId: string, label: string, role: "lead" | "assistant" | "technician"): Promise<void> {
    await query("INSERT INTO lop_hoc.trainer_assignments (trainer_id, cohort_id, role) VALUES ($1, $2, 'lead_trainer') ON CONFLICT DO NOTHING", [userIds[label], cohortId]);
    await query("INSERT INTO lop_hoc.session_staff (cohort_session_id, user_id, role, assigned_by) VALUES ($1, $2, $3, $4)", [sessionId, userIds[label], role, userIds.admin]);
  }
  async function enroll(label: string, cohortId: string): Promise<string> {
    const id = (await query<{ id: string }>(
      "INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, 'active', now()) RETURNING id",
      [userIds[label], cohortId],
    ))[0]!.id;
    ids.enrollments.push(id);
    return id;
  }
  async function interval(sessionId: string, key: string, fields: { enrollmentId?: string | null; displayName?: string | null; joinAt: Date; leaveAt?: Date | null; source?: string }): Promise<void> {
    await query(
      "INSERT INTO lop_hoc.zoom_participant_intervals (cohort_session_id, meeting_uuid, enrollment_id, participant_key, display_name, join_at, leave_at, source) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
      [sessionId, `uuid-${suffix}`, fields.enrollmentId ?? null, key, fields.displayName ?? null, fields.joinAt, fields.leaveAt ?? null, fields.source ?? "webhook"],
    );
  }
  async function request(label: string | null, method: string, path: string): Promise<{ status: number; json: Json; headers: Headers }> {
    const response = await fetch(`${baseUrl}/v1${path}`, { method, headers: label ? { Cookie: `${COOKIE}=${tokens[label]}` } : {} });
    return { status: response.status, json: (await response.json()) as Json, headers: response.headers };
  }
  const hostToken = (label: string | null, sessionId: string) => request(label, "POST", `/cohort-sessions/${sessionId}/host-token`);
  const hostKey = (label: string | null, sessionId: string) => request(label, "GET", `/cohort-sessions/${sessionId}/host-key`);
  const hostState = (label: string | null, sessionId: string) => request(label, "GET", `/cohort-sessions/${sessionId}/host-state`);
  const presence = (label: string | null, sessionId: string) => request(label, "GET", `/cohort-sessions/${sessionId}/presence`);
  const actor = (label: string, roles: string[]) => ({ userId: userIds[label]!, roles });

  beforeAll(async () => {
    savedEnv = new Map([...Object.keys(ZOOM_ENV), "DATABASE_URL"].map((key) => [key, process.env[key]]));
    Object.assign(process.env, ZOOM_ENV);
    for (const method of ["log", "info", "warn", "error", "debug"] as const) consoleSpies.push(jest.spyOn(console, method).mockImplementation(captureArgs));

    db = new Client({ connectionString: DATABASE_URL });
    await db.connect();
    courseId = (await query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Khoá host') RETURNING id", [`zh-course-${suffix}`]))[0]!.id;
    ids.courses.push(courseId);
    versionId = (await query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'ZH v1') RETURNING id", [courseId, `zh-${suffix}`]))[0]!.id;
    ids.versions.push(versionId);

    await user("admin", "academic_admin", "Quản trị");
    await user("super", "super_admin", "Siêu quản trị");
    await user("lead", "trainer", "Giảng viên Chính");
    await user("assistant", "trainer", "Trợ giảng");
    await user("technician", "mentor", "Kỹ thuật");
    await user("other", "trainer", "Giảng viên Khác");
    await user("student", "student", "Học Viên Đăng Nhập");
    zoomCohortId = await cohort("zoom", true);
    plainCohortId = await cohort("plain", false);

    const saved = process.env.DATABASE_URL;
    process.env.DATABASE_URL = API_DATABASE_URL;
    try {
      const moduleRef = await Test.createTestingModule({ imports: [ZoomHostHarnessModule] }).compile();
      app = moduleRef.createNestApplication();
    } finally { process.env.DATABASE_URL = saved; }
    app.useGlobalFilters(new HncaExceptionFilter());
    app.useLogger(capturingLogger);
    app.setGlobalPrefix("v1");
    await app.listen(0);
    service = app.get(ZoomHostService);
    const address = app.getHttpServer().address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : address}`;
  });

  beforeEach(() => {
    zoom.calls = [];
    zoom.failTokenEndpoint = false;
    Object.assign(process.env, ZOOM_ENV);
  });

  afterAll(async () => {
    sessions.clear();
    if (app) await app.close();
    for (const spy of consoleSpies) spy.mockRestore();
    for (const [key, value] of savedEnv ?? []) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    if (db) {
      await query("DELETE FROM lop_hoc.zoom_participant_intervals WHERE cohort_session_id = ANY($1::bigint[])", [ids.sessions]);
      await query("DELETE FROM lop_hoc.session_staff WHERE cohort_session_id = ANY($1::bigint[])", [ids.sessions]);
      await query("DELETE FROM lop_hoc.trainer_assignments WHERE cohort_id = ANY($1::bigint[])", [ids.cohorts]);
      await query("DELETE FROM lop_hoc.enrollments WHERE id = ANY($1::bigint[])", [ids.enrollments]);
      await query("DELETE FROM lop_hoc.cohort_sessions WHERE cohort_id = ANY($1::bigint[])", [ids.cohorts]);
      await query("DELETE FROM lop_hoc.cohorts WHERE id = ANY($1::bigint[])", [ids.cohorts]);
      await query("DELETE FROM lop_hoc.lessons WHERE id = ANY($1::bigint[])", [ids.lessons]);
      await query("DELETE FROM lop_hoc.curriculum_versions WHERE id = ANY($1::bigint[])", [ids.versions]);
      await query("DELETE FROM lop_hoc.courses WHERE id = ANY($1::bigint[])", [ids.courses]);
      await query("DELETE FROM he_thong.user_roles WHERE user_id = ANY($1::bigint[])", [ids.users]);
      await query("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1::bigint[])", [ids.users]).catch(() => undefined);
      await db.end();
    }
  });

  test("ứng dụng nối DB bằng hnca_api_user", async () => {
    expect((await app.get(PrismaService).$queryRaw<Array<{ current_user: string }>>`SELECT current_user`)[0]?.current_user).toBe("hnca_api_user");
  });

  describe("quyền", () => {
    test("chưa đăng nhập ⇒ 401 cho cả bốn route, Zoom không bị gọi", async () => {
      const s = await newSession(zoomCohortId, 10);
      for (const call of [hostToken, hostKey, hostState, presence]) expect((await call(null, s.id)).status).toBe(401);
      expect(zoom.calls).toEqual([]);
    });

    test("học viên ghi danh lớp ⇒ 403 cả bốn route (nghiệm thu 3), Zoom không bị gọi", async () => {
      const s = await newSession(zoomCohortId, 10);
      await enroll("student", zoomCohortId);
      for (const call of [hostToken, hostKey, hostState, presence]) {
        const response = await call("student", s.id);
        expect(response.status).toBe(403);
      }
      expect(zoom.calls).toEqual([]);
    });

    test("giảng viên là staff của buổi KHÁC cùng lớp ⇒ 403; không phải staff buổi nào ⇒ 403", async () => {
      const mine = await newSession(zoomCohortId, 10);
      const theirs = await newSession(zoomCohortId, 10);
      await staff(theirs.id, zoomCohortId, "lead", "lead");
      await staff(mine.id, zoomCohortId, "other", "lead");
      for (const call of [hostToken, hostKey, hostState, presence]) {
        const forbidden = await call("lead", mine.id);
        expect(forbidden.status).toBe(403);
        expect(forbidden.json.error?.code).toBe("NOT_ASSIGNED");
        expect((await call("assistant", mine.id)).status).toBe(403);
      }
      expect(zoom.calls).toEqual([]);
    });

    test("giảng viên chính của buổi ⇒ 200 host-token, host-key, host-state (mode host), presence", async () => {
      const s = await newSession(zoomCohortId, 10);
      await staff(s.id, zoomCohortId, "lead", "lead");
      expect((await hostToken("lead", s.id)).status).toBe(200);
      expect((await hostKey("lead", s.id)).status).toBe(200);
      const state = await hostState("lead", s.id);
      expect(state.status).toBe(200);
      expect(state.json.data!.mode).toBe("host");
      expect((await presence("lead", s.id)).status).toBe(200);
    });

    test.each([
      ["assistant", "assistant"],
      ["technician", "technician"],
    ] as const)(
      "vai %s: host-token và host-key ⇒ 403 ZOOM_HOST_LEAD_ONLY (chỉ một người vào bằng ZAK), host-state mode participant và presence vẫn 200",
      async (label, role) => {
        const s = await newSession(zoomCohortId, 10);
        await staff(s.id, zoomCohortId, label, role);
        for (const call of [hostToken, hostKey]) {
          const response = await call(label, s.id);
          expect(response.status).toBe(403);
          expect(response.json.error?.code).toBe("ZOOM_HOST_LEAD_ONLY");
        }
        expect(zakCalls()).toEqual([]);
        expect(zoom.calls).toEqual([]);
        const state = await hostState(label, s.id);
        expect(state.status).toBe(200);
        expect(state.json.data!.mode).toBe("participant");
        expect((await presence(label, s.id)).status).toBe(200);
      },
    );

    test.each(["admin", "super"])("%s không cần là staff của buổi ⇒ 200", async (label) => {
      const s = await newSession(zoomCohortId, 10);
      expect((await hostToken(label, s.id)).status).toBe(200);
      expect((await hostKey(label, s.id)).status).toBe(200);
    });

    test("buổi không tồn tại ⇒ 404 SESSION_NOT_FOUND; :id không phải số ⇒ 400", async () => {
      const missing = await hostToken("admin", "9223372036854775000");
      expect(missing.status).toBe(404);
      expect(missing.json.error?.code).toBe("SESSION_NOT_FOUND");
      expect((await hostToken("admin", "abc")).status).toBe(400);
    });
  });

  describe("host-token", () => {
    test("trả đủ thứ trang dạy cần, no-store, chữ ký SDK role 1 ký đúng secret", async () => {
      const s = await newSession(zoomCohortId, 10);
      await staff(s.id, zoomCohortId, "lead", "lead");
      const before = Date.now();
      const response = await hostToken("lead", s.id);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const data = response.json.data!;
      expect(data.meetingNumber).toMatch(/^81\d{9}$/);
      expect(data.password).toBe(ROOM_PASSCODE);
      expect(data.zak).toBe("zak-secret-value-" + zoom.zakCounter);
      expect(data.sdkKey).toBe(ZOOM_ENV.ZOOM_SDK_KEY);
      expect(data.userName).toBe("Giảng viên Chính");
      expect(data.userEmail).toBe(`zh-lead-${suffix}@example.test`);

      const [header, payload, signature] = String(data.signature).split(".");
      expect(JSON.parse(Buffer.from(header!, "base64url").toString())).toEqual({ alg: "HS256", typ: "JWT" });
      const claims = JSON.parse(Buffer.from(payload!, "base64url").toString()) as Record<string, number | string>;
      expect(claims).toMatchObject({ appKey: ZOOM_ENV.ZOOM_SDK_KEY, sdkKey: ZOOM_ENV.ZOOM_SDK_KEY, mn: data.meetingNumber, role: 1, video_webrtc_mode: 1 });
      expect(claims.exp).toBe(claims.tokenExp);
      const nowSeconds = Math.floor(before / 1000);
      expect(Number(claims.iat)).toBeGreaterThanOrEqual(nowSeconds - 31);
      expect(Number(claims.iat)).toBeLessThanOrEqual(nowSeconds - 29);
      expect(Number(claims.exp) - nowSeconds).toBeLessThanOrEqual(2 * 3600);
      const expected = createHmac("sha256", ZOOM_ENV.ZOOM_SDK_SECRET).update(`${header}.${payload}`).digest("base64url");
      expect(signature).toBe(expected);
    });

    test("hai lần gọi ⇒ hai request type=zak tới Zoom và hai ZAK khác nhau (không cache)", async () => {
      const s = await newSession(zoomCohortId, 10);
      const first = await hostToken("admin", s.id);
      const second = await hostToken("admin", s.id);
      expect(zakCalls()).toHaveLength(2);
      expect(first.json.data!.zak).not.toBe(second.json.data!.zak);
      expect(zakCalls()[0]!.url.pathname).toBe("/v2/users/host-user-test/token");
    });

    test("không bảng/cột chữ nào của DB chứa ZAK, mật khẩu phòng, chữ ký hay host key", async () => {
      const s = await newSession(zoomCohortId, 10);
      const token = (await hostToken("admin", s.id)).json.data!;
      await hostKey("admin", s.id);
      const columns = await query<{ table_schema: string; table_name: string; column_name: string }>(
        `SELECT c.table_schema, c.table_name, c.column_name
         FROM information_schema.columns c
         JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
         WHERE c.table_schema IN ('lop_hoc', 'he_thong', 'dang_ky') AND c.data_type IN ('text', 'character varying', 'json', 'jsonb')`,
      );
      expect(columns.length).toBeGreaterThan(50);
      const secrets = [String(token.zak), String(token.signature), ROOM_PASSCODE, ZOOM_ENV.ZOOM_HOST_KEY];
      for (const column of columns) {
        const hits = await query<{ n: number }>(
          `SELECT count(*)::int AS n FROM "${column.table_schema}"."${column.table_name}" WHERE "${column.column_name}"::text ~ ANY($1::text[])`,
          [secrets.map((secret) => secret.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))],
        );
        if (hits[0]!.n > 0) throw new Error(`Bí mật xuất hiện trong ${column.table_schema}.${column.table_name}.${column.column_name}`);
      }
    });

    test("cohort zoom_auto = false ⇒ 409 ZOOM_MEETING_NOT_READY, Zoom không bị gọi (nghiệm thu 13)", async () => {
      const s = await newSession(plainCohortId, 10);
      await staff(s.id, plainCohortId, "lead", "lead");
      for (const call of [hostToken, hostKey]) {
        const response = await call("lead", s.id);
        expect(response.status).toBe(409);
        expect(response.json.error?.code).toBe("ZOOM_MEETING_NOT_READY");
      }
      expect((await presence("lead", s.id)).json.error?.code).toBe("ZOOM_MEETING_NOT_READY");
      const state = await hostState("lead", s.id);
      expect(state.status).toBe(200);
      expect(state.json.data!.enabled).toBe(false);
      expect(zoom.calls).toEqual([]);
    });

    test("buổi chưa có meeting_id, hoặc đã completed/cancelled ⇒ 409 ZOOM_MEETING_NOT_READY; buổi live vẫn vào được", async () => {
      const noMeeting = await newSession(zoomCohortId, 10, { meetingId: null });
      const completed = await newSession(zoomCohortId, 10, { status: "completed" });
      const cancelled = await newSession(zoomCohortId, 10, { status: "cancelled" });
      const manualProvider = await newSession(zoomCohortId, 10, { provider: "google_meet" });
      const live = await newSession(zoomCohortId, 10, { status: "live" });
      for (const s of [noMeeting, completed, cancelled, manualProvider]) {
        const response = await hostToken("admin", s.id);
        expect(response.status).toBe(409);
        expect(response.json.error?.code).toBe("ZOOM_MEETING_NOT_READY");
      }
      expect((await hostToken("admin", live.id)).status).toBe(200);
    });

    test("trước 30′ và sau giờ kết thúc ⇒ 409 ZOOM_OUTSIDE_WINDOW qua HTTP", async () => {
      const early = await newSession(zoomCohortId, 3 * 60);
      const ended = await newSession(zoomCohortId, -4 * 60, { duration: 60 });
      for (const s of [early, ended]) {
        for (const call of [hostToken, hostKey]) {
          const response = await call("admin", s.id);
          expect(response.status).toBe(409);
          expect(response.json.error?.code).toBe("ZOOM_OUTSIDE_WINDOW");
        }
      }
      expect(zoom.calls).toEqual([]);
    });

    test("biên khung giờ đúng từng mili giây: [giờ buổi − 30′, giờ buổi + thời lượng], kín hai đầu", async () => {
      const s = await newSession(zoomCohortId, 24 * 60, { duration: 90 });
      const admin = actor("admin", ["academic_admin"]);
      const opens = s.startsAt.getTime() - 30 * MINUTE;
      const closes = s.startsAt.getTime() + 90 * MINUTE;
      const code = async (nowMs: number, call: "token" | "key"): Promise<string> => {
        try {
          if (call === "token") await service.issueHostToken(BigInt(s.id), admin, new Date(nowMs));
          else await service.getHostKey(BigInt(s.id), admin, new Date(nowMs));
          return "OK";
        } catch (error) {
          return (error as { code?: string }).code ?? "?";
        }
      };
      for (const call of ["token", "key"] as const) {
        expect(await code(opens - 1, call)).toBe("ZOOM_OUTSIDE_WINDOW");
        expect(await code(opens - MINUTE, call)).toBe("ZOOM_OUTSIDE_WINDOW");
        expect(await code(opens, call)).toBe("OK");
        expect(await code(opens + MINUTE, call)).toBe("OK");
        expect(await code(s.startsAt.getTime(), call)).toBe("OK");
        expect(await code(closes, call)).toBe("OK");
        expect(await code(closes + 1, call)).toBe("ZOOM_OUTSIDE_WINDOW");
        expect(await code(closes + MINUTE, call)).toBe("ZOOM_OUTSIDE_WINDOW");
      }
    });

    test.each([
      ["ZOOM_HOST_USER_ID"],
      ["ZOOM_SDK_KEY"],
      ["ZOOM_SDK_SECRET"],
      ["ZOOM_ACCOUNT_ID"],
      ["ZOOM_CLIENT_ID"],
      ["ZOOM_CLIENT_SECRET"],
    ])("thiếu %s ⇒ 503, không lộ chi tiết, Zoom không bị gọi", async (key) => {
      const s = await newSession(zoomCohortId, 10);
      const saved = process.env[key];
      process.env[key] = "   ";
      try {
        const response = await hostToken("admin", s.id);
        expect(response.status).toBe(503);
        expect(response.json.error?.code).toBe("SERVICE_UNAVAILABLE");
        expect(JSON.stringify(response.json)).not.toContain(key);
        expect(zoom.calls).toEqual([]);
      } finally {
        process.env[key] = saved;
      }
    });

    test("Zoom trả lỗi 5xx ⇒ 503 UPSTREAM_UNAVAILABLE, chữ tự do của Zoom không lọt vào response hay log", async () => {
      const s = await newSession(zoomCohortId, 10);
      zoom.failTokenEndpoint = true;
      const response = await hostToken("admin", s.id);
      expect(response.status).toBe(503);
      expect(response.json.error?.code).toBe("UPSTREAM_UNAVAILABLE");
      expect(JSON.stringify(response.json)).not.toContain("ZAK-LEAK-IN-ERROR-BODY");
      expect(capturedLogs.join("\n")).not.toContain("ZAK-LEAK-IN-ERROR-BODY");
    });
  });

  describe("host-key", () => {
    test("trả host key cho staff buổi, no-store; thiếu ZOOM_HOST_KEY ⇒ 503", async () => {
      const s = await newSession(zoomCohortId, 10);
      await staff(s.id, zoomCohortId, "lead", "lead");
      const ok = await hostKey("lead", s.id);
      expect(ok.status).toBe(200);
      expect(ok.headers.get("cache-control")).toBe("no-store");
      expect(ok.json.data).toEqual({ hostKey: ZOOM_ENV.ZOOM_HOST_KEY });
      process.env.ZOOM_HOST_KEY = "";
      const missing = await hostKey("lead", s.id);
      expect(missing.status).toBe(503);
      expect(JSON.stringify(missing.json)).not.toContain(ZOOM_ENV.ZOOM_HOST_KEY);
      expect(zoom.calls).toEqual([]);
    });
  });

  describe("host-state", () => {
    test("enabled theo zoom_auto + meeting, kèm khung giờ; không trả bí mật", async () => {
      const s = await newSession(zoomCohortId, 24 * 60, { duration: 60 });
      const response = await hostState("admin", s.id);
      expect(response.status).toBe(200);
      expect(response.json.data).toEqual({
        enabled: true,
        opensAt: new Date(s.startsAt.getTime() - 30 * MINUTE).toISOString(),
        closesAt: new Date(s.startsAt.getTime() + 60 * MINUTE).toISOString(),
        mode: "host",
      });
      expect(zoom.calls).toEqual([]);
    });
  });

  describe("presence", () => {
    test("người đã khớp hiện tên học viên trong LMS; chưa khớp nằm riêng, kể cả khi tên hiển thị trùng tên học viên", async () => {
      const s = await newSession(zoomCohortId, 10);
      await staff(s.id, zoomCohortId, "lead", "lead");
      await user("presence-student", null, "Học Viên Đăng Nhập");
      const enrollmentId = await enroll("presence-student", zoomCohortId);
      const t0 = new Date(Date.now() - 20 * MINUTE);
      await interval(s.id, "p-student-1", { enrollmentId, displayName: "iPhone của Hưng", joinAt: t0, leaveAt: new Date(t0.getTime() + 5 * MINUTE) });
      await interval(s.id, "p-student-1", { enrollmentId, displayName: "iPhone của Hưng", joinAt: new Date(t0.getTime() + 8 * MINUTE) });
      await interval(s.id, "p-stranger", { displayName: "Học Viên Đăng Nhập", joinAt: new Date(t0.getTime() + 2 * MINUTE) });
      await interval(s.id, "p-gone", { displayName: "Khách đã rời", joinAt: t0, leaveAt: new Date(t0.getTime() + MINUTE) });
      await interval(s.id, "p-report", { displayName: "Dòng từ report", joinAt: t0, source: "report" });

      const response = await presence("lead", s.id);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.json.data).toEqual({
        inRoomCount: 2,
        participants: [{ enrollmentId, hoTen: "Học Viên Đăng Nhập", inRoom: true, firstJoinAt: t0.toISOString() }],
        staff: [],
        unmatched: [
          { displayName: "Khách đã rời", inRoom: false, firstJoinAt: t0.toISOString() },
          { displayName: "Học Viên Đăng Nhập", inRoom: true, firstJoinAt: new Date(t0.getTime() + 2 * MINUTE).toISOString() },
        ],
      });
      expect(JSON.stringify(response.json)).not.toContain("iPhone của Hưng");
      expect(JSON.stringify(response.json)).not.toContain("Dòng từ report");
    });

    test("buổi chưa có ai vào ⇒ danh sách rỗng; không cần trong khung giờ", async () => {
      const s = await newSession(zoomCohortId, -5 * 60, { duration: 60, status: "completed" });
      const response = await presence("admin", s.id);
      expect(response.status).toBe(200);
      expect(response.json.data).toEqual({ inRoomCount: 0, participants: [], staff: [], unmatched: [] });
    });
  });

  describe("log", () => {
    test("chỉ ghi enum kết quả và id buổi: không có ZAK, chữ ký, mật khẩu phòng, host key, tên hay email", async () => {
      const s = await newSession(zoomCohortId, 10);
      const token = (await hostToken("admin", s.id)).json.data!;
      await hostKey("admin", s.id);
      await hostToken("student", s.id);
      const early = await newSession(zoomCohortId, 5 * 60);
      await hostToken("admin", early.id);

      const logs = capturedLogs.join("\n");
      expect(logs).toContain(`op=host_token outcome=issued session=${s.id}`);
      expect(logs).toContain(`op=host_key outcome=issued session=${s.id}`);
      expect(logs).toContain(`op=host_token outcome=outside_window session=${early.id}`);
      for (const secret of [String(token.zak), String(token.signature), ROOM_PASSCODE, ZOOM_ENV.ZOOM_HOST_KEY, ZOOM_ENV.ZOOM_SDK_SECRET, ZOOM_ENV.ZOOM_CLIENT_SECRET, "s2s-token", "Giảng viên", `zh-admin-${suffix}`]) {
        expect(logs).not.toContain(secret);
      }
      for (const line of capturedLogs.filter((entry) => entry.includes("op="))) {
        expect(line).toMatch(/^op=(host_token|host_key|host_state|presence) outcome=(issued|forbidden|not_found|not_ready|outside_window|not_configured|zoom_error) session=\d+( ZoomHostService)?$/);
      }
    });
  });
});
