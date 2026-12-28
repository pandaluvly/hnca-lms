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
import { ZoomJoinController } from "./zoom-join.controller";
import { ZoomJoinRepository } from "./zoom-join.repository";
import { ZoomJoinService } from "./zoom-join.service";
import { ZOOM_HOST_FETCH, ZoomRuntime } from "./zoom-runtime";
import { staffCustomerKey } from "./zoom-staff-key";

/**
 * Vào phòng Zoom bằng trang web với quyền người tham gia (`.ai/DC-zoom-t6-vao-hoc-web.md`): HTTP + PostgreSQL thật.
 * Ứng dụng nối DB bằng role hẹp `hnca_api_user`; fixture và kiểm tra đi qua kết nối chủ sở hữu. Zoom là `fetch` giả
 * ghi lại mọi lời gọi.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const API_DATABASE_URL = process.env.TEST_HNCA_API_USER_URL;
const COOKIE = "hnca-zoom-join-session";
const sessions = new Map<string, VerifiedSession>();
const fakeAuth = { $context: Promise.resolve({ authCookies: { sessionToken: { name: COOKIE } } }) };
const fakeVerifier: SessionVerifierPort = { verifySession: async (token) => sessions.get(token) ?? null };

function assertTestDatabase(url: string | undefined): asserts url is string {
  const name = /\/([^/?]+)(?:\?.*)?$/.exec(url ?? "")?.[1];
  if (!name || name === "hnca" || !name.toLowerCase().includes("test")) throw new Error("zoom-join integration requires explicitly named test databases.");
}
if (!DATABASE_URL || !API_DATABASE_URL) throw new Error("zoom-join integration requires DATABASE_URL and TEST_HNCA_API_USER_URL.");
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

const ROOM_PASSCODE = "zoom-pass-5a17";
const DB_PASSCODE = "db-pass-3c92";

interface FakeZoom {
  calls: Array<{ method: string; url: URL; body: string | undefined }>;
  registrantCounter: number;
  /** Độ trễ giả lập của lời gọi tạo registrant, để các lời gọi cùng lúc chắc chắn chồng lên nhau. */
  registrantDelayMs: number;
}
const zoom: FakeZoom = { calls: [], registrantCounter: 0, registrantDelayMs: 0 };
const zoomApiCalls = () => zoom.calls.filter((call) => call.url.hostname === "api.zoom.us");
const registrantCalls = () => zoomApiCalls().filter((call) => call.url.pathname.endsWith("/batch_registrants"));

const fakeFetch: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  const body = typeof init?.body === "string" ? init.body : undefined;
  zoom.calls.push({ method, url, body });
  const json = (status: number, payload: unknown) => new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
  if (url.hostname === "zoom.us") return json(200, { access_token: "s2s-token", token_type: "bearer", expires_in: 3600 });
  const registrants = /^\/v2\/meetings\/(\d+)\/batch_registrants$/.exec(url.pathname);
  if (registrants && method === "POST") {
    if (zoom.registrantDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, zoom.registrantDelayMs));
    const parsed = JSON.parse(body ?? "{}") as { registrants: Array<{ email: string }> };
    return json(200, {
      registrants: parsed.registrants.map((r) => {
        zoom.registrantCounter += 1;
        return {
          email: r.email,
          registrant_id: `staff-reg-${suffix}-${zoom.registrantCounter}`,
          join_url: `https://us02web.zoom.us/w/${registrants[1]}?tk=STAFF-TK-${suffix}-${zoom.registrantCounter}&pwd=enc`,
        };
      }),
    });
  }
  if (/^\/v2\/meetings\/\d+$/.test(url.pathname)) {
    return json(200, { id: Number(url.pathname.split("/").pop()), uuid: "uuid-1", topic: "Buổi học", password: ROOM_PASSCODE });
  }
  return json(404, { code: 3001 });
};

const capturedLogs: string[] = [];
const captureArgs = (...args: unknown[]): void => {
  capturedLogs.push(args.map((a) => (typeof a === "string" ? a : a instanceof Error ? `${a.message}\n${a.stack}` : JSON.stringify(a))).join(" "));
};
const capturingLogger: LoggerService = { log: captureArgs, error: captureArgs, warn: captureArgs, debug: captureArgs, verbose: captureArgs, fatal: captureArgs };

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), PrismaModule, UsersModule],
  controllers: [ZoomHostController, ZoomJoinController],
  providers: [
    AuthGuard, RbacGuard, AuthService, ZoomRuntime, ZoomHostRepository, ZoomHostService, ZoomJoinRepository, ZoomJoinService,
    { provide: ZOOM_HOST_FETCH, useValue: fakeFetch },
    { provide: HNCA_AUTH, useValue: fakeAuth },
    { provide: SESSION_VERIFIER_PORT, useValue: fakeVerifier },
  ],
})
class ZoomJoinHarnessModule {}

type Json = { success?: boolean; data?: Record<string, unknown>; error?: { code?: string; message?: string } };

const tkUrl = (meetingId: string, tk: string) => `https://us02web.zoom.us/w/${meetingId}?tk=${tk}&pwd=enc-${tk}`;

