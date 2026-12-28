import "reflect-metadata";
import { Module, type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaClient } from "@prisma/client";
import { Client } from "pg";
import { PrismaService } from "../../common/database/prisma.service";
import { HncaExceptionFilter } from "../../common/filters/hnca-exception.filter";
import { AuthService } from "../auth/auth.service";
import { HNCA_AUTH } from "../auth/auth.tokens";
import { BAT_BUOC_NHUNG_THIEU_BAI_SQL, BAT_BUOC_NOP_BAI_SQL } from "../chung-nhan/bat-buoc-nop-bai.sql";
import { CohortReadinessController } from "./cohort-readiness.controller";
import { CohortReadinessService, khaoSatNopDuoc } from "./cohort-readiness.service";
import { READINESS_ITEM_CODES, type CohortReadinessDto, type ReadinessItemDto } from "./cohort-readiness.types";

/**
 * Khung "Sẵn sàng khai giảng" (`docs/spec/SPEC-san-sang-khai-giang.md`): route HTTP thật, Postgres thật, kết nối bằng quyền thật
 * của `hnca_api_user` (fixture và đọc kiểm dùng `DATABASE_URL`). Mỗi `ma` một ca đạt và một ca thiếu; mỗi lớp fixture là
 * một trạng thái DB khả thi theo DDL (buổi có lesson và UID lịch, nhân sự thuộc người dùng thật, tài liệu đủ cột bắt buộc).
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
const apiPrisma = new PrismaClient({ datasources: { db: { url: apiUrl } } });

@Module({
  controllers: [CohortReadinessController],
  providers: [
    { provide: PrismaService, useValue: apiPrisma },
    CohortReadinessService,
    { provide: AuthService, useValue: fakeAuthService },
    { provide: HNCA_AUTH, useValue: fakeAuth },
  ],
})
class HarnessModule {}

type Envelope = { success: boolean; data?: CohortReadinessDto; error?: { code: string } };

const PHUT = 60_000;

interface LopTuyChon {
  status?: string;
  zoomAuto?: boolean;
  deliveryMode?: "live" | "self_paced";
  zaloUrl?: string | null;
  courseId?: string;
}

interface BuoiTuyChon {
  /** Lệch so với bây giờ, tính bằng mili giây. */
  lech: number;
  status?: string;
  baiTapBatBuoc?: boolean;
  coBaiTap?: boolean;
  meetingUrl?: string | null;
  phuTrach?: boolean;
  troGiang?: boolean;
}

