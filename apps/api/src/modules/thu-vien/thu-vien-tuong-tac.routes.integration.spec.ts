import "reflect-metadata";
import { Module } from "@nestjs/common";
import type { INestApplication } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { Client } from "pg";
import { PrismaModule } from "../../common/database/prisma.module";
import { HncaExceptionFilter } from "../../common/filters/hnca-exception.filter";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { AuditWriterService } from "../audit/audit-writer.service";
import { AuthService } from "../auth/auth.service";
import { HNCA_AUTH } from "../auth/auth.tokens";
import { SESSION_VERIFIER_PORT, type SessionVerifierPort, type VerifiedSession } from "../auth/session-verifier.port";
import { OutboxWriterService } from "../events/outbox-writer.service";
import { UsersModule } from "../users/users.module";
import { ThuVienAccessService } from "./thu-vien-access.service";
import { ThuVienThongBaoService } from "./thu-vien-thong-bao.service";
import { ThuVienTuongTacController } from "./thu-vien-tuong-tac.controller";
import { ThuVienTuongTacRepository } from "./thu-vien-tuong-tac.repository";
import { ThuVienTuongTacService } from "./thu-vien-tuong-tac.service";

/**
 * Route thích, bình luận, theo dõi của mục Tài liệu đi qua HTTP thật: `AuthGuard` → `RbacGuard` → `ZodValidationPipe` → controller →
 * service → PostgreSQL thật (role `hnca_api_user`). Kiểm mã trạng thái, bao bì `{ success, data, next_cursor }` và việc body/param/query
 * sai bị chặn trước khi chạm DB.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const API_DATABASE_URL = process.env.TEST_HNCA_API_USER_URL;
const COOKIE = "hnca-thu-vien-tuong-tac-session";
const sessions = new Map<string, VerifiedSession>();
const fakeAuth = { $context: Promise.resolve({ authCookies: { sessionToken: { name: COOKIE } } }) };
const fakeVerifier: SessionVerifierPort = { verifySession: async (token) => sessions.get(token) ?? null };

function assertTestDatabase(url: string | undefined): asserts url is string {
  const name = /\/([^/?]+)(?:\?.*)?$/.exec(url ?? "")?.[1];
  if (!name || name === "hnca" || !name.toLowerCase().includes("test")) throw new Error("thu-vien tuong tac routes integration requires explicitly named test databases.");
}
if (!DATABASE_URL || !API_DATABASE_URL) throw new Error("thu-vien tuong tac routes integration requires DATABASE_URL and TEST_HNCA_API_USER_URL.");
assertTestDatabase(DATABASE_URL);
assertTestDatabase(API_DATABASE_URL);

jest.setTimeout(120_000);

const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), PrismaModule, UsersModule],
  controllers: [ThuVienTuongTacController],
  providers: [
    AuthGuard, RbacGuard, AuthService, AuditWriterService, OutboxWriterService, ThuVienThongBaoService,
    ThuVienAccessService, ThuVienTuongTacRepository, ThuVienTuongTacService,
    { provide: HNCA_AUTH, useValue: fakeAuth },
    { provide: SESSION_VERIFIER_PORT, useValue: fakeVerifier },
  ],
})
class ThuVienTuongTacHarnessModule {}

type Json = { success?: boolean; next_cursor?: string | null; data?: Record<string, unknown> | Array<Record<string, unknown>>; error?: { code?: string; message?: string } };

describe("Route tương tác mục Tài liệu — HTTP thật qua AuthGuard + RbacGuard + PostgreSQL as hnca_api_user", () => {
  let app: INestApplication;
  let db: Client;
  let baseUrl: string;
  const ids = { users: [] as string[], bai: [] as string[], cohorts: [] as string[], enrollments: [] as string[] };
  const tokens: Record<string, string> = {};
  const userIds: Record<string, string> = {};
  let courseId = "";
  let versionId = "";
  let seq = 0;

  async function query<T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<T[]> {
    return (await db.query<T>(text, values)).rows;
  }
  async function user(label: string, role: string, enrollmentStatus: string | null): Promise<string> {
    const authUserId = `auth-tvt-${label}-${suffix}`;
    const id = (await query<{ id: string }>(
      "INSERT INTO he_thong.nguoi_dung (email, ho_ten, auth_user_id) VALUES ($1, $2, $3) RETURNING id",
      [`tvt-${label}-${suffix}@example.test`, `TVT ${label}`, authUserId],
    ))[0]!.id;
    ids.users.push(id);
    userIds[label] = id;
    await query("INSERT INTO he_thong.user_roles (user_id, role) VALUES ($1, $2)", [id, role]);
    tokens[label] = `tvt-${label}-${suffix}`;
    sessions.set(tokens[label]!, { authUserId, verifiedEmail: `tvt-${label}-${suffix}@example.test` });
    if (enrollmentStatus !== null) {
      const cohortId = (await query<{ id: string }>(
        "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, status) VALUES ($1, $2, $3, $4, current_date, 'in_progress') RETURNING id",
        [courseId, versionId, `TVT-${label}-${(seq += 1)}-${suffix}`, `Lớp ${label}`],
      ))[0]!.id;
      ids.cohorts.push(cohortId);
      ids.enrollments.push((await query<{ id: string }>("INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, $3, now()) RETURNING id", [id, cohortId, enrollmentStatus]))[0]!.id);
    }
    return id;
  }
  async function bai(trangThai = "da_dang"): Promise<string> {
    seq += 1;
    const id = (await query<{ id: string }>(
      `INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, trang_thai, dang_luc, ly_do_go)
       VALUES ($1, $2, $3, 'Nội dung', $4, $5, $6) RETURNING id`,
      [`tvt-${suffix}-${seq}`, userIds.tacgia, `Bài route ${seq} ${suffix}`, trangThai, trangThai === "da_dang" ? new Date() : null, trangThai === "go" ? "Gỡ" : null],
    ))[0]!.id;
    ids.bai.push(id);
    return id;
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
    db = new Client({ connectionString: DATABASE_URL });
    await db.connect();
    courseId = (await query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Khoá route tương tác') RETURNING id", [`tvt-course-${suffix}`]))[0]!.id;
    versionId = (await query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'TVT v1') RETURNING id", [courseId, `tvt-${suffix}`]))[0]!.id;
    await user("tacgia", "student", "active");
    await user("an", "student", "active");
    await user("binh", "student", "completed");
    await user("dan", "student", "active");
    await user("gv", "trainer", null);
    await user("khach", "student", null);
    await user("treo", "student", "suspended");

    const saved = process.env.DATABASE_URL;
    process.env.DATABASE_URL = API_DATABASE_URL;
    try {
      const moduleRef = await Test.createTestingModule({ imports: [ThuVienTuongTacHarnessModule] }).compile();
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

  afterAll(async () => {
    sessions.clear();
    if (app) await app.close();
    if (db) {
      const runs: Array<[string, unknown[]]> = [
        ["DELETE FROM he_thong.outbox_events WHERE event_type LIKE 'thu_vien.%' AND payload_json->>'bai_id' = ANY($1::text[])", [ids.bai]],
        ["DELETE FROM lop_hoc.binh_luan WHERE bai_viet_id = ANY($1::bigint[])", [ids.bai]],
        ["DELETE FROM lop_hoc.bai_viet_thich WHERE bai_viet_id = ANY($1::bigint[])", [ids.bai]],
        ["DELETE FROM lop_hoc.theo_doi_tac_gia WHERE tac_gia_id = ANY($1::bigint[]) OR nguoi_theo_doi_id = ANY($1::bigint[])", [ids.users]],
        ["DELETE FROM lop_hoc.bai_viet WHERE id = ANY($1::bigint[])", [ids.bai]],
        ["DELETE FROM lop_hoc.enrollments WHERE id = ANY($1::bigint[])", [ids.enrollments]],
        ["DELETE FROM lop_hoc.cohorts WHERE id = ANY($1::bigint[])", [ids.cohorts]],
        ["DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [versionId]],
        ["DELETE FROM lop_hoc.courses WHERE id = $1", [courseId]],
        ["DELETE FROM he_thong.user_roles WHERE user_id = ANY($1::bigint[])", [ids.users]],
      ];
      for (const [text, values] of runs) await query(text, values).catch(() => undefined);
      // Người có dòng audit (staff xoá bình luận) không xoá được vì audit_logs bất biến; bỏ qua từng người.
      for (const id of ids.users) await query("DELETE FROM he_thong.nguoi_dung WHERE id = $1", [id]).catch(() => undefined);
      await db.end();
    }
  });

  it("không có phiên ⇒ 401 ở mọi route; có phiên nhưng chưa ghi danh ⇒ 403 THU_VIEN_KHONG_CO_QUYEN, không ghi gì", async () => {
    const b = await bai();
    const routes: Array<[string, string, unknown?]> = [
      ["PUT", `/thu-vien/bai/${b}/thich`],
      ["DELETE", `/thu-vien/bai/${b}/thich`],
      ["GET", `/thu-vien/bai/${b}/binh-luan`],
      ["POST", `/thu-vien/bai/${b}/binh-luan`, { noi_dung: "x" }],
      ["PATCH", `/thu-vien/binh-luan/1`, { noi_dung: "x" }],
      ["DELETE", `/thu-vien/binh-luan/1`],
      ["PUT", `/thu-vien/tac-gia/${userIds.tacgia}/theo-doi`],
      ["DELETE", `/thu-vien/tac-gia/${userIds.tacgia}/theo-doi`],
    ];
    for (const [method, path, body] of routes) {
      expect((await request(null, method, path, body)).status).toBe(401);
      for (const nguoi of ["khach", "treo"]) {
        const r = await request(nguoi, method, path, body);
        expect([method, path, r.status, r.json.error?.code]).toEqual([method, path, 403, "THU_VIEN_KHONG_CO_QUYEN"]);
      }
    }
    expect(await count("SELECT count(*) AS n FROM lop_hoc.binh_luan WHERE bai_viet_id = $1", [b])).toBe(0);
    expect(await count("SELECT count(*) AS n FROM lop_hoc.bai_viet_thich WHERE bai_viet_id = $1", [b])).toBe(0);
  });

  it("thích: PUT và DELETE trả 200 với { da_thich, so_thich }; id sai hình ⇒ 400; bài không đọc được ⇒ 404", async () => {
    const b = await bai();
    expect(await request("an", "PUT", `/thu-vien/bai/${b}/thich`)).toMatchObject({ status: 200, json: { success: true, data: { da_thich: true, so_thich: 1 } } });
    expect(await request("an", "PUT", `/thu-vien/bai/${b}/thich`)).toMatchObject({ status: 200, json: { data: { da_thich: true, so_thich: 1 } } });
    expect(await request("binh", "PUT", `/thu-vien/bai/${b}/thich`)).toMatchObject({ json: { data: { so_thich: 2 } } });
    expect(await request("an", "DELETE", `/thu-vien/bai/${b}/thich`)).toMatchObject({ status: 200, json: { data: { da_thich: false, so_thich: 1 } } });
    expect((await request("an", "PUT", "/thu-vien/bai/abc/thich")).status).toBe(400);
    expect((await request("an", "PUT", "/thu-vien/bai/0/thich")).status).toBe(400);
    const go = await bai("go");
    const r = await request("an", "PUT", `/thu-vien/bai/${go}/thich`);
    expect([r.status, r.json.error?.code]).toEqual([404, "NOT_FOUND"]);
    expect(await count("SELECT count(*) AS n FROM lop_hoc.bai_viet_thich WHERE bai_viet_id = $1", [go])).toBe(0);
  });

  it("bình luận: POST 201, GET có bao bì next_cursor và data, PATCH/DELETE 200; body, param và query sai ⇒ 400 trước khi chạm DB", async () => {
    const b = await bai();
    const tao = await request("an", "POST", `/thu-vien/bai/${b}/binh-luan`, { noi_dung: "  Bài hay quá  " });
    expect(tao.status).toBe(201);
    const goc = tao.json.data as Record<string, unknown>;
    expect(goc).toMatchObject({ noi_dung: "Bài hay quá", cha_id: null, cua_toi: true, xoa_duoc: true, da_sua: false, da_xoa: false });
    const tl = await request("tacgia", "POST", `/thu-vien/bai/${b}/binh-luan`, { noi_dung: "Cảm ơn bạn", cha_id: goc.id });
    expect(tl.status).toBe(201);
    expect(tl.json.data).toMatchObject({ cha_id: goc.id, nguoi_viet: { la_tac_gia_bai: true } });

    const ds = await request("binh", "GET", `/thu-vien/bai/${b}/binh-luan`);
    expect(ds.status).toBe(200);
    expect(ds.json).toMatchObject({ success: true, next_cursor: null });
    const items = ds.json.data as Array<Record<string, unknown>>;
    expect(items).toHaveLength(1);
    expect(items[0]!.tra_loi).toHaveLength(1);

    const sua = await request("an", "PATCH", `/thu-vien/binh-luan/${goc.id}`, { noi_dung: "Đã sửa" });
    expect(sua).toMatchObject({ status: 200, json: { data: { noi_dung: "Đã sửa", da_sua: true } } });
    const nguoiKhacSua = await request("binh", "PATCH", `/thu-vien/binh-luan/${goc.id}`, { noi_dung: "Chiếm quyền" });
    expect([nguoiKhacSua.status, nguoiKhacSua.json.error?.code]).toEqual([404, "NOT_FOUND"]);

    const before = await count("SELECT count(*) AS n FROM lop_hoc.binh_luan WHERE bai_viet_id = $1", [b]);
    const xau: Array<[string, string, unknown]> = [
      ["POST", `/thu-vien/bai/${b}/binh-luan`, { noi_dung: "" }],
      ["POST", `/thu-vien/bai/${b}/binh-luan`, { noi_dung: "   " }],
      ["POST", `/thu-vien/bai/${b}/binh-luan`, { noi_dung: "a".repeat(5001) }],
      ["POST", `/thu-vien/bai/${b}/binh-luan`, {}],
      ["POST", `/thu-vien/bai/${b}/binh-luan`, { noi_dung: "x", cha_id: "abc" }],
      ["POST", `/thu-vien/bai/${b}/binh-luan`, { noi_dung: "x", user_id: "1" }],
      ["PATCH", `/thu-vien/binh-luan/${goc.id}`, { noi_dung: "x", xoa_luc: "2026-01-01" }],
      ["PATCH", `/thu-vien/binh-luan/${goc.id}`, { noi_dung: "" }],
      ["PATCH", `/thu-vien/binh-luan/abc`, { noi_dung: "x" }],
      ["DELETE", `/thu-vien/binh-luan/-1`, undefined],
    ];
    for (const [method, path, body] of xau) {
      const r = await request("an", method, path, body);
      expect([method, path, r.status, r.json.error?.code]).toEqual([method, path, 400, "VALIDATION_FAILED"]);
    }
    for (const query of ["?cursor=khong-phai-cursor", "?cursor=", "?trang=2"]) {
      expect((await request("an", "GET", `/thu-vien/bai/${b}/binh-luan${query}`)).status).toBe(400);
    }
    expect(await count("SELECT count(*) AS n FROM lop_hoc.binh_luan WHERE bai_viet_id = $1", [b])).toBe(before);

    expect(await request("an", "DELETE", `/thu-vien/binh-luan/${goc.id}`)).toMatchObject({ status: 200, json: { data: { id: goc.id, da_xoa: true } } });
    expect(await request("an", "DELETE", `/thu-vien/binh-luan/${goc.id}`)).toMatchObject({ status: 200, json: { data: { da_xoa: true } } });
  });

  it("trần 60 bình luận/giờ ⇒ 429 THU_VIEN_QUA_SO_BINH_LUAN với thông điệp tiếng Việt, không ghi dòng thứ 61", async () => {
    const b = await bai();
    await query(
      `INSERT INTO lop_hoc.binh_luan (bai_viet_id, user_id, noi_dung, tao_luc)
       SELECT $1, $2, 'gieo ' || g, now() - make_interval(secs => g) FROM generate_series(1, 60) AS g`,
      [b, userIds.dan],
    );
    const r = await request("dan", "POST", `/thu-vien/bai/${b}/binh-luan`, { noi_dung: "thứ 61" });
    expect(r.status).toBe(429);
    expect(r.json.error).toMatchObject({ code: "THU_VIEN_QUA_SO_BINH_LUAN", message: "Anh/chị đã bình luận nhiều trong một giờ. Thử lại sau ít phút." });
    expect(await count("SELECT count(*) AS n FROM lop_hoc.binh_luan WHERE bai_viet_id = $1", [b])).toBe(60);
  });

  it("staff xoá bình luận của học viên ⇒ 200 và có audit; học viên khác xoá ⇒ 404", async () => {
    const b = await bai();
    const goc = (await request("an", "POST", `/thu-vien/bai/${b}/binh-luan`, { noi_dung: "Của An" })).json.data as Record<string, unknown>;
    const khac = await request("binh", "DELETE", `/thu-vien/binh-luan/${goc.id}`);
    expect([khac.status, khac.json.error?.code]).toEqual([404, "NOT_FOUND"]);
    expect((await request("gv", "DELETE", `/thu-vien/binh-luan/${goc.id}`)).status).toBe(200);
    expect(await count("SELECT count(*) AS n FROM he_thong.audit_logs WHERE action = 'web.thu_vien.binh_luan_xoa' AND resource_id = $1 AND actor_id = $2", [goc.id, userIds.gv])).toBe(1);
  });

  it("theo dõi: PUT/DELETE 200 với { da_theo_doi, so_nguoi_theo_doi }; tự theo dõi ⇒ 400; tác giả chưa có bài ⇒ 404", async () => {
    await bai();
    const tg = userIds.tacgia;
    expect(await request("an", "PUT", `/thu-vien/tac-gia/${tg}/theo-doi`)).toMatchObject({ status: 200, json: { success: true, data: { da_theo_doi: true, so_nguoi_theo_doi: 1 } } });
    expect(await request("an", "PUT", `/thu-vien/tac-gia/${tg}/theo-doi`)).toMatchObject({ json: { data: { so_nguoi_theo_doi: 1 } } });
    expect(await request("an", "DELETE", `/thu-vien/tac-gia/${tg}/theo-doi`)).toMatchObject({ status: 200, json: { data: { da_theo_doi: false, so_nguoi_theo_doi: 0 } } });
    const tuTheo = await request("tacgia", "PUT", `/thu-vien/tac-gia/${tg}/theo-doi`);
    expect([tuTheo.status, tuTheo.json.error?.code]).toEqual([400, "VALIDATION_FAILED"]);
    const chuaCoBai = await request("an", "PUT", `/thu-vien/tac-gia/${userIds.binh}/theo-doi`);
    expect([chuaCoBai.status, chuaCoBai.json.error?.code]).toEqual([404, "NOT_FOUND"]);
    expect((await request("an", "PUT", "/thu-vien/tac-gia/abc/theo-doi")).status).toBe(400);
  });
});
