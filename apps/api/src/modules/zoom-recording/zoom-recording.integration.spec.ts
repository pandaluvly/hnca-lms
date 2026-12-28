import "reflect-metadata";
import { Module } from "@nestjs/common";
import type { INestApplication } from "@nestjs/common";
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
import { R2Client } from "../storage/r2.client";
import { StorageModule } from "../storage/storage.module";
import { UsersModule } from "../users/users.module";
import { AuditWriterService } from "../audit/audit-writer.service";
import { RecordingDownloadsService } from "./recording-downloads.service";
import { RecordingRiengService } from "./recording-rieng.service";
import { VideoChaptersRepository } from "./video-chapters.repository";
import { VideoChaptersService } from "./video-chapters.service";
import { ZaloChannelVideoCatController } from "../zalo-channel/zalo-channel-video-cat.controller";
import { VideoCatController } from "./video-cat.controller";
import { VideoCatRepository } from "./video-cat.repository";
import { VideoCatService } from "./video-cat.service";
import { ZoomRecordingController } from "./zoom-recording.controller";
import { ZoomRecordingRepository } from "./zoom-recording.repository";
import { ZoomRecordingService } from "./zoom-recording.service";

/**
 * Xem lại bản ghi Zoom đã chép sang R2 (`.ai/DC-zoom-buoc-1.md` T8, nghiệm thu 10): HTTP + PostgreSQL thật. Ứng dụng nối DB
 * bằng role hẹp `hnca_api_user`; fixture đi qua kết nối chủ sở hữu. URL ký do `R2Client` THẬT ký cục bộ (không gọi mạng).
 *
 * Mọi người bị chặn đều bị chặn trong lúc buổi CÓ khoá R2 thật cho họ nhìn thấy nếu cổng hở: đo bằng việc người được phép
 * nhận đúng các khoá đó, còn người bị chặn nhận 403 và không có khoá nào trong thân phản hồi.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const API_DATABASE_URL = process.env.TEST_HNCA_API_USER_URL;
const COOKIE = "hnca-zoom-recording-session";
const sessions = new Map<string, VerifiedSession>();
const fakeAuth = { $context: Promise.resolve({ authCookies: { sessionToken: { name: COOKIE } } }) };
const fakeVerifier: SessionVerifierPort = { verifySession: async (token) => sessions.get(token) ?? null };

function assertTestDatabase(url: string | undefined): asserts url is string {
  const name = /\/([^/?]+)(?:\?.*)?$/.exec(url ?? "")?.[1];
  if (!name || name === "hnca" || !name.toLowerCase().includes("test")) throw new Error("zoom-recording integration requires explicitly named test databases.");
}
if (!DATABASE_URL || !API_DATABASE_URL) throw new Error("zoom-recording integration requires DATABASE_URL and TEST_HNCA_API_USER_URL.");
assertTestDatabase(DATABASE_URL);
assertTestDatabase(API_DATABASE_URL);

jest.setTimeout(120_000);

const HOUR = 3_600_000;
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const R2_ENV = {
  R2_ACCESS_KEY_ID: "test-access-key",
  R2_SECRET_ACCESS_KEY: "test-secret-key",
  R2_ENDPOINT: "https://r2.example.test",
  R2_BUCKET_NAME: "hnca-test-bucket",
  STT_DISPLAY_PROVIDER: "openai",
  HNCA_WEB_BASE_URL: "https://web.example.test/",
  ZALO_BOT_SERVICE_SECRET: "zalo-video-cat-test-secret",
} as const;

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), PrismaModule, UsersModule, StorageModule],
  controllers: [ZoomRecordingController, VideoCatController, ZaloChannelVideoCatController],
  providers: [
    AuthGuard, RbacGuard, AuthService, ZoomRecordingRepository, ZoomRecordingService, VideoCatRepository, VideoCatService,
    VideoChaptersRepository, VideoChaptersService, AuditWriterService, RecordingDownloadsService, RecordingRiengService,
    { provide: HNCA_AUTH, useValue: fakeAuth },
    { provide: SESSION_VERIFIER_PORT, useValue: fakeVerifier },
  ],
})
class ZoomRecordingHarnessModule {}

type Part = { part: number; url: string; expires_at: string };
type Chapter = { id?: string; start_sec: number; title: string; source?: string; visible?: boolean };
type Json = {
  success?: boolean;
  data?: { status: string; parts: Part[]; chapters: Chapter[] } & Chapter & Chapter[];
  error?: { code?: string; message?: string };
};

describe("Xem lại bản ghi Zoom — HTTP + PostgreSQL thật as hnca_api_user", () => {
  let app: INestApplication;
  let db: Client;
  let baseUrl: string;
  let savedEnv: Map<string, string | undefined>;
  const ids = {
    users: [] as string[], cohorts: [] as string[], enrollments: [] as string[], courses: [] as string[],
    versions: [] as string[], lessons: [] as string[], sessions: [] as string[],
  };
  const tokens: Record<string, string> = {};
  const userIds: Record<string, string> = {};
  let courseId = "";
  let versionId = "";
  let lessonSeq = 0;
  let cohortX = "";
  let cohortY = "";

  async function query<T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<T[]> {
    return (await db.query<T>(text, values)).rows;
  }
  const videoBaiIds: string[] = [];
  async function user(label: string, role: string | null): Promise<string> {
    const authUserId = role ? `auth-zr-${label}-${suffix}` : null;
    const id = (await query<{ id: string }>(
      "INSERT INTO he_thong.nguoi_dung (email, ho_ten, auth_user_id) VALUES ($1, $2, $3) RETURNING id",
      [`zr-${label}-${suffix}@example.test`, `Người ${label}`, authUserId],
    ))[0]!.id;
    ids.users.push(id);
    userIds[label] = id;
    if (role && authUserId) {
      await query("INSERT INTO he_thong.user_roles (user_id, role) VALUES ($1, $2)", [id, role]);
      const token = `zr-${label}-${suffix}`;
      tokens[label] = token;
      sessions.set(token, { authUserId, verifiedEmail: `zr-${label}-${suffix}@example.test` });
    }
    return id;
  }
  async function cohort(label: string): Promise<string> {
    const id = (await query<{ id: string }>(
      "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, status, zoom_auto) VALUES ($1, $2, $3, $4, current_date, 'in_progress', true) RETURNING id",
      [courseId, versionId, `ZR-${label}-${suffix}`, `Lớp ${label}`],
    ))[0]!.id;
    ids.cohorts.push(id);
    return id;
  }
  let otherVersionId = "";
  async function otherVersion(): Promise<string> {
    if (otherVersionId) return otherVersionId;
    otherVersionId = (await query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'ZR v2') RETURNING id", [courseId, `zr2-${suffix}`]))[0]!.id;
    ids.versions.push(otherVersionId);
    return otherVersionId;
  }
  /** Buổi mặc định: đã mở và đã kết thúc 1 giờ trước. */
  async function newSession(
    cohortId: string,
    options: { startedHoursAgo?: number; durationMinutes?: number; releasePolicy?: string; released?: boolean; releasedInFuture?: boolean; status?: string; lessonOfOtherVersion?: boolean; cat?: string | null } = {},
  ): Promise<string> {
    lessonSeq += 1;
    // Lesson thuộc một phiên bản giáo trình KHÁC của lớp: buổi không hợp lệ với giáo trình lớp đang học.
    const lessonVersionId = options.lessonOfOtherVersion ? await otherVersion() : versionId;
    const lessonId = (await query<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, $2, $3) RETURNING id", [lessonVersionId, lessonSeq, `Bài ${lessonSeq}`]))[0]!.id;
    ids.lessons.push(lessonId);
    const startsAt = new Date(Date.now() - (options.startedHoursAgo ?? 3) * HOUR);
    const released = options.released ?? true;
    const id = (await query<{ id: string }>(
      `INSERT INTO lop_hoc.cohort_sessions
         (cohort_id, lesson_id, session_date, duration_minutes, calendar_event_uid, release_policy, released_at, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [cohortId, lessonId, startsAt, options.durationMinutes ?? 120, `zr-${lessonSeq}-${suffix}`, options.releasePolicy ?? "scheduled", options.releasedInFuture ? new Date(Date.now() + HOUR) : released ? new Date(Date.now() - 6 * HOUR) : null, options.status ?? "completed"],
    ))[0]!.id;
    ids.sessions.push(id);
    // Hồ sơ cắt đầu/cuối: mặc định `bo_qua` (học viên xem như trước); `cat: null` = chưa có hồ sơ.
    const cat = options.cat === undefined ? "bo_qua" : options.cat;
    if (cat === "bo_qua") await query("INSERT INTO lop_hoc.zoom_video_cat (cohort_session_id, trang_thai, mo_luc) VALUES ($1, 'bo_qua', now())", [id]);
    else if (cat !== null) {
      await query("INSERT INTO lop_hoc.zoom_video_cat (cohort_session_id, trang_thai, tu_dong) VALUES ($1, $2, $3)", [id, cat, ["cho_cat", "dang_cat", "loi_cat"].includes(cat)]);
    }
    return id;
  }
  const keyOf = (sessionId: string, name: string): string => `zoom-recordings/${suffix}/${sessionId}/${name}.mp4`;
  async function file(
    sessionId: string,
    spec: { name: string; uuid?: string; type?: string; recordingType?: string | null; start?: string | null; status?: string; fileType?: string; nextAttempt?: boolean },
  ): Promise<string> {
    const status = spec.status ?? "copied";
    return (await query<{ id: string }>(
      `INSERT INTO lop_hoc.zoom_recording_files
         (cohort_session_id, meeting_uuid, zoom_file_id, file_type, status, recording_type, recording_start, r2_key, copied_at, next_attempt_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [
        sessionId, spec.uuid ?? `uuid-${suffix}`, `${spec.name}-${sessionId}-${suffix}`, spec.fileType ?? "MP4", status, spec.recordingType ?? null,
        spec.start === undefined ? null : spec.start, status === "copied" ? keyOf(sessionId, spec.name) : null, status === "copied" ? new Date() : null,
        spec.nextAttempt ? new Date(Date.now() + HOUR) : null,
      ],
    ))[0]!.id;
  }
  const riengKeyOf = (sessionId: string, name: string, folder = "tieng-rieng", ext = "m4a"): string => `zoom-recordings/${suffix}/${sessionId}/rieng/${folder}/${name}.${ext}`;
  /** File RIÊNG (tiếng từng người, chat...) ở bảng `zoom_recording_rieng`; chép xong thì có khoá R2 trong `rieng/`. */
  async function rieng(
    sessionId: string,
    spec: { name: string; loai?: string; folder?: string; ext?: string; ten?: string | null; staffLabel?: string; status?: string; uuid?: string },
  ): Promise<string> {
    const status = spec.status ?? "copied";
    return (await query<{ id: string }>(
      `INSERT INTO lop_hoc.zoom_recording_rieng
         (cohort_session_id, meeting_uuid, zoom_file_id, loai, ten_hien_thi, nhan_su_user_id, file_extension, file_size, status, r2_key, copied_at, recording_start, recording_end)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 1234, $8, $9, $10, '2035-01-01T10:00:00Z', '2035-01-01T11:00:00Z') RETURNING id`,
      [
        sessionId, spec.uuid ?? `uuid-${suffix}`, `${spec.name}-${sessionId}-${suffix}`, spec.loai ?? "tieng_rieng", spec.ten === undefined ? null : spec.ten,
        spec.staffLabel ? userIds[spec.staffLabel] : null, spec.ext ?? "m4a", status,
        status === "copied" ? riengKeyOf(sessionId, spec.name, spec.folder ?? "tieng-rieng", spec.ext ?? "m4a") : null, status === "copied" ? new Date() : null,
      ],
    ))[0]!.id;
  }
  async function enroll(label: string, cohortId: string, status = "active"): Promise<string> {
    const id = (await query<{ id: string }>(
      "INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, $3, now()) RETURNING id",
      [userIds[label], cohortId, status],
    ))[0]!.id;
    ids.enrollments.push(id);
    return id;
  }
  async function request(label: string | null, path: string): Promise<{ status: number; json: Json; headers: Headers; raw: string }> {
    const response = await fetch(`${baseUrl}/v1${path}`, { headers: label ? { Cookie: `${COOKIE}=${tokens[label]}` } : {} });
    const raw = await response.text();
    return { status: response.status, json: JSON.parse(raw) as Json, headers: response.headers, raw };
  }
  async function send(label: string | null, method: "POST" | "PATCH", path: string, body: unknown) {
    const response = await fetch(`${baseUrl}/v1${path}`, {
      method,
      headers: { "Content-Type": "application/json", ...(label ? { Cookie: `${COOKIE}=${tokens[label]}` } : {}) },
      body: JSON.stringify(body),
    });
    const raw = await response.text();
    return { status: response.status, json: JSON.parse(raw) as Json };
  }
  const studentView = (label: string | null, sessionId: string) => request(label, `/me/cohort-sessions/${sessionId}/recording`);
  const staffView = (label: string | null, sessionId: string) => request(label, `/cohort-sessions/${sessionId}/recording`);
  const keysIn = (response: { json: Json }): string[] => (response.json.data?.parts ?? []).map((part) => decodeURIComponent(new URL(part.url).pathname));

  // Buổi chính có khoá R2 thật: lượt họp thứ nhất có ba loại hình (thắng: shared_screen_with_speaker_view), lượt hai muộn hơn.
  let main = "";
  let mainOther = "";
  let audioless = "";
  const riengIds: Record<string, string> = {};

  beforeAll(async () => {
    savedEnv = new Map([...Object.keys(R2_ENV), "DATABASE_URL"].map((key) => [key, process.env[key]]));
    Object.assign(process.env, R2_ENV);
    db = new Client({ connectionString: DATABASE_URL });
    await db.connect();
    courseId = (await query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Khoá xem lại') RETURNING id", [`zr-course-${suffix}`]))[0]!.id;
    ids.courses.push(courseId);
    versionId = (await query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'ZR v1') RETURNING id", [courseId, `zr-${suffix}`]))[0]!.id;
    ids.versions.push(versionId);

    await user("admin", "academic_admin");
    await user("super", "super_admin");
    await user("trainerAssigned", "trainer");
    await user("mentorStaff", "mentor");
    await user("trainerOther", "trainer");
    await user("trainerSessionOnly", "trainer");
    for (const label of ["a", "b", "other", "withdrawn", "suspended", "completed", "makeup", "makeupCancelled", "makeupWithdrawn", "stranger"]) await user(label, "student");
    cohortX = await cohort("X");
    cohortY = await cohort("Y");

    main = await newSession(cohortX);
    mainOther = await newSession(cohortY);
    await file(main, { name: "m-gallery", uuid: "u1", recordingType: "gallery_view", start: "2035-01-01T10:00:00Z" });
    await file(main, { name: "m-best", uuid: "u1", recordingType: "shared_screen_with_speaker_view", start: "2035-01-01T10:00:05Z" });
    await file(main, { name: "m-speaker", uuid: "u1", recordingType: "speaker_view", start: "2035-01-01T10:00:02Z" });
    await file(main, { name: "m-part2", uuid: "u2", recordingType: "speaker_view", start: "2035-01-01T12:00:00Z" });
    await file(main, { name: "m-audio", uuid: "u1", fileType: "M4A", recordingType: "audio_only", start: "2035-01-01T10:00:00Z" });
    await file(mainOther, { name: "y-only", recordingType: "speaker_view", start: "2035-01-01T10:00:00Z" });
    // File RIÊNG của đúng buổi `main`: có mặt trong MỌI test bên dưới để chứng minh chúng không đổi file đang chiếu hay đang cho tải.
    riengIds.paStudentA = await rieng(main, { name: "pa-student-a", uuid: "u1", ten: "Người a" });
    riengIds.paStudentB = await rieng(main, { name: "pa-student-b", uuid: "u1", ten: "Người b" });
    riengIds.paTrainer = await rieng(main, { name: "pa-trainer", uuid: "u1", ten: "Người trainerAssigned", staffLabel: "trainerAssigned" });
    riengIds.chat = await rieng(main, { name: "chat-1", uuid: "u1", loai: "chat", folder: "chat", ext: "txt" });
    riengIds.timeline = await rieng(main, { name: "timeline-1", uuid: "u1", loai: "timeline", folder: "timeline", ext: "json" });
    riengIds.summaryPending = await rieng(main, { name: "summary-1", uuid: "u1", loai: "summary", folder: "summary", ext: "json", status: "pending" });
    riengIds.otherSession = await rieng(mainOther, { name: "pa-other", ten: "Người y" });
    // Buổi chỉ có MP4 và tiếng riêng, KHÔNG có M4A chung: tiếng riêng không được thay chỗ "Âm thanh (M4A)".
    audioless = await newSession(cohortX);
    await file(audioless, { name: "al-mp4", uuid: "ual", recordingType: "speaker_view", start: "2035-01-01T10:00:00Z" });
    await rieng(audioless, { name: "al-pa-1", uuid: "ual", ten: "Người a" });
    await rieng(audioless, { name: "al-pa-2", uuid: "ual", ten: "Người b" });

    await enroll("a", cohortX);
    await enroll("b", cohortY);
    await enroll("withdrawn", cohortX, "withdrawn");
    await enroll("suspended", cohortX, "suspended");
    await enroll("completed", cohortX, "completed");
    await query("INSERT INTO lop_hoc.trainer_assignments (trainer_id, cohort_id, role) VALUES ($1, $2, 'lead_trainer')", [userIds.trainerAssigned, cohortX]);
    await query("INSERT INTO lop_hoc.session_staff (cohort_session_id, user_id, role, assigned_by) VALUES ($1, $2, 'technician', $3)", [main, userIds.mentorStaff, userIds.admin]);
    await query("INSERT INTO lop_hoc.session_staff (cohort_session_id, user_id, role, assigned_by) VALUES ($1, $2, 'assistant', $3)", [main, userIds.trainerSessionOnly, userIds.admin]);
    await query(
      "INSERT INTO lop_hoc.zoom_transcript_jobs (cohort_session_id, meeting_uuid, status, vtt_r2_key_openai, started_at, finished_at) VALUES ($1, 'u1', 'done', $2, now(), now())",
      [main, `zoom-recordings/${suffix}/${main}/transcript.openai.vtt`],
    );

    const saved = process.env.DATABASE_URL;
    process.env.DATABASE_URL = API_DATABASE_URL;
    try {
      const moduleRef = await Test.createTestingModule({ imports: [ZoomRecordingHarnessModule] }).compile();
      app = moduleRef.createNestApplication();
    } finally { process.env.DATABASE_URL = saved; }
    app.useGlobalFilters(new HncaExceptionFilter());
    app.setGlobalPrefix("v1");
    await app.listen(0);
    const address = app.getHttpServer().address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : address}`;
  });

  afterAll(async () => {
    sessions.clear();
    if (app) await app.close();
    for (const [key, value] of savedEnv ?? []) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    if (db) {
      await query("DELETE FROM lop_hoc.zoom_transcript_jobs WHERE cohort_session_id = ANY($1::bigint[]) OR bai_viet_id = ANY($2::bigint[])", [ids.sessions, videoBaiIds]);
      await query("DELETE FROM lop_hoc.session_video_chapters WHERE bai_viet_id = ANY($1::bigint[])", [videoBaiIds]);
      await query("DELETE FROM lop_hoc.zoom_recording_files WHERE bai_viet_id = ANY($1::bigint[])", [videoBaiIds]);
      await query("DELETE FROM lop_hoc.zoom_recording_rieng WHERE bai_viet_id = ANY($1::bigint[])", [videoBaiIds]);
      await query("DELETE FROM lop_hoc.bai_viet_video WHERE bai_viet_id = ANY($1::bigint[])", [videoBaiIds]);
      await query("DELETE FROM lop_hoc.bai_viet WHERE id = ANY($1::bigint[])", [videoBaiIds]);
      await query("DELETE FROM lop_hoc.zoom_recording_rieng WHERE cohort_session_id = ANY($1::bigint[])", [ids.sessions]);
      await query("DELETE FROM he_thong.zalo_video_cat_tin WHERE cohort_session_id = ANY($1::bigint[])", [ids.sessions]);
      await query("DELETE FROM he_thong.zalo_links WHERE user_id = ANY($1::bigint[])", [ids.users]);
      await query("DELETE FROM lop_hoc.zoom_video_cat_file WHERE cohort_session_id = ANY($1::bigint[])", [ids.sessions]);
      await query("DELETE FROM lop_hoc.zoom_video_cat WHERE cohort_session_id = ANY($1::bigint[])", [ids.sessions]);
      await query("DELETE FROM lop_hoc.zoom_recording_files WHERE cohort_session_id = ANY($1::bigint[])", [ids.sessions]);
      await query("DELETE FROM lop_hoc.session_video_chapters WHERE cohort_session_id = ANY($1::bigint[])", [ids.sessions]);
      await query("DELETE FROM lop_hoc.hoc_bu WHERE enrollment_id = ANY($1::bigint[])", [ids.enrollments]);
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

  describe("học viên ghi danh (nghiệm thu 10)", () => {
    test("200: hai phần đúng thứ tự, mỗi phần là bản ưu tiên, URL ký 300 giây, no-store, video/mp4, không attachment", async () => {
      const response = await studentView("a", main);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.json.data?.status).toBe("ready");
      expect(response.json.data?.parts.map((p) => p.part)).toEqual([1, 2]);
      const paths = keysIn(response);
      expect(paths[0]).toContain(keyOf(main, "m-best"));
      expect(paths[1]).toContain(keyOf(main, "m-part2"));
      for (const part of response.json.data!.parts) {
        const url = new URL(part.url);
        expect(url.searchParams.get("X-Amz-Expires")).toBe("300");
        expect(url.searchParams.get("response-content-type")).toBe("video/mp4");
        expect(url.searchParams.get("response-content-disposition") ?? "").not.toMatch(/attachment/i);
        expect(Math.abs(Date.parse(part.expires_at) - (Date.now() + 300_000))).toBeLessThan(30_000);
      }
      // Loại hình thấp hơn và file âm thanh của cùng buổi không lộ ra.
      for (const hidden of ["m-gallery", "m-speaker", "m-audio"]) expect(response.raw).not.toContain(hidden);
    });

    test("ghi danh completed vẫn xem lại được", async () => {
      expect((await studentView("completed", main)).status).toBe(200);
    });

    test("học viên lớp KHÁC ⇒ 403 và thân phản hồi không có khoá R2 nào; buổi của họ chỉ trả khoá của họ", async () => {
      const blocked = await studentView("b", main);
      expect(blocked.status).toBe(403);
      expect(blocked.json.error?.code).toBe("FORBIDDEN");
      expect(blocked.raw).not.toContain("zoom-recordings");
      const own = await studentView("b", mainOther);
      expect(own.status).toBe(200);
      expect(keysIn(own)).toEqual([expect.stringContaining(keyOf(mainOther, "y-only"))]);
      expect(own.raw).not.toContain(keyOf(main, "m-best"));
    });

    test.each(["withdrawn", "suspended", "stranger"])("ghi danh %s / không ghi danh ⇒ 403", async (label) => {
      const response = await studentView(label, main);
      expect(response.status).toBe(403);
      expect(response.raw).not.toContain("zoom-recordings");
    });

    test("buổi không tồn tại ⇒ 403 như không có quyền; :id không phải số ⇒ 400; chưa đăng nhập ⇒ 401", async () => {
      expect((await studentView("a", "9223372036854775000")).status).toBe(403);
      expect((await studentView("a", "abc")).status).toBe(400);
      expect((await studentView(null, main)).status).toBe(401);
    });

    test.each([
      ["chưa mở (released_at rỗng)", { released: false }],
      ["hẹn mở nhưng chưa tới giờ mở (released_at ở tương lai)", { releasedInFuture: true }],
      ["khoá (release_policy = locked)", { releasePolicy: "locked" }],
      ["chưa kết thúc theo giờ database", { startedHoursAgo: 1, durationMinutes: 180 }],
    ] as const)("buổi %s ⇒ 403 dù có khoá R2 thật và học viên ghi danh đúng lớp", async (_name, options) => {
      const session = await newSession(cohortX, options);
      await file(session, { name: "gated", recordingType: "speaker_view", start: "2035-01-01T10:00:00Z" });
      const response = await studentView("a", session);
      expect(response.status).toBe(403);
      expect(response.raw).not.toContain("zoom-recordings");
    });

    test("có actual_ended_at mà chưa tới end_time (rớt mạng giữa buổi) hoặc đứng trước session_date (vào thử trước giờ) ⇒ vẫn 403", async () => {
      const giuaBuoi = await newSession(cohortX, { startedHoursAgo: 1, durationMinutes: 180 });
      await file(giuaBuoi, { name: "giua-buoi", recordingType: "speaker_view", start: "2035-01-01T10:00:00Z" });
      await query("UPDATE lop_hoc.cohort_sessions SET actual_ended_at = now() - interval '10 minutes' WHERE id = $1", [giuaBuoi]);
      const truocGio = await newSession(cohortX, { startedHoursAgo: -1, durationMinutes: 120 });
      await file(truocGio, { name: "truoc-gio", recordingType: "speaker_view", start: "2035-01-01T10:00:00Z" });
      await query("UPDATE lop_hoc.cohort_sessions SET actual_ended_at = now() - interval '10 minutes' WHERE id = $1", [truocGio]);
      for (const session of [giuaBuoi, truocGio]) {
        const response = await studentView("a", session);
        expect(response.status).toBe(403);
        expect(response.raw).not.toContain("zoom-recordings");
      }
    });

    test("lesson của buổi thuộc phiên bản giáo trình KHÁC của lớp ⇒ 403 dù có khoá R2 thật và học viên ghi danh đúng lớp; đối chứng cùng phiên bản ⇒ 200", async () => {
      const lech = await newSession(cohortX, { lessonOfOtherVersion: true });
      await file(lech, { name: "lech", recordingType: "speaker_view", start: "2035-01-01T10:00:00Z" });
      const blocked = await studentView("a", lech);
      expect(blocked.status).toBe(403);
      expect(blocked.raw).not.toContain("zoom-recordings");

      const khop = await newSession(cohortX);
      await file(khop, { name: "khop", recordingType: "speaker_view", start: "2035-01-01T10:00:00Z" });
      const ok = await studentView("a", khop);
      expect(ok.status).toBe(200);
      expect(keysIn(ok)).toEqual([expect.stringContaining(keyOf(khop, "khop"))]);
    });

    test("học bù: lịch da_xep của ghi danh gốc ⇒ 200; lịch da_huy, buổi bù đã huỷ, ghi danh gốc đã rút ⇒ 403", async () => {
      const goc = await newSession(cohortY);
      const bu = await newSession(cohortX);
      await file(bu, { name: "bu", recordingType: "speaker_view", start: "2035-01-01T10:00:00Z" });
      const makeup = await enroll("makeup", cohortY);
      const cancelled = await enroll("makeupCancelled", cohortY);
      const withdrawn = await enroll("makeupWithdrawn", cohortY, "withdrawn");
      await query("INSERT INTO lop_hoc.hoc_bu (enrollment_id, buoi_goc_id, buoi_bu_id, xep_by) VALUES ($1, $2, $3, $4)", [makeup, goc, bu, userIds.admin]);
      await query("INSERT INTO lop_hoc.hoc_bu (enrollment_id, buoi_goc_id, buoi_bu_id, trang_thai, xep_by, huy_by, huy_at) VALUES ($1, $2, $3, 'da_huy', $4, $4, now())", [cancelled, goc, bu, userIds.admin]);
      await query("INSERT INTO lop_hoc.hoc_bu (enrollment_id, buoi_goc_id, buoi_bu_id, xep_by) VALUES ($1, $2, $3, $4)", [withdrawn, goc, bu, userIds.admin]);

      const ok = await studentView("makeup", bu);
      expect(ok.status).toBe(200);
      expect(keysIn(ok)).toEqual([expect.stringContaining(keyOf(bu, "bu"))]);
      expect((await studentView("makeupCancelled", bu)).status).toBe(403);
      expect((await studentView("makeupWithdrawn", bu)).status).toBe(403);

      await query("UPDATE lop_hoc.cohort_sessions SET status = 'cancelled' WHERE id = $1", [bu]);
      expect((await studentView("makeup", bu)).status).toBe(403);
    });
  });

  describe("trạng thái chưa có phần nào", () => {
    test("chỉ có dòng chờ/đang chép/failed còn thử lại ⇒ processing; chỉ có lỗi cuối hoặc không có dòng ⇒ none", async () => {
      const waiting = await newSession(cohortX);
      await file(waiting, { name: "w1", status: "pending", recordingType: "speaker_view" });
      const copying = await newSession(cohortX);
      await file(copying, { name: "w2", status: "copying" });
      const retry = await newSession(cohortX);
      await file(retry, { name: "w3", status: "failed", nextAttempt: true });
      const terminal = await newSession(cohortX);
      await file(terminal, { name: "w4", status: "failed", nextAttempt: false });
      const empty = await newSession(cohortX);
      const onlyAudio = await newSession(cohortX);
      await file(onlyAudio, { name: "w5", fileType: "M4A" });
      const processing = [waiting, copying, retry];
      for (const session of processing) {
        const response = await studentView("a", session);
        expect([response.status, response.json.data]).toEqual([200, { status: "processing", parts: [], chapters: [] }]);
      }
      for (const session of [terminal, empty, onlyAudio]) {
        const response = await studentView("a", session);
        expect([response.status, response.json.data]).toEqual([200, { status: "none", parts: [], chapters: [] }]);
      }
    });

    test("một phần đã copied và một phần còn chờ ⇒ ready chỉ với phần đã xong", async () => {
      const session = await newSession(cohortX);
      await file(session, { name: "p1", uuid: "ua", recordingType: "speaker_view", start: "2035-01-01T10:00:00Z" });
      await file(session, { name: "p2", uuid: "ub", status: "pending", start: "2035-01-01T12:00:00Z" });
      const response = await studentView("a", session);
      expect(response.json.data?.status).toBe("ready");
      expect(response.json.data?.parts).toHaveLength(1);
    });
  });

  describe("staff", () => {
    test.each(["admin", "super", "trainerAssigned", "mentorStaff"])("%s ⇒ 200 với cùng hai phần", async (label) => {
      const response = await staffView(label, main);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.json.data?.parts).toHaveLength(2);
      expect(new URL(response.json.data!.parts[0]!.url).searchParams.get("X-Amz-Expires")).toBe("300");
    });

    test("giảng viên không được gán lớp/buổi ⇒ 403 không có khoá; học viên gọi route staff ⇒ 403 (RBAC)", async () => {
      const outsider = await staffView("trainerOther", main);
      expect(outsider.status).toBe(403);
      expect(outsider.raw).not.toContain("zoom-recordings");
      expect((await staffView("a", main)).status).toBe(403);
      expect((await staffView(null, main)).status).toBe(401);
    });

    test("staff đúng lớp xem được cả buổi chưa mở/chưa kết thúc; giảng viên được gán lớp X không xem được buổi lớp Y", async () => {
      const preview = await newSession(cohortX, { released: false, startedHoursAgo: 1, durationMinutes: 180 });
      await file(preview, { name: "pv", recordingType: "speaker_view" });
      expect((await staffView("trainerAssigned", preview)).json.data?.status).toBe("ready");
      expect((await staffView("trainerAssigned", mainOther)).status).toBe(403);
    });

    test("dòng video (bai_viet_id) cùng meeting_uuid với buổi học không lọt vào bản ghi, danh sách tải hay chương của buổi — cổng buổi học chỉ thấy dòng buổi học", async () => {
      const author = await user("videoAuthor", null);
      const uuid = `uuid-${suffix}`;
      const baiId = (await query<{ id: string }>(
        "INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, loai) VALUES ($1, $2, 'Video cùng meeting', '', 'video') RETURNING id",
        [`zr-video-${suffix}`.toLowerCase(), author],
      ))[0]!.id;
      videoBaiIds.push(baiId);
      await query("INSERT INTO lop_hoc.bai_viet_video (bai_viet_id, nguon, meeting_uuid, ngay_ghi, xu_ly) VALUES ($1, 'zoom', $2, now(), 'da_chep')", [baiId, `video-${uuid}`]);
      await query(
        `INSERT INTO lop_hoc.zoom_recording_files (bai_viet_id, meeting_uuid, zoom_file_id, file_type, status, r2_key, copied_at)
         VALUES ($1, $2, $3, 'MP4', 'copied', $4, now()), ($1, $2, $5, 'M4A', 'copied', $6, now())`,
        [baiId, uuid, `video-mp4-${suffix}`, `zoom-recordings/thu-vien/zz/video-${suffix}.mp4`, `video-m4a-${suffix}`, `zoom-recordings/thu-vien/zz/video-${suffix}.m4a`],
      );
      await query("INSERT INTO lop_hoc.zoom_transcript_jobs (bai_viet_id, meeting_uuid, status, started_at, finished_at, vtt_r2_key_gemini) VALUES ($1, $2, 'done', now(), now(), 'zoom-recordings/thu-vien/zz/transcript.gemini.vtt')", [baiId, uuid]);
      await query("INSERT INTO lop_hoc.session_video_chapters (bai_viet_id, start_sec, title, source, approved_at, approved_by) VALUES ($1, 5, 'Chương của video', 'staff', now(), $2)", [baiId, author]);

      const view = await staffView("admin", main);
      expect(view.json.data?.parts).toHaveLength(2);
      expect(view.raw).not.toContain("thu-vien");
      const downloads = await request("admin", `/cohort-sessions/${main}/recording/downloads`);
      expect(downloads.status).toBe(200);
      expect(downloads.raw).not.toContain("video-");
      const chapters = await request("admin", `/cohort-sessions/${main}/video-chapters`);
      expect(chapters.raw).not.toContain("Chương của video");
    });

    test("học viên không gọi được route staff của chính buổi mình, staff không có role student bị chặn ở route học viên", async () => {
      expect((await studentView("trainerAssigned", main)).status).toBe(403);
      expect((await studentView("admin", main)).status).toBe(403);
    });
  });
  describe("chương của bản ghi (T12, staff nhập tay)", () => {
    const chaptersPath = (sessionId: string) => `/cohort-sessions/${sessionId}/video-chapters`;

    test("staff được gán lớp thêm chương; học viên thấy chương đang hiện, xếp theo giây; chương ẩn không lộ ra", async () => {
      const session = await newSession(cohortX);
      await file(session, { name: "ch", recordingType: "speaker_view", start: "2035-01-01T10:00:00Z" });

      const late = await send("trainerAssigned", "POST", chaptersPath(session), { start_sec: 2400, title: "  Phần thực hành  " });
      expect(late.status).toBe(201);
      expect(late.json.data).toMatchObject({ start_sec: 2400, title: "Phần thực hành", source: "staff", visible: true });
      const early = await send("admin", "POST", chaptersPath(session), { start_sec: 1440, title: "Vào bài" });
      expect(early.status).toBe(201);
      const hidden = await send("admin", "POST", chaptersPath(session), { start_sec: 60, title: "Chào hỏi" });
      const hide = await send("trainerAssigned", "PATCH", `${chaptersPath(session)}/${hidden.json.data!.id}`, { visible: false });
      expect([hide.status, hide.json.data?.visible]).toEqual([200, false]);

      const view = await studentView("a", session);
      expect(view.json.data?.chapters).toEqual([
        { start_sec: 1440, title: "Vào bài" },
        { start_sec: 2400, title: "Phần thực hành" },
      ]);

      const staffList = await request("trainerAssigned", chaptersPath(session));
      expect(staffList.status).toBe(200);
      expect((staffList.json.data as unknown as Chapter[]).map((c) => [c.start_sec, c.visible])).toEqual([[60, false], [1440, true], [2400, true]]);

      const audit = await query<{ n: string }>(
        "SELECT count(*)::text AS n FROM he_thong.audit_logs WHERE action = 'web.cohort_session.set_video_chapter' AND resource_id = $1",
        [session],
      );
      expect(audit[0]?.n).toBe("4");
    });

    test("trùng giây ⇒ 409 CHAPTER_START_TAKEN cả lúc thêm lẫn lúc dời; hiện lại chương đã ẩn ⇒ học viên thấy lại", async () => {
      const session = await newSession(cohortX);
      await file(session, { name: "dup", recordingType: "speaker_view", start: "2035-01-01T10:00:00Z" });
      const first = await send("admin", "POST", chaptersPath(session), { start_sec: 100, title: "A" });
      const second = await send("admin", "POST", chaptersPath(session), { start_sec: 200, title: "B" });
      expect((await send("admin", "POST", chaptersPath(session), { start_sec: 100, title: "C" })).json.error?.code).toBe("CHAPTER_START_TAKEN");
      const move = await send("admin", "PATCH", `${chaptersPath(session)}/${second.json.data!.id}`, { start_sec: 100 });
      expect([move.status, move.json.error?.code]).toEqual([409, "CHAPTER_START_TAKEN"]);
      // Dời về đúng giây của chính nó không phải trùng.
      expect((await send("admin", "PATCH", `${chaptersPath(session)}/${first.json.data!.id}`, { start_sec: 100, title: "A2" })).status).toBe(200);

      await send("admin", "PATCH", `${chaptersPath(session)}/${first.json.data!.id}`, { visible: false });
      expect((await studentView("a", session)).json.data?.chapters).toEqual([{ start_sec: 200, title: "B" }]);
      await send("trainerAssigned", "PATCH", `${chaptersPath(session)}/${first.json.data!.id}`, { visible: true });
      expect((await studentView("a", session)).json.data?.chapters).toEqual([{ start_sec: 100, title: "A2" }, { start_sec: 200, title: "B" }]);
    });

    test("người không được gán lớp không ghi được; chương của buổi khác ⇒ 404; body sai ⇒ 400", async () => {
      const session = await newSession(cohortX);
      const other = await newSession(cohortY);
      const created = await send("admin", "POST", chaptersPath(other), { start_sec: 10, title: "Buổi Y" });

      // mentorStaff chỉ có session_staff của buổi `main`, không có trainer_assignments ⇒ xem được, không ghi được.
      expect((await request("mentorStaff", chaptersPath(main))).status).toBe(200);
      expect((await send("mentorStaff", "POST", chaptersPath(main), { start_sec: 5, title: "x" })).json.error?.code).toBe("NOT_ASSIGNED");
      expect((await send("trainerOther", "POST", chaptersPath(session), { start_sec: 5, title: "x" })).json.error?.code).toBe("NOT_ASSIGNED");
      expect((await request("trainerOther", chaptersPath(session))).status).toBe(403);
      expect((await send("a", "POST", chaptersPath(session), { start_sec: 5, title: "x" })).status).toBe(403);
      expect((await send(null, "POST", chaptersPath(session), { start_sec: 5, title: "x" })).status).toBe(401);
      expect((await send("admin", "POST", chaptersPath("9223372036854775000"), { start_sec: 5, title: "x" })).json.error?.code).toBe("SESSION_NOT_FOUND");

      const crossed = await send("admin", "PATCH", `${chaptersPath(session)}/${created.json.data!.id}`, { title: "đổi" });
      expect([crossed.status, crossed.json.error?.code]).toEqual([404, "NOT_FOUND"]);
      expect((await request("admin", chaptersPath(other))).json.data).toMatchObject([{ title: "Buổi Y" }]);

      for (const body of [{ start_sec: -1, title: "x" }, { start_sec: 1.5, title: "x" }, { start_sec: 86400, title: "x" }, { start_sec: 1, title: "   " }, { start_sec: 1, title: "x", extra: 1 }]) {
        expect((await send("admin", "POST", chaptersPath(session), body)).status).toBe(400);
      }
      expect((await send("admin", "PATCH", `${chaptersPath(session)}/${created.json.data!.id}`, {})).status).toBe(400);
    });
  });

  describe("staff tải file bản ghi (luật D4: admin mọi lớp, giảng viên được gán lớp)", () => {
    const downloadsPath = (sessionId: string) => `/cohort-sessions/${sessionId}/recording/downloads`;
    const downloadPath = (sessionId: string, part: number | string, kind: string) => `/cohort-sessions/${sessionId}/recording/download?part=${part}&kind=${kind}`;
    async function fetchRaw(label: string | null, path: string) {
      return fetch(`${baseUrl}/v1${path}`, { redirect: "manual", headers: label ? { Cookie: `${COOKIE}=${tokens[label]}` } : {} });
    }
    async function downloadAudits(sessionId: string): Promise<Array<{ actor_id: string; after_state: unknown }>> {
      return query(
        "SELECT actor_id::text, after_state FROM he_thong.audit_logs WHERE action = 'web.cohort_session.download_recording' AND resource_type = 'cohort_session' AND resource_id = $1 ORDER BY id",
        [sessionId],
      );
    }
    let cohortCode = "";
    let lessonOrder = 0;
    beforeAll(async () => {
      const row = (await query<{ code: string; order_index: number }>(
        "SELECT c.code, l.order_index FROM lop_hoc.cohort_sessions cs JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id JOIN lop_hoc.lessons l ON l.id = cs.lesson_id WHERE cs.id = $1",
        [main],
      ))[0]!;
      cohortCode = row.code;
      lessonOrder = row.order_index;
    });

    test("danh sách: phần 1 đủ bốn loại, phần 2 chỉ có MP4 (không M4A, chưa có phụ đề)", async () => {
      for (const label of ["trainerAssigned", "admin", "super"]) {
        const response = await request(label, downloadsPath(main));
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(response.json.data).toEqual({
          parts: [
            { part: 1, mp4: true, m4a: true, vtt: true, srt: true, mp4_variants: ["gallery_view", "speaker_view"] },
            { part: 2, mp4: true, m4a: false, vtt: false, srt: false, mp4_variants: [] },
          ],
        });
        expect(response.raw).not.toContain("zoom-recordings");
      }
    });

    test("chỉ có session_staff của buổi, giảng viên lớp khác ⇒ 403 NOT_ASSIGNED dù buổi có file thật; mentor/học viên ⇒ 403; chưa đăng nhập ⇒ 401", async () => {
      const before = (await downloadAudits(main)).length;
      for (const label of ["trainerSessionOnly", "trainerOther"]) {
        const list = await request(label, downloadsPath(main));
        expect([list.status, list.json.error?.code]).toEqual([403, "NOT_ASSIGNED"]);
        for (const kind of ["mp4", "m4a", "vtt", "srt"]) {
          const response = await fetchRaw(label, downloadPath(main, 1, kind));
          expect(response.status).toBe(403);
          expect(response.headers.get("location")).toBeNull();
          expect(await response.text()).not.toContain("zoom-recordings");
        }
      }
      for (const label of ["mentorStaff", "a"]) {
        expect((await request(label, downloadsPath(main))).status).toBe(403);
        expect((await fetchRaw(label, downloadPath(main, 1, "mp4"))).status).toBe(403);
      }
      // Xem thì vẫn được: session_staff giữ quyền xem bản ghi.
      expect((await staffView("trainerSessionOnly", main)).status).toBe(200);
      expect((await fetchRaw(null, downloadPath(main, 1, "mp4"))).status).toBe(401);
      expect((await request("admin", downloadsPath("9223372036854775000"))).json.error?.code).toBe("NOT_ASSIGNED");
      expect((await downloadAudits(main)).length).toBe(before);
    });

    test.each([
      ["mp4", "m-best.mp4", "video/mp4"],
      ["m4a", "m-audio.mp4", "audio/mp4"],
      ["vtt", "transcript.openai.vtt", "text/vtt; charset=utf-8"],
    ] as const)("%s: 302 sang URL R2 ký 300 giây, attachment đúng tên file, ghi đúng một dòng audit", async (kind, keyTail, contentType) => {
      const before = (await downloadAudits(main)).length;
      const response = await fetchRaw("trainerAssigned", downloadPath(main, 1, kind));
      expect(response.status).toBe(302);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const url = new URL(response.headers.get("location")!);
      expect(decodeURIComponent(url.pathname)).toContain(`zoom-recordings/${suffix}/${main}/${keyTail}`);
      expect(url.searchParams.get("X-Amz-Expires")).toBe("300");
      expect(url.searchParams.get("response-content-type")).toBe(contentType);
      expect(url.searchParams.get("response-content-disposition")).toBe(`attachment; filename="${cohortCode}-buoi-${lessonOrder}-phan-1.${kind}"`);
      const audits = await downloadAudits(main);
      expect(audits.length).toBe(before + 1);
      expect(audits.at(-1)).toEqual({ actor_id: userIds.trainerAssigned, after_state: { part: 1, kind } });
    });

    test("MP4 tách khung: liệt kê recording_type khác bản ưu tiên; tải đúng khoá, tên file có loại, audit ghi recording_type; bản mp4 mặc định KHÔNG đổi", async () => {
      const withType = (part: number, type: string) => `${downloadPath(main, part, "mp4")}&recording_type=${type}`;
      const before = (await downloadAudits(main)).length;
      // Mặc định không đổi: vẫn bản ưu tiên, audit vẫn đúng `{ part, kind }`, không có recording_type.
      const byDefault = await fetchRaw("trainerAssigned", downloadPath(main, 1, "mp4"));
      expect(decodeURIComponent(new URL(byDefault.headers.get("location")!).pathname)).toContain(keyOf(main, "m-best"));
      expect((await downloadAudits(main)).at(-1)).toEqual({ actor_id: userIds.trainerAssigned, after_state: { part: 1, kind: "mp4" } });
      for (const [type, name] of [["gallery_view", "m-gallery"], ["speaker_view", "m-speaker"]] as const) {
        const response = await fetchRaw("trainerAssigned", withType(1, type));
        expect(response.status).toBe(302);
        const url = new URL(response.headers.get("location")!);
        expect(decodeURIComponent(url.pathname)).toContain(keyOf(main, name));
        expect(url.searchParams.get("X-Amz-Expires")).toBe("300");
        expect(url.searchParams.get("response-content-type")).toBe("video/mp4");
        expect(url.searchParams.get("response-content-disposition")).toBe(`attachment; filename="${cohortCode}-buoi-${lessonOrder}-phan-1-${type}.mp4"`);
        expect((await downloadAudits(main)).at(-1)).toEqual({ actor_id: userIds.trainerAssigned, after_state: { part: 1, kind: "mp4", recording_type: type } });
      }
      expect((await downloadAudits(main)).length).toBe(before + 3);
    });

    test("MP4 tách khung: cùng quyền với tải thường; loại không có hoặc của phần khác ⇒ 404, recording_type với kind khác mp4 hoặc sai dạng ⇒ 400, đều không ghi audit", async () => {
      const typed = (part: number, kind: string, type: string) => `${downloadPath(main, part, kind)}&recording_type=${type}`;
      const before = (await downloadAudits(main)).length;
      for (const label of ["trainerSessionOnly", "trainerOther", "mentorStaff", "a"]) {
        const response = await fetchRaw(label, typed(1, "mp4", "gallery_view"));
        expect(response.status).toBe(403);
        expect(response.headers.get("location")).toBeNull();
        expect(await response.text()).not.toContain("zoom-recordings");
      }
      expect((await fetchRaw(null, typed(1, "mp4", "gallery_view"))).status).toBe(401);
      for (const [part, type] of [[1, "active_speaker"], [2, "gallery_view"], [3, "gallery_view"]] as const) {
        const response = await request("admin", typed(part, "mp4", type));
        expect([response.status, response.json.error?.code]).toEqual([404, "RECORDING_FILE_NOT_FOUND"]);
      }
      for (const path of [typed(1, "m4a", "audio_only"), typed(1, "vtt", "gallery_view"), typed(1, "mp4", "Gallery-View"), `${downloadPath(main, 1, "mp4")}&recording_type=`]) {
        expect((await fetchRaw("admin", path)).status).toBe(400);
      }
      expect((await downloadAudits(main)).length).toBe(before);
    });

    test("srt: API đổi từ VTT của đúng phần và trả thân file attachment, ghi audit", async () => {
      const r2 = app.get(R2Client);
      const spy = jest.spyOn(r2, "getObject").mockResolvedValue(new TextEncoder().encode("WEBVTT\n\n00:00:01.500 --> 00:00:02.000\nChào lớp\n"));
      try {
        const before = (await downloadAudits(main)).length;
        const response = await fetchRaw("admin", downloadPath(main, 1, "srt"));
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toBe("application/x-subrip; charset=utf-8");
        expect(response.headers.get("content-disposition")).toBe(`attachment; filename="${cohortCode}-buoi-${lessonOrder}-phan-1.srt"`);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(await response.text()).toBe("1\n00:00:01,500 --> 00:00:02,000\nChào lớp\n");
        expect(spy).toHaveBeenCalledWith(`zoom-recordings/${suffix}/${main}/transcript.openai.vtt`);
        expect((await downloadAudits(main)).at(-1)).toEqual({ actor_id: userIds.admin, after_state: { part: 1, kind: "srt" } });
        expect((await downloadAudits(main)).length).toBe(before + 1);
      } finally {
        spy.mockRestore();
      }
    });

    test("phần/loại chưa có file ⇒ 404 RECORDING_FILE_NOT_FOUND, không ghi audit; tham số sai ⇒ 400", async () => {
      const before = (await downloadAudits(main)).length;
      for (const [part, kind] of [[2, "m4a"], [2, "vtt"], [2, "srt"], [3, "mp4"]] as const) {
        const response = await request("trainerAssigned", downloadPath(main, part, kind));
        expect([response.status, response.json.error?.code]).toEqual([404, "RECORDING_FILE_NOT_FOUND"]);
      }
      expect((await downloadAudits(main)).length).toBe(before);
      for (const path of [downloadPath(main, 1, "mov"), downloadPath(main, 0, "mp4"), downloadPath(main, "x", "mp4"), `/cohort-sessions/${main}/recording/download?part=1`]) {
        expect((await fetchRaw("admin", path)).status).toBe(400);
      }
    });

    test("buổi chỉ có một phần ⇒ tên file không ghi phần", async () => {
      await query("INSERT INTO lop_hoc.trainer_assignments (trainer_id, cohort_id, role) VALUES ($1, $2, 'lead_trainer')", [userIds.trainerOther, cohortY]);
      const response = await fetchRaw("trainerOther", downloadPath(mainOther, 1, "mp4"));
      expect(response.status).toBe(302);
      expect(new URL(response.headers.get("location")!).searchParams.get("response-content-disposition")).toMatch(/^attachment; filename="ZR-Y-[^"]+-buoi-\d+\.mp4"$/);
    });
  });
  describe("file RIÊNG (tiếng từng người, chat, timeline, tóm tắt AI): học viên không bao giờ thấy, nghe hay tải (H2, H4)", () => {
    const riengListPath = (sessionId: string) => `/cohort-sessions/${sessionId}/recording/rieng`;
    const riengDownloadPath = (sessionId: string, fileId: string) => `/cohort-sessions/${sessionId}/recording/rieng/${fileId}/download`;
    async function fetchRaw(label: string | null, path: string) {
      return fetch(`${baseUrl}/v1${path}`, { redirect: "manual", headers: label ? { Cookie: `${COOKIE}=${tokens[label]}` } : {} });
    }
    async function riengAudits(sessionId: string): Promise<Array<{ actor_id: string; after_state: Record<string, unknown> }>> {
      return query(
        "SELECT actor_id::text, after_state FROM he_thong.audit_logs WHERE action = 'web.cohort_session.download_recording_rieng' AND resource_type = 'cohort_session' AND resource_id = $1 ORDER BY id",
        [sessionId],
      );
    }
    const LEAKS = ["rieng", "pa-student", "pa-trainer", "chat-1", "timeline-1", "summary-1", "Người a", "Người b", "Người trainerAssigned", "tieng-rieng"];

    test("H2 trình phát học viên: buổi có tiếng riêng, chat, timeline vẫn chỉ trả ĐÚNG hai phần MP4 chung; không khoá, tên hay tên file riêng nào lọt ra", async () => {
      for (const label of ["a", "completed"]) {
        const response = await studentView(label, main);
        expect(response.status).toBe(200);
        expect(response.json.data?.parts.map((p) => p.part)).toEqual([1, 2]);
        expect(keysIn(response)).toEqual([expect.stringContaining(keyOf(main, "m-best")), expect.stringContaining(keyOf(main, "m-part2"))]);
        for (const leak of LEAKS) expect(response.raw).not.toContain(leak);
      }
      // Buổi chỉ có một MP4 và hai tiếng riêng: phần duy nhất vẫn là MP4, không phải một tiếng riêng.
      const only = await studentView("a", audioless);
      expect(keysIn(only)).toEqual([expect.stringContaining(keyOf(audioless, "al-mp4"))]);
      for (const leak of [...LEAKS, "al-pa"]) expect(only.raw).not.toContain(leak);
    });

    test("H2 xem trước của staff cũng chỉ thấy MP4 chung, không thấy file riêng", async () => {
      for (const label of ["admin", "trainerAssigned"]) {
        const response = await staffView(label, main);
        expect(response.status).toBe(200);
        expect(keysIn(response)).toEqual([expect.stringContaining(keyOf(main, "m-best")), expect.stringContaining(keyOf(main, "m-part2"))]);
        for (const leak of LEAKS) expect(response.raw).not.toContain(leak);
      }
    });

    test("H2 nút tải chung không đổi khi thêm file riêng; tiếng riêng không bao giờ thành \"Âm thanh (M4A)\": buổi không có M4A chung ⇒ m4a:false và tải m4a ⇒ 404", async () => {
      const list = await request("admin", `/cohort-sessions/${main}/recording/downloads`);
      expect(list.json.data).toEqual({
        parts: [
          { part: 1, mp4: true, m4a: true, vtt: true, srt: true, mp4_variants: ["gallery_view", "speaker_view"] },
          { part: 2, mp4: true, m4a: false, vtt: false, srt: false, mp4_variants: [] },
        ],
      });
      const m4a = await fetchRaw("admin", `/cohort-sessions/${main}/recording/download?part=1&kind=m4a`);
      expect(m4a.status).toBe(302);
      expect(decodeURIComponent(new URL(m4a.headers.get("location")!).pathname)).toContain(keyOf(main, "m-audio"));

      const noAudio = await request("admin", `/cohort-sessions/${audioless}/recording/downloads`);
      expect(noAudio.json.data).toEqual({ parts: [{ part: 1, mp4: true, m4a: false, vtt: false, srt: false, mp4_variants: [] }] });
      const refused = await fetchRaw("admin", `/cohort-sessions/${audioless}/recording/download?part=1&kind=m4a`);
      expect(refused.status).toBe(404);
      expect(((await refused.json()) as Json).error?.code).toBe("RECORDING_FILE_NOT_FOUND");
      expect(await refused.text().catch(() => "")).not.toContain("al-pa");
    });

    test("H4 học viên gọi API danh sách và tải file riêng ⇒ 403, kể cả học viên ghi danh đúng lớp và biết đúng id file; thân phản hồi không có khoá hay tên", async () => {
      for (const label of ["a", "completed", "b", "stranger"]) {
        const list = await request(label, riengListPath(main));
        expect([list.status, list.raw.includes("zoom-recordings")]).toEqual([403, false]);
        for (const leak of LEAKS) expect(list.raw).not.toContain(leak);
        for (const key of ["paStudentA", "paTrainer", "chat", "timeline"]) {
          const response = await fetchRaw(label, riengDownloadPath(main, riengIds[key]!));
          const text = await response.text();
          expect([response.status, response.headers.get("location")]).toEqual([403, null]);
          for (const leak of LEAKS) expect(text).not.toContain(leak);
        }
      }
      expect((await request(null, riengListPath(main))).status).toBe(401);
      expect((await fetchRaw(null, riengDownloadPath(main, riengIds.chat!))).status).toBe(401);
      expect(await riengAudits(main)).toEqual([]);
    });

    test("H4 cổng SQL tự nó từ chối học viên: findRiengRows cho userId học viên ghi danh đúng lớp ⇒ mảng rỗng (không dựa vào vai của route)", async () => {
      const repository = app.get(ZoomRecordingRepository);
      expect(await repository.findRiengRows(BigInt(userIds.a!), BigInt(main), false)).toEqual([]);
      expect(await repository.findRiengRows(BigInt(userIds.completed!), BigInt(main), false)).toEqual([]);
      expect(await repository.findRiengRows(BigInt(userIds.trainerOther!), BigInt(main), false)).toEqual([]);
      expect(await repository.findRiengRows(BigInt(userIds.mentorStaff!), BigInt(main), false)).toEqual([]);
      expect((await repository.findRiengRows(BigInt(userIds.trainerAssigned!), BigInt(main), false)).length).toBeGreaterThan(0);
      expect((await repository.findRiengRows(BigInt(userIds.admin!), BigInt(main), true)).length).toBeGreaterThan(0);
    });

    test("staff danh sách: admin, super_admin và giảng viên được gán thấy file đã chép (tên hiển thị, người đứng lớp), không thấy file chưa chép, không có khoá R2", async () => {
      for (const label of ["admin", "super", "trainerAssigned"]) {
        const response = await request(label, riengListPath(main));
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(response.raw).not.toContain("zoom-recordings");
        const files = (response.json.data as unknown as { files: Array<Record<string, unknown>> }).files;
        expect(files.map((f) => [f.id, f.loai, f.ten_hien_thi, f.la_nhan_su, f.dinh_dang])).toEqual([
          [riengIds.chat, "chat", null, false, "txt"],
          [riengIds.paStudentA, "tieng_rieng", "Người a", false, "m4a"],
          [riengIds.paStudentB, "tieng_rieng", "Người b", false, "m4a"],
          [riengIds.paTrainer, "tieng_rieng", "Người trainerAssigned", true, "m4a"],
          [riengIds.timeline, "timeline", null, false, "json"],
        ]);
        expect(files.every((f) => f.dung_luong === 1234 && f.bat_dau === "2035-01-01T10:00:00.000Z" && f.ket_thuc === "2035-01-01T11:00:00.000Z")).toBe(true);
        expect(files.some((f) => f.id === riengIds.summaryPending)).toBe(false);
      }
      // Buổi của lớp khác: giảng viên chỉ được gán lớp X ⇒ NOT_ASSIGNED; admin vẫn thấy.
      const crossed = await request("trainerAssigned", riengListPath(mainOther));
      expect([crossed.status, crossed.json.error?.code]).toEqual([403, "NOT_ASSIGNED"]);
      expect((await request("admin", riengListPath(mainOther))).status).toBe(200);
    });

    test("staff tải: 302 sang URL R2 ký 300 giây, attachment, tên file không có tên hiển thị; ghi audit TRƯỚC khi trả link", async () => {
      const response = await fetchRaw("trainerAssigned", riengDownloadPath(main, riengIds.paStudentA!));
      expect(response.status).toBe(302);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const url = new URL(response.headers.get("location")!);
      expect(decodeURIComponent(url.pathname)).toContain(riengKeyOf(main, "pa-student-a"));
      expect(url.searchParams.get("X-Amz-Expires")).toBe("300");
      expect(url.searchParams.get("response-content-type")).toBe("audio/mp4");
      const disposition = url.searchParams.get("response-content-disposition") ?? "";
      expect(disposition).toMatch(/^attachment; filename="[A-Za-z0-9._-]+-buoi-\d+-tieng-rieng-\d+\.m4a"$/);
      expect(disposition).not.toMatch(/Người|nguoi/i);
      expect(await riengAudits(main)).toEqual([{ actor_id: userIds.trainerAssigned, after_state: { file_id: riengIds.paStudentA, loai: "tieng_rieng" } }]);

      const chat = await fetchRaw("admin", riengDownloadPath(main, riengIds.chat!));
      expect(chat.status).toBe(302);
      expect(new URL(chat.headers.get("location")!).searchParams.get("response-content-type")).toBe("text/plain; charset=utf-8");
      expect((await riengAudits(main)).map((row) => row.after_state.loai)).toEqual(["tieng_rieng", "chat"]);
    });

    test("tải bị từ chối không ghi audit: file chưa chép, file của buổi khác, id không có ⇒ 404; giảng viên không được gán, mentor chỉ có session_staff ⇒ 403", async () => {
      const before = (await riengAudits(main)).length;
      for (const id of [riengIds.summaryPending!, riengIds.otherSession!, "9223372036854775000"]) {
        const response = await fetchRaw("admin", riengDownloadPath(main, id));
        expect(response.status).toBe(404);
        expect(((await response.json()) as Json).error?.code).toBe("RECORDING_FILE_NOT_FOUND");
      }
      for (const label of ["trainerOther", "trainerSessionOnly"]) {
        const response = await fetchRaw(label, riengDownloadPath(main, riengIds.chat!));
        expect(response.status).toBe(403);
        expect(((await response.json()) as Json).error?.code).toBe("NOT_ASSIGNED");
      }
      expect((await fetchRaw("mentorStaff", riengDownloadPath(main, riengIds.chat!))).status).toBe(403);
      expect((await riengAudits(main)).length).toBe(before);
      expect((await fetchRaw("admin", riengDownloadPath(main, "abc"))).status).toBe(400);
    });

    test("DB: bảng chung từ chối khoá trong rieng/, bảng riêng từ chối khoá ngoài rieng/", async () => {
      await expect(
        query(
          "INSERT INTO lop_hoc.zoom_recording_files (cohort_session_id, meeting_uuid, zoom_file_id, file_type, status, r2_key, copied_at) VALUES ($1, 'u-bad', 'bad-1', 'M4A', 'copied', $2, now())",
          [main, riengKeyOf(main, "poison")],
        ),
      ).rejects.toThrow(/chk_zoom_recording_files_khong_rieng/);
      await expect(
        query(
          "INSERT INTO lop_hoc.zoom_recording_rieng (cohort_session_id, meeting_uuid, zoom_file_id, loai, status, r2_key, copied_at) VALUES ($1, 'u-bad', 'bad-2', 'tieng_rieng', 'copied', $2, now())",
          [main, keyOf(main, "m-best")],
        ),
      ).rejects.toThrow(/chk_zoom_recording_rieng_r2_key_trong_rieng/);
    });

    test("file riêng của bài video (bai_viet_id, khoá thu-vien/…/rieng/) không lọt vào danh sách hay đường tải file riêng của buổi, kể cả cùng meeting_uuid; học viên vẫn 403", async () => {
      const author = await user("riengVideoAuthor", null);
      const baiId = (await query<{ id: string }>(
        "INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, loai) VALUES ($1, $2, 'Video có file riêng', '', 'video') RETURNING id",
        [`zr-rieng-video-${suffix}`.toLowerCase(), author],
      ))[0]!.id;
      videoBaiIds.push(baiId);
      const baiRieng = (await query<{ id: string }>(
        `INSERT INTO lop_hoc.zoom_recording_rieng (bai_viet_id, meeting_uuid, zoom_file_id, loai, file_extension, file_size, status, r2_key, copied_at)
         VALUES ($1, $2, $3, 'summary', 'json', 99, 'copied', $4, now()) RETURNING id`,
        [baiId, `uuid-${suffix}`, `bai-summary-${suffix}`, `zoom-recordings/thu-vien/0123456789abcdef/rieng/summary/bai-summary-${suffix}.json`],
      ))[0]!.id;

      const before = (await riengAudits(main)).length;
      for (const label of ["admin", "super", "trainerAssigned"]) {
        const response = await request(label, riengListPath(main));
        expect(response.status).toBe(200);
        expect(response.raw).not.toContain("thu-vien");
        const files = (response.json.data as unknown as { files: Array<{ id: string; loai: string }> }).files;
        expect(files.map((f) => f.id)).not.toContain(baiRieng);
        expect(files.some((f) => f.loai === "summary")).toBe(false);
      }
      const download = await fetchRaw("admin", riengDownloadPath(main, baiRieng));
      expect(download.status).toBe(404);
      expect(((await download.json()) as Json).error?.code).toBe("RECORDING_FILE_NOT_FOUND");
      const repository = app.get(ZoomRecordingRepository);
      expect((await repository.findRiengRows(BigInt(userIds.admin!), BigInt(main), true)).map((row) => String(row.fileId))).not.toContain(baiRieng);
      for (const label of ["a", "completed"]) {
        expect((await request(label, riengListPath(main))).status).toBe(403);
        expect((await fetchRaw(label, riengDownloadPath(main, baiRieng))).status).toBe(403);
      }
      expect((await riengAudits(main)).length).toBe(before);
    });
  });

  describe("cắt đầu/cuối video (DR-cat-dau-cuoi-video-buoi-hoc §5.3, §5.4)", () => {
    const catKeyOf = (sessionId: string, name: string): string => `zoom-recordings/${suffix}/${sessionId}/${name}.cat.mp4`;
    /** Buổi một phần (MP4 đã chép) với hồ sơ cắt `cat`. */
    async function oneSession(cat: string | null): Promise<{ session: string; fileId: string }> {
      const session = await newSession(cohortX, { cat });
      const fileId = await file(session, { name: "c1", uuid: `cut-${session}`, recordingType: "speaker_view", start: "2035-01-01T10:00:00Z" });
      return { session, fileId };
    }
    /** Đặt hồ sơ về `da_mo` tự mở với mốc duyệt, có hoặc không có bản cắt của file. */
    async function daMo(session: string, fileId: string, options: { dau: number | null; cuoi: number | null; cutRow: boolean }) {
      await query(
        `UPDATE lop_hoc.zoom_video_cat SET trang_thai = 'da_mo', tu_dong = true, so_doan_ghi = 1, duyet_dau_giay = $2, duyet_cuoi_giay = $3, mo_luc = now()
          WHERE cohort_session_id = $1`,
        [session, options.dau, options.cuoi],
      );
      if (options.cutRow) {
        await query(
          "INSERT INTO lop_hoc.zoom_video_cat_file (recording_file_id, cohort_session_id, r2_key, tu_giay, den_giay) VALUES ($1, $2, $3, $4, $5)",
          [fileId, session, catKeyOf(session, "c1"), (options.dau ?? 0) - 2, options.cuoi],
        );
      }
    }
    async function choDuyet(session: string, options: { soDoan?: number; dau?: number | null; cuoi?: number | null } = {}) {
      await query(
        `UPDATE lop_hoc.zoom_video_cat SET trang_thai = 'cho_duyet', so_doan_ghi = $2, thoi_luong_dau_giay = 10800, thoi_luong_cuoi_giay = 10800,
                de_xuat_dau_giay = $3, de_xuat_cuoi_giay = $4, chac_chan_dau = 'cao', chac_chan_cuoi = 'trung_binh',
                cau_dau = 'Rồi mình bắt đầu', ly_do_khong_ro = ARRAY['ai_khong_chac_cuoi', 'che_do_luon_hoi']
          WHERE cohort_session_id = $1`,
        [session, options.soDoan ?? 1, options.dau === undefined ? 600 : options.dau, options.cuoi === undefined ? 10000 : options.cuoi],
      );
    }
    const catRow = async (session: string) =>
      (await query<{ trang_thai: string; duyet_boi: string | null; duyet_qua: string | null; dau: number | null; cuoi: number | null; tu_dong: boolean }>(
        "SELECT trang_thai, duyet_boi::text, duyet_qua, duyet_dau_giay::float8 AS dau, duyet_cuoi_giay::float8 AS cuoi, tu_dong FROM lop_hoc.zoom_video_cat WHERE cohort_session_id = $1",
        [session],
      ))[0];
    const auditCount = async (session: string) =>
      Number((await query<{ n: string }>(
        "SELECT count(*) AS n FROM he_thong.audit_logs WHERE action = 'web.cohort_session.duyet_video_cat' AND resource_id = $1",
        [session],
      ))[0]!.n);

    test("không có hồ sơ cắt hoặc hồ sơ chưa mở (cho_duyet, cho_cat, dang_cat, loi_cat) ⇒ học viên processing, không khoá nào; staff vẫn xem file gốc", async () => {
      for (const cat of [null, "cho_file", "cho_duyet", "cho_cat", "dang_cat", "loi_cat"]) {
        const { session } = await oneSession(cat);
        const student = await studentView("a", session);
        expect([cat, student.status, student.json.data?.status, student.json.data?.parts]).toEqual([cat, 200, "processing", []]);
        expect(student.raw).not.toContain("zoom-recordings");
        expect(keysIn(await staffView("admin", session))).toEqual([`/${keyOf(session, "c1")}`]);
      }
    });

    test("bo_qua ⇒ học viên nhận file gốc", async () => {
      const { session } = await oneSession("bo_qua");
      expect(keysIn(await studentView("a", session))).toEqual([`/${keyOf(session, "c1")}`]);
    });

    test("da_mo có bản cắt ⇒ học viên nhận khoá bản cắt, chương dời theo mốc đầu; staff vẫn nhận file gốc", async () => {
      const { session, fileId } = await oneSession(null);
      await query("INSERT INTO lop_hoc.zoom_video_cat (cohort_session_id) VALUES ($1)", [session]);
      await daMo(session, fileId, { dau: 600, cuoi: 9000, cutRow: true });
      await query(
        "INSERT INTO lop_hoc.session_video_chapters (cohort_session_id, start_sec, title, source, approved_at, approved_by, created_by) VALUES ($1, 1000, 'Vào bài', 'staff', now(), $2, $2), ($1, 100, 'Chào hỏi', 'staff', now(), $2, $2)",
        [session, userIds.admin],
      );
      const student = await studentView("a", session);
      expect(keysIn(student)).toEqual([`/${catKeyOf(session, "c1")}`]);
      expect(student.json.data?.chapters).toEqual([{ start_sec: 0, title: "Chào hỏi" }, { start_sec: 402, title: "Vào bài" }]);
      expect(keysIn(await staffView("admin", session))).toEqual([`/${keyOf(session, "c1")}`]);
    });

    test("an toàn: da_mo mà phần lẽ ra có bản cắt KHÔNG có dòng zoom_video_cat_file ⇒ processing, không bao giờ rơi về file gốc", async () => {
      const { session, fileId } = await oneSession(null);
      await query("INSERT INTO lop_hoc.zoom_video_cat (cohort_session_id) VALUES ($1)", [session]);
      await daMo(session, fileId, { dau: 600, cuoi: null, cutRow: false });
      const student = await studentView("a", session);
      expect([student.status, student.json.data?.status, student.json.data?.parts]).toEqual([200, "processing", []]);
      expect(student.raw).not.toContain(keyOf(session, "c1"));
      // Đối chứng: duyệt "không cắt" (hai mốc NULL) thì file gốc là đúng.
      await query("UPDATE lop_hoc.zoom_video_cat SET duyet_dau_giay = NULL WHERE cohort_session_id = $1", [session]);
      expect(keysIn(await studentView("a", session))).toEqual([`/${keyOf(session, "c1")}`]);
    });

    test("GET video-cat: 404 khi chưa có hồ sơ; admin thấy đề xuất, lý do có chữ, URL nghe thử 300 giây của file gốc; no-store", async () => {
      const none = await oneSession(null);
      const missing = await request("admin", `/cohort-sessions/${none.session}/video-cat`);
      expect([missing.status, missing.json.error?.code]).toEqual([404, "NOT_FOUND"]);
      const { session } = await oneSession("cho_file");
      await choDuyet(session);
      const response = await request("super", `/cohort-sessions/${session}/video-cat`);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const data = response.json.data as unknown as {
        trang_thai: string; de_xuat: unknown; ly_do: unknown; thoi_luong_dau_giay: number; so_doan_ghi: number; attempts: number;
        khung_da_cat: unknown[]; nghe_thu: { dau_url: string; cuoi_url: string };
      };
      expect(data.trang_thai).toBe("cho_duyet");
      expect(data.de_xuat).toEqual({ dau_giay: 600, cuoi_giay: 10000, chac_chan_dau: "cao", chac_chan_cuoi: "trung_binh", cau_dau: "Rồi mình bắt đầu", cau_cuoi: null });
      expect(data.ly_do).toEqual([{ ma: "ai_khong_chac_cuoi", chu: "chưa chắc mốc kết thúc" }, { ma: "che_do_luon_hoi", chu: "đang bật chế độ luôn hỏi" }]);
      expect([data.thoi_luong_dau_giay, data.so_doan_ghi, data.attempts, data.khung_da_cat]).toEqual([10800, 1, 0, []]);
      for (const url of [data.nghe_thu.dau_url, data.nghe_thu.cuoi_url]) {
        expect(decodeURIComponent(new URL(url).pathname)).toBe(`/${keyOf(session, "c1")}`);
        expect(new URL(url).searchParams.get("X-Amz-Expires")).toBe("300");
      }
      for (const label of ["trainerAssigned", "a"]) expect((await request(label, `/cohort-sessions/${session}/video-cat`)).status).toBe(403);
    });

    test("POST duyet: chỉ admin; kiểm trạng thái và mốc; ghi cho_cat, duyet_boi, duyet_qua=web, chuẩn hoá mốc, audit; lần hai ⇒ 409", async () => {
      const { session } = await oneSession("cho_file");
      const path = `/cohort-sessions/${session}/video-cat/duyet`;
      const early = await send("admin", "POST", path, { dau_giay: 600, cuoi_giay: 10000 });
      expect([early.status, early.json.error?.code]).toEqual([409, "INVALID_STATE_TRANSITION"]);
      await choDuyet(session);
      expect((await send("trainerAssigned", "POST", path, { dau_giay: 600, cuoi_giay: 10000 })).status).toBe(403);
      for (const body of [
        { dau_giay: 11000, cuoi_giay: null },
        { dau_giay: 600, cuoi_giay: 11000 },
        { dau_giay: 9000, cuoi_giay: 600 },
        { dau_giay: 600, cuoi_giay: 630 },
        { dau_giay: -1, cuoi_giay: null },
        { dau_giay: 600 },
        { dau_giay: "600", cuoi_giay: null },
      ]) {
        const bad = await send("admin", "POST", path, body);
        expect([JSON.stringify(body), bad.status]).toEqual([JSON.stringify(body), 400]);
      }
      expect((await catRow(session))?.trang_thai).toBe("cho_duyet");
      expect(await auditCount(session)).toBe(0);

      const ok = await send("admin", "POST", path, { dau_giay: 0, cuoi_giay: 10800 });
      expect([ok.status, (ok.json.data as unknown as { trang_thai: string }).trang_thai]).toEqual([200, "cho_cat"]);
      expect(await catRow(session)).toEqual({ trang_thai: "cho_cat", duyet_boi: userIds.admin, duyet_qua: "web", dau: null, cuoi: null, tu_dong: false });
      expect(await auditCount(session)).toBe(1);
      const again = await send("admin", "POST", path, { dau_giay: 600, cuoi_giay: 10000 });
      expect([again.status, again.json.error?.code]).toEqual([409, "INVALID_STATE_TRANSITION"]);
    });

    test("POST duyet từ loi_cat đặt lại số lần thử; ghi bằng hnca_api_user (quyền theo cột của 081)", async () => {
      const { session } = await oneSession("cho_file");
      await choDuyet(session);
      await query(
        "UPDATE lop_hoc.zoom_video_cat SET trang_thai = 'loi_cat', tu_dong = true, attempts = 3, last_error_code = 'ffmpeg_failed' WHERE cohort_session_id = $1",
        [session],
      );
      const ok = await send("super", "POST", `/cohort-sessions/${session}/video-cat/duyet`, { dau_giay: 610.5, cuoi_giay: 9999 });
      expect(ok.status).toBe(200);
      const row = (await query<{ attempts: number; last_error_code: string | null }>("SELECT attempts, last_error_code FROM lop_hoc.zoom_video_cat WHERE cohort_session_id = $1", [session]))[0];
      expect(row).toEqual({ attempts: 0, last_error_code: null });
      expect(await catRow(session)).toEqual({ trang_thai: "cho_cat", duyet_boi: userIds.super, duyet_qua: "web", dau: 610.5, cuoi: 9999, tu_dong: false });
    });

    describe("Zalo ok", () => {
      const KEY = { "X-Service-Key": "zalo-video-cat-test-secret" };
      async function zaloOk(zaloUserId: string) {
        const response = await fetch(`${baseUrl}/v1/channels/zalo/video-cat/ok`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...KEY },
          body: JSON.stringify({ zalo_user_id: zaloUserId }),
        });
        return { status: response.status, json: (await response.json()) as { data?: Record<string, unknown> } };
      }
      async function link(label: string): Promise<string> {
        const zaloUserId = `zalo-${label}-${suffix}`;
        await query("INSERT INTO he_thong.zalo_links (user_id, zalo_user_id, linked_via) VALUES ($1, $2, 'staff')", [userIds[label], zaloUserId]);
        return zaloUserId;
      }
      async function tin(session: string, label: string, zaloUserId: string, loai = "xin_duyet") {
        await query(
          "INSERT INTO he_thong.zalo_video_cat_tin (cohort_session_id, loai, zalo_chat_id, user_id, trang_thai, sent_at) VALUES ($1, $2, $3, $4, 'sent', now())",
          [session, loai, zaloUserId, userIds[label]],
        );
      }
      let zaloAdmin = "";
      let zaloTrainer = "";
      beforeAll(async () => {
        zaloAdmin = await link("admin");
        zaloTrainer = await link("trainerAssigned");
      });

      test("không có khoá dịch vụ ⇒ 401/403; người lạ, chưa liên kết ⇒ khong_ap_dung", async () => {
        const response = await fetch(`${baseUrl}/v1/channels/zalo/video-cat/ok`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ zalo_user_id: zaloAdmin }) });
        expect([401, 403]).toContain(response.status);
        expect((await zaloOk(`zalo-nobody-${suffix}`)).json.data).toEqual({ ket_qua: "khong_ap_dung" });
      });

      test("người không có vai quản trị (dù có tin xin duyệt tới chat của họ) ⇒ khong_ap_dung, không ghi gì", async () => {
        const { session } = await oneSession("cho_file");
        await choDuyet(session);
        await tin(session, "trainerAssigned", zaloTrainer);
        expect((await zaloOk(zaloTrainer)).json.data).toEqual({ ket_qua: "khong_ap_dung" });
        expect((await catRow(session))?.trang_thai).toBe("cho_duyet");
        expect(await auditCount(session)).toBe(0);
      });

      test("hai buổi chờ ⇒ nhieu_buoi, không ghi; một buổi ⇒ da_nhan với mã lớp, số buổi, link; ghi duyet_qua=zalo + audit; ok lần nữa ⇒ khong_ap_dung", async () => {
        const one = await oneSession("cho_file");
        const two = await oneSession("cho_file");
        await choDuyet(one.session);
        await choDuyet(two.session, { dau: 0, cuoi: 10800 });
        await tin(one.session, "admin", zaloAdmin);
        await tin(two.session, "admin", zaloAdmin, "nhac_lai");
        // Buổi chờ mà tin chưa gửi được, hoặc thiếu mốc đề xuất: không tính.
        const noProposal = await oneSession("cho_file");
        await choDuyet(noProposal.session, { dau: null });
        await tin(noProposal.session, "admin", zaloAdmin);

        expect((await zaloOk(zaloAdmin)).json.data).toEqual({ ket_qua: "nhieu_buoi", so_buoi: 2, link: "https://web.example.test/quan-tri" });
        for (const s of [one.session, two.session]) expect((await catRow(s))?.trang_thai).toBe("cho_duyet");

        await query("UPDATE lop_hoc.zoom_video_cat SET trang_thai = 'cho_file' WHERE cohort_session_id = $1", [one.session]);
        const done = await zaloOk(zaloAdmin);
        const order = (await query<{ order_index: number }>("SELECT l.order_index FROM lop_hoc.cohort_sessions cs JOIN lop_hoc.lessons l ON l.id = cs.lesson_id WHERE cs.id = $1", [two.session]))[0]!.order_index;
        expect(done.json.data).toEqual({
          ket_qua: "da_nhan", cohort_code: `ZR-X-${suffix}`, so_buoi_hoc: order, link: `https://web.example.test/quan-tri/${cohortX}/buoi/${two.session}#video`,
        });
        // Đề xuất 0 và hết file ⇒ chuẩn hoá thành không cắt.
        expect(await catRow(two.session)).toEqual({ trang_thai: "cho_cat", duyet_boi: userIds.admin, duyet_qua: "zalo", dau: null, cuoi: null, tu_dong: false });
        expect(await auditCount(two.session)).toBe(1);
        expect((await catRow(noProposal.session))?.trang_thai).toBe("cho_duyet");
        expect((await zaloOk(zaloAdmin)).json.data).toEqual({ ket_qua: "khong_ap_dung" });
      });
    });
  });
});