describe("GET /v1/cohorts/:id/san-sang-khai-giang — HTTP thật, Postgres thật, role hnca_api_user", () => {
  let app: INestApplication;
  let baseUrl: string;
  let db: Client;
  const marker = `ssd-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let courseId = "";
  let versionId = "";
  let coBanCourseId = "";
  let taoMoiCoBan = false;
  let coBanVersionId = "";
  let adminId = "";
  let nhanSuId = "";
  let nhanSuKhacId = "";
  let lessonSeq = 0;
  let lopSeq = 0;
  const cohortIds: string[] = [];
  const lessonIds: string[] = [];

  beforeAll(async () => {
    db = new Client({ connectionString: fixtureUrl });
    await db.connect();
    const taoNguoi = async (nhan: string) =>
      (await db.query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id", [`${marker}-${nhan}@example.test`, `SSD ${nhan}`])).rows[0]!.id;
    adminId = await taoNguoi("admin");
    nhanSuId = await taoNguoi("nhan-su");
    nhanSuKhacId = await taoNguoi("nhan-su-khac");
    actor.userId = BigInt(adminId);
    courseId = (await db.query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $2) RETURNING id", [`${marker}-course`, marker])).rows[0]!.id;
    versionId = (await db.query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, $3) RETURNING id", [courseId, `${marker}-v1`, marker])).rows[0]!.id;
    const coBan = await db.query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ('co-ban', $1) ON CONFLICT (slug) DO NOTHING RETURNING id", [`${marker} co-ban`]);
    taoMoiCoBan = coBan.rows.length > 0;
    coBanCourseId = coBan.rows[0]?.id ?? (await db.query<{ id: string }>("SELECT id FROM lop_hoc.courses WHERE slug = 'co-ban'")).rows[0]!.id;
    coBanVersionId = (await db.query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, $3) RETURNING id", [coBanCourseId, `${marker}-cb`, marker])).rows[0]!.id;

    const moduleRef = await Test.createTestingModule({ imports: [HarnessModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new HncaExceptionFilter());
    app.setGlobalPrefix("v1");
    await app.listen(0);
    const address = app.getHttpServer().address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : address}`;
  });

  afterAll(async () => {
    await app?.close();
    await apiPrisma.$disconnect();
    const lop = cohortIds;
    await db.query("DELETE FROM lop_hoc.form_assignments WHERE target_type = 'cohort' AND target_id = ANY($1::bigint[])", [lop]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.knowledge_documents WHERE cohort_id = ANY($1::bigint[]) OR storage_key LIKE $2", [lop, `${marker}%`]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.session_staff WHERE cohort_session_id IN (SELECT id FROM lop_hoc.cohort_sessions WHERE cohort_id = ANY($1::bigint[]))", [lop]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.cohort_sessions WHERE cohort_id = ANY($1::bigint[])", [lop]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.trainer_assignments WHERE cohort_id = ANY($1::bigint[])", [lop]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.cohorts WHERE id = ANY($1::bigint[])", [lop]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.assignments WHERE lesson_id = ANY($1::bigint[])", [lessonIds]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.lessons WHERE id = ANY($1::bigint[])", [lessonIds]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.curriculum_versions WHERE id = ANY($1::bigint[])", [[versionId, coBanVersionId]]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.courses WHERE id = $1", [courseId]).catch(() => undefined);
    if (taoMoiCoBan) await db.query("DELETE FROM lop_hoc.courses WHERE id = $1", [coBanCourseId]).catch(() => undefined);
    await db.query("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1::bigint[])", [[adminId, nhanSuId, nhanSuKhacId]]).catch(() => undefined);
    await db.end();
  });

  beforeEach(() => {
    actor.userId = BigInt(adminId);
    actor.roles = ["academic_admin"];
  });

  async function taoLop(tuyChon: LopTuyChon = {}): Promise<string> {
    lopSeq += 1;
    const dungCoBan = tuyChon.courseId === coBanCourseId;
    const id = (await db.query<{ id: string }>(
      `INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, status, zoom_auto, zalo_group_invite_url, delivery_mode)
       VALUES ($1, $2, $3, $4, current_date, $5, $6, $7, $8) RETURNING id`,
      [tuyChon.courseId ?? courseId, dungCoBan ? coBanVersionId : versionId, `${marker}-${lopSeq}`, marker, tuyChon.status ?? "enrollment_open", tuyChon.zoomAuto ?? false, tuyChon.zaloUrl === undefined ? "https://zalo.me/g/abc" : tuyChon.zaloUrl, tuyChon.deliveryMode ?? "live"],
    )).rows[0]!.id;
    cohortIds.push(id);
    return id;
  }

  async function themBuoi(cohortId: string, tuyChon: BuoiTuyChon): Promise<string> {
    lessonSeq += 1;
    const lesson = (await db.query<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, $2, $3) RETURNING id", [versionId, 10_000 + lessonSeq, `${marker}-b${lessonSeq}`])).rows[0]!.id;
    lessonIds.push(lesson);
    if (tuyChon.coBaiTap === true) {
      await db.query("INSERT INTO lop_hoc.assignments (lesson_id, title, prompt_markdown) VALUES ($1, 'Bài', 'Làm bài')", [lesson]);
    }
    const buoi = (await db.query<{ id: string }>(
      `INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, calendar_event_uid, status, bai_tap_bat_buoc, meeting_url)
       VALUES ($1, $2, now() + ($3 || ' milliseconds')::interval, $4, $5, $6, $7) RETURNING id`,
      [cohortId, lesson, String(tuyChon.lech), `${marker}-uid-${lessonSeq}`, tuyChon.status ?? "scheduled", tuyChon.baiTapBatBuoc ?? true, tuyChon.meetingUrl ?? null],
    )).rows[0]!.id;
    if (tuyChon.phuTrach === true) {
      await db.query("INSERT INTO lop_hoc.session_staff (cohort_session_id, user_id, role, assigned_by) VALUES ($1, $2, 'lead', $3)", [buoi, nhanSuId, adminId]);
    }
    if (tuyChon.troGiang === true) {
      await db.query("INSERT INTO lop_hoc.session_staff (cohort_session_id, user_id, role, assigned_by) VALUES ($1, $2, 'assistant', $3)", [buoi, nhanSuKhacId, adminId]);
    }
    return buoi;
  }

  async function goi(path: string): Promise<{ status: number; json: Envelope }> {
    const response = await fetch(`${baseUrl}/v1${path}`, { headers: { Cookie: "hnca-test-session=session" } });
    return { status: response.status, json: (await response.json()) as Envelope };
  }

  async function doc(cohortId: string): Promise<CohortReadinessDto> {
    const res = await goi(`/cohorts/${cohortId}/san-sang-khai-giang`);
    expect(res.status).toBe(200);
    return res.json.data!;
  }

  async function muc(cohortId: string, ma: ReadinessItemDto["ma"]): Promise<ReadinessItemDto> {
    return (await doc(cohortId)).muc.find((m) => m.ma === ma)!;
  }

  const TUONG_LAI = 24 * 60 * PHUT;

  describe("hình dạng và quyền", () => {
    test("tập mã đóng, đúng thứ tự cố định; mục đạt không mang buoi/so_luong", async () => {
      const lop = await taoLop();
      await themBuoi(lop, { lech: TUONG_LAI, phuTrach: true, meetingUrl: "https://zoom.example/j/1", coBaiTap: true });
      const ket = await doc(lop);
      expect(ket.muc.map((m) => m.ma)).toEqual([...READINESS_ITEM_CODES]);
      expect(ket.muc.map((m) => m.ma)).toEqual([
        "mo_ghi_danh", "lich_buoi", "giang_vien", "phu_trach_buoi", "zoom", "nhom_zalo", "bai_tap", "khao_sat", "tai_lieu_tro_ly",
      ]);
      for (const m of ket.muc.filter((x) => x.trang_thai === "dat")) {
        expect(Object.keys(m)).toEqual(["ma", "trang_thai"]);
      }
    });

    test.each([["student"], ["trainer"], ["mentor"]])("vai %s bị từ chối 403 FORBIDDEN", async (vai) => {
      const lop = await taoLop();
      actor.roles = [vai];
      const res = await goi(`/cohorts/${lop}/san-sang-khai-giang`);
      expect(res.status).toBe(403);
      expect(res.json).toMatchObject({ success: false, error: { code: "FORBIDDEN" } });
    });

    test("super_admin được đọc", async () => {
      const lop = await taoLop();
      actor.roles = ["super_admin"];
      expect((await goi(`/cohorts/${lop}/san-sang-khai-giang`)).status).toBe(200);
    });

    test("lớp không tồn tại ⇒ 404 COHORT_NOT_FOUND; id không phải số ⇒ 400", async () => {
      const khongCo = await goi("/cohorts/999999999/san-sang-khai-giang");
      expect(khongCo.status).toBe(404);
      expect(khongCo.json).toMatchObject({ success: false, error: { code: "COHORT_NOT_FOUND" } });
      expect((await goi("/cohorts/abc/san-sang-khai-giang")).status).toBe(400);
    });
  });

  describe("mo_ghi_danh", () => {
    test("lớp draft ⇒ thiếu", async () => {
      expect(await muc(await taoLop({ status: "draft" }), "mo_ghi_danh")).toEqual({ ma: "mo_ghi_danh", trang_thai: "thieu" });
    });
    test.each([["enrollment_open"], ["upcoming"], ["in_progress"]])("lớp %s ⇒ đạt", async (status) => {
      expect(await muc(await taoLop({ status }), "mo_ghi_danh")).toEqual({ ma: "mo_ghi_danh", trang_thai: "dat" });
    });
  });

  describe("lich_buoi", () => {
    test("không có buổi nào ⇒ thiếu", async () => {
      expect((await muc(await taoLop(), "lich_buoi")).trang_thai).toBe("thieu");
    });
    test("chỉ có buổi đã huỷ ⇒ thiếu", async () => {
      const lop = await taoLop();
      await themBuoi(lop, { lech: TUONG_LAI, status: "cancelled" });
      expect((await muc(lop, "lich_buoi")).trang_thai).toBe("thieu");
    });
    test("có một buổi chưa huỷ ⇒ đạt", async () => {
      const lop = await taoLop();
      await themBuoi(lop, { lech: TUONG_LAI });
      expect((await muc(lop, "lich_buoi")).trang_thai).toBe("dat");
    });
  });

  describe("giang_vien", () => {
    test("chưa có ai ⇒ thiếu; chỉ có mentor ⇒ vẫn thiếu", async () => {
      const lop = await taoLop();
      expect((await muc(lop, "giang_vien")).trang_thai).toBe("thieu");
      await db.query("INSERT INTO lop_hoc.trainer_assignments (trainer_id, cohort_id, role) VALUES ($1, $2, 'mentor')", [nhanSuKhacId, lop]);
      expect((await muc(lop, "giang_vien")).trang_thai).toBe("thieu");
    });
    test("có lead_trainer ⇒ đạt", async () => {
      const lop = await taoLop();
      await db.query("INSERT INTO lop_hoc.trainer_assignments (trainer_id, cohort_id, role) VALUES ($1, $2, 'lead_trainer')", [nhanSuId, lop]);
      expect((await muc(lop, "giang_vien")).trang_thai).toBe("dat");
    });
  });

  describe("phu_trach_buoi", () => {
    test("liệt kê đúng số thứ tự buổi theo ngày (không theo thứ tự tạo), bỏ buổi đã huỷ khi đánh số", async () => {
      const lop = await taoLop();
      // Theo ngày: [muộn nhất] là buổi 3, [sớm nhất] là buổi 1, buổi huỷ nằm giữa không được đếm.
      await themBuoi(lop, { lech: 3 * TUONG_LAI });
      await themBuoi(lop, { lech: TUONG_LAI, phuTrach: true });
      await themBuoi(lop, { lech: 2 * TUONG_LAI - PHUT, status: "cancelled" });
      await themBuoi(lop, { lech: 2 * TUONG_LAI });
      expect(await muc(lop, "phu_trach_buoi")).toEqual({ ma: "phu_trach_buoi", trang_thai: "thieu", so_luong: 2, buoi: [2, 3] });
    });
    test("buổi đã huỷ chưa có người phụ trách không bị tính; trợ giảng không thay người phụ trách", async () => {
      const lop = await taoLop();
      await themBuoi(lop, { lech: TUONG_LAI, phuTrach: true });
      await themBuoi(lop, { lech: 2 * TUONG_LAI, status: "cancelled" });
      expect((await muc(lop, "phu_trach_buoi")).trang_thai).toBe("dat");
      await themBuoi(lop, { lech: 3 * TUONG_LAI, troGiang: true });
      expect(await muc(lop, "phu_trach_buoi")).toEqual({ ma: "phu_trach_buoi", trang_thai: "thieu", so_luong: 1, buoi: [2] });
    });
  });

  describe("zoom", () => {
    test("buổi chưa có link và lớp chưa bật Zoom tự động ⇒ thiếu, kèm số thứ tự; link rỗng toàn dấu cách cũng là chưa có", async () => {
      const lop = await taoLop();
      await themBuoi(lop, { lech: TUONG_LAI, meetingUrl: "https://zoom.example/j/1" });
      await themBuoi(lop, { lech: 2 * TUONG_LAI });
      await themBuoi(lop, { lech: 3 * TUONG_LAI, meetingUrl: "   " });
      expect(await muc(lop, "zoom")).toEqual({ ma: "zoom", trang_thai: "thieu", buoi: [2, 3] });
    });
    test("lớp self_paced ⇒ đạt dù buổi chưa có link; cùng dữ liệu buổi ở lớp live ⇒ thiếu", async () => {
      const tuHoc = await taoLop({ deliveryMode: "self_paced" });
      await themBuoi(tuHoc, { lech: TUONG_LAI });
      await themBuoi(tuHoc, { lech: 2 * TUONG_LAI, meetingUrl: "  " });
      expect(await muc(tuHoc, "zoom")).toEqual({ ma: "zoom", trang_thai: "dat" });
      const live = await taoLop({ deliveryMode: "live" });
      await themBuoi(live, { lech: TUONG_LAI });
      await themBuoi(live, { lech: 2 * TUONG_LAI, meetingUrl: "  " });
      expect(await muc(live, "zoom")).toEqual({ ma: "zoom", trang_thai: "thieu", buoi: [1, 2] });
    });
    test("lớp bật Zoom tự động ⇒ đạt dù buổi chưa có link", async () => {
      const lop = await taoLop({ zoomAuto: true });
      await themBuoi(lop, { lech: TUONG_LAI });
      expect((await muc(lop, "zoom")).trang_thai).toBe("dat");
    });
    test("mọi buổi chưa huỷ đều có link ⇒ đạt; buổi huỷ không có link không bị tính", async () => {
      const lop = await taoLop();
      await themBuoi(lop, { lech: TUONG_LAI, meetingUrl: "https://zoom.example/j/1" });
      await themBuoi(lop, { lech: 2 * TUONG_LAI, status: "cancelled" });
      expect((await muc(lop, "zoom")).trang_thai).toBe("dat");
    });
  });

  describe("nhom_zalo", () => {
    test("chưa có link ⇒ thiếu", async () => {
      expect((await muc(await taoLop({ zaloUrl: null }), "nhom_zalo")).trang_thai).toBe("thieu");
    });
    test("có link ⇒ đạt", async () => {
      expect((await muc(await taoLop(), "nhom_zalo")).trang_thai).toBe("dat");
    });
  });

  describe("bai_tap", () => {
    test("buổi bật cờ bắt buộc mà bài học không có bài tập ⇒ thiếu, kèm số thứ tự", async () => {
      const lop = await taoLop();
      await themBuoi(lop, { lech: TUONG_LAI, coBaiTap: true });
      await themBuoi(lop, { lech: 2 * TUONG_LAI });
      await themBuoi(lop, { lech: 3 * TUONG_LAI, baiTapBatBuoc: false });
      await themBuoi(lop, { lech: 4 * TUONG_LAI });
      expect(await muc(lop, "bai_tap")).toEqual({ ma: "bai_tap", trang_thai: "thieu", buoi: [2, 4] });
    });
    test("bật cờ và bài học có bài tập, hoặc tắt cờ ⇒ đạt; buổi đã huỷ không bị tính", async () => {
      const lop = await taoLop();
      await themBuoi(lop, { lech: TUONG_LAI, coBaiTap: true });
      await themBuoi(lop, { lech: 2 * TUONG_LAI, baiTapBatBuoc: false });
      await themBuoi(lop, { lech: 3 * TUONG_LAI, status: "cancelled" });
      expect((await muc(lop, "bai_tap")).trang_thai).toBe("dat");
    });
    test("cùng định nghĩa với cổng chứng nhận: buổi thiếu bài đúng là buổi bật cờ mà không đòi nộp bài", async () => {
      const lop = await taoLop();
      const tatCa = await Promise.all([
        themBuoi(lop, { lech: TUONG_LAI, coBaiTap: true }),
        themBuoi(lop, { lech: 2 * TUONG_LAI }),
        themBuoi(lop, { lech: 3 * TUONG_LAI, baiTapBatBuoc: false, coBaiTap: true }),
        themBuoi(lop, { lech: 4 * TUONG_LAI, baiTapBatBuoc: false }),
      ]);
      const dong = await apiPrisma.$queryRaw<Array<{ id: bigint; bat_buoc_nop_bai: boolean; thieu_bai: boolean; bai_tap_bat_buoc: boolean }>>`
        SELECT s.id, s.bai_tap_bat_buoc, ${BAT_BUOC_NOP_BAI_SQL} AS bat_buoc_nop_bai, ${BAT_BUOC_NHUNG_THIEU_BAI_SQL} AS thieu_bai
          FROM lop_hoc.cohort_sessions s
          LEFT JOIN lop_hoc.assignments a ON a.lesson_id = s.lesson_id
         WHERE s.cohort_id = ${BigInt(lop)}`;
      expect(dong).toHaveLength(tatCa.length);
      for (const d of dong) {
        expect(d.bat_buoc_nop_bai && d.thieu_bai).toBe(false);
        expect(d.thieu_bai).toBe(d.bai_tap_bat_buoc && !d.bat_buoc_nop_bai);
      }
    });
  });

  describe("khao_sat", () => {
    test("khoá không có khảo sát cuối khoá ⇒ thiếu", async () => {
      expect((await muc(await taoLop(), "khao_sat")).trang_thai).toBe("thieu");
    });
    test("khoá Cơ bản có form đã phát hành ⇒ đạt, kể cả khi chưa ai mở khảo sát (chưa có dòng form_assignments)", async () => {
      const lop = await taoLop({ courseId: coBanCourseId });
      expect((await muc(lop, "khao_sat")).trang_thai).toBe("dat");
    });
    test("form của lớp đã bị đóng (form_assignments.is_active = false) ⇒ thiếu", async () => {
      const lop = await taoLop({ courseId: coBanCourseId });
      const phienBan = (await db.query<{ id: string }>("SELECT v.id FROM lop_hoc.form_versions v JOIN lop_hoc.forms f ON f.id = v.form_id WHERE f.code = 'khao-sat-cuoi-khoa-co-ban' AND v.version_code = 'v1'")).rows[0]!.id;
      await db.query("INSERT INTO lop_hoc.form_assignments (form_version_id, target_type, target_id, response_mode, is_active) VALUES ($1, 'cohort', $2, 'student_choice', false)", [phienBan, lop]);
      expect((await muc(lop, "khao_sat")).trang_thai).toBe("thieu");
      await db.query("UPDATE lop_hoc.form_assignments SET is_active = true WHERE target_type = 'cohort' AND target_id = $1", [lop]);
      expect((await muc(lop, "khao_sat")).trang_thai).toBe("dat");
    });
    test("form có trong ánh xạ nhưng chưa có bản v1 published ⇒ không nộp được; phát hành v1 ⇒ nộp được", async () => {
      const lop = await taoLop();
      const code = `${marker}-form`;
      const form = (await db.query<{ id: string }>("INSERT INTO lop_hoc.forms (code, title) VALUES ($1, $1) RETURNING id", [code])).rows[0]!.id;
      try {
        const nopDuoc = () => apiPrisma.$transaction((tx) => khaoSatNopDuoc(tx, code, BigInt(lop)));
        expect(await nopDuoc()).toBe(false);
        await db.query("INSERT INTO lop_hoc.form_versions (form_id, version_code, status) VALUES ($1, 'v1', 'draft')", [form]);
        expect(await nopDuoc()).toBe(false);
        await db.query("INSERT INTO lop_hoc.form_versions (form_id, version_code, status) VALUES ($1, 'v2', 'published')", [form]);
        expect(await nopDuoc()).toBe(false);
        await db.query("UPDATE lop_hoc.form_versions SET status = 'published' WHERE form_id = $1 AND version_code = 'v1'", [form]);
        expect(await nopDuoc()).toBe(true);
      } finally {
        await db.query("DELETE FROM lop_hoc.form_versions WHERE form_id = $1", [form]);
        await db.query("DELETE FROM lop_hoc.forms WHERE id = $1", [form]);
      }
    });
  });

  describe("tai_lieu_tro_ly", () => {
    let docSeq = 0;
    async function themTaiLieu(cot: { cohortId?: string; courseId?: string; ingest?: string; daXoa?: boolean }): Promise<void> {
      docSeq += 1;
      await db.query(
        `INSERT INTO lop_hoc.knowledge_documents (scope, course_id, cohort_id, title, storage_key, mime_type, file_size_bytes, uploaded_by, ingest_status, deleted_at)
         VALUES ($1, $2, $3, $4, $5, 'application/pdf', 1024, $6, $7, $8)`,
        [cot.cohortId === undefined ? "course" : "cohort", cot.courseId ?? null, cot.cohortId ?? null, `Tài liệu ${docSeq}`, `${marker}-doc-${docSeq}`, adminId, cot.ingest ?? "ingested", cot.daXoa === true ? new Date() : null],
      );
    }

    test("khoá và lớp đều chưa có tài liệu ⇒ lưu ý (không phải thiếu)", async () => {
      expect(await muc(await taoLop(), "tai_lieu_tro_ly")).toEqual({ ma: "tai_lieu_tro_ly", trang_thai: "luu_y" });
    });
    test("tài liệu của lớp đã nạp ⇒ đạt", async () => {
      const lop = await taoLop();
      await themTaiLieu({ cohortId: lop });
      expect((await muc(lop, "tai_lieu_tro_ly")).trang_thai).toBe("dat");
    });
    test("tài liệu của khoá đã nạp ⇒ đạt cho lớp thuộc khoá đó", async () => {
      const lop = await taoLop();
      await themTaiLieu({ courseId });
      try {
        expect((await muc(lop, "tai_lieu_tro_ly")).trang_thai).toBe("dat");
      } finally {
        await db.query("DELETE FROM lop_hoc.knowledge_documents WHERE course_id = $1", [courseId]);
      }
    });
    test.each([
      ["đang chờ nạp", { ingest: "pending" }],
      ["nạp lỗi", { ingest: "failed" }],
      ["đã xoá", { daXoa: true }],
    ])("tài liệu %s không tính ⇒ vẫn lưu ý", async (_ten, cot) => {
      const lop = await taoLop();
      await themTaiLieu({ cohortId: lop, ...cot });
      expect((await muc(lop, "tai_lieu_tro_ly")).trang_thai).toBe("luu_y");
    });
  });

  describe("da_bat_dau", () => {
    test("không có buổi nào ⇒ false", async () => {
      expect((await doc(await taoLop())).da_bat_dau).toBe(false);
    });
    test("buổi đầu tiên chưa tới giờ ⇒ false", async () => {
      const lop = await taoLop();
      await themBuoi(lop, { lech: PHUT });
      expect((await doc(lop)).da_bat_dau).toBe(false);
    });
    test("buổi đầu tiên đã qua giờ ⇒ true", async () => {
      const lop = await taoLop();
      await themBuoi(lop, { lech: -PHUT });
      await themBuoi(lop, { lech: TUONG_LAI });
      expect((await doc(lop)).da_bat_dau).toBe(true);
    });
    test("buổi đã qua giờ nhưng đã huỷ không làm lớp thành đã bắt đầu", async () => {
      const lop = await taoLop();
      await themBuoi(lop, { lech: -PHUT, status: "cancelled" });
      await themBuoi(lop, { lech: TUONG_LAI });
      expect((await doc(lop)).da_bat_dau).toBe(false);
    });
  });
});
