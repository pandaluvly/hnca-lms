import "reflect-metadata";
import { createHash, randomUUID } from "node:crypto";
import type { INestApplication, LoggerService } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { Client } from "pg";
import { loadChaosDb01Env } from "../../common/config/chaos-db-01-env";
import { R2Client } from "../storage/r2.client";
import { SttJobsRepository } from "./stt-jobs.repository";

/**
 * `/v1/stt/jobs/*` end to end (`.ai/DC-zoom-buoc-1.md` T9a): the real `AppModule` with the same `HNCA_APP_OPTIONS` as
 * `main.ts`, a real TCP listener and a real PostgreSQL test database. The app writes as `hnca_api_user`
 * (production-equivalent grants); fixtures and assertions use the owner connection. R2 is a fake that records every call.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const API_DATABASE_URL = process.env.TEST_HNCA_API_USER_URL;

function assertTestDatabase(url: string | undefined, name: string): asserts url is string {
  const database = url ? /\/([^/?]+)(?:\?.*)?$/.exec(url)?.[1] : undefined;
  if (!database || database === "hnca" || !database.toLowerCase().includes("test")) {
    throw new Error(`stt-jobs.integration.spec.ts requires ${name} for an explicitly named test database.`);
  }
}
assertTestDatabase(DATABASE_URL, "DATABASE_URL");
assertTestDatabase(API_DATABASE_URL, "TEST_HNCA_API_USER_URL");

jest.setTimeout(60_000);

/** Khoá advisory chung của các suite stt; cùng giá trị ở cả ba file. */
const STT_QUEUE_LOCK_KEY = 650_065;
/** Trần số lần giành trong một vòng chờ: hàng đợi là toàn cục nên có thể còn việc của suite khác xếp trước. */
const MAX_CLAIMS = 100;

jest.mock("better-auth", () => ({
  betterAuth: jest.fn(() => ({
    api: {},
    handler: jest.fn(),
    $context: Promise.resolve({ authCookies: { sessionToken: { name: "stt-jobs-test-session-token" } } }),
  })),
}));

jest.mock("@hnca/assistant", () => ({
  ...jest.requireActual("@hnca/assistant"),
  buildSystemPrompt: jest.fn().mockReturnValue("SYSTEM PROMPT (mocked for Jest)"),
  buildAssistantErrorCopy: jest.fn().mockReturnValue("mock: assistant error"),
  WEB_TOOL_DESCRIPTIONS: {},
  WEB_TOOL_NAMES: {},
}));

const TOKEN = "stt-service-test-token-0123456789-abcdefghij";
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const UUID_PREFIX = `stt-it-${suffix}`;
const HOUR = 3_600_000;

/** Every line any Nest `Logger` or the console writes while the suite runs. */
const capturedLogs: string[] = [];
const captureArgs = (...args: unknown[]): void => {
  capturedLogs.push(args.map((a) => (typeof a === "string" ? a : a instanceof Error ? `${a.message}\n${a.stack}` : JSON.stringify(a))).join(" "));
};
const capturingLogger: LoggerService = {
  log: captureArgs, error: captureArgs, warn: captureArgs, debug: captureArgs, verbose: captureArgs, fatal: captureArgs,
};

class FakeR2 {
  objects = new Map<string, number>();
  headCalls: string[] = [];
  failHead = false;
  async headObject(key: string): Promise<{ sizeBytes: number; contentType: string | null } | null> {
    this.headCalls.push(key);
    if (this.failHead) throw new Error("r2 down");
    const size = this.objects.get(key);
    return size === undefined ? null : { sizeBytes: size, contentType: "text/vtt" };
  }
}

interface Claimed { job_id: string; lease_token: string; audio_r2_key: string; zoom_vtt_r2_key: string | null; output_prefix: string; bai_viet_id?: string }
interface Reply { status: number; text: string; json: Record<string, unknown> & { error?: { code?: string } } }

