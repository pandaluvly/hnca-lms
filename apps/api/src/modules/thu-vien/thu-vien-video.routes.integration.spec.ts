import "reflect-metadata";
import { Module } from "@nestjs/common";
import type { INestApplication } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { Client } from "pg";
import type { PrismaTransactionClient } from "../../common/database/base.repository";
import { PrismaModule } from "../../common/database/prisma.module";
import { PrismaService } from "../../common/database/prisma.service";
import { HncaExceptionFilter } from "../../common/filters/hnca-exception.filter";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { AuditWriterService } from "../audit/audit-writer.service";
import { AuthService } from "../auth/auth.service";
import { HNCA_AUTH } from "../auth/auth.tokens";
import { SESSION_VERIFIER_PORT, type SessionVerifierPort, type VerifiedSession } from "../auth/session-verifier.port";
import { StorageService } from "../storage/storage.service";
import { UsersModule } from "../users/users.module";
import { OutboxWriterService } from "../events/outbox-writer.service";
import { ThuVienThongBaoService } from "./thu-vien-thong-bao.service";
import { ZOOM_HOST_FETCH, ZoomRuntime } from "../zoom-host/zoom-runtime";
import { VideoChaptersRepository } from "../zoom-recording/video-chapters.repository";
import { VideoChaptersService } from "../zoom-recording/video-chapters.service";
import { ThuVienAccessService } from "./thu-vien-access.service";
import { ThuVienController } from "./thu-vien.controller";
import { ThuVienAdminController, ThuVienDuyetController } from "./thu-vien-duyet.controller";
import { ThuVienDuyetRepository } from "./thu-vien-duyet.repository";
import { ThuVienDuyetService } from "./thu-vien-duyet.service";
import { ThuVienKhoService } from "./thu-vien-kho.service";
import { ThuVienVietController } from "./thu-vien-viet.controller";
import { ThuVienVietRepository } from "./thu-vien-viet.repository";
import { ThuVienVietService } from "./thu-vien-viet.service";
import { ThuVienRepository } from "./thu-vien.repository";
import { ThuVienService } from "./thu-vien.service";
import { ThuVienVideoRepository } from "./thu-vien-video.repository";
import { ThuVienVideoService } from "./thu-vien-video.service";

