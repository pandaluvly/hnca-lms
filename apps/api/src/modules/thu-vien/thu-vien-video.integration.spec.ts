import { PrismaClient } from "@prisma/client";
import { ZoomApiError, type UserRecordingMeeting } from "@hnca/zoom-client";
import { Client } from "pg";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { AuditWriterService } from "../audit/audit-writer.service";
import type { AuditContext } from "../audit/audit.types";
import type { StorageService } from "../storage/storage.service";
import type { ZoomRuntime } from "../zoom-host/zoom-runtime";
import { ZoomRecordingRepository } from "../zoom-recording/zoom-recording.repository";
import { ThuVienAccessService } from "./thu-vien-access.service";
import { ThuVienRepository } from "./thu-vien.repository";
import { ThuVienService } from "./thu-vien.service";
import { VideoChaptersRepository } from "../zoom-recording/video-chapters.repository";
import { VideoChaptersService } from "../zoom-recording/video-chapters.service";
import { ThuVienVideoRepository } from "./thu-vien-video.repository";
import { ThuVienVideoService, videoSlug } from "./thu-vien-video.service";
import { OutboxWriterService } from "../events/outbox-writer.service";
import { ThuVienThongBaoService } from "./thu-vien-thong-bao.service";

/**
 * Video trong mục Tài liệu (`.ai/DC-thu-vien-pr7-video.md` T4): dịch vụ thật, PostgreSQL thật, ghi/đọc bằng quyền thật của
 * `hnca_api_user`; fixture đi qua kết nối chủ sở hữu. Zoom và R2 là bản giả.
 */

function assertTestDatabase(url: string | undefined, name: string): string {
  const dbName = /\/([^/?]+)(\?.*)?$/.exec(url ?? "")?.[1];
  if (!url || !dbName || dbName === "hnca" || !dbName.toLowerCase().includes("test")) {
    throw new Error(`${name} must point at a test database; refusing integration test.`);
  }
  return url;
}
const fixtureUrl = assertTestDatabase(process.env.DATABASE_URL, "DATABASE_URL");
const apiUrl = assertTestDatabase(process.env.TEST_HNCA_API_USER_URL, "TEST_HNCA_API_USER_URL");

const thongBao = new ThuVienThongBaoService(new OutboxWriterService());

jest.setTimeout(120_000);

const DAY = 86_400_000;

interface SignCall {
  key: string;
  ttl: number;
  contentType?: string;
  contentDisposition?: string;
}
const signCalls: SignCall[] = [];
const fakeStorage = {
  signDownloadUrl: async (key: string, ttl: number, response?: { contentType?: string; contentDisposition?: string }) => {
    signCalls.push({ key, ttl, contentType: response?.contentType, contentDisposition: response?.contentDisposition });
    return `https://signed.test/${key}?ttl=${ttl}&n=${signCalls.length}`;
  },
} as unknown as StorageService;

let zoomMeetings: UserRecordingMeeting[] = [];
let zoomConfigured = true;
let zoomFails = false;
const zoomCalls: Array<{ userId: string; from: string; to: string }> = [];
const fakeRuntime = {
  env: (key: string) => (key === "ZOOM_HOST_USER_ID" && zoomConfigured ? "host@test.example" : undefined),
  client: () =>
    zoomConfigured
      ? {
          listUserRecordings: async (userId: string, from: string, to: string) => {
            zoomCalls.push({ userId, from, to });
            if (zoomFails) throw new ZoomApiError({ kind: "transient", reason: "network" });
            return zoomMeetings;
          },
        }
      : undefined,
} as unknown as ZoomRuntime;

let displayProvider = "openai";
const fakeConfig = { get: () => displayProvider } as never;

function asUser(userId: string, roles: string[]): ResolvedWebUser {
  return { userId, authUserId: `auth-${userId}`, email: `u${userId}@example.test`, roles };
}

async function codeOf(run: () => Promise<unknown>): Promise<string | null> {
  try {
    await run();
    return null;
  } catch (error) {
    if (error instanceof HncaException) return error.code;
    throw error;
  }
}