describe("POST /v1/stt/jobs/* through AppModule (real PostgreSQL)", () => {
  let app: INestApplication;
  let baseUrl: string;
  let db: Client;
  let savedEnv: Map<string, string | undefined>;
  const fakeR2 = new FakeR2();
  const consoleSpies: jest.SpyInstance[] = [];
  const userIds: string[] = [];
  const ids = { courses: [] as string[], versions: [] as string[], lessons: [] as string[], cohorts: [] as string[], sessions: [] as string[] };
  let courseId = "";
  let versionId = "";
  let lessonSeq = 0;
  let uuidSeq = 0;

  async function query<T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<T[]> {
    return (await db.query<T>(text, values)).rows;
  }
  async function newSession(): Promise<{ cohortId: string; sessionId: string }> {
    lessonSeq += 1;
    const cohortId = (await query<{ id: string }>(
      "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, status) VALUES ($1, $2, $3, $4, current_date, 'in_progress') RETURNING id",
      [courseId, versionId, `STT-${lessonSeq}-${suffix}`, `Lớp stt ${lessonSeq}`],
    ))[0]!.id;
    ids.cohorts.push(cohortId);
    const lessonId = (await query<{ id: string }>(
      "INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, $2, $3) RETURNING id",
      [versionId, lessonSeq, `Bài ${lessonSeq}`],
    ))[0]!.id;
    ids.lessons.push(lessonId);
    const sessionId = (await query<{ id: string }>(
      "INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, calendar_event_uid, status) VALUES ($1, $2, now() - interval '1 day', 120, $3, 'completed') RETURNING id",
      [cohortId, lessonId, `stt-${lessonSeq}-${suffix}`],
    ))[0]!.id;
    ids.sessions.push(sessionId);
    return { cohortId, sessionId };
  }
  /** A meeting part: an `M4A` file (default `copied`) at the T8 key layout, plus optionally a `TRANSCRIPT` and/or a `CC` file. */
  async function addPart(
    s: { cohortId: string; sessionId: string },
    options: {
      m4a?: "copied" | "pending" | "copying";
      copiedHoursAgo?: number;
      transcript?: "copied" | "pending" | "failed" | null;
      cc?: "copied" | "pending" | "failed" | null;
    } = {},
  ): Promise<{ meetingUuid: string; audioKey: string; prefix: string; vttKey: string; ccKey: string }> {
    uuidSeq += 1;
    const meetingUuid = `${UUID_PREFIX}-${uuidSeq}`;
    const hash = createHash("sha256").update(meetingUuid).digest("hex").slice(0, 16);
    const prefix = `zoom-recordings/${s.cohortId}/${s.sessionId}/${hash}/`;
    const audioKey = `${prefix}f${uuidSeq}.m4a`;
    const vttKey = `${prefix}f${uuidSeq}.vtt`;
    const ccKey = `${prefix}cc${uuidSeq}.vtt`;
    const m4a = options.m4a ?? "copied";
    await query(
      `INSERT INTO lop_hoc.zoom_recording_files (cohort_session_id, meeting_uuid, zoom_file_id, file_type, status, r2_key, copied_at)
       VALUES ($1, $2, $3, 'M4A', $4, $5, $6)`,
      [s.sessionId, meetingUuid, `m4a-${uuidSeq}`, m4a, m4a === "pending" ? null : audioKey, m4a === "copied" ? new Date(Date.now() - (options.copiedHoursAgo ?? 0) * HOUR) : null],
    );
    const transcript = options.transcript ?? null;
    if (transcript) {
      await query(
        `INSERT INTO lop_hoc.zoom_recording_files (cohort_session_id, meeting_uuid, zoom_file_id, file_type, status, r2_key, copied_at)
         VALUES ($1, $2, $3, 'TRANSCRIPT', $4, $5, $6)`,
        [s.sessionId, meetingUuid, `vtt-${uuidSeq}`, transcript, transcript === "copied" ? vttKey : null, transcript === "copied" ? new Date() : null],
      );
    }
    const cc = options.cc ?? null;
    if (cc) {
      await query(
        `INSERT INTO lop_hoc.zoom_recording_files (cohort_session_id, meeting_uuid, zoom_file_id, file_type, status, r2_key, copied_at)
         VALUES ($1, $2, $3, 'CC', $4, $5, $6)`,
        [s.sessionId, meetingUuid, `cc-${uuidSeq}`, cc, cc === "copied" ? ccKey : null, cc === "copied" ? new Date() : null],
      );
    }
    return { meetingUuid, audioKey, prefix, vttKey, ccKey };
  }
  const jobRow = async (sessionId: string, meetingUuid: string) =>
    (await query<{
      id: string; status: string; attempts: number; lease_token: string | null; lease_until: Date | null; last_error_code: string | null;
      vtt_r2_key_openai: string | null; vtt_r2_key_gemini: string | null; stats: Record<string, number>;
    }>("SELECT * FROM lop_hoc.zoom_transcript_jobs WHERE cohort_session_id = $1 AND meeting_uuid = $2", [sessionId, meetingUuid]))[0];
  const countJobs = async () => Number((await query<{ n: string }>("SELECT count(*) AS n FROM lop_hoc.zoom_transcript_jobs WHERE meeting_uuid LIKE $1", [`${UUID_PREFIX}-%`]))[0]!.n);
  const setJob = (sessionId: string, meetingUuid: string, set: string, values: unknown[] = []) =>
    query(`UPDATE lop_hoc.zoom_transcript_jobs SET ${set} WHERE cohort_session_id = $1 AND meeting_uuid = $2`, [sessionId, meetingUuid, ...values]);

  /** Bài video (`loai = 'video'`) cùng dòng chép gắn `bai_viet_id`; khoá R2 theo mẫu `zoom-recordings/thu-vien/<băm>/…`. */
  const videoBaiIds: string[] = [];
  async function addVideoPart(options: { meetingUuid?: string; m4a?: "copied" | "pending" | null; mp4?: "copied" | "pending" | null; transcript?: "copied" | "pending" | null } = {}) {
    uuidSeq += 1;
    const meetingUuid = options.meetingUuid ?? `${UUID_PREFIX}-v${uuidSeq}`;
    const hash = createHash("sha256").update(meetingUuid).digest("hex").slice(0, 16);
    const prefix = `zoom-recordings/thu-vien/${hash}/`;
    const author = (await query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Tác giả video') RETURNING id", [`stt-video-${uuidSeq}-${suffix}@example.invalid`]))[0]!.id;
    userIds.push(author);
    const baiId = (await query<{ id: string }>(
      "INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, loai) VALUES ($1, $2, 'Video stt thử', '', 'video') RETURNING id",
      [`stt-video-${uuidSeq}-${suffix}`.toLowerCase(), author],
    ))[0]!.id;
    videoBaiIds.push(baiId);
    await query("INSERT INTO lop_hoc.bai_viet_video (bai_viet_id, nguon, meeting_uuid, ngay_ghi, xu_ly) VALUES ($1, 'zoom', $2, now(), 'da_chep')", [baiId, meetingUuid]);
    const keys = { m4a: `${prefix}vm4a${uuidSeq}.m4a`, mp4: `${prefix}vmp4${uuidSeq}.mp4`, vtt: `${prefix}vvtt${uuidSeq}.vtt` };
    const add = async (type: string, fileId: string, status: string | null | undefined, key: string): Promise<void> => {
      if (!status) return;
      await query(
        `INSERT INTO lop_hoc.zoom_recording_files (bai_viet_id, meeting_uuid, zoom_file_id, file_type, status, r2_key, copied_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [baiId, meetingUuid, fileId, type, status, status === "copied" ? key : null, status === "copied" ? new Date() : null],
      );
    };
    await add("M4A", `vm4a-${uuidSeq}`, options.m4a === undefined ? "copied" : options.m4a, keys.m4a);
    await add("MP4", `vmp4-${uuidSeq}`, options.mp4 === undefined ? "copied" : options.mp4, keys.mp4);
    await add("TRANSCRIPT", `vvtt-${uuidSeq}`, options.transcript, keys.vtt);
    return { baiId, meetingUuid, prefix, ...keys };
  }
  const videoJobRow = async (baiId: string, meetingUuid: string) =>
    (await query<{ id: string; status: string; cohort_session_id: string | null; bai_viet_id: string | null; vtt_r2_key_gemini: string | null }>(
      "SELECT id, status, cohort_session_id, bai_viet_id, vtt_r2_key_gemini FROM lop_hoc.zoom_transcript_jobs WHERE bai_viet_id = $1 AND meeting_uuid = $2",
      [baiId, meetingUuid],
    ))[0];
  /** Giành tới khi gặp việc của `meetingUuid` (mọi việc khác cùng DB được ghi nhớ trong `claimed`). */
  async function claimUntil(predicate: (job: Claimed) => boolean): Promise<Claimed> {
    for (let i = 0; i < MAX_CLAIMS; i += 1) {
      const reply = await claim();
      if (reply.status === 204) break;
      expect(reply.status).toBe(200);
      const job = reply.json as unknown as Claimed;
      claimedByJobId.set(job.job_id, job);
      if (predicate(job)) return job;
    }
    throw new Error("claim never returned the expected job");
  }
  /**
   * Giành tới khi hàng đợi cạn (204) và đòi không việc nào khớp `isMine`. Hàng đợi là toàn cục: suite khác chạy
   * song song (thư viện video, bản ghi Zoom) thêm phần đã chép bất cứ lúc nào, nên "một lần claim ra 204" không
   * chứng minh được việc của test này không được giao.
   */
  async function claimNothingOf(isMine: (job: Claimed) => boolean): Promise<void> {
    for (let i = 0; i < MAX_CLAIMS; i += 1) {
      const reply = await claim();
      if (reply.status === 204) return;
      expect(reply.status).toBe(200);
      const job = reply.json as unknown as Claimed;
      claimedByJobId.set(job.job_id, job);
      expect(isMine(job)).toBe(false);
    }
    throw new Error("claim never ran dry");
  }
  /** Giành hết việc đang sẵn (của suite khác) để vòng tranh chấp sau chỉ còn việc của test. */
  const drainQueue = () => claimNothingOf(() => false);

  async function call(path: string, options: { token?: string | null; header?: string; body?: unknown; noBody?: boolean } = {}): Promise<Reply> {
    const headers: Record<string, string> = options.noBody ? {} : { "content-type": "application/json" };
    if (options.header !== undefined) headers.authorization = options.header;
    else if (options.token !== null) headers.authorization = `Bearer ${options.token ?? TOKEN}`;
    const response = await fetch(`${baseUrl}/v1/stt${path}`, {
      method: "POST",
      headers,
      body: options.noBody ? undefined : JSON.stringify(options.body ?? {}),
    });
    const text = await response.text();
    return { status: response.status, text, json: text ? JSON.parse(text) : {} };
  }
  const claim = (options: Parameters<typeof call>[1] = {}) => call("/jobs/claim", options);
  const heartbeat = (jobId: string, leaseToken: string) => call(`/jobs/${jobId}/heartbeat`, { body: { lease_token: leaseToken } });
  const complete = (jobId: string, body: unknown) => call(`/jobs/${jobId}/complete`, { body });
  const chapters = (jobId: string, body: unknown) => call(`/jobs/${jobId}/chapters`, { body });
  const fail = (jobId: string, leaseToken: string, errorCode = "cloud_http_500") => call(`/jobs/${jobId}/fail`, { body: { lease_token: leaseToken, error_code: errorCode } });
  /**
   * Claims until the job of `meetingUuid` shows up; returns it. Jobs of the same test that come first are remembered, so a
   * later call for them returns the token it already received instead of waiting for a claim that will not come again.
   */
  const claimedByJobId = new Map<string, Claimed>();
  async function claimJobOf(meetingUuid: string, sessionId: string, options: { fresh?: boolean } = {}): Promise<Claimed> {
    for (let i = 0; i < MAX_CLAIMS; i += 1) {
      const row = await jobRow(sessionId, meetingUuid);
      const known = row ? claimedByJobId.get(row.id) : undefined;
      if (!options.fresh && known && row?.status === "running" && row.lease_token === known.lease_token) return known;
      if (options.fresh && known && row?.status === "running" && row.lease_token !== known.lease_token) return claimedByJobId.get(row.id)!;
      const reply = await claim();
      if (reply.status === 204) break;
      const job = reply.json as unknown as Claimed;
      claimedByJobId.set(job.job_id, job);
      if (options.fresh && job.job_id === (await jobRow(sessionId, meetingUuid))?.id) return job;
    }
    throw new Error("claim never returned the expected job");
  }

  beforeAll(async () => {
    const env = loadChaosDb01Env();
    savedEnv = new Map([...Object.keys(env), "STT_SERVICE_TOKEN", "STT_DISPLAY_PROVIDER"].map((key) => [key, process.env[key]]));
    Object.assign(process.env, { ...env, DATABASE_URL: API_DATABASE_URL, STT_SERVICE_TOKEN: TOKEN });
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      consoleSpies.push(jest.spyOn(console, method).mockImplementation(captureArgs));
    }

    db = new Client({ connectionString: DATABASE_URL });
    await db.connect();
    // Hàng đợi chuyển chữ là toàn cục: `claim` tạo và giành việc cho mọi phần đã chép, kể cả fixture của suite khác.
    // Khoá giữ tới khi đóng kết nối ⇒ ba suite stt không chạy chồng nhau dù jest chia worker; chờ khoá có thể lâu nên hook này có trần rộng.
    await db.query("SELECT pg_advisory_lock($1)", [STT_QUEUE_LOCK_KEY]);
    courseId = (await query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Khoá stt') RETURNING id", [`stt-course-${suffix}`]))[0]!.id;
    ids.courses.push(courseId);
    versionId = (await query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'STT v1') RETURNING id", [courseId, `stt-${suffix}`]))[0]!.id;
    ids.versions.push(versionId);

    const { AppModule, HNCA_APP_OPTIONS } = await import("../../app.module.js");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(R2Client).useValue(fakeR2).compile();
    app = moduleRef.createNestApplication(HNCA_APP_OPTIONS);
    app.useLogger(capturingLogger);
    app.setGlobalPrefix("v1", { exclude: ["health", "health/{*path}"] });
    await app.init();
    await app.listen(0);
    const address = app.getHttpServer().address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : address}`;
  }, 900_000);

  afterEach(async () => {
    claimedByJobId.clear();
    await query("DELETE FROM lop_hoc.zoom_transcript_jobs WHERE meeting_uuid LIKE $1", [`${UUID_PREFIX}-%`]);
    await query("DELETE FROM lop_hoc.zoom_recording_files WHERE meeting_uuid LIKE $1", [`${UUID_PREFIX}-%`]);
    await query("DELETE FROM lop_hoc.session_video_chapters WHERE bai_viet_id = ANY($1::bigint[])", [videoBaiIds]);
    await query("DELETE FROM lop_hoc.bai_viet_video WHERE bai_viet_id = ANY($1::bigint[])", [videoBaiIds]);
    await query("DELETE FROM lop_hoc.bai_viet WHERE id = ANY($1::bigint[])", [videoBaiIds]);
    await query("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1::bigint[])", [userIds]);
    videoBaiIds.length = 0;
    userIds.length = 0;
    fakeR2.objects.clear();
    fakeR2.headCalls = [];
    fakeR2.failHead = false;
  });

  afterAll(async () => {
    await app?.close();
    for (const spy of consoleSpies) spy.mockRestore();
    if (db) {
      await query("DELETE FROM lop_hoc.cohort_sessions WHERE id = ANY($1::bigint[])", [ids.sessions]);
      await query("DELETE FROM lop_hoc.cohorts WHERE id = ANY($1::bigint[])", [ids.cohorts]);
      await query("DELETE FROM lop_hoc.lessons WHERE id = ANY($1::bigint[])", [ids.lessons]);
      await query("DELETE FROM lop_hoc.curriculum_versions WHERE id = ANY($1::bigint[])", [ids.versions]);
      await query("DELETE FROM lop_hoc.courses WHERE id = ANY($1::bigint[])", [ids.courses]);
      await db.end();
    }
    for (const [key, value] of savedEnv ?? []) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("the app connects to the database as hnca_api_user", async () => {
    const { PrismaService } = await import("../../common/database/prisma.service.js");
    const rows = await app.get(PrismaService).$queryRaw<Array<{ current_user: string }>>`SELECT current_user`;
    expect(rows[0]?.current_user).toBe("hnca_api_user");
  });

  describe("token", () => {
    it("missing, wrong, same-length wrong and non-Bearer tokens ⇒ 401 INVALID_SERVICE_KEY on all four routes, zero rows written", async () => {
      const s = await newSession();
      const part = await addPart(s);
      const wrongSameLength = "x".repeat(TOKEN.length);
      const attempts: Array<Parameters<typeof call>[1]> = [
        { token: null },
        { token: "wrong" },
        { token: wrongSameLength },
        { token: `${TOKEN}extra` },
        { token: TOKEN.slice(0, -1) },
        { header: TOKEN },
        { header: `Basic ${TOKEN}` },
        { header: `bearer ${TOKEN}` },
        { header: "Bearer " },
      ];
      const lease = randomUUID();
      for (const options of attempts) {
        const replies = [
          await claim(options),
          await call("/jobs/1/heartbeat", { ...options, body: { lease_token: lease } }),
          await call("/jobs/1/complete", { ...options, body: { lease_token: lease, vtt: { openai: `${part.prefix}transcript.openai.vtt` }, stats: {} } }),
          await call("/jobs/1/fail", { ...options, body: { lease_token: lease, error_code: "x" } }),
        ];
        for (const reply of replies) {
          expect(reply.status).toBe(401);
          expect(reply.json.error?.code).toBe("INVALID_SERVICE_KEY");
        }
      }
      await expect(countJobs()).resolves.toBe(0);
      expect(fakeR2.headCalls).toEqual([]);
    });

    it("the correct token ⇒ claim reaches the handler", async () => {
      const reply = await claim();
      expect([200, 204]).toContain(reply.status);
    });

    it("claim with no body and no content-type (exactly what the service sends) reaches the handler, and with the wrong token is still 401", async () => {
      expect([200, 204]).toContain((await claim({ noBody: true })).status);
      expect((await claim({ noBody: true, token: "x".repeat(40) })).status).toBe(401);
    });
  });

  describe("claim", () => {
    it("creates a job for an M4A part that is copied, never for one that is not copied or has no M4A", async () => {
      const s = await newSession();
      const copied = await addPart(s);
      const pending = await addPart(s, { m4a: "pending" });
      await query(
        "INSERT INTO lop_hoc.zoom_recording_files (cohort_session_id, meeting_uuid, zoom_file_id, file_type, status, r2_key) VALUES ($1, $2, 'mp4-only', 'MP4', 'copied', 'zoom-recordings/x/y/z/mp4only.mp4')",
        [s.sessionId, `${UUID_PREFIX}-mp4only`],
      );

      const job = await claimJobOf(copied.meetingUuid, s.sessionId);

      expect(job.audio_r2_key).toBe(copied.audioKey);
      expect(await jobRow(s.sessionId, pending.meetingUuid)).toBeUndefined();
      expect(await jobRow(s.sessionId, `${UUID_PREFIX}-mp4only`)).toBeUndefined();
      await expect(countJobs()).resolves.toBe(1);
    });

    it("an M4A that already has its R2 key but is still being copied never starts a job, and a job whose M4A stops being copied is not handed out", async () => {
      const s = await newSession();
      const copying = await addPart(s, { m4a: "copying" });
      const ready = await addPart(s);
      const job = await claimJobOf(ready.meetingUuid, s.sessionId);
      expect(job.audio_r2_key).toBe(ready.audioKey);
      expect(await jobRow(s.sessionId, copying.meetingUuid)).toBeUndefined();

      const later = await addPart(s);
      await app.get(SttJobsRepository).enqueueMissingJobs();
      expect((await jobRow(s.sessionId, later.meetingUuid))?.status).toBe("queued");
      await query("UPDATE lop_hoc.zoom_recording_files SET status = 'copying' WHERE meeting_uuid = $1 AND file_type = 'M4A'", [later.meetingUuid]);
      for (let i = 0; i < MAX_CLAIMS; i += 1) {
        const reply = await claim();
        if (reply.status === 204) break;
        expect((reply.json as unknown as Claimed).audio_r2_key).not.toBe(later.audioKey);
      }
      expect((await jobRow(s.sessionId, later.meetingUuid))?.status).toBe("queued");
    });

    it("a job row locked by another transaction is skipped: claim neither waits for it nor takes it", async () => {
      const s = await newSession();
      const part = await addPart(s);
      await app.get(SttJobsRepository).enqueueMissingJobs();
      const row = (await jobRow(s.sessionId, part.meetingUuid))!;
      expect(row.status).toBe("queued");

      const holder = new Client({ connectionString: DATABASE_URL });
      await holder.connect();
      try {
        await holder.query("BEGIN");
        await holder.query("SELECT id FROM lop_hoc.zoom_transcript_jobs WHERE id = $1 FOR UPDATE", [row.id]);
        const outcome = await Promise.race([
          (async () => {
            for (let i = 0; i < MAX_CLAIMS; i += 1) {
              const reply = await claim();
              if (reply.status === 204) return "idle";
              expect((reply.json as unknown as Claimed).job_id).not.toBe(row.id);
            }
            return "idle";
          })(),
          new Promise<string>((resolve) => setTimeout(() => resolve("waited-on-the-lock"), 15_000)),
        ]);
        expect(outcome).toBe("idle");
      } finally {
        await holder.query("ROLLBACK");
        await holder.end();
      }
      expect((await jobRow(s.sessionId, part.meetingUuid))?.status).toBe("queued");
      expect((await claimJobOf(part.meetingUuid, s.sessionId)).job_id).toBe(row.id);
    });

    it("returns job id, a fresh lease token, audio key, Zoom VTT key (or null) and the output prefix; the row is running with a ~30 min lease", async () => {
      const s = await newSession();
      const withZoom = await addPart(s, { transcript: "copied" });
      const withoutZoom = await addPart(s);
      const first = await claimJobOf(withZoom.meetingUuid, s.sessionId);
      const second = await claimJobOf(withoutZoom.meetingUuid, s.sessionId);

      expect(first).toEqual({
        job_id: expect.stringMatching(/^[1-9][0-9]*$/),
        lease_token: expect.stringMatching(/^[0-9a-f-]{36}$/),
        audio_r2_key: withZoom.audioKey,
        zoom_vtt_r2_key: withZoom.vttKey,
        output_prefix: withZoom.prefix,
      });
      expect(second.zoom_vtt_r2_key).toBeNull();
      expect(second.output_prefix).toBe(withoutZoom.prefix);
      expect(first.lease_token).not.toBe(second.lease_token);

      const row = (await jobRow(s.sessionId, withZoom.meetingUuid))!;
      expect(row.status).toBe("running");
      expect(row.lease_token).toBe(first.lease_token);
      const leaseMinutes = ((row.lease_until as Date).getTime() - Date.now()) / 60_000;
      expect(leaseMinutes).toBeGreaterThan(29);
      expect(leaseMinutes).toBeLessThanOrEqual(30);
    });

    it("answers 204 with an empty body when there is nothing left", async () => {
      const reply = await (async () => {
        for (let i = 0; i < MAX_CLAIMS; i += 1) {
          const r = await claim();
          if (r.status === 204) return r;
        }
        throw new Error("claim never ran dry");
      })();
      expect(reply.status).toBe(204);
      expect(reply.text).toBe("");
    });

    it("two concurrent claims with two jobs ready ⇒ two different jobs, every round", async () => {
      // Suite khác chạy song song có thể chen việc vào giữa lúc dọn hàng đợi và lúc giành: vòng đó vẫn phải không trùng việc,
      // nhưng chỉ vòng mà cả hai lần giành rơi vào việc của test mới được tính là vòng tranh chấp hợp lệ.
      let contested = 0;
      for (let round = 0; contested < 6 && round < 30; round += 1) {
        await drainQueue();
        const s = await newSession();
        const a = await addPart(s);
        const b = await addPart(s);
        const [x, y] = await Promise.all([claim(), claim()]);
        expect([x.status, y.status]).toEqual([200, 200]);
        const claimed = [x, y].map((r) => r.json as unknown as Claimed);
        expect(new Set(claimed.map((job) => job.job_id)).size).toBe(2);
        if (claimed.every((job) => job.audio_r2_key === a.audioKey || job.audio_r2_key === b.audioKey)) {
          const rows = await Promise.all([jobRow(s.sessionId, a.meetingUuid), jobRow(s.sessionId, b.meetingUuid)]);
          expect(rows.map((r) => r?.status)).toEqual(["running", "running"]);
          expect(new Set(rows.map((r) => r?.id))).toEqual(new Set(claimed.map((job) => job.job_id)));
          contested += 1;
        }
        await afterEachCleanup();
      }
      expect(contested).toBe(6);
    });

    it("two concurrent claims with one job ready ⇒ exactly one 200 and one 204, never the same job twice", async () => {
      // Như trên: vòng có việc của suite khác chen vào chỉ được kiểm không trùng việc, không tính vào số vòng hợp lệ.
      let contested = 0;
      for (let round = 0; contested < 6 && round < 30; round += 1) {
        await drainQueue();
        const s = await newSession();
        const part = await addPart(s);
        const replies = await Promise.all(Array.from({ length: 4 }, () => claim()));
        expect(replies.every((r) => r.status === 200 || r.status === 204)).toBe(true);
        const won = replies.filter((r) => r.status === 200).map((r) => r.json as unknown as Claimed);
        expect(new Set(won.map((job) => job.job_id)).size).toBe(won.length);
        expect(won.filter((job) => job.audio_r2_key === part.audioKey).length).toBeLessThanOrEqual(1);
        if (won.every((job) => job.audio_r2_key === part.audioKey)) {
          expect(won).toHaveLength(1);
          expect(replies.filter((r) => r.status === 204)).toHaveLength(3);
          expect((await jobRow(s.sessionId, part.meetingUuid))?.status).toBe("running");
          contested += 1;
        }
        await afterEachCleanup();
      }
      expect(contested).toBe(6);
    });

    it("a running job past its lease is claimed again (new token, attempts + 1); one still inside its lease is not", async () => {
      const s = await newSession();
      const part = await addPart(s);
      const first = await claimJobOf(part.meetingUuid, s.sessionId);

      await claimNothingOf((job) => job.job_id === first.job_id);
      expect((await jobRow(s.sessionId, part.meetingUuid))?.lease_token).toBe(first.lease_token);

      await setJob(s.sessionId, part.meetingUuid, "lease_until = now() - interval '1 second'");
      const second = await claimJobOf(part.meetingUuid, s.sessionId, { fresh: true });

      expect(second.job_id).toBe(first.job_id);
      expect(second.lease_token).not.toBe(first.lease_token);
      const row = (await jobRow(s.sessionId, part.meetingUuid))!;
      expect([row.status, row.attempts, row.lease_token]).toEqual(["running", 1, second.lease_token]);
    });

    it("a job that already burned its tries is not reclaimed after its lease expires: it becomes failed(lease_expired)", async () => {
      const s = await newSession();
      const part = await addPart(s);
      await claimJobOf(part.meetingUuid, s.sessionId);
      await setJob(s.sessionId, part.meetingUuid, "attempts = 2, lease_until = now() - interval '1 second'");

      for (let i = 0; i < 5; i += 1) {
        const reply = await claim();
        if (reply.status === 204) break;
        expect((reply.json as unknown as Claimed).job_id).not.toBe((await jobRow(s.sessionId, part.meetingUuid))!.id);
      }

      const row = (await jobRow(s.sessionId, part.meetingUuid))!;
      expect([row.status, row.attempts, row.last_error_code]).toEqual(["failed", 3, "lease_expired"]);
    });

    it("waits for the Zoom TRANSCRIPT file while it is pending, goes ahead once copied, failed, or the audio is over a day old", async () => {
      const s = await newSession();
      const waiting = await addPart(s, { transcript: "pending" });
      const stale = await addPart(s, { transcript: "pending", copiedHoursAgo: 25 });
      const broken = await addPart(s, { transcript: "failed" });

      const seen = new Set<string>();
      for (let i = 0; i < MAX_CLAIMS; i += 1) {
        const reply = await claim();
        if (reply.status === 204) break;
        const job = reply.json as unknown as Claimed;
        seen.add(job.audio_r2_key);
        expect(job.zoom_vtt_r2_key).toBeNull();
      }
      expect(seen.has(waiting.audioKey)).toBe(false);
      expect(seen.has(stale.audioKey)).toBe(true);
      expect(seen.has(broken.audioKey)).toBe(true);

      await query("UPDATE lop_hoc.zoom_recording_files SET status = 'copied', r2_key = $2, copied_at = now() WHERE meeting_uuid = $1 AND file_type = 'TRANSCRIPT'", [waiting.meetingUuid, waiting.vttKey]);
      const job = await claimJobOf(waiting.meetingUuid, s.sessionId);
      expect(job.zoom_vtt_r2_key).toBe(waiting.vttKey);
    });

    it("takes the Zoom CC file as the VTT when there is no copied TRANSCRIPT, and prefers TRANSCRIPT when both are copied", async () => {
      const s = await newSession();
      const onlyCc = await addPart(s, { cc: "copied" });
      const both = await addPart(s, { cc: "copied", transcript: "copied" });
      const transcriptFailed = await addPart(s, { cc: "copied", transcript: "failed" });

      expect((await claimJobOf(onlyCc.meetingUuid, s.sessionId)).zoom_vtt_r2_key).toBe(onlyCc.ccKey);
      expect((await claimJobOf(both.meetingUuid, s.sessionId)).zoom_vtt_r2_key).toBe(both.vttKey);
      expect((await claimJobOf(transcriptFailed.meetingUuid, s.sessionId)).zoom_vtt_r2_key).toBe(transcriptFailed.ccKey);
    });

    it("waits for the Zoom CC file while it is pending, goes ahead once copied, failed, or the audio is over a day old", async () => {
      const s = await newSession();
      const waiting = await addPart(s, { cc: "pending" });
      const stale = await addPart(s, { cc: "pending", copiedHoursAgo: 25 });
      const broken = await addPart(s, { cc: "failed" });
      const transcriptReadyCcPending = await addPart(s, { cc: "pending", transcript: "copied" });

      const seen = new Set<string>();
      for (let i = 0; i < MAX_CLAIMS; i += 1) {
        const reply = await claim();
        if (reply.status === 204) break;
        seen.add((reply.json as unknown as Claimed).audio_r2_key);
      }
      expect(seen.has(waiting.audioKey)).toBe(false);
      expect(seen.has(transcriptReadyCcPending.audioKey)).toBe(false);
      expect(seen.has(stale.audioKey)).toBe(true);
      expect(seen.has(broken.audioKey)).toBe(true);

      await query("UPDATE lop_hoc.zoom_recording_files SET status = 'copied', r2_key = $2, copied_at = now() WHERE meeting_uuid = $1 AND file_type = 'CC'", [waiting.meetingUuid, waiting.ccKey]);
      expect((await claimJobOf(waiting.meetingUuid, s.sessionId)).zoom_vtt_r2_key).toBe(waiting.ccKey);
    });
  });

  describe("video (bai_viet_id, migration 073)", () => {
    it("a copied M4A of a video makes a job with bai_viet_id and no session; claim hands out its key and an output prefix under thu-vien", async () => {
      const v = await addVideoPart();

      const job = await claimUntil((j) => j.audio_r2_key === v.m4a);

      expect(job.output_prefix).toBe(v.prefix);
      expect(job.zoom_vtt_r2_key).toBeNull();
      const row = (await videoJobRow(v.baiId, v.meetingUuid))!;
      expect([row.status, row.cohort_session_id, row.bai_viet_id]).toEqual(["running", null, v.baiId]);
    });

    it("a video with only a copied MP4 (no M4A row) is transcribed from the MP4; with an M4A row still pending it waits", async () => {
      const mp4Only = await addVideoPart({ m4a: null });
      const waiting = await addVideoPart({ m4a: "pending" });

      const job = await claimUntil((j) => j.audio_r2_key === mp4Only.mp4);

      expect(job.output_prefix).toBe(mp4Only.prefix);
      expect(await videoJobRow(waiting.baiId, waiting.meetingUuid)).toBeUndefined();
      await claimNothingOf((j) => j.output_prefix === waiting.prefix);
    });

    it("prefers the M4A over the MP4 when both are copied", async () => {
      const v = await addVideoPart();

      const job = await claimUntil((j) => j.audio_r2_key === v.m4a || j.audio_r2_key === v.mp4);

      expect(job.audio_r2_key).toBe(v.m4a);
    });

    it("waits for the Zoom TRANSCRIPT of a video while pending, and hands out its key once copied", async () => {
      const waiting = await addVideoPart({ transcript: "pending" });
      await claimNothingOf((j) => j.output_prefix === waiting.prefix);
      expect((await videoJobRow(waiting.baiId, waiting.meetingUuid))?.status).toBe("queued");
      await query("UPDATE lop_hoc.zoom_recording_files SET status = 'copied', r2_key = $2, copied_at = now() WHERE bai_viet_id = $1 AND file_type = 'TRANSCRIPT'", [waiting.baiId, waiting.vtt]);

      const job = await claimUntil((j) => j.audio_r2_key === waiting.m4a);

      expect(job.zoom_vtt_r2_key).toBe(waiting.vtt);
    });

    it("a session job and a video job that share a meeting_uuid never take each other's files, keys or rows", async () => {
      const s = await newSession();
      const part = await addPart(s);
      const v = await addVideoPart({ meetingUuid: part.meetingUuid });

      const sessionJob = await claimUntil((j) => j.audio_r2_key === part.audioKey);
      const videoJob = await claimUntil((j) => j.audio_r2_key === v.m4a);

      expect(sessionJob.output_prefix).toBe(part.prefix);
      expect(videoJob.output_prefix).toBe(v.prefix);
      expect(sessionJob.job_id).not.toBe(videoJob.job_id);
      const rows = await query<{ cohort_session_id: string | null; bai_viet_id: string | null }>("SELECT cohort_session_id, bai_viet_id FROM lop_hoc.zoom_transcript_jobs WHERE meeting_uuid = $1 ORDER BY id", [part.meetingUuid]);
      expect(rows).toHaveLength(2);
      expect(rows.map((r) => [r.cohort_session_id, r.bai_viet_id])).toEqual(expect.arrayContaining([[s.sessionId, null], [null, v.baiId]]));

      // Hoàn tất việc của video bằng khoá của buổi học thì bị chặn (khác output_prefix); bằng khoá của chính nó thì xong, việc buổi học không đổi.
      fakeR2.objects.set(`${part.prefix}transcript.gemini.vtt`, 10);
      fakeR2.objects.set(`${v.prefix}transcript.gemini.vtt`, 10);
      const wrong = await complete(videoJob.job_id, { lease_token: videoJob.lease_token, vtt: { gemini: `${part.prefix}transcript.gemini.vtt` }, stats: { words: 1 } });
      expect(wrong.status).toBe(400);
      const ok = await complete(videoJob.job_id, { lease_token: videoJob.lease_token, vtt: { gemini: `${v.prefix}transcript.gemini.vtt` }, stats: { words: 1 } });
      expect(ok.status).toBe(200);
      expect((await videoJobRow(v.baiId, v.meetingUuid))?.vtt_r2_key_gemini).toBe(`${v.prefix}transcript.gemini.vtt`);
      expect((await jobRow(s.sessionId, part.meetingUuid))?.status).toBe("running");
    });

    it("claim twice does not duplicate a video job (unique on bai_viet_id + meeting_uuid) and a failed video job follows the same cooldown rule", async () => {
      const v = await addVideoPart();
      const job = await claimUntil((j) => j.audio_r2_key === v.m4a);
      await claimNothingOf((j) => j.output_prefix === v.prefix);
      await expect(query<{ n: string }>("SELECT count(*)::text AS n FROM lop_hoc.zoom_transcript_jobs WHERE bai_viet_id = $1", [v.baiId]).then((r) => r[0]!.n)).resolves.toBe("1");

      expect((await fail(job.job_id, job.lease_token)).status).toBe(200);
      expect((await videoJobRow(v.baiId, v.meetingUuid))?.status).toBe("failed");
      await claimNothingOf((j) => j.output_prefix === v.prefix);
    });
  });

  describe("chapters (H10: chương AI gợi ý cho video, chờ staff duyệt)", () => {
    const PAIR = [{ start_sec: 0, title: "Mở đầu" }, { start_sec: 300, title: "Phần hai" }];
    const chapterRows = (baiId: string) =>
      query<{ start_sec: number; title: string; source: string; approved_at: Date | null; approved_by: string | null; created_by: string | null; cohort_session_id: string | null }>(
        "SELECT start_sec, title, source, approved_at, approved_by, created_by, cohort_session_id FROM lop_hoc.session_video_chapters WHERE bai_viet_id = $1 ORDER BY start_sec",
        [baiId],
      );
    async function videoJob() {
      const v = await addVideoPart();
      const job = await claimUntil((j) => j.audio_r2_key === v.m4a);
      return { v, job };
    }

    it("claim hands out bai_viet_id for a video job only; a session job has no such key", async () => {
      const { v, job } = await videoJob();
      expect(job.bai_viet_id).toBe(v.baiId);
      const s = await newSession();
      const part = await addPart(s);
      const sessionJob = await claimJobOf(part.meetingUuid, s.sessionId);
      expect(sessionJob).not.toHaveProperty("bai_viet_id");
    });

    it("the holder's chapters are stored as source 'ai', unapproved, with no author, tied to the video and no session", async () => {
      const { v, job } = await videoJob();

      const reply = await chapters(job.job_id, { lease_token: job.lease_token, chapters: PAIR });

      expect([reply.status, reply.json]).toEqual([200, { inserted: 2 }]);
      const rows = await chapterRows(v.baiId);
      expect(rows.map((r) => [r.start_sec, r.title, r.source, r.approved_at, r.approved_by, r.created_by, r.cohort_session_id])).toEqual([
        [0, "Mở đầu", "ai", null, null, null, null],
        [300, "Phần hai", "ai", null, null, null, null],
      ]);
    });

    it("repeating the call, or chapters already on the video (staff or an earlier suggestion), inserts nothing", async () => {
      const { v, job } = await videoJob();
      await chapters(job.job_id, { lease_token: job.lease_token, chapters: PAIR });

      const again = await chapters(job.job_id, { lease_token: job.lease_token, chapters: [{ start_sec: 0, title: "Khác" }, { start_sec: 900, title: "Mới" }] });

      expect([again.status, again.json]).toEqual([200, { inserted: 0 }]);
      expect((await chapterRows(v.baiId)).map((r) => r.title)).toEqual(["Mở đầu", "Phần hai"]);

      const staffVideo = await addVideoPart();
      const staffJob = await claimUntil((j) => j.audio_r2_key === staffVideo.m4a);
      await query("INSERT INTO lop_hoc.session_video_chapters (bai_viet_id, start_sec, title, source, approved_at) VALUES ($1, 10, 'Staff nhập', 'staff', now())", [staffVideo.baiId]);
      expect((await chapters(staffJob.job_id, { lease_token: staffJob.lease_token, chapters: PAIR })).json).toEqual({ inserted: 0 });
      expect((await chapterRows(staffVideo.baiId)).map((r) => r.title)).toEqual(["Staff nhập"]);
    });

    it("a wrong, stale or finished lease ⇒ 409 LEASE_LOST and nothing is written", async () => {
      const { v, job } = await videoJob();

      const wrong = await chapters(job.job_id, { lease_token: "11111111-2222-4333-8444-555555555555", chapters: PAIR });
      expect([wrong.status, wrong.json.error?.code]).toEqual([409, "LEASE_LOST"]);
      expect((await chapters("9999999999", { lease_token: job.lease_token, chapters: PAIR })).status).toBe(409);
      expect(await chapterRows(v.baiId)).toEqual([]);

      fakeR2.objects.set(`${v.prefix}transcript.gemini.vtt`, 100);
      expect((await complete(job.job_id, { lease_token: job.lease_token, vtt: { gemini: `${v.prefix}transcript.gemini.vtt` } })).status).toBe(200);
      const late = await chapters(job.job_id, { lease_token: job.lease_token, chapters: PAIR });
      expect([late.status, late.json.error?.code]).toEqual([409, "LEASE_LOST"]);
      expect(await chapterRows(v.baiId)).toEqual([]);
    });

    it("a session job ⇒ 422 and no chapter row for the session", async () => {
      const s = await newSession();
      const part = await addPart(s);
      const job = await claimJobOf(part.meetingUuid, s.sessionId);

      const reply = await chapters(job.job_id, { lease_token: job.lease_token, chapters: PAIR });

      expect([reply.status, reply.json.error?.code]).toEqual([422, "UNPROCESSABLE_ENTITY"]);
      expect(Number((await query<{ n: string }>("SELECT count(*) AS n FROM lop_hoc.session_video_chapters WHERE cohort_session_id = $1", [s.sessionId]))[0]!.n)).toBe(0);
    });

    it("a wrong service token ⇒ 401 before anything runs", async () => {
      const { v, job } = await videoJob();
      const reply = await call(`/jobs/${job.job_id}/chapters`, { token: "wrong-token-value", body: { lease_token: job.lease_token, chapters: PAIR } });
      expect([reply.status, reply.json.error?.code]).toEqual([401, "INVALID_SERVICE_KEY"]);
      expect(await chapterRows(v.baiId)).toEqual([]);
    });

    it.each([
      ["no chapters", []],
      ["too many (41)", Array.from({ length: 41 }, (_, i) => ({ start_sec: i * 100, title: `c${i}` }))],
      ["duplicate start_sec", [{ start_sec: 10, title: "a" }, { start_sec: 10, title: "b" }]],
      ["negative start", [{ start_sec: -1, title: "a" }]],
      ["fractional start", [{ start_sec: 1.5, title: "a" }]],
      ["start beyond a day", [{ start_sec: 86401, title: "a" }]],
      ["empty title", [{ start_sec: 0, title: "   " }]],
      ["title over 120 chars", [{ start_sec: 0, title: "x".repeat(121) }]],
      ["title with a newline", [{ start_sec: 0, title: "dòng một\ndòng hai" }]],
      ["title with a control char", [{ start_sec: 0, title: "a\u0007b" }]],
      ["title with a zero-width char", [{ start_sec: 0, title: "a\u200bb" }]],
      ["extra field on a chapter", [{ start_sec: 0, title: "a", approved: true }]],
    ])("invalid chapters (%s) ⇒ 400 and the job stays running with no rows", async (_name, list) => {
      const { v, job } = await videoJob();

      const reply = await chapters(job.job_id, { lease_token: job.lease_token, chapters: list });

      expect(reply.status).toBe(400);
      expect(await chapterRows(v.baiId)).toEqual([]);
      expect((await videoJobRow(v.baiId, v.meetingUuid))!.status).toBe("running");
    });

    it("a body with extra keys or a malformed lease token ⇒ 400", async () => {
      const { job } = await videoJob();
      expect((await chapters(job.job_id, { lease_token: job.lease_token, chapters: PAIR, approve: true })).status).toBe(400);
      expect((await chapters(job.job_id, { lease_token: "not-a-uuid", chapters: PAIR })).status).toBe(400);
    });

    it("the job still completes after chapters, and logs carry no title, token or key", async () => {
      capturedLogs.length = 0;
      const { v, job } = await videoJob();
      const title = "TIÊU-ĐỀ-BÍ-MẬT-CỦA-CHƯƠNG";

      await chapters(job.job_id, { lease_token: job.lease_token, chapters: [{ start_sec: 0, title }, { start_sec: 300, title: "Phần hai" }] });
      fakeR2.objects.set(`${v.prefix}transcript.gemini.vtt`, 100);
      const done = await complete(job.job_id, { lease_token: job.lease_token, vtt: { gemini: `${v.prefix}transcript.gemini.vtt` } });

      expect(done.status).toBe(200);
      const logs = capturedLogs.join("\n");
      expect(logs).toContain("op=chapters outcome=chapters_added");
      for (const secret of [title, "Phần hai", job.lease_token, v.m4a, v.meetingUuid]) expect(logs).not.toContain(secret);
    });
  });

  describe("heartbeat", () => {
    it("extends the lease of the holder; a job reclaimed by someone else, finished, or unknown ⇒ 409 LEASE_LOST", async () => {
      const s = await newSession();
      const part = await addPart(s);
      const first = await claimJobOf(part.meetingUuid, s.sessionId);
      await setJob(s.sessionId, part.meetingUuid, "lease_until = now() + interval '1 minute'");

      const ok = await heartbeat(first.job_id, first.lease_token);
      expect(ok.status).toBe(200);
      const extended = new Date(ok.json.lease_until as string).getTime();
      expect((extended - Date.now()) / 60_000).toBeGreaterThan(29);

      await setJob(s.sessionId, part.meetingUuid, "lease_until = now() - interval '1 second'");
      const second = await claimJobOf(part.meetingUuid, s.sessionId, { fresh: true });
      const lost = await heartbeat(first.job_id, first.lease_token);
      expect(lost.status).toBe(409);
      expect(lost.json.error?.code).toBe("LEASE_LOST");
      expect((await heartbeat(second.job_id, second.lease_token)).status).toBe(200);

      expect((await heartbeat("9223372036854775000", randomUUID())).status).toBe(409);
      await fail(second.job_id, second.lease_token);
      expect((await heartbeat(second.job_id, second.lease_token)).status).toBe(409);
    });

    it("malformed id or lease token ⇒ 400", async () => {
      expect((await call("/jobs/abc/heartbeat", { body: { lease_token: randomUUID() } })).status).toBe(400);
      expect((await call("/jobs/1/heartbeat", { body: { lease_token: "not-a-uuid" } })).status).toBe(400);
      expect((await call("/jobs/1/heartbeat", { body: {} })).status).toBe(400);
    });
  });

  describe("complete", () => {
    async function runningJob() {
      const s = await newSession();
      const part = await addPart(s);
      const job = await claimJobOf(part.meetingUuid, s.sessionId);
      return { s, part, job };
    }

    it("a key outside the output prefix, with another file name, or with path traversal ⇒ 400 and the job stays running", async () => {
      const { s, part, job } = await runningJob();
      const other = await newSession();
      const otherPart = await addPart(other);
      const bad = [
        `${otherPart.prefix}transcript.openai.vtt`,
        `${part.prefix}other.vtt`,
        `${part.prefix}transcript.gemini.vtt`,
        `${part.prefix}../transcript.openai.vtt`,
        `${part.prefix}sub/transcript.openai.vtt`,
        `${part.prefix.slice(0, -1)}transcript.openai.vtt`,
        part.audioKey,
      ];
      for (const key of bad) fakeR2.objects.set(key, 100);

      for (const key of bad) {
        const reply = await complete(job.job_id, { lease_token: job.lease_token, vtt: { openai: key }, stats: {} });
        expect([key, reply.status, reply.json.error?.code]).toEqual([key, 400, "VALIDATION_FAILED"]);
      }
      expect((await complete(job.job_id, { lease_token: job.lease_token, vtt: {}, stats: {} })).status).toBe(400);
      expect((await complete(job.job_id, { lease_token: job.lease_token, vtt: { gemini: `${part.prefix}transcript.openai.vtt` }, stats: {} })).status).toBe(400);
      expect(fakeR2.headCalls).toEqual([]);
      expect((await jobRow(s.sessionId, part.meetingUuid))?.status).toBe("running");
    });

    it("a key that is not on R2 (or is empty) ⇒ 409 STT_OUTPUT_NOT_ON_STORAGE, and a missing second key blocks the whole job", async () => {
      const { s, part, job } = await runningJob();
      const openaiKey = `${part.prefix}transcript.openai.vtt`;
      const geminiKey = `${part.prefix}transcript.gemini.vtt`;

      const absent = await complete(job.job_id, { lease_token: job.lease_token, vtt: { openai: openaiKey }, stats: {} });
      expect([absent.status, absent.json.error?.code]).toEqual([409, "STT_OUTPUT_NOT_ON_STORAGE"]);

      fakeR2.objects.set(openaiKey, 0);
      expect((await complete(job.job_id, { lease_token: job.lease_token, vtt: { openai: openaiKey }, stats: {} })).status).toBe(409);

      fakeR2.objects.set(openaiKey, 321);
      const half = await complete(job.job_id, { lease_token: job.lease_token, vtt: { openai: openaiKey, gemini: geminiKey }, stats: {} });
      expect(half.status).toBe(409);
      expect((await jobRow(s.sessionId, part.meetingUuid))?.status).toBe("running");
    });

    it("R2 unreachable ⇒ 503 UPSTREAM_UNAVAILABLE and the job stays running (retryable)", async () => {
      const { s, part, job } = await runningJob();
      fakeR2.failHead = true;
      const reply = await complete(job.job_id, { lease_token: job.lease_token, vtt: { openai: `${part.prefix}transcript.openai.vtt` }, stats: {} });
      expect([reply.status, reply.json.error?.code]).toEqual([503, "UPSTREAM_UNAVAILABLE"]);
      expect((await jobRow(s.sessionId, part.meetingUuid))?.status).toBe("running");
    });

    it("correct keys ⇒ done, each key in its own column, stats stored, lease cleared; repeating the same call is still 200", async () => {
      const { s, part, job } = await runningJob();
      const openaiKey = `${part.prefix}transcript.openai.vtt`;
      const geminiKey = `${part.prefix}transcript.gemini.vtt`;
      fakeR2.objects.set(openaiKey, 900);
      fakeR2.objects.set(geminiKey, 950);

      const bodyOf = (vtt: Record<string, string>) => ({ lease_token: job.lease_token, vtt, stats: { words: 1234, cues: 210, chunks: 3.5 } });
      const reply = await complete(job.job_id, bodyOf({ openai: openaiKey, gemini: geminiKey }));

      expect([reply.status, reply.json]).toEqual([200, { status: "done" }]);
      const row = (await jobRow(s.sessionId, part.meetingUuid))!;
      expect(row.status).toBe("done");
      expect([row.vtt_r2_key_openai, row.vtt_r2_key_gemini]).toEqual([openaiKey, geminiKey]);
      expect(row.stats).toEqual({ words: 1234, cues: 210, chunks: 3.5 });
      expect(row.lease_until).toBeNull();
      expect(row.lease_token).toBe(job.lease_token); // token giữ lại: lần gọi lại cùng mã sau khi `done` phải nhận ra chính nó
      expect((await complete(job.job_id, bodyOf({ openai: openaiKey, gemini: geminiKey }))).status).toBe(200);
      expect((await complete(job.job_id, bodyOf({ openai: openaiKey }))).status).toBe(409);
      expect((await fail(job.job_id, job.lease_token)).status).toBe(409);
    });

    it("only a Gemini key ⇒ only the Gemini column is set", async () => {
      const { s, part, job } = await runningJob();
      const geminiKey = `${part.prefix}transcript.gemini.vtt`;
      fakeR2.objects.set(geminiKey, 40);
      const reply = await complete(job.job_id, { lease_token: job.lease_token, vtt: { gemini: geminiKey } });
      expect(reply.status).toBe(200);
      const row = (await jobRow(s.sessionId, part.meetingUuid))!;
      expect([row.vtt_r2_key_openai, row.vtt_r2_key_gemini]).toEqual([null, geminiKey]);
    });

    it("a stale lease token (job reclaimed) ⇒ 409 and nothing is written", async () => {
      const { s, part, job } = await runningJob();
      await setJob(s.sessionId, part.meetingUuid, "lease_until = now() - interval '1 second'");
      const second = await claimJobOf(part.meetingUuid, s.sessionId, { fresh: true });
      const openaiKey = `${part.prefix}transcript.openai.vtt`;
      fakeR2.objects.set(openaiKey, 10);

      const stale = await complete(job.job_id, { lease_token: job.lease_token, vtt: { openai: openaiKey } });
      expect([stale.status, stale.json.error?.code]).toEqual([409, "LEASE_LOST"]);
      expect(fakeR2.headCalls).toEqual([]);
      expect((await jobRow(s.sessionId, part.meetingUuid))?.status).toBe("running");
      expect((await complete(second.job_id, { lease_token: second.lease_token, vtt: { openai: openaiKey } })).status).toBe(200);
    });

    it("a job that already failed cannot be completed with its old lease token, and R2 is not even asked", async () => {
      const { s, part, job } = await runningJob();
      const openaiKey = `${part.prefix}transcript.openai.vtt`;
      fakeR2.objects.set(openaiKey, 10);
      expect((await fail(job.job_id, job.lease_token)).status).toBe(200);

      const late = await complete(job.job_id, { lease_token: job.lease_token, vtt: { openai: openaiKey } });

      expect([late.status, late.json.error?.code]).toEqual([409, "LEASE_LOST"]);
      expect(fakeR2.headCalls).toEqual([]);
      const row = (await jobRow(s.sessionId, part.meetingUuid))!;
      expect([row.status, row.vtt_r2_key_openai]).toEqual(["failed", null]);
    });

    it("the write itself checks the lease token and the status: a stale token or a finished job changes no row", async () => {
      const { s, part, job } = await runningJob();
      const repository = app.get(SttJobsRepository);
      const id = BigInt(job.job_id);
      const keys = { openai: `${part.prefix}transcript.openai.vtt`, gemini: null };

      expect(await repository.markDone(id, randomUUID(), keys, "{}")).toBe(false);
      expect((await jobRow(s.sessionId, part.meetingUuid))?.status).toBe("running");
      expect(await repository.markDone(id, job.lease_token, keys, "{}")).toBe(true);

      await setJob(s.sessionId, part.meetingUuid, "status = 'failed', lease_until = NULL");
      expect(await repository.markDone(id, job.lease_token, keys, "{}")).toBe(false);
      expect((await jobRow(s.sessionId, part.meetingUuid))?.status).toBe("failed");
    });

    it("stats that could carry text (strings, nested values, bad keys, too many keys) are refused ⇒ 400", async () => {
      const { job, part } = await runningJob();
      fakeR2.objects.set(`${part.prefix}transcript.openai.vtt`, 10);
      const vtt = { openai: `${part.prefix}transcript.openai.vtt` };
      const tooMany = Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`k${i}`, i]));
      for (const stats of [{ words: "mình làm thế nào" }, { nested: { a: 1 } }, { "Bad Key": 1 }, { words: null }, tooMany]) {
        expect((await complete(job.job_id, { lease_token: job.lease_token, vtt, stats })).status).toBe(400);
      }
      expect((await complete(job.job_id, { lease_token: job.lease_token, vtt, transcript: "mình làm thế nào" })).status).toBe(400);
      expect((await complete(job.job_id, { lease_token: job.lease_token, vtt: { ...vtt, anthropic: vtt.openai } })).status).toBe(400);
    });
  });

  describe("fail", () => {
    it("a failed job is claimable again only after the 6 hour cooldown; after three failures it is never claimable", async () => {
      const s = await newSession();
      const part = await addPart(s);
      const ageFailure = () => setJob(s.sessionId, part.meetingUuid, "started_at = now() - interval '8 hours', finished_at = now() - interval '6 hours 1 minute'");

      for (let attempt = 1; attempt <= 3; attempt += 1) {
        const job = await claimJobOf(part.meetingUuid, s.sessionId, { fresh: true });
        const reply = await fail(job.job_id, job.lease_token, "cloud_http_500");
        expect([reply.status, reply.json]).toEqual([200, { status: "failed", attempts: attempt }]);
        const row = (await jobRow(s.sessionId, part.meetingUuid))!;
        expect([row.status, row.attempts, row.last_error_code, row.lease_until]).toEqual(["failed", attempt, "cloud_http_500", null]);
        expect(row.lease_token).toBe(job.lease_token);

        // Right after the failure the job is cooling down: no claim returns it.
        for (let i = 0; i < 5; i += 1) {
          const early = await claim();
          if (early.status === 204) break;
          expect((early.json as unknown as Claimed).job_id).not.toBe(row.id);
        }
        expect((await jobRow(s.sessionId, part.meetingUuid))?.status).toBe("failed");
        await ageFailure();
      }

      for (let i = 0; i < 5; i += 1) {
        const reply = await claim();
        if (reply.status === 204) break;
        expect((reply.json as unknown as Claimed).job_id).not.toBe((await jobRow(s.sessionId, part.meetingUuid))!.id);
      }
      expect((await jobRow(s.sessionId, part.meetingUuid))?.status).toBe("failed");
    });

    it("an error code with free text, spaces or a wrong lease token is refused", async () => {
      const s = await newSession();
      const part = await addPart(s);
      const job = await claimJobOf(part.meetingUuid, s.sessionId);
      expect((await fail(job.job_id, job.lease_token, "lỗi: chữ tự do")).status).toBe(400);
      expect((await fail(job.job_id, job.lease_token, "a".repeat(65))).status).toBe(400);
      expect((await fail(job.job_id, randomUUID())).status).toBe(409);
      expect((await jobRow(s.sessionId, part.meetingUuid))?.status).toBe("running");
    });

    it("once cooled down, never-tried jobs still go before retries of failed ones", async () => {
      const s = await newSession();
      const failing = await addPart(s);
      const job = await claimJobOf(failing.meetingUuid, s.sessionId);
      await fail(job.job_id, job.lease_token);
      await setJob(s.sessionId, failing.meetingUuid, "started_at = now() - interval '9 hours', finished_at = now() - interval '7 hours'");
      const fresh = await addPart(s);

      const next = await claim();
      expect((next.json as unknown as Claimed).audio_r2_key).toBe(fresh.audioKey);
      const retry = await claim();
      expect((retry.json as unknown as Claimed).audio_r2_key).toBe(failing.audioKey);
    });
  });

  it("logs carry outcome enums only: no token, lease token, key, uuid or error code", async () => {
    capturedLogs.length = 0;
    const s = await newSession();
    const part = await addPart(s);
    const job = await claimJobOf(part.meetingUuid, s.sessionId);
    await heartbeat(job.job_id, job.lease_token);
    await fail(job.job_id, job.lease_token, "secret_looking_code");
    await claim({ token: "wrong-token-value" });

    const logs = capturedLogs.join("\n");
    expect(logs).toContain("op=claim outcome=claimed");
    expect(logs).toContain("op=fail outcome=failed");
    for (const secret of [TOKEN, "wrong-token-value", job.lease_token, part.audioKey, part.meetingUuid, part.prefix, "secret_looking_code"]) {
      expect(logs).not.toContain(secret);
    }
  });

  /** Removes the jobs and files of the round so the next round starts from nothing. */
  async function afterEachCleanup(): Promise<void> {
    await query("DELETE FROM lop_hoc.zoom_transcript_jobs WHERE meeting_uuid LIKE $1", [`${UUID_PREFIX}-%`]);
    await query("DELETE FROM lop_hoc.zoom_recording_files WHERE meeting_uuid LIKE $1", [`${UUID_PREFIX}-%`]);
  }
});