/**
 * Route video của mục Tài liệu đi qua HTTP thật: `AuthGuard` → `RbacGuard` → controller → service → PostgreSQL thật (role
 * `hnca_api_user`). Vai quyết định cửa, không phải metadata: học viên gọi route staff ⇒ 403 và không có gì được ghi hay gọi ra Zoom.
 * Zoom là `fetch` giả trả đúng dạng JSON của Zoom, đi qua `ZoomClient` thật.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const API_DATABASE_URL = process.env.TEST_HNCA_API_USER_URL;
const COOKIE = "hnca-thu-vien-video-session";
const sessions = new Map<string, VerifiedSession>();
const fakeAuth = { $context: Promise.resolve({ authCookies: { sessionToken: { name: COOKIE } } }) };
const fakeVerifier: SessionVerifierPort = { verifySession: async (token) => sessions.get(token) ?? null };

function assertTestDatabase(url: string | undefined): asserts url is string {
  const name = /\/([^/?]+)(?:\?.*)?$/.exec(url ?? "")?.[1];
  if (!name || name === "hnca" || !name.toLowerCase().includes("test")) throw new Error("thu-vien video routes integration requires explicitly named test databases.");
}
if (!DATABASE_URL || !API_DATABASE_URL) throw new Error("thu-vien video routes integration requires DATABASE_URL and TEST_HNCA_API_USER_URL.");
assertTestDatabase(DATABASE_URL);
assertTestDatabase(API_DATABASE_URL);

jest.setTimeout(120_000);

const DAY = 86_400_000;
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const ZOOM_ENV = {
  ZOOM_ACCOUNT_ID: "acct-test",
  ZOOM_CLIENT_ID: "client-test",
  ZOOM_CLIENT_SECRET: "client-secret-test",
  ZOOM_HOST_USER_ID: "host-user-test",
} as const;

const zoomCalls: Array<{ method: string; url: URL }> = [];
let zoomMeetings: Array<Record<string, unknown>> = [];
const fakeFetch: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  zoomCalls.push({ method: init?.method ?? "GET", url });
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  if (url.hostname === "zoom.us") return json(200, { access_token: "s2s-token", token_type: "bearer", expires_in: 3600 });
  if (/^\/v2\/users\/[^/]+\/recordings$/.test(url.pathname)) return json(200, { meetings: zoomMeetings });
  return json(404, { code: 3001 });
};
const zoomApiCalls = () => zoomCalls.filter((call) => call.url.hostname === "api.zoom.us");

const fakeStorage = {
  signDownloadUrl: async (key: string, ttl: number) => `https://signed.test/${key}?ttl=${ttl}`,
} as unknown as StorageService;

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), PrismaModule, UsersModule],
  controllers: [ThuVienController, ThuVienVietController, ThuVienDuyetController, ThuVienAdminController],
  providers: [
    AuthGuard, RbacGuard, AuthService, ZoomRuntime, AuditWriterService,
    ThuVienAccessService, ThuVienRepository, ThuVienService, ThuVienVideoRepository, ThuVienVideoService,
    VideoChaptersRepository, VideoChaptersService,
    ThuVienVietRepository, ThuVienVietService, ThuVienDuyetRepository, ThuVienDuyetService, ThuVienKhoService,
    OutboxWriterService, ThuVienThongBaoService,
    { provide: StorageService, useValue: fakeStorage },
    { provide: ZOOM_HOST_FETCH, useValue: fakeFetch },
    { provide: HNCA_AUTH, useValue: fakeAuth },
    { provide: SESSION_VERIFIER_PORT, useValue: fakeVerifier },
  ],
})
class ThuVienVideoHarnessModule {}

type Json = { success?: boolean; data?: Record<string, unknown> | Array<Record<string, unknown>>; error?: { code?: string; message?: string } };

describe("Route video mục Tài liệu — HTTP thật qua AuthGuard + RbacGuard + PostgreSQL as hnca_api_user", () => {
  let app: INestApplication;
  let db: Client;
  let baseUrl: string;
  let savedEnv: Map<string, string | undefined>;
  const ids = { users: [] as string[], bai: [] as string[], cohorts: [] as string[], enrollments: [] as string[], sessions: [] as string[], lessons: [] as string[], meetings: [] as string[] };
  const tokens: Record<string, string> = {};
  const userIds: Record<string, string> = {};
  let courseId = "";
  let versionId = "";
  let seq = 0;

  async function query<T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<T[]> {
    return (await db.query<T>(text, values)).rows;
  }
  async function user(label: string, role: string): Promise<string> {
    const authUserId = `auth-tvr-${label}-${suffix}`;
    const id = (await query<{ id: string }>(
      "INSERT INTO he_thong.nguoi_dung (email, ho_ten, auth_user_id) VALUES ($1, $2, $3) RETURNING id",
      [`tvr-${label}-${suffix}@example.test`, `TVR ${label}`, authUserId],
    ))[0]!.id;
    ids.users.push(id);
    userIds[label] = id;
    await query("INSERT INTO he_thong.user_roles (user_id, role) VALUES ($1, $2)", [id, role]);
    tokens[label] = `tvr-${label}-${suffix}`;
    sessions.set(tokens[label]!, { authUserId, verifiedEmail: `tvr-${label}-${suffix}@example.test` });
    return id;
  }
  async function enroll(label: string, status: string): Promise<string> {
    const cohortId = (await query<{ id: string }>(
      "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, status) VALUES ($1, $2, $3, $4, current_date, 'in_progress') RETURNING id",
      [courseId, versionId, `TVR-${label}-${(seq += 1)}-${suffix}`, `Lớp ${label}`],
    ))[0]!.id;
    ids.cohorts.push(cohortId);
    ids.enrollments.push(
      (await query<{ id: string }>("INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, $3, now()) RETURNING id", [userIds[label], cohortId, status]))[0]!.id,
    );
    return cohortId;
  }
  function meeting(label: string, daysAgo = 4): Record<string, unknown> {
    seq += 1;
    const uuid = `tvr-${label}-${seq}-${suffix}==`;
    ids.meetings.push(uuid);
    return {
      uuid,
      id: 70_000_000_000 + seq,
      topic: `Buổi ${label}`,
      start_time: new Date(Date.now() - daysAgo * DAY).toISOString(),
      duration: 60,
      recording_files: [
        { id: `${uuid}-mp4`, file_type: "MP4", file_size: 1000 },
        { id: `${uuid}-m4a`, file_type: "M4A", file_size: 100 },
      ],
    };
  }
  async function videoRow(options: { xuLy: string; trangThai?: string; id?: string }): Promise<{ baiId: string; mp4Key: string }> {
    seq += 1;
    const author = userIds.trainer!;
    const meetingUuid = `tvr-row-${seq}-${suffix}==`;
    ids.meetings.push(meetingUuid);
    const idColumn = options.id === undefined ? "" : "id, ";
    const idValue = options.id === undefined ? "" : "$7, ";
    const values: unknown[] = [`tvr-${suffix}-${seq}`, author, `Video thử ${seq}`, options.trangThai ?? "nhap", options.trangThai === "da_dang" ? new Date() : null];
    values.push("video");
    if (options.id !== undefined) values.push(options.id);
    const baiId = (await query<{ id: string }>(
      `INSERT INTO lop_hoc.bai_viet (${idColumn}slug, tac_gia_id, tieu_de, noi_dung_md, nhom, trang_thai, dang_luc, loai)
       OVERRIDING SYSTEM VALUE VALUES (${idValue}$1, $2, $3, '', 'chia-se', $4, $5, $6) RETURNING id`,
      values,
    ))[0]!.id;
    ids.bai.push(baiId);
    await query("INSERT INTO lop_hoc.bai_viet_video (bai_viet_id, nguon, meeting_uuid, ngay_ghi, xu_ly, da_bao_ghi_hinh) VALUES ($1, 'zoom', $2, now(), $3, true)", [baiId, meetingUuid, options.xuLy]);
    const mp4Key = `zoom-recordings/thu-vien/tvr${suffix}/${baiId}.mp4`;
    if (options.xuLy === "da_chep") {
      await query(
        `INSERT INTO lop_hoc.zoom_recording_files (bai_viet_id, meeting_uuid, zoom_file_id, file_type, status, r2_key, copied_at, recording_type, recording_start)
         VALUES ($1, $2, $3, 'MP4', 'copied', $4, now(), 'shared_screen_with_speaker_view', now())`,
        [baiId, meetingUuid, `f-${baiId}`, mp4Key],
      );
    }
    return { baiId, mp4Key };
  }
  async function request(label: string | null, method: string, path: string, body?: unknown): Promise<{ status: number; json: Json }> {
    const headers: Record<string, string> = {};
    if (label) headers.Cookie = `${COOKIE}=${tokens[label]}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetch(`${baseUrl}/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, json: (await response.json()) as Json };
  }
  const count = async (sql: string, values: unknown[] = []) => Number((await query<{ n: string }>(sql, values))[0]!.n);

  beforeAll(async () => {
    savedEnv = new Map([...Object.keys(ZOOM_ENV), "DATABASE_URL", "STT_DISPLAY_PROVIDER"].map((key) => [key, process.env[key]]));
    Object.assign(process.env, ZOOM_ENV);
    db = new Client({ connectionString: DATABASE_URL });
    await db.connect();
    const course = (await query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Khoá route video') RETURNING id", [`tvr-course-${suffix}`]))[0]!.id;
    courseId = course;
    versionId = (await query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'TVR v1') RETURNING id", [courseId, `tvr-${suffix}`]))[0]!.id;
    await user("trainer", "trainer");
    await user("mentor", "mentor");
    await user("admin", "academic_admin");
    await user("super", "super_admin");
    await user("student", "student");
    await user("hocvien", "student");
    await user("khach", "student");
    await enroll("student", "active");
    await enroll("hocvien", "completed");

    const saved = process.env.DATABASE_URL;
    process.env.DATABASE_URL = API_DATABASE_URL;
    try {
      const moduleRef = await Test.createTestingModule({ imports: [ThuVienVideoHarnessModule] }).compile();
      app = moduleRef.createNestApplication();
    } finally {
      process.env.DATABASE_URL = saved;
    }
    app.useGlobalFilters(new HncaExceptionFilter());
    app.setGlobalPrefix("v1");
    await app.listen(0);
    const address = app.getHttpServer().address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : address}`;
  });

  beforeEach(() => {
    zoomCalls.length = 0;
    zoomMeetings = [];
    Object.assign(process.env, ZOOM_ENV);
  });

  afterAll(async () => {
    sessions.clear();
    if (app) await app.close();
    for (const [key, value] of savedEnv ?? []) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    if (db) {
      const runs: Array<[string, unknown[]]> = [
        ["DELETE FROM lop_hoc.session_video_chapters WHERE bai_viet_id = ANY($1::bigint[])", [ids.bai]],
        ["DELETE FROM lop_hoc.zoom_recording_files WHERE bai_viet_id = ANY($1::bigint[]) OR meeting_uuid = ANY($2::text[]) OR cohort_session_id = ANY($3::bigint[])", [ids.bai, ids.meetings, ids.sessions]],
        ["DELETE FROM lop_hoc.bai_viet_video WHERE bai_viet_id = ANY($1::bigint[]) OR meeting_uuid = ANY($2::text[])", [ids.bai, ids.meetings]],
        ["DELETE FROM lop_hoc.knowledge_documents WHERE bai_viet_id = ANY($1::bigint[])", [ids.bai]],
        ["DELETE FROM lop_hoc.bai_viet WHERE id = ANY($1::bigint[]) OR tac_gia_id = ANY($2::bigint[])", [ids.bai, ids.users]],
        ["DELETE FROM lop_hoc.cohort_sessions WHERE id = ANY($1::bigint[])", [ids.sessions]],
        ["DELETE FROM lop_hoc.lessons WHERE id = ANY($1::bigint[])", [ids.lessons]],
        ["DELETE FROM lop_hoc.enrollments WHERE id = ANY($1::bigint[])", [ids.enrollments]],
        ["DELETE FROM lop_hoc.cohorts WHERE id = ANY($1::bigint[])", [ids.cohorts]],
        ["DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [versionId]],
        ["DELETE FROM lop_hoc.courses WHERE id = $1", [courseId]],
        ["DELETE FROM he_thong.user_roles WHERE user_id = ANY($1::bigint[])", [ids.users]],
      ];
      for (const [text, values] of runs) await query(text, values).catch(() => undefined);
      // Người có dòng audit không xoá được (audit_logs bất biến); bỏ qua từng người.
      for (const id of ids.users) await query("DELETE FROM he_thong.nguoi_dung WHERE id = $1", [id]).catch(() => undefined);
      await db.end();
    }
  });

  describe("chưa đăng nhập", () => {
    it.each([
      ["GET", "/thu-vien/zoom-ban-ghi"],
      ["POST", "/thu-vien/video"],
      ["POST", "/thu-vien/video/1/dang"],
    ])("%s %s ⇒ 401", async (method, path) => {
      const out = await request(null, method, path, method === "POST" ? {} : undefined);
      expect(out.status).toBe(401);
      expect(zoomApiCalls()).toHaveLength(0);
    });
  });

  describe("học viên gọi route staff ⇒ 403, không ghi gì, không gọi Zoom", () => {
    it("GET zoom-ban-ghi, POST video, POST video/:id/dang đều 403 bằng RbacGuard", async () => {
      const m = meeting("hv-nhap");
      zoomMeetings = [m];
      const v = await videoRow({ xuLy: "da_chep" });
      // Tiêu đề mang `suffix` của lần chạy và meeting_uuid riêng của test: chỉ đếm dòng mà POST /thu-vien/video này sẽ tạo,
      // vì suite khác chạy song song cũng thêm video.
      const tieuDe = `Học viên tự nhập ${suffix}`;
      const writtenByThisRequest = () => count(
        `SELECT count(*)::text AS n FROM lop_hoc.bai_viet b
          WHERE b.loai = 'video'
            AND (b.tieu_de = $2 OR EXISTS (SELECT 1 FROM lop_hoc.bai_viet_video bv WHERE bv.bai_viet_id = b.id AND bv.meeting_uuid = $1))`,
        [m.uuid, tieuDe],
      );
      expect(await writtenByThisRequest()).toBe(0);

      const list = await request("student", "GET", "/thu-vien/zoom-ban-ghi");
      const nhap = await request("student", "POST", "/thu-vien/video", { meeting_uuid: m.uuid, tieu_de: tieuDe, nhom: "chia-se", da_bao_ghi_hinh: true });
      const dang = await request("student", "POST", `/thu-vien/video/${v.baiId}/dang`);

      expect([list.status, nhap.status, dang.status]).toEqual([403, 403, 403]);
      expect(zoomApiCalls()).toHaveLength(0);
      expect(await writtenByThisRequest()).toBe(0);
      expect((await query<{ trang_thai: string }>("SELECT trang_thai FROM lop_hoc.bai_viet WHERE id = $1", [v.baiId]))[0]!.trang_thai).toBe("nhap");
    });
  });

  describe("staff", () => {
    it.each(["trainer", "mentor", "admin", "super"])("%s gọi GET zoom-ban-ghi ⇒ 200 với bản ghi từ Zoom (qua ZoomClient thật)", async (label) => {
      const m = meeting(`ds-${label}`);
      zoomMeetings = [m];
      const out = await request(label, "GET", "/thu-vien/zoom-ban-ghi");
      expect(out.status).toBe(200);
      const rows = out.json.data as Array<{ meeting_uuid: string; tieu_de: string; co_hinh: boolean }>;
      expect(rows.map((r) => r.meeting_uuid)).toEqual([m.uuid]);
      expect(rows[0]).toMatchObject({ tieu_de: m.topic, co_hinh: true });
      const [call] = zoomApiCalls();
      expect(call!.url.pathname).toBe("/v2/users/host-user-test/recordings");
    });

    it("POST video: thiếu trường ⇒ 400; da_bao_ghi_hinh=false ⇒ 422; đủ ⇒ 201 và dòng cho_chep; nhập lại ⇒ 409", async () => {
      const m = meeting("nhap-http");
      zoomMeetings = [m];
      const body = { meeting_uuid: m.uuid, tieu_de: "Buổi mentor qua HTTP", nhom: "buoi-mentor", da_bao_ghi_hinh: true };

      expect((await request("trainer", "POST", "/thu-vien/video", { meeting_uuid: m.uuid })).status).toBe(400);
      const chuaBao = await request("trainer", "POST", "/thu-vien/video", { ...body, da_bao_ghi_hinh: false });
      expect(chuaBao.status).toBe(422);
      expect(zoomApiCalls()).toHaveLength(0);

      const ok = await request("trainer", "POST", "/thu-vien/video", body);
      expect(ok.status).toBe(201);
      const created = ok.json.data as { id: string; xu_ly: string };
      ids.bai.push(created.id);
      expect(created.xu_ly).toBe("cho_chep");
      expect((await query<{ xu_ly: string }>("SELECT xu_ly FROM lop_hoc.bai_viet_video WHERE bai_viet_id = $1", [created.id]))[0]!.xu_ly).toBe("cho_chep");

      const lai = await request("admin", "POST", "/thu-vien/video", body);
      expect(lai.status).toBe(409);
      expect(lai.json.error?.code).toBe("THU_VIEN_VIDEO_DA_NHAP");
    });

    it("POST video/:id/dang: chưa chép xong ⇒ 409; đã chép ⇒ 200 và bài da_dang; học viên vẫn 403 dù video đã chép xong", async () => {
      const dangChep = await videoRow({ xuLy: "dang_chep" });
      const daChep = await videoRow({ xuLy: "da_chep" });

      expect((await request("student", "POST", `/thu-vien/video/${daChep.baiId}/dang`)).status).toBe(403);
      expect((await request("trainer", "POST", `/thu-vien/video/${dangChep.baiId}/dang`)).status).toBe(409);
      const ok = await request("trainer", "POST", `/thu-vien/video/${daChep.baiId}/dang`);
      expect(ok.status).toBe(201);
      expect((await query<{ trang_thai: string }>("SELECT trang_thai FROM lop_hoc.bai_viet WHERE id = $1", [daChep.baiId]))[0]!.trang_thai).toBe("da_dang");
      expect((await request("trainer", "POST", `/thu-vien/video/${daChep.baiId}/dang`)).status).toBe(409);
    });
  });

  describe("GET bai/:slug (video) qua HTTP", () => {
    it("học viên đã ghi danh (active, completed) thấy phần video; chưa ghi danh ⇒ 403 THU_VIEN_KHONG_CO_QUYEN và không thấy link", async () => {
      const v = await videoRow({ xuLy: "da_chep", trangThai: "da_dang" });
      const slug = (await query<{ slug: string }>("SELECT slug FROM lop_hoc.bai_viet WHERE id = $1", [v.baiId]))[0]!.slug;

      for (const label of ["student", "hocvien", "trainer"]) {
        const out = await request(label, "GET", `/thu-vien/bai/${slug}`);
        expect(out.status).toBe(200);
        const data = out.json.data as { loai: string; video: { trang_thai: string; phan: Array<{ url: string }> } };
        expect(data.loai).toBe("video");
        expect(data.video.trang_thai).toBe("san_sang");
        expect(data.video.phan[0]!.url).toContain(v.mp4Key);
      }
      const khach = await request("khach", "GET", `/thu-vien/bai/${slug}`);
      expect(khach.status).toBe(403);
      expect(khach.json.error?.code).toBe("THU_VIEN_KHONG_CO_QUYEN");
      expect(JSON.stringify(khach.json)).not.toContain(v.mp4Key);
    });
  });

  describe("chương của video: staff đọc/sửa/duyệt theo bai_viet_id, học viên chỉ thấy chương đã duyệt", () => {
    async function seedAiChapters(baiId: string): Promise<string[]> {
      const rows = await query<{ id: string }>(
        `INSERT INTO lop_hoc.session_video_chapters (bai_viet_id, start_sec, title, source)
         VALUES ($1, 0, 'Mở đầu', 'ai'), ($1, 600, 'Phần chính', 'ai') RETURNING id`,
        [baiId],
      );
      return rows.map((r) => r.id);
    }
    async function slugOf(baiId: string): Promise<string> {
      return (await query<{ slug: string }>("SELECT slug FROM lop_hoc.bai_viet WHERE id = $1", [baiId]))[0]!.slug;
    }
    type Reader = { video: { chuong: Array<{ start_sec: number; title: string }> } };
    const chuongHocVienThay = async (slug: string) => ((await request("student", "GET", `/thu-vien/bai/${slug}`)).json.data as unknown as Reader).video.chuong;
    const chapterCount = (baiId: string) => count("SELECT count(*)::text AS n FROM lop_hoc.session_video_chapters WHERE bai_viet_id = $1", [baiId]);

    it("chưa đăng nhập ⇒ 401 ở cả ba route", async () => {
      for (const [method, path] of [["GET", "/thu-vien/video/1/chuong"], ["POST", "/thu-vien/video/1/chuong"], ["PATCH", "/thu-vien/video/1/chuong/1"]] as const) {
        expect((await request(null, method, path, method === "GET" ? undefined : {})).status).toBe(401);
      }
    });

    it("học viên gọi route xem, thêm, sửa/duyệt chương ⇒ 403 và dữ liệu không đổi", async () => {
      const v = await videoRow({ xuLy: "da_chep", trangThai: "da_dang" });
      const [chapterId] = await seedAiChapters(v.baiId);

      const list = await request("student", "GET", `/thu-vien/video/${v.baiId}/chuong`);
      const add = await request("student", "POST", `/thu-vien/video/${v.baiId}/chuong`, { start_sec: 90, title: "Học viên tự thêm" });
      const approve = await request("student", "PATCH", `/thu-vien/video/${v.baiId}/chuong/${chapterId}`, { visible: true });

      expect([list.status, add.status, approve.status]).toEqual([403, 403, 403]);
      expect(await chapterCount(v.baiId)).toBe(2);
      expect(await count("SELECT count(*)::text AS n FROM lop_hoc.session_video_chapters WHERE bai_viet_id = $1 AND approved_at IS NOT NULL", [v.baiId])).toBe(0);
    });

    it.each(["trainer", "mentor", "admin", "super"])("%s xem được cả chương chờ duyệt (source=ai, visible=false)", async (label) => {
      const v = await videoRow({ xuLy: "da_chep", trangThai: "da_dang" });
      await seedAiChapters(v.baiId);

      const out = await request(label, "GET", `/thu-vien/video/${v.baiId}/chuong`);

      expect(out.status).toBe(200);
      expect(out.json.data).toMatchObject([
        { start_sec: 0, title: "Mở đầu", source: "ai", visible: false },
        { start_sec: 600, title: "Phần chính", source: "ai", visible: false },
      ]);
    });

    it("chưa duyệt ⇒ học viên không thấy; staff duyệt ⇒ học viên thấy; bỏ duyệt ⇒ lại ẩn", async () => {
      const v = await videoRow({ xuLy: "da_chep", trangThai: "da_dang" });
      const [first] = await seedAiChapters(v.baiId);
      const slug = await slugOf(v.baiId);

      expect(await chuongHocVienThay(slug)).toEqual([]);

      const approved = await request("trainer", "PATCH", `/thu-vien/video/${v.baiId}/chuong/${first}`, { visible: true });
      expect(approved.status).toBe(200);
      expect(approved.json.data).toMatchObject({ id: first, visible: true, source: "ai" });
      expect(await chuongHocVienThay(slug)).toEqual([{ start_sec: 0, title: "Mở đầu" }]);
      const row = (await query<{ approved_by: string | null }>("SELECT approved_by FROM lop_hoc.session_video_chapters WHERE id = $1", [first]))[0]!;
      expect(row.approved_by).toBe(userIds.trainer);

      await request("admin", "PATCH", `/thu-vien/video/${v.baiId}/chuong/${first}`, { visible: false });
      expect(await chuongHocVienThay(slug)).toEqual([]);
    });

    it("staff sửa giây và tên; trùng giây ⇒ 409 CHAPTER_START_TAKEN; thêm tay ⇒ 201 và học viên thấy ngay", async () => {
      const v = await videoRow({ xuLy: "da_chep", trangThai: "da_dang" });
      const [first] = await seedAiChapters(v.baiId);
      const slug = await slugOf(v.baiId);

      const edited = await request("mentor", "PATCH", `/thu-vien/video/${v.baiId}/chuong/${first}`, { start_sec: 30, title: "  Giới thiệu  ", visible: true });
      expect(edited.status).toBe(200);
      expect(edited.json.data).toMatchObject({ start_sec: 30, title: "Giới thiệu", visible: true });

      const trung = await request("mentor", "PATCH", `/thu-vien/video/${v.baiId}/chuong/${first}`, { start_sec: 600 });
      expect(trung.status).toBe(409);
      expect(trung.json.error?.code).toBe("CHAPTER_START_TAKEN");

      const them = await request("trainer", "POST", `/thu-vien/video/${v.baiId}/chuong`, { start_sec: 1200, title: "Hỏi đáp" });
      expect(them.status).toBe(201);
      expect(them.json.data).toMatchObject({ start_sec: 1200, title: "Hỏi đáp", source: "staff", visible: true });
      expect((await request("trainer", "POST", `/thu-vien/video/${v.baiId}/chuong`, { start_sec: 1200, title: "Trùng" })).status).toBe(409);

      expect(await chuongHocVienThay(slug)).toEqual([{ start_sec: 30, title: "Giới thiệu" }, { start_sec: 1200, title: "Hỏi đáp" }]);
    });

    it("thân sai ⇒ 400: trường lạ, giây âm, tên rỗng, thân rỗng", async () => {
      const v = await videoRow({ xuLy: "da_chep", trangThai: "da_dang" });
      const [first] = await seedAiChapters(v.baiId);
      const base = `/thu-vien/video/${v.baiId}/chuong`;
      expect((await request("trainer", "POST", base, { start_sec: -1, title: "x" })).status).toBe(400);
      expect((await request("trainer", "POST", base, { start_sec: 5, title: "   " })).status).toBe(400);
      expect((await request("trainer", "POST", base, { start_sec: 5, title: "x", source: "ai" })).status).toBe(400);
      expect((await request("trainer", "PATCH", `${base}/${first}`, {})).status).toBe(400);
    });

    it("chương chỉ sửa được qua đúng video của nó; id không phải video hoặc không có ⇒ 404", async () => {
      const a = await videoRow({ xuLy: "da_chep", trangThai: "da_dang" });
      const b = await videoRow({ xuLy: "da_chep", trangThai: "da_dang" });
      const [ofA] = await seedAiChapters(a.baiId);
      seq += 1;
      const thuong = (await query<{ id: string }>(
        "INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, nhom, trang_thai, loai) VALUES ($1, $2, 'Bài thường', 'nd', 'chia-se', 'nhap', 'bai') RETURNING id",
        [`tvr-${suffix}-thuong-${seq}`, userIds.trainer],
      ))[0]!.id;
      ids.bai.push(thuong);

      expect((await request("trainer", "PATCH", `/thu-vien/video/${b.baiId}/chuong/${ofA}`, { visible: true })).status).toBe(404);
      expect((await request("trainer", "GET", `/thu-vien/video/${thuong}/chuong`)).status).toBe(404);
      expect((await request("trainer", "POST", `/thu-vien/video/${thuong}/chuong`, { start_sec: 5, title: "Lạc" })).status).toBe(404);
      expect((await request("trainer", "GET", "/thu-vien/video/999999999999/chuong")).status).toBe(404);
      expect(await count("SELECT count(*)::text AS n FROM lop_hoc.session_video_chapters WHERE id = $1 AND approved_at IS NOT NULL", [ofA])).toBe(0);
      expect(await chapterCount(thuong)).toBe(0);
    });

    it("hai video được có chương ở cùng một giây: kiểm trùng giây chỉ trong phạm vi một video", async () => {
      const a = await videoRow({ xuLy: "da_chep", trangThai: "da_dang" });
      const b = await videoRow({ xuLy: "da_chep", trangThai: "da_dang" });
      await seedAiChapters(a.baiId); // video A đã có chương ở giây 0 và 600
      const base = `/thu-vien/video/${b.baiId}/chuong`;

      const themTrung = await request("trainer", "POST", base, { start_sec: 600, title: "Cùng giây ở video khác" });
      const themRieng = await request("trainer", "POST", base, { start_sec: 77, title: "Giây riêng" });
      const doiSangTrung = await request("trainer", "PATCH", `${base}/${(themRieng.json.data as { id: string }).id}`, { start_sec: 0 });
      const trungChinhNo = await request("trainer", "POST", base, { start_sec: 600, title: "Trùng chính nó" });

      expect(themTrung.status).toBe(201);
      expect(themRieng.status).toBe(201);
      expect(doiSangTrung.status).toBe(200);
      expect(trungChinhNo.status).toBe(409);
    });

    it("chương của buổi học không sửa được qua route video, dù trùng số id", async () => {
      const v = await videoRow({ xuLy: "da_chep", trangThai: "da_dang" });
      const cohortId = await enroll("student", "active");
      const lessonId = (await query<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, $2, 'Bài buổi chương') RETURNING id", [versionId, 700 + (seq += 1)]))[0]!.id;
      ids.lessons.push(lessonId);
      const sessionId = (await query<{ id: string }>(
        `INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, calendar_event_uid, release_policy, released_at, status)
         VALUES ($1, $2, now(), 60, $3, 'scheduled', now(), 'completed') RETURNING id`,
        [cohortId, lessonId, `tvr-${suffix}-ch-${seq}`],
      ))[0]!.id;
      ids.sessions.push(sessionId);
      const sessionChapter = (await query<{ id: string }>(
        "INSERT INTO lop_hoc.session_video_chapters (cohort_session_id, start_sec, title, source) VALUES ($1, 5, 'Của buổi', 'ai') RETURNING id",
        [sessionId],
      ))[0]!.id;

      const out = await request("trainer", "PATCH", `/thu-vien/video/${v.baiId}/chuong/${sessionChapter}`, { visible: true });

      expect(out.status).toBe(404);
      expect((await query<{ approved_at: string | null }>("SELECT approved_at FROM lop_hoc.session_video_chapters WHERE id = $1", [sessionChapter]))[0]!.approved_at).toBeNull();
      await query("DELETE FROM lop_hoc.session_video_chapters WHERE id = $1", [sessionChapter]);
    });

    it("mỗi lần thêm/sửa/duyệt ghi một dòng audit web.thu_vien.video_chuong của đúng video", async () => {
      const v = await videoRow({ xuLy: "da_chep", trangThai: "da_dang" });
      const [first] = await seedAiChapters(v.baiId);
      await request("trainer", "PATCH", `/thu-vien/video/${v.baiId}/chuong/${first}`, { visible: true });
      await request("trainer", "POST", `/thu-vien/video/${v.baiId}/chuong`, { start_sec: 900, title: "Tổng kết" });

      const rows = await query<{ resource_type: string; actor_id: string }>(
        "SELECT resource_type, actor_id FROM he_thong.audit_logs WHERE action = 'web.thu_vien.video_chuong' AND resource_id = $1",
        [v.baiId],
      );
      expect(rows).toHaveLength(2);
      expect(rows.every((r) => r.resource_type === "thu_vien_video" && r.actor_id === userIds.trainer)).toBe(true);
    });
  });

  describe("cổng quyền chiều ngược: buổi học không đọc được qua cổng đọc video", () => {
    it("bài thường có dòng file gắn bai_viet_id vẫn không ra link: chỉ bài loai=video mới có phần video", async () => {
      seq += 1;
      const baiId = (await query<{ id: string }>(
        "INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, nhom, trang_thai, dang_luc, loai) VALUES ($1, $2, 'Bài thường có file lạc', 'nội dung', 'chia-se', 'da_dang', now(), 'bai') RETURNING id",
        [`tvr-${suffix}-bai-${seq}`, userIds.trainer],
      ))[0]!.id;
      ids.bai.push(baiId);
      const slug = (await query<{ slug: string }>("SELECT slug FROM lop_hoc.bai_viet WHERE id = $1", [baiId]))[0]!.slug;
      const meetingUuid = `tvr-lac-${seq}-${suffix}==`;
      ids.meetings.push(meetingUuid);
      await query(
        "INSERT INTO lop_hoc.zoom_recording_files (bai_viet_id, meeting_uuid, zoom_file_id, file_type, status, r2_key, copied_at) VALUES ($1, $2, 'lac', 'MP4', 'copied', 'zoom-recordings/thu-vien/lac/lac.mp4', now())",
        [baiId, meetingUuid],
      );

      const out = await request("student", "GET", `/thu-vien/bai/${slug}`);

      expect(out.status).toBe(200);
      const data = out.json.data as Record<string, unknown>;
      expect(data.loai).toBe("bai");
      expect(data).not.toHaveProperty("video");
      expect(JSON.stringify(out.json)).not.toContain("lac.mp4");
    });

    it("video trùng số id với một buổi học: học viên của buổi đó không nhận khoá của buổi qua trang đọc video", async () => {
      const shared = String(9_100_000_000 + Math.floor(Math.random() * 800_000_000));
      const cohortId = await enroll("student", "active");
      const lessonId = (await query<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, $2, 'Bài buổi') RETURNING id", [versionId, 500 + (seq += 1)]))[0]!.id;
      ids.lessons.push(lessonId);
      await query(
        `INSERT INTO lop_hoc.cohort_sessions (id, cohort_id, lesson_id, session_date, duration_minutes, calendar_event_uid, release_policy, released_at, status)
         OVERRIDING SYSTEM VALUE VALUES ($1, $2, $3, now() - interval '5 hours', 60, $4, 'scheduled', now() - interval '6 hours', 'completed')`,
        [shared, cohortId, lessonId, `tvr-${suffix}-ev-${seq}`],
      );
      ids.sessions.push(shared);
      const sessionKey = `zoom-recordings/${suffix}/${shared}/buoi-hoc.mp4`;
      await query(
        "INSERT INTO lop_hoc.zoom_recording_files (cohort_session_id, meeting_uuid, zoom_file_id, file_type, status, r2_key, copied_at, recording_type, recording_start) VALUES ($1, $2, 'sf', 'MP4', 'copied', $3, now(), 'shared_screen_with_speaker_view', now() - interval '5 hours')",
        [shared, `tvr-buoi-${seq}-${suffix}==`, sessionKey],
      );
      ids.meetings.push(`tvr-buoi-${seq}-${suffix}==`);
      // Video CÓ id trùng với id buổi học, đã đăng nhưng chưa chép file nào.
      const v = await videoRow({ xuLy: "cho_chep", trangThai: "da_dang", id: shared });
      expect(v.baiId).toBe(shared);
      const slug = (await query<{ slug: string }>("SELECT slug FROM lop_hoc.bai_viet WHERE id = $1", [shared]))[0]!.slug;

      const out = await request("student", "GET", `/thu-vien/bai/${slug}`);

      expect(out.status).toBe(200);
      const data = out.json.data as { video: { trang_thai: string; phan: unknown[] } };
      expect(data.video.trang_thai).toBe("dang_xu_ly");
      expect(data.video.phan).toEqual([]);
      expect(JSON.stringify(out.json)).not.toContain(sessionKey);
    });
  });
  describe("bài video đi qua các đường viết, duyệt, gỡ và cờ Bé Thông của PR 2", () => {
    const baiRow = async (id: string) => (await query<{ trang_thai: string; noi_dung_md: string; ly_do_go: string | null; cho_be_thong: boolean; ghim: boolean; nhom: string | null; xoa_luc: string | null }>(
      "SELECT trang_thai, noi_dung_md, ly_do_go, cho_be_thong, ghim, nhom, xoa_luc FROM lop_hoc.bai_viet WHERE id = $1", [id]))[0];
    const khoRows = (baiId: string) => count("SELECT count(*) AS n FROM lop_hoc.knowledge_documents WHERE bai_viet_id = $1", [baiId]);
    async function baiThuong(trangThai = "da_dang"): Promise<string> {
      seq += 1;
      const id = (await query<{ id: string }>(
        `INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, nhom, trang_thai, dang_luc)
         VALUES ($1, $2, $3, 'Nội dung bài thường', 'chia-se', $4, now()) RETURNING id`,
        [`tvr-bai-${suffix}-${seq}`, userIds.trainer, `Bài thường ${seq}`, trangThai],
      ))[0]!.id;
      ids.bai.push(id);
      return id;
    }

    it("tác giả staff đã nhập video không sửa, gửi, xoá, xin ảnh hay xem bản của tôi qua route viết bài: 404 và dòng không đổi", async () => {
      const { baiId } = await videoRow({ xuLy: "cho_chep" });
      await query("UPDATE lop_hoc.bai_viet SET noi_dung_md = 'Mô tả video đã có chữ' WHERE id = $1", [baiId]);

      expect((await request("trainer", "PATCH", `/thu-vien/bai/${baiId}`, { noi_dung_md: "Mô tả bị đổi" })).status).toBe(404);
      expect((await request("trainer", "POST", `/thu-vien/bai/${baiId}/gui`)).status).toBe(404);
      expect((await request("trainer", "GET", `/thu-vien/bai/${baiId}/ban-cua-toi`)).status).toBe(404);
      expect((await request("trainer", "POST", `/thu-vien/bai/${baiId}/anh`, { mime: "image/png", size_bytes: 1000 })).status).toBe(404);
      expect((await request("trainer", "DELETE", `/thu-vien/bai/${baiId}`)).status).toBe(404);

      const cuaToi = await request("trainer", "GET", "/thu-vien/cua-toi");
      expect(cuaToi.status).toBe(200);
      expect(JSON.stringify(cuaToi.json)).not.toContain(`"id":"${baiId}"`);
      expect(await baiRow(baiId)).toMatchObject({ trang_thai: "nhap", noi_dung_md: "Mô tả video đã có chữ", xoa_luc: null });
    });

    it("video đã đăng: tác giả staff sửa mô tả ⇒ 404, mô tả giữ nguyên, kho Bé Thông không có dòng", async () => {
      const { baiId } = await videoRow({ xuLy: "da_chep", trangThai: "da_dang" });
      await query("UPDATE lop_hoc.bai_viet SET noi_dung_md = 'Mô tả gốc', cho_be_thong = true WHERE id = $1", [baiId]);

      expect((await request("trainer", "PATCH", `/thu-vien/bai/${baiId}`, { noi_dung_md: "Mô tả bị đổi" })).status).toBe(404);

      expect((await baiRow(baiId))!.noi_dung_md).toBe("Mô tả gốc");
      expect(await khoRows(baiId)).toBe(0);
    });

    it("duyệt và từ chối bài video ở hàng chờ (chèn thẳng DB, API không đưa tới được) ⇒ đúng 404 và dòng không đổi; bài thường cùng trạng thái vẫn duyệt được", async () => {
      const choDuyet = await videoRow({ xuLy: "da_chep", trangThai: "cho_duyet" });
      const coBanSua = await videoRow({ xuLy: "da_chep", trangThai: "da_dang" });
      await query("UPDATE lop_hoc.bai_viet SET noi_dung_md = 'Mô tả đang hiện' WHERE id = ANY($1::bigint[])", [[choDuyet.baiId, coBanSua.baiId]]);
      await query("UPDATE lop_hoc.bai_viet SET ban_sua_tieu_de = 'Tiêu đề bản sửa', ban_sua_md = 'Mô tả bản sửa' WHERE id = $1", [coBanSua.baiId]);
      const trangThaiDb = async (id: string) =>
        (await query("SELECT trang_thai, tieu_de, noi_dung_md, ban_sua_tieu_de, ban_sua_md, duyet_boi, ly_do_tu_choi FROM lop_hoc.bai_viet WHERE id = $1", [id]))[0];
      const truoc = { cho: await trangThaiDb(choDuyet.baiId), sua: await trangThaiDb(coBanSua.baiId) };

      for (const id of [choDuyet.baiId, coBanSua.baiId]) {
        expect((await request("admin", "POST", `/thu-vien/bai/${id}/duyet`, {})).status).toBe(404);
        expect((await request("admin", "POST", `/thu-vien/bai/${id}/tu-choi`, { ly_do: "Không hợp lệ" })).status).toBe(404);
      }

      expect(await trangThaiDb(choDuyet.baiId)).toEqual(truoc.cho);
      expect(await trangThaiDb(coBanSua.baiId)).toEqual(truoc.sua);
      expect(truoc.cho).toMatchObject({ trang_thai: "cho_duyet", duyet_boi: null });
      expect(truoc.sua).toMatchObject({ trang_thai: "da_dang", ban_sua_md: "Mô tả bản sửa" });

      const thuong = await baiThuong("cho_duyet");
      expect((await request("admin", "POST", `/thu-vien/bai/${thuong}/duyet`, {})).status).toBe(200);
      expect((await baiRow(thuong))!.trang_thai).toBe("da_dang");
    });

    it("hàng chờ duyệt không liệt kê bài video và chi tiết hàng chờ của video ⇒ 404", async () => {
      const choDuyet = await videoRow({ xuLy: "da_chep", trangThai: "cho_duyet" });
      const thuong = await baiThuong("cho_duyet");

      const danhSach = await request("admin", "GET", "/thu-vien/cho-duyet");
      const chiTiet = await request("admin", "GET", `/thu-vien/cho-duyet/${choDuyet.baiId}`);

      expect(danhSach.status).toBe(200);
      const idTrongHang = (danhSach.json.data as Array<{ id: string }>).map((item) => item.id);
      expect(idTrongHang).toContain(thuong);
      expect(idTrongHang).not.toContain(choDuyet.baiId);
      expect(chiTiet.status).toBe(404);
      expect((await request("admin", "GET", `/thu-vien/cho-duyet/${thuong}`)).status).toBe(200);
    });

    describe("câu UPDATE của người duyệt tự chặn video, không nhờ service (gọi thẳng repository)", () => {
      const dongBai = async (id: string) =>
        (await query("SELECT trang_thai, slug, tieu_de, noi_dung_md, ban_sua_tieu_de, ban_sua_md, duyet_boi, duyet_luc, ly_do_tu_choi, nhom FROM lop_hoc.bai_viet WHERE id = $1", [id]))[0];
      async function dungBanSua(id: string): Promise<void> {
        await query("UPDATE lop_hoc.bai_viet SET noi_dung_md = 'Mô tả đang hiện', ban_sua_tieu_de = 'Tiêu đề bản sửa', ban_sua_md = 'Mô tả bản sửa' WHERE id = $1", [id]);
      }
      const cacCau: Array<{
        ten: string;
        trangThai: "cho_duyet" | "da_dang";
        coBanSua: boolean;
        chay: (repo: ThuVienDuyetRepository, tx: PrismaTransactionClient, id: bigint) => Promise<number>;
      }> = [
        { ten: "duyetBaiMoi", trangThai: "cho_duyet", coBanSua: false, chay: (repo, tx, id) => repo.duyetBaiMoi(tx, id, BigInt(userIds.admin!), `tvr-slug-${suffix}-${id}`, null) },
        { ten: "apDungBanSua", trangThai: "da_dang", coBanSua: true, chay: (repo, tx, id) => repo.apDungBanSua(tx, id, BigInt(userIds.admin!), null) },
        { ten: "tuChoiBaiMoi", trangThai: "cho_duyet", coBanSua: false, chay: (repo, tx, id) => repo.tuChoiBaiMoi(tx, id, "Không hợp lệ") },
        { ten: "boBanSua", trangThai: "da_dang", coBanSua: true, chay: (repo, tx, id) => repo.boBanSua(tx, id, "Không hợp lệ") },
      ];

      it.each(cacCau)("$ten: video đủ mọi điều kiện khác ⇒ 0 dòng đổi, dòng video giữ nguyên; bài thường cùng trạng thái ⇒ 1 dòng", async ({ trangThai, coBanSua, chay }) => {
        const repo = app.get(ThuVienDuyetRepository);
        const prisma = app.get(PrismaService);
        const video = await videoRow({ xuLy: "da_chep", trangThai });
        const thuong = await baiThuong(trangThai);
        if (coBanSua) {
          await dungBanSua(video.baiId);
          await dungBanSua(thuong);
        }
        const truoc = await dongBai(video.baiId);

        const doiVideo = await prisma.$transaction((tx) => chay(repo, tx, BigInt(video.baiId)));
        const doiThuong = await prisma.$transaction((tx) => chay(repo, tx, BigInt(thuong)));

        expect(doiVideo).toBe(0);
        expect(await dongBai(video.baiId)).toEqual(truoc);
        expect(doiThuong).toBe(1);
      });
    });

    it("gỡ video: admin gỡ mọi video; giảng viên chỉ gỡ video của mình (DR §12.2); bài thường vẫn do mọi staff gỡ", async () => {
      const cua = await videoRow({ xuLy: "da_chep", trangThai: "da_dang" });
      expect((await request("mentor", "POST", `/thu-vien/bai/${cua.baiId}/go`, { ly_do: "Gỡ thử của người khác" })).status).toBe(403);
      expect((await baiRow(cua.baiId))!.trang_thai).toBe("da_dang");
      const goCuaMinh = await request("trainer", "POST", `/thu-vien/bai/${cua.baiId}/go`, { ly_do: "Tác giả gỡ video của mình" });
      expect(goCuaMinh.status).toBe(200);
      expect(await baiRow(cua.baiId)).toMatchObject({ trang_thai: "go", ly_do_go: "Tác giả gỡ video của mình", cho_be_thong: false });

      const admin = await videoRow({ xuLy: "da_chep", trangThai: "da_dang" });
      expect((await request("admin", "POST", `/thu-vien/bai/${admin.baiId}/go`, { ly_do: "Admin gỡ video của người khác" })).status).toBe(200);
      const superVideo = await videoRow({ xuLy: "da_chep", trangThai: "da_dang" });
      expect((await request("super", "POST", `/thu-vien/bai/${superVideo.baiId}/go`, { ly_do: "Super gỡ video của người khác" })).status).toBe(200);

      const thuong = await baiThuong();
      expect((await request("mentor", "POST", `/thu-vien/bai/${thuong}/go`, { ly_do: "Mentor gỡ bài thường" })).status).toBe(200);
    });

    it("cờ Bé Thông: video chưa bật được (chưa có nhánh kho theo bản chữ); ghim và nhóm đổi được", async () => {
      const { baiId } = await videoRow({ xuLy: "da_chep", trangThai: "da_dang" });
      const bat = await request("admin", "PATCH", `/admin/thu-vien/bai/${baiId}`, { cho_be_thong: true });
      expect(bat.status).toBe(409);
      expect(bat.json.error?.code).toBe("INVALID_STATE_TRANSITION");
      expect(await baiRow(baiId)).toMatchObject({ cho_be_thong: false });
      expect(await khoRows(baiId)).toBe(0);

      const ghim = await request("admin", "PATCH", `/admin/thu-vien/bai/${baiId}`, { ghim: true, nhom: "van-hanh" });
      expect(ghim.status).toBe(200);
      expect(await baiRow(baiId)).toMatchObject({ ghim: true, nhom: "van-hanh", cho_be_thong: false });

      const thuong = await baiThuong();
      expect((await request("admin", "PATCH", `/admin/thu-vien/bai/${thuong}`, { cho_be_thong: true })).status).toBe(200);
      expect(await khoRows(thuong)).toBe(1);
    });

    it("kho Bé Thông không bao giờ nhận mô tả của video, kể cả khi dòng đã mang cờ cho_be_thong (đổi ghim chạy đồng bộ kho)", async () => {
      const { baiId } = await videoRow({ xuLy: "da_chep", trangThai: "da_dang" });
      await query("UPDATE lop_hoc.bai_viet SET noi_dung_md = 'Mô tả video', cho_be_thong = true WHERE id = $1", [baiId]);

      expect((await request("admin", "PATCH", `/admin/thu-vien/bai/${baiId}`, { ghim: true })).status).toBe(200);

      expect(await khoRows(baiId)).toBe(0);
    });
  });
});