describe("Thư viện — video (nhập bản ghi Zoom, đăng, xem) — dịch vụ thật as hnca_api_user", () => {
  let db: Client;
  let prisma: PrismaClient;
  let video: ThuVienVideoService;
  let doc: ThuVienService;
  let zoomRecordingRepo: ZoomRecordingRepository;
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const created = {
    users: [] as string[],
    bai: [] as string[],
    cohorts: [] as string[],
    enrollments: [] as string[],
    lessons: [] as string[],
    sessions: [] as string[],
    meetings: [] as string[],
  };
  let courseId = "";
  let versionId = "";
  let staff: ResolvedWebUser;
  let sequence = 0;

  async function q<T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<T[]> {
    return (await db.query<T>(text, values)).rows;
  }
  async function newUser(label: string): Promise<string> {
    const id = (await q<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id", [`tvv-${label}-${suffix}@example.test`, `TVV ${label}`]))[0]!.id;
    created.users.push(id);
    return id;
  }
  async function enrolled(label: string, status: string): Promise<{ user: ResolvedWebUser; cohortId: string }> {
    const id = await newUser(label);
    const cohortId = (await q<{ id: string }>(
      "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, status) VALUES ($1, $2, $3, $4, current_date, 'in_progress') RETURNING id",
      [courseId, versionId, `TVV-${label}-${suffix}`, `Lớp ${label}`],
    ))[0]!.id;
    created.cohorts.push(cohortId);
    created.enrollments.push(
      (await q<{ id: string }>("INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, $3, now()) RETURNING id", [id, cohortId, status]))[0]!.id,
    );
    return { user: asUser(id, ["student"]), cohortId };
  }
  function uuid(label: string): string {
    sequence += 1;
    const value = `tvv-${label}-${sequence}-${suffix}==`;
    created.meetings.push(value);
    return value;
  }
  function meeting(label: string, options: { daysAgo?: number; types?: string[]; meetingId?: string; topic?: string; minutes?: number } = {}): UserRecordingMeeting {
    const types = options.types ?? ["MP4", "M4A", "TRANSCRIPT", "CC"];
    const value = uuid(label);
    return {
      uuid: value,
      meetingId: options.meetingId,
      topic: options.topic ?? `Buổi ${label}`,
      startTime: new Date(Date.now() - (options.daysAgo ?? 5) * DAY).toISOString(),
      durationMinutes: options.minutes ?? 90,
      files: types.map((type, index) => ({ id: `${value}-f${index}`, fileType: type, fileSize: type === "MP4" ? 1000 : 10 })),
    };
  }
  async function videoRow(
    options: { xuLy?: string; daBao?: boolean; trangThai?: string; xoaMem?: boolean; loai?: string; mp4?: "copied" | "pending" | null; vtt?: { openai?: string; gemini?: string } } = {},
  ) {
    sequence += 1;
    const meetingUuid = uuid("row");
    const author = await newUser(`tg-${sequence}`);
    const trangThai = options.trangThai ?? "nhap";
    const baiId = (await q<{ id: string }>(
      `INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, nhom, trang_thai, loai, dang_luc, xoa_luc)
       VALUES ($1, $2, $3, '', 'chia-se', $4, $5, $6, $7) RETURNING id`,
      [`tvv-${suffix}-${sequence}`, author, `Video thử ${sequence}`, trangThai, options.loai ?? "video", trangThai === "da_dang" ? new Date() : null, options.xoaMem ? new Date() : null],
    ))[0]!.id;
    created.bai.push(baiId);
    if ((options.loai ?? "video") === "video") {
      await q(
        "INSERT INTO lop_hoc.bai_viet_video (bai_viet_id, nguon, meeting_uuid, ngay_ghi, thoi_luong_giay, xu_ly, loi_ma, da_bao_ghi_hinh) VALUES ($1, 'zoom', $2, now() - interval '2 days', 4000, $3, $4, $5)",
        [baiId, meetingUuid, options.xuLy ?? "da_chep", (options.xuLy ?? "da_chep") === "loi" ? "zoom_gone" : null, options.daBao ?? true],
      );
    }
    const mp4Key = `zoom-recordings/thu-vien/tvv${suffix}/${baiId}.mp4`;
    if (options.mp4 !== null) {
      const status = options.mp4 ?? "copied";
      await q(
        `INSERT INTO lop_hoc.zoom_recording_files (bai_viet_id, meeting_uuid, zoom_file_id, file_type, status, r2_key, copied_at, recording_type, recording_start)
         VALUES ($1, $2, $3, 'MP4', $4, $5, $6, 'shared_screen_with_speaker_view', now() - interval '2 days')`,
        [baiId, meetingUuid, `f-${baiId}`, status, status === "copied" ? mp4Key : null, status === "copied" ? new Date() : null],
      );
    }
    if (options.vtt) {
      await q(
        "INSERT INTO lop_hoc.zoom_transcript_jobs (bai_viet_id, meeting_uuid, status, vtt_r2_key_openai, vtt_r2_key_gemini, started_at, finished_at) VALUES ($1, $2, 'done', $3, $4, now() - interval '1 hour', now())",
        [baiId, meetingUuid, options.vtt.openai ?? null, options.vtt.gemini ?? null],
      );
    }
    return { baiId, meetingUuid, mp4Key };
  }
  async function chapter(baiId: string, startSec: number, title: string, approved: boolean): Promise<void> {
    await q(
      "INSERT INTO lop_hoc.session_video_chapters (bai_viet_id, start_sec, title, source, approved_at, approved_by) VALUES ($1, $2, $3, 'ai', $4, $5)",
      [baiId, startSec, title, approved ? new Date() : null, approved ? staff.userId : null],
    );
  }
  async function baiState(id: string) {
    return (await q<{ trang_thai: string; dang_luc: Date | null; duyet_boi: string | null; dang_boi: string | null }>(
      "SELECT b.trang_thai, b.dang_luc, b.duyet_boi::text, v.dang_boi::text FROM lop_hoc.bai_viet b JOIN lop_hoc.bai_viet_video v ON v.bai_viet_id = b.id WHERE b.id = $1",
      [id],
    ))[0]!;
  }
  async function auditCount(action: string, resourceId: string): Promise<number> {
    return Number((await q<{ n: string }>("SELECT count(*)::text AS n FROM he_thong.audit_logs WHERE action = $1 AND resource_type = 'thu_vien_video' AND resource_id = $2", [action, resourceId]))[0]!.n);
  }
  const ctx = (): AuditContext => ({ actorId: BigInt(staff.userId), kenh: "web", ipAddress: "203.0.113.9", userAgent: "jest" });

  beforeAll(async () => {
    db = new Client({ connectionString: fixtureUrl });
    await db.connect();
    prisma = new PrismaClient({ datasources: { db: { url: apiUrl } } });
    const prismaService = prisma as never;
    const access = new ThuVienAccessService(prismaService);
    video = new ThuVienVideoService(access, new ThuVienVideoRepository(prismaService), fakeStorage, prismaService, new AuditWriterService(), fakeRuntime, new VideoChaptersService(prismaService, new VideoChaptersRepository(prismaService), new AuditWriterService()), fakeConfig, thongBao);
    doc = new ThuVienService(access, new ThuVienRepository(prismaService), fakeStorage, prismaService, new AuditWriterService());
    zoomRecordingRepo = new ZoomRecordingRepository(prismaService);

    courseId = (await q<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Khoá video') RETURNING id", [`tvv-course-${suffix}`]))[0]!.id;
    versionId = (await q<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'TVV v1') RETURNING id", [courseId, `tvv-${suffix}`]))[0]!.id;
    staff = asUser(await newUser("staff"), ["trainer"]);
  });

  afterAll(async () => {
    const list = (values: string[]) => values;
    const runs: Array<[string, unknown[]]> = [
      ["DELETE FROM lop_hoc.zoom_recording_files WHERE bai_viet_id = ANY($1::bigint[]) OR meeting_uuid = ANY($2::text[]) OR cohort_session_id = ANY($3::bigint[])", [list(created.bai), list(created.meetings), list(created.sessions)]],
      ["DELETE FROM lop_hoc.zoom_transcript_jobs WHERE bai_viet_id = ANY($1::bigint[])", [list(created.bai)]],
      ["DELETE FROM lop_hoc.session_video_chapters WHERE bai_viet_id = ANY($1::bigint[])", [list(created.bai)]],
      ["DELETE FROM lop_hoc.bai_viet_video WHERE bai_viet_id = ANY($1::bigint[]) OR meeting_uuid = ANY($2::text[])", [list(created.bai), list(created.meetings)]],
      ["DELETE FROM he_thong.outbox_events WHERE event_type LIKE 'thu_vien.%' AND payload_json->>'bai_id' = ANY($1::text[])", [list(created.bai)]],
      ["DELETE FROM lop_hoc.theo_doi_tac_gia WHERE tac_gia_id = ANY($1::bigint[])", [list(created.users)]],
      ["DELETE FROM lop_hoc.bai_viet WHERE id = ANY($1::bigint[])", [list(created.bai)]],
      ["DELETE FROM lop_hoc.cohort_sessions WHERE id = ANY($1::bigint[])", [list(created.sessions)]],
      ["DELETE FROM lop_hoc.lessons WHERE id = ANY($1::bigint[])", [list(created.lessons)]],
      ["DELETE FROM lop_hoc.enrollments WHERE id = ANY($1::bigint[])", [list(created.enrollments)]],
      ["DELETE FROM lop_hoc.cohorts WHERE id = ANY($1::bigint[])", [list(created.cohorts)]],
      ["DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [versionId]],
      ["DELETE FROM lop_hoc.courses WHERE id = $1", [courseId]],
    ];
    for (const [text, values] of runs) await q(text, values).catch(() => undefined);
    // Người có dòng audit không xoá được (audit_logs bất biến); bỏ qua từng người.
    for (const id of created.users) await q("DELETE FROM he_thong.nguoi_dung WHERE id = $1", [id]).catch(() => undefined);
    await db.end();
    await prisma.$disconnect();
  });

  beforeEach(() => {
    zoomMeetings = [];
    zoomConfigured = true;
    zoomFails = false;
    displayProvider = "openai";
    zoomCalls.length = 0;
    signCalls.length = 0;
  });

  describe("GET zoom-ban-ghi (H11)", () => {
    it("hỏi Zoom đúng tài khoản host, khoảng 30 ngày gần nhất; trả ngày ghi, thời lượng, dung lượng, ngày Zoom xoá, cờ còn ít ngày", async () => {
      const gan = meeting("gan", { daysAgo: 5, minutes: 90 });
      const sapHet = meeting("sap-het", { daysAgo: 25, types: ["MP4", "M4A"] });
      const chiTieng = meeting("chi-tieng", { daysAgo: 3, types: ["M4A"] });
      zoomMeetings = [sapHet, gan, chiTieng];
      const now = new Date();

      const list = await video.listZoomBanGhi(now);

      expect(zoomCalls).toEqual([{ userId: "host@test.example", from: new Date(now.getTime() - 30 * DAY).toISOString().slice(0, 10), to: now.toISOString().slice(0, 10) }]);
      expect(list.map((item) => item.meeting_uuid)).toEqual([chiTieng.uuid, gan.uuid, sapHet.uuid]);
      const byUuid = new Map(list.map((item) => [item.meeting_uuid, item]));
      const g = byUuid.get(gan.uuid)!;
      expect(g).toMatchObject({ tieu_de: gan.topic, thoi_luong_giay: 5400, dung_luong_bytes: 1000 + 10 + 10 + 10, con_it_ngay: false, co_hinh: true });
      expect(g.het_han_zoom).toBe(new Date(new Date(gan.startTime).getTime() + 30 * DAY).toISOString());
      expect(byUuid.get(sapHet.uuid)!.con_it_ngay).toBe(true);
      expect(byUuid.get(chiTieng.uuid)!.co_hinh).toBe(false);
    });

    it("bỏ meeting đã nhập, đã có dòng file bản ghi, hoặc là meeting của một buổi học (theo uuid lẫn số meeting)", async () => {
      const { cohortId } = await enrolled("buoi", "active");
      const lessonId = (await q<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, $2, 'Bài') RETURNING id", [versionId, 900 + sequence]))[0]!.id;
      created.lessons.push(lessonId);
      const sessionMeetingId = `99${Date.now()}`.slice(0, 11);
      const sessionId = (await q<{ id: string }>(
        `INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, calendar_event_uid, release_policy, status, meeting_id, meeting_uuid)
         VALUES ($1, $2, now() - interval '3 days', 120, $3, 'scheduled', 'completed', $4, $5) RETURNING id`,
        [cohortId, lessonId, `tvv-${suffix}-ev`, sessionMeetingId, uuid("buoi-uuid")],
      ))[0]!.id;
      created.sessions.push(sessionId);
      const sessionUuid = (await q<{ meeting_uuid: string }>("SELECT meeting_uuid FROM lop_hoc.cohort_sessions WHERE id = $1", [sessionId]))[0]!.meeting_uuid;

      const free = meeting("free");
      const daNhap = meeting("da-nhap");
      const coFile = meeting("co-file");
      const theoSoMeeting = meeting("theo-so", { meetingId: sessionMeetingId });
      const theoUuidBuoi: UserRecordingMeeting = { ...meeting("theo-uuid-buoi"), uuid: sessionUuid };
      zoomMeetings = [free, daNhap, coFile, theoSoMeeting, theoUuidBuoi];
      const nhap = await videoRow();
      await q("UPDATE lop_hoc.bai_viet_video SET meeting_uuid = $1 WHERE bai_viet_id = $2", [daNhap.uuid, nhap.baiId]);
      await q("UPDATE lop_hoc.zoom_recording_files SET meeting_uuid = $1 WHERE bai_viet_id = $2", [daNhap.uuid, nhap.baiId]);
      await q("INSERT INTO lop_hoc.zoom_recording_files (cohort_session_id, meeting_uuid, zoom_file_id, file_type, status) VALUES ($1, $2, 'x1', 'MP4', 'pending')", [sessionId, coFile.uuid]);

      const list = await video.listZoomBanGhi();

      expect(list.map((item) => item.meeting_uuid)).toEqual([free.uuid]);
    });

    it("thiếu cấu hình Zoom ⇒ SERVICE_UNAVAILABLE; Zoom lỗi ⇒ UPSTREAM_UNAVAILABLE", async () => {
      zoomConfigured = false;
      expect(await codeOf(() => video.listZoomBanGhi())).toBe("SERVICE_UNAVAILABLE");
      zoomConfigured = true;
      zoomFails = true;
      expect(await codeOf(() => video.listZoomBanGhi())).toBe("UPSTREAM_UNAVAILABLE");
    });
  });

  describe("POST video — nhập bản ghi Zoom (H12)", () => {
    const body = (m: UserRecordingMeeting, overrides: Record<string, unknown> = {}) => ({
      meeting_uuid: m.uuid,
      tieu_de: `Buổi mentor ${suffix}`,
      nhom: "buoi-mentor" as const,
      da_bao_ghi_hinh: true,
      ...overrides,
    });

    it("da_bao_ghi_hinh khác true ⇒ 422, không hỏi Zoom, không ghi gì", async () => {
      const m = meeting("chua-bao");
      zoomMeetings = [m];
      for (const value of [false, undefined, "true", 1]) {
        expect(await codeOf(() => video.nhap(staff, body(m, { da_bao_ghi_hinh: value }) as never, ctx()))).toBe("UNPROCESSABLE_ENTITY");
      }
      expect(zoomCalls).toHaveLength(0);
      expect((await q("SELECT 1 FROM lop_hoc.bai_viet_video WHERE meeting_uuid = $1", [m.uuid])).length).toBe(0);
    });

    it("tạo bài nháp loai=video + dòng video cho_chep + một dòng pending mỗi file Zoom (cohort_session_id NULL) + audit, một transaction", async () => {
      const m = meeting("nhap-ok", { minutes: 200 });
      zoomMeetings = [m];

      const out = await video.nhap(staff, body(m), ctx());

      expect(out.xu_ly).toBe("cho_chep");
      created.bai.push(out.id);
      expect(out.slug).toMatch(/^buoi-mentor-[0-9a-z-]+-[0-9a-f]{6}$/);
      const bai = (await q<{ loai: string; trang_thai: string; tac_gia_id: string; nhom: string; noi_dung_md: string }>("SELECT loai, trang_thai, tac_gia_id::text, nhom, noi_dung_md FROM lop_hoc.bai_viet WHERE id = $1", [out.id]))[0]!;
      expect(bai).toEqual({ loai: "video", trang_thai: "nhap", tac_gia_id: staff.userId, nhom: "buoi-mentor", noi_dung_md: "" });
      const v = (await q<{ nguon: string; meeting_uuid: string; xu_ly: string; da_bao_ghi_hinh: boolean; thoi_luong_giay: number; ngay_ghi: Date }>("SELECT nguon, meeting_uuid, xu_ly, da_bao_ghi_hinh, thoi_luong_giay, ngay_ghi FROM lop_hoc.bai_viet_video WHERE bai_viet_id = $1", [out.id]))[0]!;
      expect([v.nguon, v.meeting_uuid, v.xu_ly, v.da_bao_ghi_hinh, v.thoi_luong_giay]).toEqual(["zoom", m.uuid, "cho_chep", true, 12000]);
      expect(v.ngay_ghi.toISOString()).toBe(new Date(m.startTime).toISOString());
      const files = await q<{ file_type: string; status: string; cohort_session_id: string | null; bai_viet_id: string; zoom_file_id: string }>(
        "SELECT file_type, status, cohort_session_id::text, bai_viet_id::text, zoom_file_id FROM lop_hoc.zoom_recording_files WHERE meeting_uuid = $1 ORDER BY zoom_file_id",
        [m.uuid],
      );
      expect(files.map((f) => [f.file_type, f.status, f.cohort_session_id, f.bai_viet_id])).toEqual(
        ["MP4", "M4A", "TRANSCRIPT", "CC"].map((type) => [type, "pending", null, out.id]),
      );
      expect(await auditCount("web.thu_vien.video_nhap", out.id)).toBe(1);
      const audit = (await q<{ actor_id: string; kenh: string; after_state: { meeting_uuid: string; da_bao_ghi_hinh: boolean } }>(
        "SELECT actor_id::text, kenh, after_state FROM he_thong.audit_logs WHERE action = 'web.thu_vien.video_nhap' AND resource_id = $1",
        [out.id],
      ))[0]!;
      expect(audit.actor_id).toBe(staff.userId);
      expect(audit.kenh).toBe("web");
      expect(audit.after_state).toMatchObject({ meeting_uuid: m.uuid, da_bao_ghi_hinh: true });
    });

    it("chỉ nhập file của tập job chép nhận (bỏ file lạ như CHAT)", async () => {
      const m = meeting("file-la", { types: ["MP4", "CHAT", "TIMELINE"] });
      zoomMeetings = [m];
      const out = await video.nhap(staff, body(m), ctx());
      created.bai.push(out.id);
      const types = (await q<{ file_type: string }>("SELECT file_type FROM lop_hoc.zoom_recording_files WHERE bai_viet_id = $1", [out.id])).map((r) => r.file_type);
      expect(types).toEqual(["MP4"]);
    });

    it("meeting không có trong Zoom ⇒ NOT_FOUND; không có file hình ⇒ 422", async () => {
      zoomMeetings = [meeting("khac")];
      expect(await codeOf(() => video.nhap(staff, body({ ...meeting("vang") }), ctx()))).toBe("NOT_FOUND");
      const chiTieng = meeting("chi-tieng2", { types: ["M4A", "TRANSCRIPT"] });
      zoomMeetings = [chiTieng];
      expect(await codeOf(() => video.nhap(staff, body(chiTieng), ctx()))).toBe("UNPROCESSABLE_ENTITY");
    });

    it("meeting đã nhập hoặc đã gắn buổi học ⇒ THU_VIEN_VIDEO_DA_NHAP (409), không thêm dòng nào", async () => {
      const m = meeting("trung");
      zoomMeetings = [m];
      const first = await video.nhap(staff, body(m), ctx());
      created.bai.push(first.id);
      expect(await codeOf(() => video.nhap(staff, body(m, { tieu_de: "Nhập lần hai" }), ctx()))).toBe("THU_VIEN_VIDEO_DA_NHAP");
      expect(Number((await q<{ n: string }>("SELECT count(*)::text AS n FROM lop_hoc.bai_viet_video WHERE meeting_uuid = $1", [m.uuid]))[0]!.n)).toBe(1);

      const { cohortId } = await enrolled("trung-buoi", "active");
      const lessonId = (await q<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, $2, 'Bài') RETURNING id", [versionId, 800 + sequence]))[0]!.id;
      created.lessons.push(lessonId);
      const sessionMeetingId = `88${Date.now()}`.slice(0, 11);
      const sessionId = (await q<{ id: string }>(
        `INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, calendar_event_uid, release_policy, status, meeting_id)
         VALUES ($1, $2, now() - interval '3 days', 120, $3, 'scheduled', 'completed', $4) RETURNING id`,
        [cohortId, lessonId, `tvv-${suffix}-ev2`, sessionMeetingId],
      ))[0]!.id;
      created.sessions.push(sessionId);
      const cuaBuoi = meeting("cua-buoi", { meetingId: sessionMeetingId });
      zoomMeetings = [cuaBuoi];
      expect(await codeOf(() => video.nhap(staff, body(cuaBuoi), ctx()))).toBe("THU_VIEN_VIDEO_DA_NHAP");
      expect((await q("SELECT 1 FROM lop_hoc.zoom_recording_files WHERE meeting_uuid = $1", [cuaBuoi.uuid])).length).toBe(0);
    });

    it("hai người nhập cùng một meeting cùng lúc: đúng một bài được tạo, bên kia 409 và không để lại bài mồ côi", async () => {
      const m = meeting("dua");
      zoomMeetings = [m];
      const marker = `Đua ${suffix}`;
      const results = await Promise.allSettled([
        video.nhap(staff, body(m, { tieu_de: `${marker} một` }), ctx()),
        video.nhap(staff, body(m, { tieu_de: `${marker} hai` }), ctx()),
      ]);
      const ok = results.filter((r): r is PromiseFulfilledResult<{ id: string; slug: string; xu_ly: "cho_chep" }> => r.status === "fulfilled");
      const bad = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
      expect(ok).toHaveLength(1);
      expect(bad).toHaveLength(1);
      expect((bad[0]!.reason as HncaException).code).toBe("THU_VIEN_VIDEO_DA_NHAP");
      created.bai.push(ok[0]!.value.id);
      expect(Number((await q<{ n: string }>("SELECT count(*)::text AS n FROM lop_hoc.bai_viet WHERE tieu_de LIKE $1 AND tac_gia_id = $2", [`${marker}%`, staff.userId]))[0]!.n)).toBe(1);
    });

    it("videoSlug: bỏ dấu, chỉ a-z0-9 và gạch ngang, có đuôi ngẫu nhiên, tiêu đề toàn ký tự lạ vẫn ra slug hợp lệ", () => {
      expect(videoSlug("Buổi Mentor Đặc Biệt 27/11!")).toMatch(/^buoi-mentor-dac-biet-27-11-[0-9a-f]{6}$/);
      expect(videoSlug("!!!!!")).toMatch(/^video-[0-9a-f]{6}$/);
      expect(videoSlug("a".repeat(300)).length).toBeLessThanOrEqual(200);
      expect(videoSlug("Giống nhau")).not.toBe(videoSlug("Giống nhau"));
    });
  });

  describe("POST video/:id/dang (H12)", () => {
    it.each(["cho_chep", "dang_chep", "dang_tai_len", "loi"])("xu_ly = %s ⇒ INVALID_STATE_TRANSITION (409), bài vẫn nháp", async (xuLy) => {
      const v = await videoRow({ xuLy, mp4: null });
      expect(await codeOf(() => video.dang(staff, BigInt(v.baiId), ctx()))).toBe("INVALID_STATE_TRANSITION");
      expect((await baiState(v.baiId)).trang_thai).toBe("nhap");
      expect(await auditCount("web.thu_vien.video_dang", v.baiId)).toBe(0);
    });

    it("da_bao_ghi_hinh = false (dù đã chép xong) ⇒ UNPROCESSABLE_ENTITY, bài vẫn nháp", async () => {
      const v = await videoRow({ daBao: false });
      expect(await codeOf(() => video.dang(staff, BigInt(v.baiId), ctx()))).toBe("UNPROCESSABLE_ENTITY");
      expect((await baiState(v.baiId)).trang_thai).toBe("nhap");
    });

    it("đăng video ⇒ đúng một thu_vien.bai.moi cho người đang theo dõi tác giả, cùng transaction; đăng lần hai bị chặn nên không phát thêm", async () => {
      const v = await videoRow();
      const tacGia = (await q<{ tac_gia_id: string }>("SELECT tac_gia_id FROM lop_hoc.bai_viet WHERE id = $1", [v.baiId]))[0]!.tac_gia_id;
      const theo = await newUser("theo-video");
      await q("INSERT INTO lop_hoc.theo_doi_tac_gia (nguoi_theo_doi_id, tac_gia_id) VALUES ($1, $2)", [theo, tacGia]);
      const suKien = () => q<{ aggregate_type: string; payload_json: { nguoi_nhan_ids: string[]; slug: string; tieu_de: string } }>(
        "SELECT aggregate_type, payload_json FROM he_thong.outbox_events WHERE event_type = 'thu_vien.bai.moi' AND payload_json->>'bai_id' = $1", [v.baiId]);
      expect(await suKien()).toEqual([]);
      const out = await video.dang(staff, BigInt(v.baiId), ctx());
      const ds = await suKien();
      expect(ds).toHaveLength(1);
      expect(ds[0]!.aggregate_type).toBe("thu_vien_bai");
      const tieuDe = (await q<{ tieu_de: string }>("SELECT tieu_de FROM lop_hoc.bai_viet WHERE id = $1", [v.baiId]))[0]!.tieu_de;
      expect(ds[0]!.payload_json).toMatchObject({ nguoi_nhan_ids: [theo], slug: out.slug, tieu_de: tieuDe });
      expect(await codeOf(() => video.dang(staff, BigInt(v.baiId), ctx()))).toBe("INVALID_STATE_TRANSITION");
      expect(await suKien()).toHaveLength(1);
    });

    it("đã chép + đã báo ghi hình ⇒ đăng: da_dang, dang_luc, duyet_boi, dang_boi, một dòng audit; sau đó trang đọc thấy loai=video", async () => {
      const v = await videoRow();
      const out = await video.dang(staff, BigInt(v.baiId), ctx());
      expect(out.id).toBe(v.baiId);
      const state = await baiState(v.baiId);
      expect(state.trang_thai).toBe("da_dang");
      expect(state.dang_luc).not.toBeNull();
      expect([state.duyet_boi, state.dang_boi]).toEqual([staff.userId, staff.userId]);
      expect(out.dang_luc).toBe(state.dang_luc!.toISOString());
      expect(await auditCount("web.thu_vien.video_dang", v.baiId)).toBe(1);
      const detail = await doc.getBai(staff, out.slug);
      expect(detail.loai).toBe("video");
    });

    it("đăng lần hai ⇒ 409; hai lần bấm cùng lúc chỉ đăng một lần (một dòng audit)", async () => {
      const v = await videoRow();
      const results = await Promise.allSettled([video.dang(staff, BigInt(v.baiId), ctx()), video.dang(staff, BigInt(v.baiId), ctx())]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const rejected = results.find((r): r is PromiseRejectedResult => r.status === "rejected")!;
      expect((rejected.reason as HncaException).code).toBe("INVALID_STATE_TRANSITION");
      expect(await auditCount("web.thu_vien.video_dang", v.baiId)).toBe(1);
      expect(await codeOf(() => video.dang(staff, BigInt(v.baiId), ctx()))).toBe("INVALID_STATE_TRANSITION");
    });

    it("id không có, bài không phải video, hoặc video đã xoá mềm ⇒ NOT_FOUND", async () => {
      const bai = await videoRow({ loai: "bai", mp4: null });
      const xoa = await videoRow({ xoaMem: true });
      expect(await codeOf(() => video.dang(staff, 9_000_000_000_000n, ctx()))).toBe("NOT_FOUND");
      expect(await codeOf(() => video.dang(staff, BigInt(bai.baiId), ctx()))).toBe("NOT_FOUND");
      expect(await codeOf(() => video.dang(staff, BigInt(xoa.baiId), ctx()))).toBe("NOT_FOUND");
    });
  });

  describe("GET bai/:slug cho video (H13) — cổng quyền đọc Tài liệu, không phải cổng buổi học", () => {
    it("người từng học: link MP4 ký 300 giây inline (mỗi lần mở ký mới), chương ĐÃ DUYỆT theo giây, link VTT; không có link tải", async () => {
      const v = await videoRow({ trangThai: "da_dang", vtt: { openai: "vtt/openai.vtt", gemini: "vtt/gemini.vtt" } });
      await chapter(v.baiId, 300, "Phần hai", true);
      await chapter(v.baiId, 0, "Mở đầu", true);
      await chapter(v.baiId, 600, "Chưa duyệt", false);
      const { user } = await enrolled("xem", "completed");

      const first = await video.xem(user, BigInt(v.baiId));
      const second = await video.xem(user, BigInt(v.baiId));

      expect(first.trang_thai).toBe("san_sang");
      expect(first.phan).toHaveLength(1);
      expect(first.phan[0]!.url).toContain(`https://signed.test/${v.mp4Key}?ttl=300`);
      expect(second.phan[0]!.url).not.toBe(first.phan[0]!.url);
      expect(Date.parse(first.phan[0]!.expires_at) - Date.now()).toBeGreaterThan(290_000);
      expect(Date.parse(first.phan[0]!.expires_at) - Date.now()).toBeLessThanOrEqual(300_000);
      const mp4Calls = signCalls.filter((c) => c.key === v.mp4Key);
      expect(mp4Calls).toHaveLength(2);
      expect(mp4Calls.every((c) => c.ttl === 300 && c.contentDisposition === "inline" && c.contentType === "video/mp4")).toBe(true);
      expect(first.chuong).toEqual([
        { start_sec: 0, title: "Mở đầu" },
        { start_sec: 300, title: "Phần hai" },
      ]);
      expect(first.vtt_url).toContain("https://signed.test/vtt/openai.vtt?ttl=300");
      expect(signCalls.find((c) => c.key === "vtt/openai.vtt")).toMatchObject({ ttl: 300, contentDisposition: "inline", contentType: "text/vtt; charset=utf-8" });
      expect([first.thoi_luong_giay, first.anh_bia_giay]).toEqual([4000, null]);
    });

    it("chọn bản chữ theo STT_DISPLAY_PROVIDER, thiếu bản ưa thích thì dùng bản còn lại, chưa có chữ ⇒ vtt_url null", async () => {
      const both = await videoRow({ trangThai: "da_dang", vtt: { openai: "vtt/o2.vtt", gemini: "vtt/g2.vtt" } });
      const onlyOpenai = await videoRow({ trangThai: "da_dang", vtt: { openai: "vtt/o3.vtt" } });
      const none = await videoRow({ trangThai: "da_dang" });
      const { user } = await enrolled("vtt", "active");

      displayProvider = "gemini";
      expect((await video.xem(user, BigInt(both.baiId))).vtt_url).toContain("vtt/g2.vtt");
      expect((await video.xem(user, BigInt(onlyOpenai.baiId))).vtt_url).toContain("vtt/o3.vtt");
      expect((await video.xem(user, BigInt(none.baiId))).vtt_url).toBeNull();
    });

    it.each(["pending", "withdrawn", "refunded", "suspended"])("ghi danh %s ⇒ THU_VIEN_KHONG_CO_QUYEN, không ký link nào", async (status) => {
      const v = await videoRow({ trangThai: "da_dang" });
      const { user } = await enrolled(`no-${status}`, status);
      expect(await codeOf(() => video.xem(user, BigInt(v.baiId)))).toBe("THU_VIEN_KHONG_CO_QUYEN");
      expect(signCalls).toHaveLength(0);
    });

    it("chưa ghi danh lớp nào ⇒ 403; staff đọc được không cần ghi danh", async () => {
      const v = await videoRow({ trangThai: "da_dang" });
      const chua = asUser(await newUser("chua"), ["student"]);
      expect(await codeOf(() => video.xem(chua, BigInt(v.baiId)))).toBe("THU_VIEN_KHONG_CO_QUYEN");
      expect((await video.xem(staff, BigInt(v.baiId))).trang_thai).toBe("san_sang");
    });

    it("chưa chép xong ⇒ dang_xu_ly, không link; lỗi hoặc không có file ⇒ khong_co", async () => {
      const pending = await videoRow({ trangThai: "da_dang", xuLy: "dang_chep", mp4: "pending" });
      const loi = await videoRow({ trangThai: "da_dang", xuLy: "loi", mp4: null });
      const { user } = await enrolled("cho", "active");
      expect(await video.xem(user, BigInt(pending.baiId))).toMatchObject({ trang_thai: "dang_xu_ly", phan: [], vtt_url: null, chuong: [] });
      expect(await video.xem(user, BigInt(loi.baiId))).toMatchObject({ trang_thai: "khong_co", phan: [] });
      expect(signCalls).toHaveLength(0);
    });

    it("chỉ thấy file, chương, chữ của ĐÚNG video này; dòng của buổi học không lọt vào, và video không lọt vào route buổi học", async () => {
      const a = await videoRow({ trangThai: "da_dang", vtt: { openai: "vtt/a.vtt" } });
      const b = await videoRow({ trangThai: "da_dang", vtt: { openai: "vtt/b.vtt" } });
      await chapter(a.baiId, 10, "Của A", true);
      await chapter(b.baiId, 10, "Của B", true);
      const { user, cohortId } = await enrolled("tach", "active");
      const lessonId = (await q<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, $2, 'Bài') RETURNING id", [versionId, 700 + sequence]))[0]!.id;
      created.lessons.push(lessonId);
      const sessionId = (await q<{ id: string }>(
        `INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, calendar_event_uid, release_policy, released_at, status)
         VALUES ($1, $2, now() - interval '5 hours', 60, $3, 'scheduled', now() - interval '6 hours', 'completed') RETURNING id`,
        [cohortId, lessonId, `tvv-${suffix}-ev3`],
      ))[0]!.id;
      created.sessions.push(sessionId);
      const sessionMeeting = uuid("buoi-hoc");
      const sessionKey = `zoom-recordings/${suffix}/${sessionId}/buoi.mp4`;
      await q(
        "INSERT INTO lop_hoc.zoom_recording_files (cohort_session_id, meeting_uuid, zoom_file_id, file_type, status, r2_key, copied_at, recording_type, recording_start) VALUES ($1, $2, 'sf1', 'MP4', 'copied', $3, now(), 'shared_screen_with_speaker_view', now() - interval '5 hours')",
        [sessionId, sessionMeeting, sessionKey],
      );

      const xemA = await video.xem(user, BigInt(a.baiId));
      expect(xemA.phan.map((p) => p.url).join()).toContain(a.mp4Key);
      expect(xemA.phan.map((p) => p.url).join()).not.toContain(b.mp4Key);
      expect(xemA.phan.map((p) => p.url).join()).not.toContain(sessionKey);
      expect(xemA.chuong).toEqual([{ start_sec: 10, title: "Của A" }]);
      expect(xemA.vtt_url).toContain("vtt/a.vtt");

      // Chiều ngược lại: route buổi học (cổng theo ghi danh lớp + buổi) chỉ ra khoá của buổi, không bao giờ ra khoá video.
      const rows = await zoomRecordingRepo.findStudentRecordingRows(BigInt(user.userId), BigInt(sessionId));
      expect(rows.map((r) => r.r2Key)).toEqual([sessionKey]);
      const sessionKeys = JSON.stringify(rows, (_k, value) => (typeof value === "bigint" ? value.toString() : value));
      expect(sessionKeys).not.toContain(a.mp4Key);
      expect(sessionKeys).not.toContain(b.mp4Key);
    });
  });
});