describe("Vào phòng Zoom bằng trang web (người tham gia) — HTTP + PostgreSQL thật as hnca_api_user", () => {
  let app: INestApplication;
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
  const enrollmentOf: Record<string, string> = {};
  let courseId = "";
  let versionId = "";
  let lessonSeq = 0;
  let zoomCohortId = "";
  let otherCohortId = "";
  let plainCohortId = "";

  async function query<T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<T[]> {
    return (await db.query<T>(text, values)).rows;
  }
  async function user(label: string, role: string | null, hoTen: string, email: string | undefined = undefined): Promise<string> {
    const authUserId = role ? `auth-zj-${label}-${suffix}` : null;
    const mail = email === undefined ? `zj-${label}-${suffix}@example.test` : email;
    const id = (await query<{ id: string }>(
      "INSERT INTO he_thong.nguoi_dung (email, ho_ten, auth_user_id) VALUES ($1, $2, $3) RETURNING id",
      [mail, hoTen, authUserId],
    ))[0]!.id;
    ids.users.push(id);
    userIds[label] = id;
    if (role && authUserId) {
      await query("INSERT INTO he_thong.user_roles (user_id, role) VALUES ($1, $2)", [id, role]);
      const token = `zj-${label}-${suffix}`;
      tokens[label] = token;
      sessions.set(token, { authUserId, verifiedEmail: mail === "" ? `zj-${label}-${suffix}@example.test` : mail });
    }
    return id;
  }
  async function cohort(label: string, zoomAuto: boolean): Promise<string> {
    const id = (await query<{ id: string }>(
      "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, status, zoom_auto) VALUES ($1, $2, $3, $4, current_date, 'in_progress', $5) RETURNING id",
      [courseId, versionId, `ZJ-${label}-${suffix}`, `Lớp ${label}`, zoomAuto],
    ))[0]!.id;
    ids.cohorts.push(id);
    return id;
  }
  async function newSession(
    cohortId: string,
    startOffsetMinutes: number,
    options: { duration?: number; meetingId?: string | null; provider?: string | null; status?: string; released?: boolean; passcode?: string | null; lessonId?: string } = {},
  ): Promise<{ id: string; meetingId: string | null; startsAt: Date }> {
    lessonSeq += 1;
    const lessonId =
      options.lessonId ??
      (await query<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, $2, $3) RETURNING id", [versionId, lessonSeq, `Bài ${lessonSeq}`]))[0]!.id;
    if (options.lessonId === undefined) ids.lessons.push(lessonId);
    const duration = options.duration ?? 120;
    const startsAt = new Date(Date.now() + startOffsetMinutes * MINUTE);
    const meetingId = options.meetingId === undefined ? String(82_000_000_000 + lessonSeq) : options.meetingId;
    const released = options.released ?? true;
    const id = (await query<{ id: string }>(
      `INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, calendar_event_uid, meeting_id, meeting_provider, status, release_policy, released_at, meeting_passcode)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'scheduled', $9, $10) RETURNING id`,
      [
        cohortId, lessonId, startsAt, duration, `zj-${lessonSeq}-${suffix}`, meetingId,
        options.provider === undefined ? (meetingId === null ? null : "zoom") : options.provider, options.status ?? "scheduled",
        released ? new Date(Date.now() - 5 * MINUTE) : null, options.passcode === undefined ? null : options.passcode,
      ],
    ))[0]!.id;
    ids.sessions.push(id);
    return { id, meetingId, startsAt };
  }
  async function staff(sessionId: string, cohortId: string, label: string, role: "lead" | "assistant" | "technician"): Promise<void> {
    await query("INSERT INTO lop_hoc.trainer_assignments (trainer_id, cohort_id, role) VALUES ($1, $2, 'lead_trainer') ON CONFLICT DO NOTHING", [userIds[label], cohortId]);
    await query("INSERT INTO lop_hoc.session_staff (cohort_session_id, user_id, role, assigned_by) VALUES ($1, $2, $3, $4)", [sessionId, userIds[label], role, userIds.admin]);
  }
  async function enroll(label: string, cohortId: string, status = "active"): Promise<string> {
    const id = (await query<{ id: string }>(
      "INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, $3, now()) RETURNING id",
      [userIds[label], cohortId, status],
    ))[0]!.id;
    ids.enrollments.push(id);
    enrollmentOf[`${label}:${cohortId}`] = id;
    return id;
  }
  async function registrant(sessionId: string, enrollmentId: string, joinUrl: string | null, status = "created"): Promise<void> {
    await query(
      "INSERT INTO lop_hoc.zoom_registrants (cohort_session_id, enrollment_id, registrant_id, join_url, status) VALUES ($1, $2, $3, $4, $5)",
      [sessionId, enrollmentId, joinUrl === null ? null : `reg-${suffix}-${sessionId}-${enrollmentId}`, joinUrl, status],
    );
  }
  async function request(label: string | null, method: string, path: string): Promise<{ status: number; json: Json; headers: Headers }> {
    const response = await fetch(`${baseUrl}/v1${path}`, { method, headers: label ? { Cookie: `${COOKIE}=${tokens[label]}` } : {} });
    return { status: response.status, json: (await response.json()) as Json, headers: response.headers };
  }
  const learnerJoin = (label: string | null, sessionId: string) => request(label, "POST", `/me/cohort-sessions/${sessionId}/join-token`);
  const staffJoin = (label: string | null, sessionId: string) => request(label, "POST", `/cohort-sessions/${sessionId}/staff-join-token`);
  const candidates = (label: string | null, sessionId: string) => request(label, "GET", `/cohort-sessions/${sessionId}/cohost-candidates`);
  const presence = (label: string | null, sessionId: string) => request(label, "GET", `/cohort-sessions/${sessionId}/presence`);
  const hostToken = (label: string | null, sessionId: string) => request(label, "POST", `/cohort-sessions/${sessionId}/host-token`);

  function claimsOf(signature: unknown): Record<string, number | string> {
    return JSON.parse(Buffer.from(String(signature).split(".")[1]!, "base64url").toString()) as Record<string, number | string>;
  }

  beforeAll(async () => {
    savedEnv = new Map([...Object.keys(ZOOM_ENV), "DATABASE_URL"].map((key) => [key, process.env[key]]));
    Object.assign(process.env, ZOOM_ENV);
    for (const method of ["log", "info", "warn", "error", "debug"] as const) consoleSpies.push(jest.spyOn(console, method).mockImplementation(captureArgs));
    db = new Client({ connectionString: DATABASE_URL });
    await db.connect();
    courseId = (await query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Khoá vào học') RETURNING id", [`zj-course-${suffix}`]))[0]!.id;
    ids.courses.push(courseId);
    versionId = (await query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'ZJ v1') RETURNING id", [courseId, `zj-${suffix}`]))[0]!.id;
    ids.versions.push(versionId);

    await user("admin", "academic_admin", "Quản trị");
    await user("lead", "trainer", "Giảng viên Chính");
    await user("leadB", "trainer", "Giảng viên Hai");
    await user("assistant", "trainer", "Nguyễn Văn Trợ Giảng");
    await user("technician", "mentor", "Kỹ Thuật");
    await user("noemail", "trainer", "Không Email", "");
    await user("studentA", "student", "Học Viên A");
    await user("studentB", "student", "Học Viên B");
    await user("suspended", "student", "Học Viên Tạm Khoá");
    await user("outsider", "student", "Người Ngoài Lớp");
    await user("hocbu", "student", "Học Viên Học Bù");
    zoomCohortId = await cohort("zoom", true);
    otherCohortId = await cohort("other", true);
    plainCohortId = await cohort("plain", false);
    await enroll("studentA", zoomCohortId);
    await enroll("studentB", zoomCohortId);
    await enroll("suspended", zoomCohortId, "suspended");
    await enroll("hocbu", otherCohortId);
    await enroll("studentA", plainCohortId);

    const saved = process.env.DATABASE_URL;
    process.env.DATABASE_URL = API_DATABASE_URL;
    try {
      const moduleRef = await Test.createTestingModule({ imports: [ZoomJoinHarnessModule] }).compile();
      app = moduleRef.createNestApplication();
    } finally { process.env.DATABASE_URL = saved; }
    app.useGlobalFilters(new HncaExceptionFilter());
    app.useLogger(capturingLogger);
    app.setGlobalPrefix("v1");
    await app.listen(0);
    const address = app.getHttpServer().address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : address}`;
  });

  beforeEach(() => {
    zoom.calls = [];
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
      await query("DELETE FROM lop_hoc.zoom_staff_registrants WHERE cohort_session_id = ANY($1::bigint[])", [ids.sessions]);
      await query("DELETE FROM lop_hoc.zoom_registrants WHERE cohort_session_id = ANY($1::bigint[])", [ids.sessions]);
      await query("DELETE FROM lop_hoc.hoc_bu WHERE buoi_bu_id = ANY($1::bigint[]) OR buoi_goc_id = ANY($1::bigint[])", [ids.sessions]);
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

  describe("học viên: POST /me/cohort-sessions/:id/join-token", () => {
    test("mỗi học viên nhận tk từ registrant CỦA CHÍNH MÌNH, không bao giờ của người khác; chữ ký role 0; no-store", async () => {
      const s = await newSession(zoomCohortId, 10, { passcode: DB_PASSCODE });
      await registrant(s.id, enrollmentOf[`studentA:${zoomCohortId}`]!, tkUrl(s.meetingId!, "TK-A-SECRET"));
      await registrant(s.id, enrollmentOf[`studentB:${zoomCohortId}`]!, tkUrl(s.meetingId!, "TK-B-SECRET"));
      const before = Date.now();
      const a = await learnerJoin("studentA", s.id);
      const b = await learnerJoin("studentB", s.id);

      expect(a.status).toBe(200);
      expect(a.headers.get("cache-control")).toBe("no-store");
      expect(a.json.data).toMatchObject({
        meetingNumber: s.meetingId, password: DB_PASSCODE, tk: "TK-A-SECRET", sdkKey: ZOOM_ENV.ZOOM_SDK_KEY,
        userName: "Học Viên A", userEmail: `zj-studentA-${suffix}@example.test`,
      });
      expect(b.json.data).toMatchObject({ tk: "TK-B-SECRET", userName: "Học Viên B" });
      expect(JSON.stringify(a.json)).not.toContain("TK-B-SECRET");
      expect(JSON.stringify(b.json)).not.toContain("TK-A-SECRET");
      expect(JSON.stringify(a.json)).not.toContain("zak");
      expect(a.json.data).not.toHaveProperty("zak");
      expect(a.json.data).not.toHaveProperty("customerKey");

      const [header, payload, mac] = String(a.json.data!.signature).split(".");
      const claims = claimsOf(a.json.data!.signature);
      expect(claims).toMatchObject({ appKey: ZOOM_ENV.ZOOM_SDK_KEY, sdkKey: ZOOM_ENV.ZOOM_SDK_KEY, mn: s.meetingId, role: 0, video_webrtc_mode: 1 });
      expect(claims.exp).toBe(claims.tokenExp);
      const nowSeconds = Math.floor(before / 1000);
      expect(Number(claims.iat)).toBeGreaterThanOrEqual(nowSeconds - 31);
      expect(Number(claims.iat)).toBeLessThanOrEqual(nowSeconds - 29);
      // Ngắn hạn: không quá 40 phút kể từ iat, khác chữ ký host (2 giờ).
      expect(Number(claims.exp) - Number(claims.iat)).toBe(40 * 60);
      expect(mac).toBe(createHmac("sha256", ZOOM_ENV.ZOOM_SDK_SECRET).update(`${header}.${payload}`).digest("base64url"));
      // Passcode có sẵn trong DB ⇒ không phải hỏi Zoom.
      expect(zoom.calls).toEqual([]);
    });

    test("buổi chưa lưu passcode ⇒ hỏi Zoom đúng một lần để lấy mật khẩu phòng", async () => {
      const s = await newSession(zoomCohortId, 10, { passcode: null });
      await registrant(s.id, enrollmentOf[`studentA:${zoomCohortId}`]!, tkUrl(s.meetingId!, "TK-A-2"));
      const response = await learnerJoin("studentA", s.id);
      expect(response.status).toBe(200);
      expect(response.json.data!.password).toBe(ROOM_PASSCODE);
      expect(zoomApiCalls().map((c) => `${c.method} ${c.url.pathname}`)).toEqual([`GET /v2/meetings/${s.meetingId}`]);
    });

    test("học viên KHÔNG có registrant của chính mình thì không nhận tk của người khác (409 ZOOM_REGISTRANT_NOT_READY)", async () => {
      const s = await newSession(zoomCohortId, 10);
      await registrant(s.id, enrollmentOf[`studentB:${zoomCohortId}`]!, tkUrl(s.meetingId!, "TK-B-ONLY"));
      const response = await learnerJoin("studentA", s.id);
      expect(response.status).toBe(409);
      expect(response.json.error?.code).toBe("ZOOM_REGISTRANT_NOT_READY");
      expect(JSON.stringify(response.json)).not.toContain("TK-B-ONLY");
    });

    test("registrant chưa tạo xong (pending), join_url thiếu tk hoặc không phải link Zoom ⇒ 409 ZOOM_REGISTRANT_NOT_READY", async () => {
      const pending = await newSession(zoomCohortId, 10);
      await registrant(pending.id, enrollmentOf[`studentA:${zoomCohortId}`]!, null, "pending");
      const noTk = await newSession(zoomCohortId, 10);
      await registrant(noTk.id, enrollmentOf[`studentA:${zoomCohortId}`]!, `https://us02web.zoom.us/w/${noTk.meetingId}?pwd=abc`);
      const foreign = await newSession(zoomCohortId, 10);
      await registrant(foreign.id, enrollmentOf[`studentA:${zoomCohortId}`]!, `https://evil.example/w/${foreign.meetingId}?tk=STOLEN`);
      const plainHttp = await newSession(zoomCohortId, 10);
      await registrant(plainHttp.id, enrollmentOf[`studentA:${zoomCohortId}`]!, `http://us02web.zoom.us/w/${plainHttp.meetingId}?tk=PLAIN`);
      for (const s of [pending, noTk, foreign, plainHttp]) {
        const response = await learnerJoin("studentA", s.id);
        expect(response.status).toBe(409);
        expect(response.json.error?.code).toBe("ZOOM_REGISTRANT_NOT_READY");
      }
    });

    test("học bù: vào bằng ghi danh gốc ở lớp khác, không có registrant của buổi bù ⇒ 409 ZOOM_REGISTRANT_NOT_READY (không phải 403)", async () => {
      const makeUp = await newSession(zoomCohortId, 10);
      const missed = await newSession(otherCohortId, -48 * 60, { status: "completed" });
      await query("INSERT INTO lop_hoc.hoc_bu (enrollment_id, buoi_goc_id, buoi_bu_id, xep_by) VALUES ($1, $2, $3, $4)", [enrollmentOf[`hocbu:${otherCohortId}`], missed.id, makeUp.id, userIds.hocbu]);
      await registrant(missed.id, enrollmentOf[`hocbu:${otherCohortId}`]!, tkUrl(missed.meetingId!, "TK-HOCBU-ORIGIN"));
      const response = await learnerJoin("hocbu", makeUp.id);
      expect(response.status).toBe(409);
      expect(response.json.error?.code).toBe("ZOOM_REGISTRANT_NOT_READY");
      expect(JSON.stringify(response.json)).not.toContain("TK-HOCBU-ORIGIN");
    });

    test("học viên chưa ghi danh lớp của buổi, buổi không tồn tại, hoặc tạm khoá (suspended) ⇒ 403 NOT_ENROLLED như nhau", async () => {
      const s = await newSession(zoomCohortId, 10);
      await registrant(s.id, enrollmentOf[`studentA:${zoomCohortId}`]!, tkUrl(s.meetingId!, "TK-A-3"));
      await registrant(s.id, enrollmentOf[`suspended:${zoomCohortId}`]!, tkUrl(s.meetingId!, "TK-SUSPENDED"));
      const outsider = await learnerJoin("outsider", s.id);
      const suspended = await learnerJoin("suspended", s.id);
      const missing = await learnerJoin("studentA", "9223372036854775000");
      // studentA ghi danh lớp "plain" nhưng buổi thuộc lớp "zoom" của studentA cũng ⇒ chỉ kiểm lớp của buổi khác.
      const otherCohortSession = await newSession(otherCohortId, 10);
      const wrongCohort = await learnerJoin("studentA", otherCohortSession.id);
      for (const response of [outsider, suspended, missing, wrongCohort]) {
        expect(response.status).toBe(403);
        expect(response.json.error?.code).toBe("NOT_ENROLLED");
      }
      expect(JSON.stringify([outsider.json, suspended.json])).not.toContain("TK-");
      expect(zoom.calls).toEqual([]);
    });

    test("chưa đăng nhập ⇒ 401; staff gọi route học viên ⇒ 403 FORBIDDEN; GET (bot xem trước) không có route ⇒ 404 và không đụng Zoom", async () => {
      const s = await newSession(zoomCohortId, 10);
      expect((await learnerJoin(null, s.id)).status).toBe(401);
      const staffCall = await learnerJoin("lead", s.id);
      expect(staffCall.status).toBe(403);
      expect(staffCall.json.error?.code).toBe("FORBIDDEN");
      const preview = await request(null, "GET", `/me/cohort-sessions/${s.id}/join-token`);
      expect(preview.status).toBe(404);
      const previewAuthed = await request("studentA", "GET", `/me/cohort-sessions/${s.id}/join-token`);
      expect(previewAuthed.status).toBe(404);
      expect(zoom.calls).toEqual([]);
    });

    test("buổi chưa mở (released_at rỗng) ⇒ 409 ZOOM_OUTSIDE_WINDOW; khoá (locked) cũng vậy", async () => {
      const closed = await newSession(zoomCohortId, 10, { released: false });
      const locked = await newSession(zoomCohortId, 10);
      await query("UPDATE lop_hoc.cohort_sessions SET release_policy = 'locked' WHERE id = $1", [locked.id]);
      for (const s of [closed, locked]) {
        await registrant(s.id, enrollmentOf[`studentA:${zoomCohortId}`]!, tkUrl(s.meetingId!, "TK-NOT-OPEN"));
        const response = await learnerJoin("studentA", s.id);
        expect(response.status).toBe(409);
        expect(response.json.error?.code).toBe("ZOOM_OUTSIDE_WINDOW");
        expect(JSON.stringify(response.json)).not.toContain("TK-NOT-OPEN");
      }
    });

    test("quá giờ kết thúc 30 phút ⇒ 409 ZOOM_OUTSIDE_WINDOW; còn trong 30 phút ân hạn vẫn vào lại được", async () => {
      const within = await newSession(zoomCohortId, -(120 + 20), { duration: 120 });
      const over = await newSession(zoomCohortId, -(120 + 40), { duration: 120 });
      for (const s of [within, over]) await registrant(s.id, enrollmentOf[`studentA:${zoomCohortId}`]!, tkUrl(s.meetingId!, "TK-GRACE"));
      expect((await learnerJoin("studentA", within.id)).status).toBe(200);
      const late = await learnerJoin("studentA", over.id);
      expect(late.status).toBe(409);
      expect(late.json.error?.code).toBe("ZOOM_OUTSIDE_WINDOW");
    });

    test("lớp chưa bật zoom_auto, buổi chưa có phòng, buổi completed/cancelled, provider khác ⇒ 409 ZOOM_MEETING_NOT_READY", async () => {
      const plain = await newSession(plainCohortId, 10);
      const noMeeting = await newSession(zoomCohortId, 10, { meetingId: null });
      const completed = await newSession(zoomCohortId, 10, { status: "completed" });
      const cancelled = await newSession(zoomCohortId, 10, { status: "cancelled" });
      const meet = await newSession(zoomCohortId, 10, { provider: "google_meet" });
      for (const s of [plain, noMeeting, completed, cancelled, meet]) {
        await registrant(s.id, enrollmentOf[`studentA:${s === plain ? plainCohortId : zoomCohortId}`]!, tkUrl(s.meetingId ?? "1", "TK-NOT-READY"));
        const response = await learnerJoin("studentA", s.id);
        expect(response.status).toBe(409);
        expect(response.json.error?.code).toBe("ZOOM_MEETING_NOT_READY");
      }
    });

    test.each([["ZOOM_SDK_KEY"], ["ZOOM_SDK_SECRET"]])("thiếu %s ⇒ 503 SERVICE_UNAVAILABLE, không lộ tên biến", async (key) => {
      const s = await newSession(zoomCohortId, 10, { passcode: DB_PASSCODE });
      await registrant(s.id, enrollmentOf[`studentA:${zoomCohortId}`]!, tkUrl(s.meetingId!, "TK-NO-ENV"));
      const saved = process.env[key];
      process.env[key] = " ";
      try {
        const response = await learnerJoin("studentA", s.id);
        expect(response.status).toBe(503);
        expect(response.json.error?.code).toBe("SERVICE_UNAVAILABLE");
        expect(JSON.stringify(response.json)).not.toContain(key);
        expect(JSON.stringify(response.json)).not.toContain("TK-NO-ENV");
      } finally {
        process.env[key] = saved;
      }
    });

    test("DB không chứa chữ ký, mật khẩu phòng Zoom hay tk của học viên ngoài chính cột join_url đã có", async () => {
      const s = await newSession(zoomCohortId, 10, { passcode: null });
      await registrant(s.id, enrollmentOf[`studentA:${zoomCohortId}`]!, tkUrl(s.meetingId!, "TK-DB-SCAN"));
      const token = (await learnerJoin("studentA", s.id)).json.data!;
      const columns = await query<{ table_schema: string; table_name: string; column_name: string }>(
        `SELECT c.table_schema, c.table_name, c.column_name
         FROM information_schema.columns c
         JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
         WHERE c.table_schema IN ('lop_hoc', 'he_thong', 'dang_ky') AND c.data_type IN ('text', 'character varying', 'json', 'jsonb')`,
      );
      const secrets = [String(token.signature), ROOM_PASSCODE];
      for (const column of columns) {
        const found = await query<{ n: number }>(
          `SELECT count(*)::int AS n FROM "${column.table_schema}"."${column.table_name}" WHERE "${column.column_name}"::text ~ ANY($1::text[])`,
          [secrets.map((secret) => secret.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))],
        );
        if (found[0]!.n > 0) throw new Error(`Bí mật xuất hiện trong ${column.table_schema}.${column.table_name}.${column.column_name}`);
      }
    });
  });

  describe("nhân sự: POST /cohort-sessions/:id/staff-join-token", () => {
    test("trợ giảng nhận tk của registrant LMS tạo cho họ, chữ ký role 0, customerKey; lần hai dùng lại registrant (Zoom chỉ gọi tạo một lần)", async () => {
      const s = await newSession(zoomCohortId, 10);
      await staff(s.id, zoomCohortId, "lead", "lead");
      await staff(s.id, zoomCohortId, "assistant", "assistant");
      const first = await staffJoin("assistant", s.id);
      expect(first.status).toBe(200);
      expect(first.headers.get("cache-control")).toBe("no-store");
      const data = first.json.data!;
      expect(String(data.tk)).toMatch(new RegExp(`^STAFF-TK-${suffix}-\\d+$`));
      expect(data).toMatchObject({ meetingNumber: s.meetingId, password: ROOM_PASSCODE, userName: "Nguyễn Văn Trợ Giảng", sdkKey: ZOOM_ENV.ZOOM_SDK_KEY });
      expect(data).not.toHaveProperty("zak");
      expect(String(data.joinUrl)).toBe(`https://us02web.zoom.us/w/${s.meetingId}?tk=${String(data.tk)}&pwd=enc`);
      expect(claimsOf(data.signature)).toMatchObject({ role: 0, mn: s.meetingId });
      expect(Number(claimsOf(data.signature).exp) - Number(claimsOf(data.signature).iat)).toBe(40 * 60);
      expect(data.customerKey).toBe(staffCustomerKey(ZOOM_ENV.ZOOM_SDK_SECRET, BigInt(s.id), BigInt(userIds.assistant!)));
      expect(String(data.customerKey).length).toBeLessThanOrEqual(36);

      const registrantBody = JSON.parse(registrantCalls()[0]!.body ?? "{}") as { auto_approve: boolean; registrants_confirmation_email: boolean; registrants: Array<Record<string, string>> };
      expect(registrantBody.registrants_confirmation_email).toBe(false);
      expect(registrantBody.registrants).toEqual([{ email: `zj-assistant-${suffix}@example.test`, first_name: "Nguyễn Văn Trợ", last_name: "Giảng" }]);

      const second = await staffJoin("assistant", s.id);
      expect(second.json.data!.tk).toBe(data.tk);
      expect(registrantCalls()).toHaveLength(1);
      const rows = await query<{ n: number }>("SELECT count(*)::int AS n FROM lop_hoc.zoom_staff_registrants WHERE cohort_session_id = $1", [s.id]);
      expect(rows[0]!.n).toBe(1);
    });

    test("hai staff-join-token cùng lúc cho một (buổi, người) ⇒ cùng tk, Zoom chỉ nhận một lần tạo, DB một dòng", async () => {
      const s = await newSession(zoomCohortId, 10);
      await staff(s.id, zoomCohortId, "assistant", "assistant");
      zoom.registrantDelayMs = 300;
      let a: Awaited<ReturnType<typeof staffJoin>>, b: typeof a, c: typeof a;
      try {
        [a, b, c] = await Promise.all([staffJoin("assistant", s.id), staffJoin("assistant", s.id), staffJoin("assistant", s.id)]);
      } finally {
        zoom.registrantDelayMs = 0;
      }
      for (const response of [a, b, c]) expect(response.status).toBe(200);
      expect(b.json.data!.tk).toBe(a.json.data!.tk);
      expect(c.json.data!.tk).toBe(a.json.data!.tk);
      expect(registrantCalls()).toHaveLength(1);
      const rows = await query<{ join_url: string }>("SELECT join_url FROM lop_hoc.zoom_staff_registrants WHERE cohort_session_id = $1", [s.id]);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.join_url).toBe(a.json.data!.joinUrl);
    });

    test("học viên đủ điều kiện bằng cả ghi danh chính và học bù: nhận link của đường có registrant, không đường nào có thì 409", async () => {
      const mainEnrollment = enrollmentOf[`studentA:${zoomCohortId}`]!;
      const originEnrollment = enrollmentOf[`studentA:${plainCohortId}`]!;
      const linkBoth = async (makeUp: { id: string }) => {
        const missed = await newSession(plainCohortId, -48 * 60, { status: "completed" });
        await query("INSERT INTO lop_hoc.hoc_bu (enrollment_id, buoi_goc_id, buoi_bu_id, xep_by) VALUES ($1, $2, $3, $4)", [originEnrollment, missed.id, makeUp.id, userIds.admin]);
      };
      const onlyMain = await newSession(zoomCohortId, 10);
      await linkBoth(onlyMain);
      await registrant(onlyMain.id, mainEnrollment, tkUrl(onlyMain.meetingId!, "TK-MAIN"));
      expect((await learnerJoin("studentA", onlyMain.id)).json.data!.tk).toBe("TK-MAIN");

      const onlyOrigin = await newSession(zoomCohortId, 10);
      await linkBoth(onlyOrigin);
      await registrant(onlyOrigin.id, originEnrollment, tkUrl(onlyOrigin.meetingId!, "TK-ORIGIN"));
      expect((await learnerJoin("studentA", onlyOrigin.id)).json.data!.tk).toBe("TK-ORIGIN");

      const neither = await newSession(zoomCohortId, 10);
      await linkBoth(neither);
      const none = await learnerJoin("studentA", neither.id);
      expect(none.status).toBe(409);
      expect(none.json.error?.code).toBe("ZOOM_REGISTRANT_NOT_READY");
    });

    test("registrant đã lưu thuộc phòng cũ (meeting_id khác) ⇒ tạo lại và ghi đè, không dùng tk cũ", async () => {
      const s = await newSession(zoomCohortId, 10);
      await staff(s.id, zoomCohortId, "technician", "technician");
      await query(
        "INSERT INTO lop_hoc.zoom_staff_registrants (cohort_session_id, user_id, meeting_id, registrant_id, join_url) VALUES ($1, $2, '1111', 'old-reg', 'https://us02web.zoom.us/w/1111?tk=OLD-TK')",
        [s.id, userIds.technician],
      );
      const response = await staffJoin("technician", s.id);
      expect(response.status).toBe(200);
      expect(response.json.data!.tk).not.toBe("OLD-TK");
      const rows = await query<{ meeting_id: string; registrant_id: string }>("SELECT meeting_id, registrant_id FROM lop_hoc.zoom_staff_registrants WHERE cohort_session_id = $1", [s.id]);
      expect(rows).toEqual([{ meeting_id: s.meetingId, registrant_id: expect.stringContaining("staff-reg-") }]);
    });

    test("giảng viên chính, admin chưa được phân công, staff buổi khác, học viên ⇒ không nhận token nhân sự", async () => {
      const s = await newSession(zoomCohortId, 10);
      const other = await newSession(zoomCohortId, 10);
      await staff(s.id, zoomCohortId, "lead", "lead");
      await staff(other.id, zoomCohortId, "assistant", "assistant");
      for (const label of ["lead", "admin", "assistant"]) {
        const response = await staffJoin(label, s.id);
        expect(response.status).toBe(403);
        expect(response.json.error?.code).toBe("NOT_ASSIGNED");
      }
      const learner = await staffJoin("studentA", s.id);
      expect(learner.status).toBe(403);
      expect(learner.json.error?.code).toBe("FORBIDDEN");
      expect((await staffJoin(null, s.id)).status).toBe(401);
      expect((await staffJoin("admin", "9223372036854775000")).json.error?.code).toBe("SESSION_NOT_FOUND");
      expect(zoom.calls).toEqual([]);
    });

    test("ngoài khung [−30′, hết giờ], buổi chưa sẵn sàng, tài khoản thiếu email ⇒ 409 đúng mã; Zoom không bị gọi", async () => {
      const early = await newSession(zoomCohortId, 3 * 60);
      const ended = await newSession(zoomCohortId, -4 * 60, { duration: 60 });
      const plain = await newSession(plainCohortId, 10);
      const mail = await newSession(zoomCohortId, 10);
      for (const s of [early, ended]) await staff(s.id, zoomCohortId, "assistant", "assistant");
      await staff(plain.id, plainCohortId, "assistant", "assistant");
      await staff(mail.id, zoomCohortId, "noemail", "assistant");
      for (const s of [early, ended]) expect((await staffJoin("assistant", s.id)).json.error?.code).toBe("ZOOM_OUTSIDE_WINDOW");
      expect((await staffJoin("assistant", plain.id)).json.error?.code).toBe("ZOOM_MEETING_NOT_READY");
      const noEmail = await staffJoin("noemail", mail.id);
      expect(noEmail.status).toBe(409);
      expect(noEmail.json.error?.code).toBe("ZOOM_REGISTRANT_NOT_READY");
      expect(zoom.calls).toEqual([]);
    });

    test("thiếu cấu hình ⇒ 503", async () => {
      const s = await newSession(zoomCohortId, 10);
      await staff(s.id, zoomCohortId, "assistant", "assistant");
      const saved = process.env.ZOOM_CLIENT_SECRET;
      process.env.ZOOM_CLIENT_SECRET = "";
      try {
        const response = await staffJoin("assistant", s.id);
        expect(response.status).toBe(503);
        expect(response.json.error?.code).toBe("SERVICE_UNAVAILABLE");
      } finally {
        process.env.ZOOM_CLIENT_SECRET = saved;
      }
    });
  });

  describe("resolveStaffPersonalJoinUrl (cho nhắc lịch người đứng lớp)", () => {
    test("trả link riêng của trợ giảng/kỹ thuật viên, dùng chung registrant với đường web; không áp dụng ⇒ null", async () => {
      const s = await newSession(zoomCohortId, 20);
      await staff(s.id, zoomCohortId, "lead", "lead");
      await staff(s.id, zoomCohortId, "assistant", "assistant");
      const joinService = app.get(ZoomJoinService);
      const url = await joinService.resolveStaffPersonalJoinUrl(BigInt(s.id), BigInt(userIds.assistant!));
      expect(url).toMatch(new RegExp(`^https://us02web\\.zoom\\.us/w/${s.meetingId}\\?tk=STAFF-TK-`));
      const web = await staffJoin("assistant", s.id);
      expect(web.json.data!.joinUrl).toBe(url);
      expect(registrantCalls()).toHaveLength(1);
      expect(await joinService.resolveStaffPersonalJoinUrl(BigInt(s.id), BigInt(userIds.lead!))).toBeNull();
      expect(await joinService.resolveStaffPersonalJoinUrl(BigInt(s.id), BigInt(userIds.studentA!))).toBeNull();
      const plain = await newSession(plainCohortId, 90);
      await staff(plain.id, plainCohortId, "assistant", "assistant");
      expect(await joinService.resolveStaffPersonalJoinUrl(BigInt(plain.id), BigInt(userIds.assistant!))).toBeNull();
    });
  });

  describe("cohost-candidates: GET /cohort-sessions/:id/cohost-candidates", () => {
    test("giảng viên chính nhận mã của trợ giảng và kỹ thuật viên, trùng mã họ nhận khi vào phòng; mã khác nhau giữa người và giữa buổi", async () => {
      const s = await newSession(zoomCohortId, 10);
      const t = await newSession(zoomCohortId, 10);
      await staff(s.id, zoomCohortId, "lead", "lead");
      await staff(s.id, zoomCohortId, "assistant", "assistant");
      await staff(s.id, zoomCohortId, "technician", "technician");
      await staff(t.id, zoomCohortId, "assistant", "assistant");
      const callsBefore = zoom.calls.length;
      const response = await candidates("lead", s.id);
      expect(zoom.calls.length).toBe(callsBefore);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const list = response.json.data!.candidates as Array<{ customerKey: string; hoTen: string; role: string }>;
      expect(list.map((c) => [c.hoTen, c.role])).toEqual([["Nguyễn Văn Trợ Giảng", "assistant"], ["Kỹ Thuật", "technician"]]);
      const joinKey = (await staffJoin("assistant", s.id)).json.data!.customerKey;
      expect(list[0]!.customerKey).toBe(joinKey);
      expect(new Set(list.map((c) => c.customerKey)).size).toBe(2);
      const otherSessionKey = (await candidates("admin", t.id)).json.data!.candidates as Array<{ customerKey: string }>;
      expect(otherSessionKey[0]!.customerKey).not.toBe(list[0]!.customerKey);
      expect(JSON.stringify(response.json)).not.toContain(ZOOM_ENV.ZOOM_SDK_SECRET);
    });

    test("trợ giảng/kỹ thuật viên ⇒ 403 ZOOM_HOST_LEAD_ONLY; staff buổi khác ⇒ 403 NOT_ASSIGNED; học viên ⇒ 403; admin ⇒ 200", async () => {
      const s = await newSession(zoomCohortId, 10);
      await staff(s.id, zoomCohortId, "lead", "lead");
      await staff(s.id, zoomCohortId, "assistant", "assistant");
      await staff(s.id, zoomCohortId, "technician", "technician");
      for (const label of ["assistant", "technician"]) {
        const response = await candidates(label, s.id);
        expect(response.status).toBe(403);
        expect(response.json.error?.code).toBe("ZOOM_HOST_LEAD_ONLY");
      }
      expect((await candidates("leadB", s.id)).json.error?.code).toBe("NOT_ASSIGNED");
      expect((await candidates("studentA", s.id)).status).toBe(403);
      expect((await candidates(null, s.id)).status).toBe(401);
      expect((await candidates("admin", s.id)).status).toBe(200);
    });

    test("ngoài khung giờ ⇒ 409; buổi chưa sẵn sàng ⇒ 409", async () => {
      const early = await newSession(zoomCohortId, 3 * 60);
      const plain = await newSession(plainCohortId, 10);
      expect((await candidates("admin", early.id)).json.error?.code).toBe("ZOOM_OUTSIDE_WINDOW");
      expect((await candidates("admin", plain.id)).json.error?.code).toBe("ZOOM_MEETING_NOT_READY");
    });
  });

  describe("host-token chỉ cho giảng viên chính và admin", () => {
    test("trợ giảng không lấy được ZAK: Zoom không bị gọi", async () => {
      const s = await newSession(zoomCohortId, 10);
      await staff(s.id, zoomCohortId, "assistant", "assistant");
      const response = await hostToken("assistant", s.id);
      expect(response.status).toBe(403);
      expect(response.json.error?.code).toBe("ZOOM_HOST_LEAD_ONLY");
      expect(zoom.calls).toEqual([]);
    });
  });

  describe("presence tách nhân sự khỏi người chưa khớp", () => {
    test("khoảng có registrant_id của nhân sự hiện ở staff (kèm vai), không nằm trong unmatched", async () => {
      const s = await newSession(zoomCohortId, 10);
      await staff(s.id, zoomCohortId, "lead", "lead");
      await staff(s.id, zoomCohortId, "assistant", "assistant");
      await staff(s.id, zoomCohortId, "technician", "technician");
      await staffJoin("assistant", s.id);
      await staffJoin("technician", s.id);
      const registrantId = (await query<{ registrant_id: string }>("SELECT registrant_id FROM lop_hoc.zoom_staff_registrants WHERE cohort_session_id = $1 AND user_id = $2", [s.id, userIds.assistant]))[0]!.registrant_id;
      const techRegistrantId = (await query<{ registrant_id: string }>("SELECT registrant_id FROM lop_hoc.zoom_staff_registrants WHERE cohort_session_id = $1 AND user_id = $2", [s.id, userIds.technician]))[0]!.registrant_id;
      const joinAt = new Date(Date.now() - 5 * MINUTE);
      const techJoinAt = new Date(Date.now() - 4 * MINUTE);
      await query(
        "INSERT INTO lop_hoc.zoom_participant_intervals (cohort_session_id, meeting_uuid, registrant_id, participant_key, display_name, join_at, leave_at, source) VALUES ($1, 'uuid-x', $2, 'p-tech', 'Kỹ thuật', $3, $4, 'webhook')",
        [s.id, techRegistrantId, techJoinAt, new Date(Date.now() - 2 * MINUTE)],
      );
      await query(
        "INSERT INTO lop_hoc.zoom_participant_intervals (cohort_session_id, meeting_uuid, registrant_id, participant_key, display_name, join_at, source) VALUES ($1, 'uuid-x', $2, 'p-staff', 'Tên tự đặt', $3, 'webhook')",
        [s.id, registrantId, joinAt],
      );
      await query(
        "INSERT INTO lop_hoc.zoom_participant_intervals (cohort_session_id, meeting_uuid, registrant_id, participant_key, display_name, join_at, source) VALUES ($1, 'uuid-x', 'registrant-la', 'p-stranger', 'Khách', $2, 'webhook')",
        [s.id, joinAt],
      );
      const response = await presence("lead", s.id);
      expect(response.status).toBe(200);
      expect(response.json.data).toEqual({
        inRoomCount: 2,
        participants: [],
        staff: [
          { participantKey: "p-staff", customerKey: staffCustomerKey(ZOOM_ENV.ZOOM_SDK_SECRET, BigInt(s.id), BigInt(userIds.assistant!)), hoTen: "Nguyễn Văn Trợ Giảng", role: "assistant", inRoom: true, firstJoinAt: joinAt.toISOString() },
          { participantKey: "p-tech", customerKey: staffCustomerKey(ZOOM_ENV.ZOOM_SDK_SECRET, BigInt(s.id), BigInt(userIds.technician!)), hoTen: "Kỹ Thuật", role: "technician", inRoom: false, firstJoinAt: techJoinAt.toISOString() },
        ],
        unmatched: [{ displayName: "Khách", inRoom: true, firstJoinAt: joinAt.toISOString() }],
      });
    });
  });

  describe("presence không lộ customerKey cho trợ giảng/kỹ thuật viên", () => {
    test("trợ giảng và kỹ thuật viên gọi presence ⇒ mọi staff[].customerKey === null; giảng viên chính và admin vẫn thấy mã", async () => {
      const s = await newSession(zoomCohortId, 10);
      await staff(s.id, zoomCohortId, "lead", "lead");
      await staff(s.id, zoomCohortId, "assistant", "assistant");
      await staff(s.id, zoomCohortId, "technician", "technician");
      await staffJoin("assistant", s.id);
      await staffJoin("technician", s.id);
      const registrants = await query<{ user_id: string; registrant_id: string }>("SELECT user_id, registrant_id FROM lop_hoc.zoom_staff_registrants WHERE cohort_session_id = $1", [s.id]);
      for (const row of registrants) {
        await query(
          "INSERT INTO lop_hoc.zoom_participant_intervals (cohort_session_id, meeting_uuid, registrant_id, participant_key, display_name, join_at, source) VALUES ($1, 'uuid-k', $2, $3, 'x', now() - interval '3 minutes', 'webhook')",
          [s.id, row.registrant_id, `p-${row.user_id}`],
        );
      }
      const keysOf = (response: { json: Json }) => (response.json.data!.staff as Array<{ customerKey: string | null }>).map((p) => p.customerKey);
      for (const label of ["assistant", "technician"]) {
        const response = await presence(label, s.id);
        expect(response.status).toBe(200);
        const keys = keysOf(response);
        expect(keys).toHaveLength(2);
        expect(keys.every((key) => key === null)).toBe(true);
        expect(JSON.stringify(response.json)).not.toMatch(/"hn[A-Za-z0-9_-]{30}"/);
      }
      for (const label of ["lead", "admin"]) {
        const keys = keysOf(await presence(label, s.id));
        expect(keys.sort()).toEqual(
          [staffCustomerKey(ZOOM_ENV.ZOOM_SDK_SECRET, BigInt(s.id), BigInt(userIds.assistant!)), staffCustomerKey(ZOOM_ENV.ZOOM_SDK_SECRET, BigInt(s.id), BigInt(userIds.technician!))].sort(),
        );
      }
    });
  });

  describe("log", () => {
    test("chỉ ghi enum kết quả và id buổi: không có tk, chữ ký, mật khẩu phòng, customerKey, tên hay email", async () => {
      const s = await newSession(zoomCohortId, 10, { passcode: null });
      await staff(s.id, zoomCohortId, "lead", "lead");
      await staff(s.id, zoomCohortId, "assistant", "assistant");
      await registrant(s.id, enrollmentOf[`studentA:${zoomCohortId}`]!, tkUrl(s.meetingId!, "TK-LOG-SECRET"));
      const learner = (await learnerJoin("studentA", s.id)).json.data!;
      const member = (await staffJoin("assistant", s.id)).json.data!;
      await candidates("lead", s.id);
      await learnerJoin("outsider", s.id);
      await staffJoin("lead", s.id);

      const logs = capturedLogs.join("\n");
      expect(logs).toContain(`op=learner_join outcome=issued session=${s.id}`);
      expect(logs).toContain(`op=staff_join outcome=issued session=${s.id}`);
      expect(logs).toContain(`op=cohost_candidates outcome=issued session=${s.id}`);
      expect(logs).toContain(`op=learner_join outcome=forbidden session=${s.id}`);
      for (const secret of [
        String(learner.tk), String(learner.signature), String(member.tk), String(member.signature), String(member.customerKey),
        ROOM_PASSCODE, ZOOM_ENV.ZOOM_SDK_SECRET, ZOOM_ENV.ZOOM_CLIENT_SECRET, "s2s-token", "Học Viên A", "Trợ Giảng", `zj-studentA-${suffix}`, `zj-assistant-${suffix}`,
      ]) {
        expect(logs).not.toContain(secret);
      }
      for (const line of capturedLogs.filter((entry) => entry.includes("op="))) {
        expect(line).toMatch(/^op=(learner_join|staff_join|cohost_candidates|host_token|host_key|host_state|presence) outcome=(issued|forbidden|not_found|not_ready|outside_window|registrant_missing|not_configured|zoom_error) session=\d+( ZoomJoinService| ZoomHostService)?$/);
      }
    });
  });
});
