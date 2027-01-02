import "reflect-metadata";
import { createHash } from "node:crypto";
import type { INestApplication, LoggerService } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { Client } from "pg";
import { loadChaosDb01Env } from "../../common/config/chaos-db-01-env";
import { SESSION_VERIFIER_PORT, type SessionVerifierPort, type VerifiedSession } from "../auth/session-verifier.port";
import { R2Client } from "../storage/r2.client";
import { TranscriptsRepository } from "./transcripts.repository";

/**
 * `GET /v1/me/cohort-sessions/:id/transcript` and `GET /v1/cohort-sessions/:id/transcript` (`.ai/DC-zoom-buoc-1.md` T9a,
 * acceptance 15): the real `AppModule`, HTTP, and a real PostgreSQL test database. The app reads as `hnca_api_user`; fixtures
 * use the owner connection. Sessions that must be blocked carry a finished job with a real VTT object in the fake R2, so a
 * 403 is the gate saying no, not the transcript being absent.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const API_DATABASE_URL = process.env.TEST_HNCA_API_USER_URL;

function assertTestDatabase(url: string | undefined, name: string): asserts url is string {
  const database = url ? /\/([^/?]+)(?:\?.*)?$/.exec(url)?.[1] : undefined;
  if (!database || database === "hnca" || !database.toLowerCase().includes("test")) {
    throw new Error(`transcripts.integration.spec.ts requires ${name} for an explicitly named test database.`);
  }
}
assertTestDatabase(DATABASE_URL, "DATABASE_URL");
assertTestDatabase(API_DATABASE_URL, "TEST_HNCA_API_USER_URL");

jest.setTimeout(60_000);

/** Khoá advisory chung của các suite stt; cùng giá trị ở cả ba file. */
const STT_QUEUE_LOCK_KEY = 650_065;

const COOKIE = "stt-transcript-test-session-token";
jest.mock("better-auth", () => ({
  betterAuth: jest.fn(() => ({
    api: {},
    handler: jest.fn(),
    $context: Promise.resolve({ authCookies: { sessionToken: { name: "stt-transcript-test-session-token" } } }),
  })),
}));

jest.mock("@hnca/assistant", () => ({
  ...jest.requireActual("@hnca/assistant"),
  buildSystemPrompt: jest.fn().mockReturnValue("SYSTEM PROMPT (mocked for Jest)"),
  buildAssistantErrorCopy: jest.fn().mockReturnValue("mock: assistant error"),
  WEB_TOOL_DESCRIPTIONS: {},
  WEB_TOOL_NAMES: {},
}));

const sessions = new Map<string, VerifiedSession>();
const fakeVerifier: SessionVerifierPort = { verifySession: async (token) => sessions.get(token) ?? null };

const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const HOUR = 3_600_000;

const capturedLogs: string[] = [];
const captureArgs = (...args: unknown[]): void => {
  capturedLogs.push(args.map((a) => (typeof a === "string" ? a : a instanceof Error ? `${a.message}\n${a.stack}` : JSON.stringify(a))).join(" "));
};
const capturingLogger: LoggerService = {
  log: captureArgs, error: captureArgs, warn: captureArgs, debug: captureArgs, verbose: captureArgs, fatal: captureArgs,
};

class FakeR2 {
  objects = new Map<string, string>();
  failGet = false;
  async getObject(key: string): Promise<Uint8Array> {
    if (this.failGet) throw new Error("r2 down");
    const text = this.objects.get(key);
    if (text === undefined) throw Object.assign(new Error("NoSuchKey"), { name: "NoSuchKey", $metadata: { httpStatusCode: 404 } });
    return new TextEncoder().encode(text);
  }
}

interface Reply { status: number; text: string; contentType: string | null; cacheControl: string | null; nosniff: string | null; error: string | undefined }

describe("transcript read routes through AppModule (real PostgreSQL), STT_DISPLAY_PROVIDER=gemini", () => {
  let app: INestApplication;
  let baseUrl: string;
  let db: Client;
  let savedEnv: Map<string, string | undefined>;
  const fakeR2 = new FakeR2();
  const consoleSpies: jest.SpyInstance[] = [];
  const ids = {
    users: [] as string[], courses: [] as string[], versions: [] as string[], lessons: [] as string[],
    cohorts: [] as string[], sessions: [] as string[], enrollments: [] as string[], hocBu: [] as string[],
  };
  const tokens: Record<string, string> = {};
  const userIds: Record<string, string> = {};
  let courseId = "";
  let versionId = "";
  const videoBaiIds: string[] = [];
  let seq = 0;
  let cohortA = "";
  let cohortB = "";

  async function query<T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<T[]> {
    return (await db.query<T>(text, values)).rows;
  }
  async function user(label: string, role: string): Promise<void> {
    const authUserId = `auth-tr-${label}-${suffix}`;
    const id = (await query<{ id: string }>(
      "INSERT INTO he_thong.nguoi_dung (email, ho_ten, auth_user_id) VALUES ($1, $2, $3) RETURNING id",
      [`tr-${label}-${suffix}@example.test`, `Người ${label}`, authUserId],
    ))[0]!.id;
    ids.users.push(id);
    userIds[label] = id;
    await query("INSERT INTO he_thong.user_roles (user_id, role) VALUES ($1, $2)", [id, role]);
    tokens[label] = `tr-${label}-${suffix}`;
    sessions.set(tokens[label]!, { authUserId, verifiedEmail: `tr-${label}-${suffix}@example.test` });
  }
  async function cohort(label: string): Promise<string> {
    const id = (await query<{ id: string }>(
      "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, status) VALUES ($1, $2, $3, $4, current_date, 'in_progress') RETURNING id",
      [courseId, versionId, `TR-${label}-${suffix}`, `Lớp ${label}`],
    ))[0]!.id;
    ids.cohorts.push(id);
    return id;
  }
  /** A session that ended an hour ago and was released, unless `options` say otherwise. */
  async function session(
    cohortId: string,
    options: { releasePolicy?: string; releasedHoursAgo?: number | null; startsHoursAgo?: number; status?: string; lessonVersionId?: string; cat?: string | null } = {},
  ): Promise<string> {
    seq += 1;
    const lessonId = (await query<{ id: string }>(
      "INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, $2, $3) RETURNING id",
      [options.lessonVersionId ?? versionId, seq, `Bài ${seq}`],
    ))[0]!.id;
    ids.lessons.push(lessonId);
    const released = options.releasedHoursAgo === undefined ? 3 : options.releasedHoursAgo;
    const id = (await query<{ id: string }>(
      `INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, calendar_event_uid, status, release_policy, released_at)
       VALUES ($1, $2, $3, 60, $4, $5, $6, $7) RETURNING id`,
      [
        cohortId, lessonId, new Date(Date.now() - (options.startsHoursAgo ?? 3) * HOUR), `tr-${seq}-${suffix}`, options.status ?? "completed",
        options.releasePolicy ?? "manual_open", released === null ? null : new Date(Date.now() - released * HOUR),
      ],
    ))[0]!.id;
    ids.sessions.push(id);
    // Hồ sơ cắt đầu/cuối: mặc định `bo_qua` (học viên đọc phụ đề như trước); `cat: null` = chưa có hồ sơ.
    const cat = options.cat === undefined ? "bo_qua" : options.cat;
    if (cat === "bo_qua") await query("INSERT INTO lop_hoc.zoom_video_cat (cohort_session_id, trang_thai, mo_luc) VALUES ($1, 'bo_qua', now())", [id]);
    else if (cat !== null) await query("INSERT INTO lop_hoc.zoom_video_cat (cohort_session_id, trang_thai) VALUES ($1, $2)", [id, cat]);
    return id;
  }
  async function enroll(label: string, cohortId: string, status: string): Promise<string> {
    const id = (await query<{ id: string }>(
      "INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, $3, now()) RETURNING id",
      [userIds[label], cohortId, status],
    ))[0]!.id;
    ids.enrollments.push(id);
    return id;
  }
  /** A part: copied M4A plus (unless `job` is null) a transcript job in `job.status`, with VTT objects in the fake R2. */
  async function part(
    sessionId: string,
    cohortId: string,
    job: { status: string; openai?: string; gemini?: string } | null,
  ): Promise<{ openaiKey: string; geminiKey: string; meetingUuid: string }> {
    seq += 1;
    const meetingUuid = `tr-it-${suffix}-${seq}`;
    const prefix = `zoom-recordings/${cohortId}/${sessionId}/${createHash("sha256").update(meetingUuid).digest("hex").slice(0, 16)}/`;
    const openaiKey = `${prefix}transcript.openai.vtt`;
    const geminiKey = `${prefix}transcript.gemini.vtt`;
    await query(
      "INSERT INTO lop_hoc.zoom_recording_files (cohort_session_id, meeting_uuid, zoom_file_id, file_type, status, r2_key, copied_at) VALUES ($1, $2, $3, 'M4A', 'copied', $4, now())",
      [sessionId, meetingUuid, `m4a-${seq}`, `${prefix}f.m4a`],
    );
    if (job) {
      await query(
        `INSERT INTO lop_hoc.zoom_transcript_jobs (cohort_session_id, meeting_uuid, status, vtt_r2_key_openai, vtt_r2_key_gemini, lease_until, lease_token, started_at, finished_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, CASE WHEN $3::text = 'queued' THEN NULL ELSE now() - interval '2 hours' END, CASE WHEN $3::text IN ('done', 'failed') THEN now() - interval '1 hour' END)`,
        [
          sessionId, meetingUuid, job.status, job.openai === undefined ? null : openaiKey, job.gemini === undefined ? null : geminiKey,
          job.status === "running" ? new Date(Date.now() + HOUR) : null, job.status === "running" ? "7b0c7c1e-0000-4000-8000-000000000001" : null,
        ],
      );
      if (job.openai !== undefined) fakeR2.objects.set(openaiKey, job.openai);
      if (job.gemini !== undefined) fakeR2.objects.set(geminiKey, job.gemini);
    }
    return { openaiKey, geminiKey, meetingUuid };
  }

  async function get(label: string | null, path: string): Promise<Reply> {
    const response = await fetch(`${baseUrl}/v1${path}`, { headers: label ? { Cookie: `${COOKIE}=${tokens[label]}` } : {} });
    const text = await response.text();
    let error: string | undefined;
    try {
      error = (JSON.parse(text) as { error?: { code?: string } }).error?.code;
    } catch {
      error = undefined;
    }
    return { status: response.status, text, contentType: response.headers.get("content-type"), cacheControl: response.headers.get("cache-control"), nosniff: response.headers.get("x-content-type-options"), error };
  }
  const asStudent = (label: string | null, sessionId: string, part = "") => get(label, `/me/cohort-sessions/${sessionId}/transcript${part}`);
  const asStaff = (label: string | null, sessionId: string, part = "") => get(label, `/cohort-sessions/${sessionId}/transcript${part}`);

  const vtt = (text: string) => `WEBVTT\n\n1\n00:00:01.000 --> 00:00:03.000\n<v Giảng viên>${text}\n`;

  beforeAll(async () => {
    const env = loadChaosDb01Env();
    savedEnv = new Map([...Object.keys(env), "STT_SERVICE_TOKEN", "STT_DISPLAY_PROVIDER"].map((key) => [key, process.env[key]]));
    Object.assign(process.env, { ...env, DATABASE_URL: API_DATABASE_URL, STT_DISPLAY_PROVIDER: "gemini" });
    delete process.env.STT_SERVICE_TOKEN;
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      consoleSpies.push(jest.spyOn(console, method).mockImplementation(captureArgs));
    }

    db = new Client({ connectionString: DATABASE_URL });
    await db.connect();
    // Hàng đợi chuyển chữ là toàn cục: `claim` tạo và giành việc cho mọi phần đã chép, kể cả fixture của suite khác.
    // Khoá giữ tới khi đóng kết nối ⇒ ba suite stt không chạy chồng nhau dù jest chia worker; chờ khoá có thể lâu nên hook này có trần rộng.
    await db.query("SELECT pg_advisory_lock($1)", [STT_QUEUE_LOCK_KEY]);
    courseId = (await query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Khoá phụ đề') RETURNING id", [`tr-course-${suffix}`]))[0]!.id;
    ids.courses.push(courseId);
    versionId = (await query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'TR v1') RETURNING id", [courseId, `tr-${suffix}`]))[0]!.id;
    ids.versions.push(versionId);

    await user("admin", "academic_admin");
    await user("super", "super_admin");
    await user("lead", "trainer");
    await user("sessionstaff", "mentor");
    await user("thissessionstaff", "mentor");
    await user("cohorttrainer", "trainer");
    await user("stranger", "trainer");
    for (const label of ["active", "completed", "withdrawn", "suspended", "pending", "other", "hocbu", "hocbucancelled"]) await user(label, "student");
    cohortA = await cohort("A");
    cohortB = await cohort("B");
    await enroll("active", cohortA, "active");
    await enroll("completed", cohortA, "completed");
    await enroll("withdrawn", cohortA, "withdrawn");
    await enroll("suspended", cohortA, "suspended");
    await enroll("pending", cohortA, "pending");
    await enroll("other", cohortB, "active");
    await query("INSERT INTO lop_hoc.trainer_assignments (trainer_id, cohort_id, role) VALUES ($1, $2, 'lead_trainer')", [userIds.cohorttrainer, cohortA]);

    const { AppModule, HNCA_APP_OPTIONS } = await import("../../app.module.js");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(R2Client).useValue(fakeR2)
      .overrideProvider(SESSION_VERIFIER_PORT).useValue(fakeVerifier)
      .compile();
    app = moduleRef.createNestApplication(HNCA_APP_OPTIONS);
    app.useLogger(capturingLogger);
    app.setGlobalPrefix("v1", { exclude: ["health", "health/{*path}"] });
    await app.init();
    await app.listen(0);
    const address = app.getHttpServer().address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : address}`;
  }, 900_000);

  afterEach(() => {
    fakeR2.failGet = false;
  });

  afterAll(async () => {
    sessions.clear();
    await app?.close();
    for (const spy of consoleSpies) spy.mockRestore();
    if (db) {
      await query("DELETE FROM lop_hoc.zoom_transcript_jobs WHERE cohort_session_id = ANY($1::bigint[]) OR bai_viet_id = ANY($2::bigint[])", [ids.sessions, videoBaiIds]);
      await query("DELETE FROM lop_hoc.zoom_video_cat_file WHERE cohort_session_id = ANY($1::bigint[])", [ids.sessions]);
      await query("DELETE FROM lop_hoc.zoom_video_cat WHERE cohort_session_id = ANY($1::bigint[])", [ids.sessions]);
      await query("DELETE FROM lop_hoc.zoom_recording_files WHERE cohort_session_id = ANY($1::bigint[]) OR bai_viet_id = ANY($2::bigint[])", [ids.sessions, videoBaiIds]);
      await query("DELETE FROM lop_hoc.bai_viet_video WHERE bai_viet_id = ANY($1::bigint[])", [videoBaiIds]);
      await query("DELETE FROM lop_hoc.bai_viet WHERE id = ANY($1::bigint[])", [videoBaiIds]);
      await query("DELETE FROM lop_hoc.hoc_bu WHERE buoi_bu_id = ANY($1::bigint[]) OR buoi_goc_id = ANY($1::bigint[])", [ids.sessions]);
      await query("DELETE FROM lop_hoc.session_staff WHERE cohort_session_id = ANY($1::bigint[])", [ids.sessions]);
      await query("DELETE FROM lop_hoc.trainer_assignments WHERE cohort_id = ANY($1::bigint[])", [ids.cohorts]);
      await query("DELETE FROM lop_hoc.enrollments WHERE id = ANY($1::bigint[])", [ids.enrollments]);
      await query("DELETE FROM lop_hoc.cohort_sessions WHERE id = ANY($1::bigint[])", [ids.sessions]);
      await query("DELETE FROM lop_hoc.cohorts WHERE id = ANY($1::bigint[])", [ids.cohorts]);
      await query("DELETE FROM lop_hoc.lessons WHERE id = ANY($1::bigint[])", [ids.lessons]);
      await query("DELETE FROM lop_hoc.curriculum_versions WHERE id = ANY($1::bigint[])", [ids.versions]);
      await query("DELETE FROM lop_hoc.courses WHERE id = ANY($1::bigint[])", [ids.courses]);
      await query("DELETE FROM he_thong.user_roles WHERE user_id = ANY($1::bigint[])", [ids.users]);
      await query("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1::bigint[])", [ids.users]).catch(() => undefined);
      await db.end();
    }
    for (const [key, value] of savedEnv ?? []) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  describe("student gate", () => {
    it("enrolled student (active, or completed) ⇒ 200 text/vtt with the VTT body, no-store", async () => {
      const sid = await session(cohortA);
      await part(sid, cohortA, { status: "done", gemini: vtt("giọng lớp A") });
      for (const label of ["active", "completed"]) {
        const reply = await asStudent(label, sid);
        expect([label, reply.status, reply.text]).toEqual([label, 200, vtt("giọng lớp A")]);
        expect(reply.contentType).toBe("text/vtt; charset=utf-8");
        expect(reply.cacheControl).toBe("no-store");
        expect(reply.nosniff).toBe("nosniff");
      }
    });

    it("a blocked student gets 403 NOT_ENROLLED and never sees the VTT: enrolled in another cohort, withdrawn, suspended, pending, not enrolled anywhere", async () => {
      const sid = await session(cohortA);
      await part(sid, cohortA, { status: "done", openai: vtt("BÍ MẬT lớp A"), gemini: vtt("BÍ MẬT lớp A") });
      for (const label of ["other", "withdrawn", "suspended", "pending", "hocbu"]) {
        const reply = await asStudent(label, sid);
        expect([label, reply.status, reply.error]).toEqual([label, 403, "NOT_ENROLLED"]);
        expect(reply.text).not.toContain("BÍ MẬT");
      }
    });

    it("a session that is not yet released (locked / no release time / future release) or not yet ended ⇒ 403 for the student, 200 for staff", async () => {
      const locked = await session(cohortA, { releasePolicy: "locked", releasedHoursAgo: 3 });
      const unreleased = await session(cohortA, { releasedHoursAgo: null });
      const futureRelease = await session(cohortA, { releasedHoursAgo: -2 });
      const running = await session(cohortA, { startsHoursAgo: 0.5 });
      const keysByStaff: string[] = [];
      for (const sid of [locked, unreleased, futureRelease, running]) {
        await part(sid, cohortA, { status: "done", gemini: vtt("chưa phát hành") });
        const student = await asStudent("active", sid);
        expect([sid, student.status, student.error]).toEqual([sid, 403, "NOT_ENROLLED"]);
        expect(student.text).not.toContain("chưa phát hành");
        keysByStaff.push((await asStaff("admin", sid)).text);
      }
      expect(keysByStaff).toEqual(Array(4).fill(vtt("chưa phát hành")));
    });

    it("actual_ended_at set while end_time is still ahead (dropped connection mid-class) or before session_date (host test-join) does not open the session to the student", async () => {
      const midClass = await session(cohortA, { startsHoursAgo: 0.5 });
      const beforeStart = await session(cohortA, { startsHoursAgo: -1 });
      for (const sid of [midClass, beforeStart]) {
        await part(sid, cohortA, { status: "done", gemini: vtt("chưa hết giờ") });
        await query("UPDATE lop_hoc.cohort_sessions SET actual_ended_at = now() - interval '5 minutes' WHERE id = $1", [sid]);
        const student = await asStudent("active", sid);
        expect([sid, student.status, student.error]).toEqual([sid, 403, "NOT_ENROLLED"]);
        expect(student.text).not.toContain("chưa hết giờ");
      }
    });

    it("a session that does not exist ⇒ 403, same as not enrolled (no id probing); a malformed id ⇒ 400", async () => {
      const reply = await asStudent("active", "9223372036854775000");
      expect([reply.status, reply.error]).toEqual([403, "NOT_ENROLLED"]);
      expect((await asStudent("active", "abc")).status).toBe(400);
    });

    it("a make-up (học bù) slot opens the session to the student of the ORIGIN enrollment only while it is arranged (da_xep)", async () => {
      const origin = await session(cohortB);
      const makeup = await session(cohortA);
      await part(makeup, cohortA, { status: "done", gemini: vtt("buổi học bù") });
      const enrollmentId = ids.enrollments[ids.enrollments.length - 1]!; // "other" in cohort B
      const hocBuId = (await query<{ id: string }>(
        "INSERT INTO lop_hoc.hoc_bu (enrollment_id, buoi_goc_id, buoi_bu_id, xep_by) VALUES ($1, $2, $3, $4) RETURNING id",
        [enrollmentId, origin, makeup, userIds.admin],
      ))[0]!.id;
      ids.hocBu.push(hocBuId);

      expect((await asStudent("other", makeup)).status).toBe(200);
      expect((await asStudent("hocbu", makeup)).status).toBe(403);

      await query("UPDATE lop_hoc.hoc_bu SET trang_thai = 'da_huy', huy_by = $2, huy_at = now() WHERE id = $1", [hocBuId, userIds.admin]);
      expect((await asStudent("other", makeup)).status).toBe(403);

      await query("UPDATE lop_hoc.hoc_bu SET trang_thai = 'da_xep', huy_by = NULL, huy_at = NULL WHERE id = $1", [hocBuId]);
      await query("UPDATE lop_hoc.cohort_sessions SET status = 'cancelled' WHERE id = $1", [makeup]);
      expect((await asStudent("other", makeup)).status).toBe(403);
    });

    it("a make-up slot does not open the session while the ORIGIN enrollment is not active or completed", async () => {
      const origin = await session(cohortB);
      const makeup = await session(cohortA);
      await part(makeup, cohortA, { status: "done", gemini: vtt("buổi học bù thứ hai") });
      const enrollmentId = await enroll("hocbucancelled", cohortB, "withdrawn");
      const hocBuId = (await query<{ id: string }>(
        "INSERT INTO lop_hoc.hoc_bu (enrollment_id, buoi_goc_id, buoi_bu_id, xep_by) VALUES ($1, $2, $3, $4) RETURNING id",
        [enrollmentId, origin, makeup, userIds.admin],
      ))[0]!.id;
      ids.hocBu.push(hocBuId);

      const blocked = await asStudent("hocbucancelled", makeup);
      expect([blocked.status, blocked.error]).toEqual([403, "NOT_ENROLLED"]);
      await query("UPDATE lop_hoc.enrollments SET status = 'active' WHERE id = $1", [enrollmentId]);
      expect((await asStudent("hocbucancelled", makeup)).status).toBe(200);
    });

    it("a session whose lesson is not in the cohort's curriculum version is treated as not existing", async () => {
      const otherVersion = (await query<{ id: string }>(
        "INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'TR v2') RETURNING id",
        [courseId, `tr2-${suffix}`],
      ))[0]!.id;
      ids.versions.push(otherVersion);
      const mismatched = await session(cohortA, { lessonVersionId: otherVersion });
      await part(mismatched, cohortA, { status: "done", gemini: vtt("sai phiên bản") });

      const reply = await asStudent("active", mismatched);

      expect([reply.status, reply.error]).toEqual([403, "NOT_ENROLLED"]);
      expect((await asStaff("admin", mismatched)).status).toBe(200);
    });

    it("a make-up slot on a session whose lesson is in ANOTHER curriculum version of the cohort stays closed, while the same slot on a matching lesson opens", async () => {
      const otherVersion = (await query<{ id: string }>(
        "INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'TR v3') RETURNING id",
        [courseId, `tr3-${suffix}`],
      ))[0]!.id;
      ids.versions.push(otherVersion);
      const enrollmentId = (await query<{ id: string }>(
        "SELECT id FROM lop_hoc.enrollments WHERE user_id = $1 AND cohort_id = $2", [userIds.other, cohortB],
      ))[0]!.id;
      const slot = async (makeup: string): Promise<void> => {
        const origin = await session(cohortB);
        const hocBuId = (await query<{ id: string }>(
          "INSERT INTO lop_hoc.hoc_bu (enrollment_id, buoi_goc_id, buoi_bu_id, xep_by) VALUES ($1, $2, $3, $4) RETURNING id",
          [enrollmentId, origin, makeup, userIds.admin],
        ))[0]!.id;
        ids.hocBu.push(hocBuId);
      };
      const mismatched = await session(cohortA, { lessonVersionId: otherVersion });
      await part(mismatched, cohortA, { status: "done", gemini: vtt("học bù sai phiên bản") });
      await slot(mismatched);
      const matching = await session(cohortA);
      await part(matching, cohortA, { status: "done", gemini: vtt("học bù đúng phiên bản") });
      await slot(matching);

      const closed = await asStudent("other", mismatched);
      expect([closed.status, closed.error]).toEqual([403, "NOT_ENROLLED"]);
      expect((await asStudent("other", matching)).status).toBe(200);
    });

    it("not logged in ⇒ 401; a staff-only account on the student route ⇒ 403 (role)", async () => {
      const sid = await session(cohortA);
      await part(sid, cohortA, { status: "done", gemini: vtt("x") });
      expect((await asStudent(null, sid)).status).toBe(401);
      for (const label of ["lead", "admin", "cohorttrainer"]) {
        const reply = await asStudent(label, sid);
        expect([label, reply.status, reply.error]).toEqual([label, 403, "FORBIDDEN"]);
      }
    });
  });

  describe("staff gate", () => {
    it("admin and super_admin ⇒ 200; session staff of that session ⇒ 200; trainer assigned to the cohort ⇒ 200", async () => {
      const sid = await session(cohortA);
      await part(sid, cohortA, { status: "done", gemini: vtt("giọng staff") });
      await query("INSERT INTO lop_hoc.session_staff (cohort_session_id, user_id, role, assigned_by) VALUES ($1, $2, 'lead', $3)", [sid, userIds.sessionstaff, userIds.admin]);
      for (const label of ["admin", "super", "sessionstaff", "cohorttrainer"]) {
        const reply = await asStaff(label, sid);
        expect([label, reply.status, reply.text]).toEqual([label, 200, vtt("giọng staff")]);
        expect(reply.contentType).toBe("text/vtt; charset=utf-8");
        expect([reply.cacheControl, reply.nosniff]).toEqual(["no-store", "nosniff"]);
      }
    });

    it("a trainer who is neither on the session staff nor assigned to the cohort ⇒ 403 NOT_ASSIGNED; staff of ANOTHER session ⇒ 403", async () => {
      const sid = await session(cohortA);
      const other = await session(cohortB);
      await part(sid, cohortA, { status: "done", gemini: vtt("BÍ MẬT staff") });
      await query("INSERT INTO lop_hoc.session_staff (cohort_session_id, user_id, role, assigned_by) VALUES ($1, $2, 'lead', $3)", [other, userIds.sessionstaff, userIds.admin]);
      await query("INSERT INTO lop_hoc.session_staff (cohort_session_id, user_id, role, assigned_by) VALUES ($1, $2, 'lead', $3)", [sid, userIds.thissessionstaff, userIds.admin]);
      await query("INSERT INTO lop_hoc.trainer_assignments (trainer_id, cohort_id, role) VALUES ($1, $2, 'lead_trainer')", [userIds.lead, cohortB]);
      expect((await asStaff("thissessionstaff", sid)).status).toBe(200);
      for (const label of ["stranger", "lead", "sessionstaff"]) {
        const reply = await asStaff(label, sid);
        expect([label, reply.status, reply.error]).toEqual([label, 403, "NOT_ASSIGNED"]);
        expect(reply.text).not.toContain("BÍ MẬT");
      }
    });

    it("a student account on the staff route ⇒ 403 (role); not logged in ⇒ 401", async () => {
      const sid = await session(cohortA);
      await part(sid, cohortA, { status: "done", gemini: vtt("x") });
      const student = await asStaff("active", sid);
      expect([student.status, student.error]).toEqual([403, "FORBIDDEN"]);
      expect((await asStaff(null, sid)).status).toBe(401);
    });
  });

  describe("repository", () => {
    it("a caller who is not allowed gets allowed=false and NULL keys even when the part has a finished transcript", async () => {
      const sid = await session(cohortA);
      await part(sid, cohortA, { status: "done", openai: vtt("a"), gemini: vtt("b") });
      const repository = app.get(TranscriptsRepository);
      const nothing = { allowed: false, vttR2KeyOpenai: null, vttR2KeyGemini: null };

      expect(await repository.findStudentTranscriptKeys(BigInt(userIds.other!), BigInt(sid), 1)).toEqual({ ...nothing, videoMo: true, catTrangThai: null, meetingUuid: null });
      expect(await repository.findStaffTranscriptKeys(BigInt(userIds.stranger!), false, BigInt(sid), 1)).toEqual(nothing);
      const student = await repository.findStudentTranscriptKeys(BigInt(userIds.active!), BigInt(sid), 1);
      const staff = await repository.findStaffTranscriptKeys(BigInt(userIds.admin!), true, BigInt(sid), 1);
      for (const keys of [student, staff]) {
        expect(keys?.allowed).toBe(true);
        expect([keys?.vttR2KeyOpenai, keys?.vttR2KeyGemini]).toEqual([expect.stringContaining("transcript.openai.vtt"), expect.stringContaining("transcript.gemini.vtt")]);
      }
    });
  });

  describe("video của Tài liệu (bai_viet_id)", () => {
    it("a video part with the same meeting_uuid as a session part, and a finished transcript, never becomes a part or a key of the session", async () => {
      const sid = await session(cohortA);
      const none = await part(sid, cohortA, null);
      const meetingUuid = (await query<{ meeting_uuid: string }>("SELECT meeting_uuid FROM lop_hoc.zoom_recording_files WHERE cohort_session_id = $1", [sid]))[0]!.meeting_uuid;
      const author = (await query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Tác giả video') RETURNING id", [`tr-video-${suffix}@example.test`]))[0]!.id;
      ids.users.push(author);
      const baiId = (await query<{ id: string }>(
        "INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, loai) VALUES ($1, $2, 'Video cùng meeting', '', 'video') RETURNING id",
        [`tr-video-${suffix}`.toLowerCase(), author],
      ))[0]!.id;
      videoBaiIds.push(baiId);
      await query("INSERT INTO lop_hoc.bai_viet_video (bai_viet_id, nguon, meeting_uuid, ngay_ghi, xu_ly) VALUES ($1, 'zoom', $2, now(), 'da_chep')", [baiId, `video-${meetingUuid}`]);
      await query(
        "INSERT INTO lop_hoc.zoom_recording_files (bai_viet_id, meeting_uuid, zoom_file_id, file_type, status, r2_key, copied_at) VALUES ($1, $2, 'video-m4a', 'M4A', 'copied', 'zoom-recordings/thu-vien/zz/v.m4a', now())",
        [baiId, meetingUuid],
      );
      await query(
        "INSERT INTO lop_hoc.zoom_transcript_jobs (bai_viet_id, meeting_uuid, status, vtt_r2_key_gemini, started_at, finished_at) VALUES ($1, $2, 'done', 'zoom-recordings/thu-vien/zz/transcript.gemini.vtt', now(), now())",
        [baiId, meetingUuid],
      );
      const repository = app.get(TranscriptsRepository);

      const staff = await repository.findStaffTranscriptKeys(BigInt(userIds.admin!), true, BigInt(sid), 1);
      const student = await repository.findStudentTranscriptKeys(BigInt(userIds.active!), BigInt(sid), 1);
      const second = await repository.findStaffTranscriptKeys(BigInt(userIds.admin!), true, BigInt(sid), 2);

      expect(none.geminiKey).not.toContain("thu-vien");
      for (const keys of [staff, student]) expect([keys?.allowed, keys?.vttR2KeyOpenai, keys?.vttR2KeyGemini]).toEqual([true, null, null]);
      expect([second?.vttR2KeyOpenai, second?.vttR2KeyGemini]).toEqual([null, null]);
    });
  });

  describe("what is served", () => {
    it("STT_DISPLAY_PROVIDER=gemini: both versions ⇒ Gemini; only OpenAI ⇒ OpenAI; only Gemini ⇒ Gemini", async () => {
      const both = await session(cohortA);
      const onlyOpenai = await session(cohortA);
      const onlyGemini = await session(cohortA);
      await part(both, cohortA, { status: "done", openai: vtt("bản openai"), gemini: vtt("bản gemini") });
      await part(onlyOpenai, cohortA, { status: "done", openai: vtt("chỉ openai") });
      await part(onlyGemini, cohortA, { status: "done", gemini: vtt("chỉ gemini") });

      expect((await asStudent("active", both)).text).toBe(vtt("bản gemini"));
      expect((await asStudent("active", onlyOpenai)).text).toBe(vtt("chỉ openai"));
      expect((await asStudent("active", onlyGemini)).text).toBe(vtt("chỉ gemini"));
      expect((await asStaff("admin", onlyOpenai)).text).toBe(vtt("chỉ openai"));
    });

    it("allowed but nothing ready (no job, queued, running, failed) ⇒ 404 TRANSCRIPT_NOT_READY", async () => {
      const sid = await session(cohortA);
      await part(sid, cohortA, null);
      await part(sid, cohortA, { status: "queued" });
      await part(sid, cohortA, { status: "running" });
      await part(sid, cohortA, { status: "failed" });
      await part(sid, cohortA, { status: "queued", gemini: vtt("chưa xong 1") });
      await part(sid, cohortA, { status: "running", openai: vtt("chưa xong 2") });
      await part(sid, cohortA, { status: "failed", gemini: vtt("chưa xong 3") });
      for (const n of [1, 2, 3, 4, 5, 6, 7]) {
        const student = await asStudent("active", sid, `?part=${n}`);
        expect([n, student.status, student.error]).toEqual([n, 404, "TRANSCRIPT_NOT_READY"]);
        const staff = await asStaff("admin", sid, `?part=${n}`);
        expect([n, staff.status, staff.error]).toEqual([n, 404, "TRANSCRIPT_NOT_READY"]);
      }
      expect((await asStudent("active", sid, "?part=8")).error).toBe("TRANSCRIPT_NOT_READY");
    });

    it("a session without any recording ⇒ 404 TRANSCRIPT_NOT_READY for an allowed student", async () => {
      const sid = await session(cohortA);
      expect((await asStudent("active", sid)).error).toBe("TRANSCRIPT_NOT_READY");
    });

    it("part selects the N-th recorded part in recording order; default is part 1; bad values ⇒ 400", async () => {
      const sid = await session(cohortA);
      await part(sid, cohortA, { status: "done", gemini: vtt("phần một") });
      await part(sid, cohortA, { status: "done", gemini: vtt("phần hai") });

      expect((await asStudent("active", sid)).text).toBe(vtt("phần một"));
      expect((await asStudent("active", sid, "?part=1")).text).toBe(vtt("phần một"));
      expect((await asStudent("active", sid, "?part=2")).text).toBe(vtt("phần hai"));
      expect((await asStaff("admin", sid, "?part=2")).text).toBe(vtt("phần hai"));
      for (const bad of ["?part=0", "?part=-1", "?part=100", "?part=abc", "?part=1.5", "?part=1&x=2"]) {
        expect([bad, (await asStudent("active", sid, bad)).status]).toEqual([bad, 400]);
      }
    });

    it("the job says done but the object is gone from R2 ⇒ 404 TRANSCRIPT_NOT_READY; R2 unreachable ⇒ 503", async () => {
      const sid = await session(cohortA);
      const keys = await part(sid, cohortA, { status: "done", gemini: vtt("sẽ mất") });
      fakeR2.failGet = true;
      expect((await asStudent("active", sid)).status).toBe(503);
      fakeR2.failGet = false;
      fakeR2.objects.delete(keys.geminiKey);
      expect((await asStudent("active", sid)).error).toBe("TRANSCRIPT_NOT_READY");
    });

    it("logs carry outcome enums only: no VTT text, R2 key or user id", async () => {
      capturedLogs.length = 0;
      const sid = await session(cohortA);
      const keys = await part(sid, cohortA, { status: "done", gemini: vtt("nội dung nhạy cảm của lớp") });
      await asStudent("active", sid);
      await asStudent("other", sid);
      await asStaff("stranger", sid);

      const logs = capturedLogs.join("\n");
      expect(logs).toContain("op=transcript audience=student outcome=served");
      expect(logs).toContain("op=transcript audience=student outcome=forbidden");
      for (const secret of ["nội dung nhạy cảm", keys.geminiKey, `tr-active-${suffix}`]) expect(logs).not.toContain(secret);
    });
  });

  describe("cắt đầu/cuối video (DR-cat-dau-cuoi-video-buoi-hoc §5.4)", () => {
    const cutVtt = "WEBVTT\n\n1\n00:00:01.000 --> 00:00:03.000\n<v Giảng viên>NÓI CHUYỆN RIÊNG\n\n2\n00:11:40.000 --> 00:11:45.000\n<v Giảng viên>vào bài\n";
    /** Phần có M4A + VTT xong, MP4 cùng lượt họp; buổi ở `da_mo` cắt đầu 600 giây (khung thực 598). */
    async function daMo(cutRow: boolean): Promise<string> {
      const sid = await session(cohortA, { cat: null });
      const { meetingUuid } = await part(sid, cohortA, { status: "done", gemini: cutVtt });
      const fileId = (await query<{ id: string }>(
        "INSERT INTO lop_hoc.zoom_recording_files (cohort_session_id, meeting_uuid, zoom_file_id, file_type, status, r2_key, copied_at) VALUES ($1, $2, $3, 'MP4', 'copied', $4, now()) RETURNING id",
        [sid, meetingUuid, `mp4-${sid}`, `zoom-recordings/${cohortA}/${sid}/v.mp4`],
      ))[0]!.id;
      await query(
        "INSERT INTO lop_hoc.zoom_video_cat (cohort_session_id, trang_thai, tu_dong, so_doan_ghi, duyet_dau_giay, mo_luc) VALUES ($1, 'da_mo', true, 1, 600, now())",
        [sid],
      );
      if (cutRow) {
        await query(
          "INSERT INTO lop_hoc.zoom_video_cat_file (recording_file_id, cohort_session_id, r2_key, tu_giay) VALUES ($1, $2, $3, 598)",
          [fileId, sid, `zoom-recordings/${cohortA}/${sid}/v.cat.mp4`],
        );
      }
      return sid;
    }

    it("da_mo có bản cắt: học viên nhận phụ đề đã dời (cue trong đoạn bỏ không còn); staff nhận nguyên bản", async () => {
      const sid = await daMo(true);
      const student = await asStudent("active", sid);
      expect(student.status).toBe(200);
      expect(student.text).toBe("WEBVTT\n\n00:01:42.000 --> 00:01:47.000\n<v Giảng viên>vào bài\n");
      expect(student.text).not.toContain("NÓI CHUYỆN RIÊNG");
      expect((await asStaff("admin", sid)).text).toBe(cutVtt);
    });

    it("da_mo mà thiếu bản cắt, hoặc buổi chưa mở (chưa có hồ sơ, cho_duyet) ⇒ 404 TRANSCRIPT_NOT_READY, không lộ chữ; staff vẫn đọc được", async () => {
      const missing = await daMo(false);
      const noRow = await session(cohortA, { cat: null });
      const pending = await session(cohortA, { cat: "cho_duyet" });
      await part(noRow, cohortA, { status: "done", gemini: cutVtt });
      await part(pending, cohortA, { status: "done", gemini: cutVtt });
      for (const sid of [missing, noRow, pending]) {
        const student = await asStudent("active", sid);
        expect([sid, student.status, student.error]).toEqual([sid, 404, "TRANSCRIPT_NOT_READY"]);
        expect(student.text).not.toContain("NÓI CHUYỆN RIÊNG");
        expect((await asStaff("admin", sid)).text).toBe(cutVtt);
      }
      // Người không ghi danh vẫn nhận 403 như trước, không phải 404.
      expect((await asStudent("other", pending)).status).toBe(403);
    });
  });
});
