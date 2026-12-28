import { PrismaClient } from "@prisma/client";
import { Client } from "pg";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { AuditWriterService } from "../audit/audit-writer.service";
import type { AuditContext } from "../audit/audit.types";
import type { StorageService } from "../storage/storage.service";
import { ThuVienAccessService } from "./thu-vien-access.service";
import { adminBaiBodySchema, duyetBodySchema, lyDoBodySchema } from "./thu-vien-duyet.dto";
import { ThuVienDuyetRepository } from "./thu-vien-duyet.repository";
import { ThuVienDuyetService } from "./thu-vien-duyet.service";
import { ThuVienKhoService } from "./thu-vien-kho.service";
import { ThuVienVietRepository } from "./thu-vien-viet.repository";
import { ThuVienVietService } from "./thu-vien-viet.service";
import { ThuVienRepository } from "./thu-vien.repository";
import { ThuVienService } from "./thu-vien.service";
import { OutboxWriterService } from "../events/outbox-writer.service";
import { ThuVienThongBaoService } from "./thu-vien-thong-bao.service";

/**
 * Mục Tài liệu, phần duyệt (`.ai/DC-thu-vien-pr2-viet-duyet.md` T3): dịch vụ thật, PostgreSQL thật, ghi bằng quyền thật của
 * `hnca_api_user`; fixture đi qua kết nối chủ sở hữu.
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

const fakeStorage = { signDownloadUrl: async (key: string) => `https://get.test/${key}` } as unknown as StorageService;

const AUDIT: AuditContext = { actorId: null, kenh: "web", ipAddress: null, userAgent: null };
const auditCua = (user: ResolvedWebUser): AuditContext => ({ ...AUDIT, actorId: BigInt(user.userId) });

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

describe("Thư viện (duyệt bài) — dịch vụ thật as hnca_api_user", () => {
  let db: Client;
  let prisma: PrismaClient;
  let viet: ThuVienVietService;
  let duyet: ThuVienDuyetService;
  let doc: ThuVienService;
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const created = { users: [] as string[], bai: [] as string[], cohorts: [] as string[], enrollments: [] as string[] };
  let courseId = "";
  let versionId = "";
  let hocVien: ResolvedWebUser;
  let nguoiDoc: ResolvedWebUser;
  let giangVien: ResolvedWebUser;
  let mentor: ResolvedWebUser;
  let quanTri: ResolvedWebUser;

  async function q<T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<T[]> {
    return (await db.query<T>(text, values)).rows;
  }
  async function user(label: string): Promise<string> {
    const id = (await q<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id", [`tv3-${label}-${suffix}@example.test`, `TV3 ${label}`]))[0]!.id;
    created.users.push(id);
    return id;
  }
  async function enrolled(label: string, status: string | null, roles = ["student"]): Promise<ResolvedWebUser> {
    const id = await user(label);
    if (status !== null) {
      const cohortId = (await q<{ id: string }>(
        "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, status) VALUES ($1, $2, $3, $4, current_date, 'in_progress') RETURNING id",
        [courseId, versionId, `TV3-${label}-${suffix}`, `Lớp ${label}`],
      ))[0]!.id;
      created.cohorts.push(cohortId);
      created.enrollments.push((await q<{ id: string }>("INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, $3, now()) RETURNING id", [id, cohortId, status]))[0]!.id);
    }
    return asUser(id, roles);
  }
  const bai = async (id: string) => (await q<Record<string, unknown>>("SELECT * FROM lop_hoc.bai_viet WHERE id = $1", [id]))[0]!;
  const kiemAudit = (action: string, baiId: string) =>
    q<{ n: number }>("SELECT count(*)::int AS n FROM he_thong.audit_logs WHERE action = $1 AND resource_id = $2", [action, baiId]).then((r) => r[0]!.n);

  /** Học viên viết xong và gửi: bài ở `cho_duyet`. */
  async function choDuyet(tacGia: ResolvedWebUser, tieuDe = `Bài chờ duyệt ${Math.random().toString(36).slice(2, 8)}`, md = "Nội dung bài chờ duyệt."): Promise<string> {
    const id = (await viet.taoNhap(tacGia, { tieu_de: tieuDe, nhom: "chia-se", noi_dung_md: md })).id;
    created.bai.push(id);
    await viet.gui(tacGia, id, auditCua(tacGia));
    return id;
  }
  /** Bài đã đăng của học viên (qua giảng viên duyệt). */
  async function daDang(tacGia: ResolvedWebUser, tieuDe?: string, md?: string): Promise<string> {
    const id = await choDuyet(tacGia, tieuDe, md);
    await duyet.duyet(giangVien, id, {}, auditCua(giangVien));
    return id;
  }
  const docDuoc = async (slug: string) => (await codeOf(() => doc.getBai(nguoiDoc, slug))) === null;

  beforeAll(async () => {
    db = new Client({ connectionString: fixtureUrl });
    await db.connect();
    prisma = new PrismaClient({ datasources: { db: { url: apiUrl } } });
    const prismaService = prisma as never;
    const access = new ThuVienAccessService(prismaService);
    const config = { get: () => undefined } as never;
    const vietRepo = new ThuVienVietRepository(prismaService);
    viet = new ThuVienVietService(access, vietRepo, prismaService, fakeStorage, new AuditWriterService(), config, new ThuVienKhoService(), thongBao);
    duyet = new ThuVienDuyetService(access, new ThuVienDuyetRepository(prismaService), vietRepo, prismaService, fakeStorage, new AuditWriterService(), new ThuVienKhoService(), thongBao);
    doc = new ThuVienService(access, new ThuVienRepository(prismaService), fakeStorage, prismaService, new AuditWriterService());
    courseId = (await q<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Khoá duyệt bài') RETURNING id", [`tv3-course-${suffix}`]))[0]!.id;
    versionId = (await q<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'TV3 v1') RETURNING id", [courseId, `tv3-${suffix}`]))[0]!.id;
    giangVien = asUser(await user("giang-vien"), ["trainer"]);
    mentor = asUser(await user("mentor"), ["mentor"]);
    quanTri = asUser(await user("quan-tri"), ["academic_admin"]);
  });

  // Mỗi test một học viên và một người đọc mới: trần 10 lần gửi/ngày của học viên không dồn qua các test.
  let soTest = 0;
  beforeEach(async () => {
    soTest += 1;
    hocVien = await enrolled(`hoc-vien-${soTest}`, "active");
    nguoiDoc = await enrolled(`nguoi-doc-${soTest}`, "completed");
  });

  afterAll(async () => {
    await q("DELETE FROM lop_hoc.knowledge_documents WHERE bai_viet_id = ANY($1::bigint[])", [created.bai]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.bai_viet_anh WHERE bai_viet_id = ANY($1::bigint[])", [created.bai]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.bai_viet WHERE id = ANY($1::bigint[])", [created.bai]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.enrollments WHERE id = ANY($1::bigint[])", [created.enrollments]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.cohorts WHERE id = ANY($1::bigint[])", [created.cohorts]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [versionId]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.courses WHERE id = $1", [courseId]).catch(() => undefined);
    for (const id of created.users) await q("DELETE FROM he_thong.nguoi_dung WHERE id = $1", [id]).catch(() => undefined);
    await db.end();
    await prisma.$disconnect();
  });

  describe("bảng quyền (DR §4)", () => {
    it("học viên không duyệt, từ chối, gỡ, xem hàng chờ hay đổi cờ — kể cả gọi thẳng service", async () => {
      const id = await choDuyet(hocVien);
      expect(await codeOf(() => duyet.duyet(hocVien, id, {}, auditCua(hocVien)))).toBe("FORBIDDEN");
      expect(await codeOf(() => duyet.tuChoi(hocVien, id, { ly_do: "Không đạt yêu cầu" }, auditCua(hocVien)))).toBe("FORBIDDEN");
      expect(await codeOf(() => duyet.go(hocVien, id, { ly_do: "Không còn phù hợp" }, auditCua(hocVien)))).toBe("FORBIDDEN");
      expect(await codeOf(() => duyet.choDuyet(hocVien))).toBe("FORBIDDEN");
      expect(await codeOf(() => duyet.chiTietChoDuyet(hocVien, id))).toBe("FORBIDDEN");
      expect(await codeOf(() => duyet.capNhatQuanTri(hocVien, id, { ghim: true }, auditCua(hocVien)))).toBe("FORBIDDEN");
      expect((await bai(id)).trang_thai).toBe("cho_duyet");
    });

    it("giảng viên và mentor duyệt được nhưng không đổi cờ quản trị", async () => {
      const id = await daDang(hocVien);
      for (const staff of [giangVien, mentor]) {
        expect(await codeOf(() => duyet.capNhatQuanTri(staff, id, { ghim: true }, auditCua(staff)))).toBe("FORBIDDEN");
      }
      const id2 = await choDuyet(hocVien);
      await expect(duyet.duyet(mentor, id2, {}, auditCua(mentor))).resolves.toMatchObject({ trang_thai: "da_dang" });
    });

    it.each(["pending", "withdrawn", "refunded", "suspended", null])("ghi danh %s ⇒ THU_VIEN_KHONG_CO_QUYEN ở route duyệt và hàng chờ", async (status) => {
      const u = await enrolled(`khong-quyen-${status ?? "chua"}`, status);
      const id = await choDuyet(hocVien);
      expect(await codeOf(() => duyet.duyet(u, id, {}, auditCua(u)))).toBe("THU_VIEN_KHONG_CO_QUYEN");
      expect(await codeOf(() => duyet.choDuyet(u))).toBe("THU_VIEN_KHONG_CO_QUYEN");
    });
  });

  describe("duyệt bài mới (H11)", () => {
    it("cho_duyet ⇒ da_dang: ghi người duyệt, giờ đăng, slug; bài hiện ra ở route đọc chỉ sau khi duyệt", async () => {
      const tieuDe = `Bài được duyệt ${suffix}`;
      const id = await choDuyet(hocVien, tieuDe);
      const slugTruoc = String((await bai(id)).slug);
      expect(await docDuoc(slugTruoc)).toBe(false);

      const kq = await duyet.duyet(giangVien, id, {}, auditCua(giangVien));
      expect(kq).toMatchObject({ id, trang_thai: "da_dang" });
      const row = await bai(id);
      expect(row.trang_thai).toBe("da_dang");
      expect(String(row.duyet_boi)).toBe(giangVien.userId);
      expect(row.duyet_luc).not.toBeNull();
      expect(row.dang_luc).not.toBeNull();
      expect(await docDuoc(String(row.slug))).toBe(true);
      expect(await kiemAudit("web.thu_vien.bai_duyet", id)).toBe(1);
    });

    it("người duyệt đổi nhóm cùng lúc", async () => {
      const id = await choDuyet(hocVien);
      await duyet.duyet(giangVien, id, { nhom: "ky-thuat" }, auditCua(giangVien));
      expect((await bai(id)).nhom).toBe("ky-thuat");
    });

    it("duyệt bài đã đăng không có bản sửa, bài nháp, bài đã gỡ ⇒ 409; bài không tồn tại ⇒ 404", async () => {
      const dang = await daDang(hocVien);
      expect(await codeOf(() => duyet.duyet(giangVien, dang, {}, auditCua(giangVien)))).toBe("INVALID_STATE_TRANSITION");
      const nhap = (await viet.taoNhap(hocVien, { tieu_de: "Bài còn là nháp thôi", nhom: "chia-se", noi_dung_md: "x" })).id;
      created.bai.push(nhap);
      expect(await codeOf(() => duyet.duyet(giangVien, nhap, {}, auditCua(giangVien)))).toBe("INVALID_STATE_TRANSITION");
      await duyet.go(giangVien, dang, { ly_do: "Không còn phù hợp" }, auditCua(giangVien));
      expect(await codeOf(() => duyet.duyet(giangVien, dang, {}, auditCua(giangVien)))).toBe("INVALID_STATE_TRANSITION");
      expect(await codeOf(() => duyet.duyet(giangVien, "999999999", {}, auditCua(giangVien)))).toBe("NOT_FOUND");
    });

    it("hai người duyệt cùng lúc ⇒ một thành công, một 409; chỉ một dòng audit, người duyệt là người thắng", async () => {
      for (let lan = 0; lan < 5; lan += 1) {
        const id = await choDuyet(hocVien);
        const kq = await Promise.allSettled([duyet.duyet(giangVien, id, {}, auditCua(giangVien)), duyet.duyet(mentor, id, {}, auditCua(mentor))]);
        const thanhCong = kq.filter((k) => k.status === "fulfilled");
        const thatBai = kq.filter((k): k is PromiseRejectedResult => k.status === "rejected");
        expect(thanhCong).toHaveLength(1);
        expect(thatBai).toHaveLength(1);
        expect((thatBai[0]!.reason as HncaException).code).toBe("INVALID_STATE_TRANSITION");
        expect(await kiemAudit("web.thu_vien.bai_duyet", id)).toBe(1);
        const row = await bai(id);
        const nguoiThang = kq[0]!.status === "fulfilled" ? giangVien.userId : mentor.userId;
        expect(String(row.duyet_boi)).toBe(nguoiThang);
      }
    });

    it("duyệt và từ chối cùng lúc ⇒ một thắng, trạng thái cuối khớp đúng một dòng audit", async () => {
      const id = await choDuyet(hocVien);
      const kq = await Promise.allSettled([
        duyet.duyet(giangVien, id, {}, auditCua(giangVien)),
        duyet.tuChoi(mentor, id, { ly_do: "Cần viết lại phần mở đầu" }, auditCua(mentor)),
      ]);
      expect(kq.filter((k) => k.status === "fulfilled")).toHaveLength(1);
      const row = await bai(id);
      const nDuyet = await kiemAudit("web.thu_vien.bai_duyet", id);
      const nTuChoi = await kiemAudit("web.thu_vien.bai_tu_choi", id);
      expect(nDuyet + nTuChoi).toBe(1);
      expect(row.trang_thai).toBe(nDuyet === 1 ? "da_dang" : "tu_choi");
    });
  });

  describe("từ chối (H11)", () => {
    it("bài mới ⇒ tu_choi kèm lý do; tác giả thấy lý do, sửa, gửi lại ⇒ cho_duyet và lý do được xoá", async () => {
      const id = await choDuyet(hocVien);
      await duyet.tuChoi(giangVien, id, { ly_do: "Cần thêm ví dụ thật" }, auditCua(giangVien));
      const row = await bai(id);
      expect(row.trang_thai).toBe("tu_choi");
      expect(row.ly_do_tu_choi).toBe("Cần thêm ví dụ thật");
      expect((await viet.banCuaToi(hocVien, id)).ly_do_tu_choi).toBe("Cần thêm ví dụ thật");
      expect(await docDuoc(String(row.slug))).toBe(false);
      expect(await kiemAudit("web.thu_vien.bai_tu_choi", id)).toBe(1);

      await viet.sua(hocVien, id, { noi_dung_md: "Đã thêm ví dụ thật." }, auditCua(hocVien));
      await viet.gui(hocVien, id, auditCua(hocVien));
      const sau = await bai(id);
      expect(sau.trang_thai).toBe("cho_duyet");
      expect(sau.ly_do_tu_choi).toBeNull();
    });

    it("lý do phải từ 5 đến 500 ký tự (lớp zod); DB giữ CHECK khi lọt qua", async () => {
      expect(lyDoBodySchema.safeParse({ ly_do: "ngắn" }).success).toBe(false);
      expect(lyDoBodySchema.safeParse({ ly_do: "x".repeat(501) }).success).toBe(false);
      expect(lyDoBodySchema.safeParse({ ly_do: "Lý do đủ dài" }).success).toBe(true);
      expect(duyetBodySchema.safeParse({ nhom: "khong-co" }).success).toBe(false);
      expect(adminBaiBodySchema.safeParse({}).success).toBe(false);
      const id = await choDuyet(hocVien);
      await expect(q("UPDATE lop_hoc.bai_viet SET trang_thai = 'tu_choi', ly_do_tu_choi = '  ' WHERE id = $1", [id])).rejects.toThrow(/chk_bai_viet_ly_do_tu_choi/);
    });
  });

  describe("bản sửa của bài đã đăng (H7, H11)", () => {
    it("học viên sửa ⇒ route đọc vẫn trả bản cũ; duyệt ⇒ áp bản sửa, giữ slug; bản sửa biến mất", async () => {
      const id = await daDang(hocVien, `Bài đã đăng cần sửa ${suffix}`, "Bản cũ của bài.");
      const slug = String((await bai(id)).slug);
      await viet.sua(hocVien, id, { tieu_de: "Tiêu đề mới sau khi sửa", noi_dung_md: "Bản mới của bài." }, auditCua(hocVien));
      expect((await doc.getBai(nguoiDoc, slug)).noi_dung_md).toBe("Bản cũ của bài.");
      expect((await bai(id)).ban_sua_md).toBe("Bản mới của bài.");

      const kq = await duyet.duyet(giangVien, id, {}, auditCua(giangVien));
      expect(kq.trang_thai).toBe("da_dang");
      const row = await bai(id);
      expect(row.slug).toBe(slug);
      expect(row.tieu_de).toBe("Tiêu đề mới sau khi sửa");
      expect(row.noi_dung_md).toBe("Bản mới của bài.");
      expect(row.ban_sua_md).toBeNull();
      expect(row.ban_sua_tieu_de).toBeNull();
      expect((await doc.getBai(nguoiDoc, slug)).noi_dung_md).toBe("Bản mới của bài.");
    });

    it("từ chối bản sửa ⇒ giữ bản cũ, xoá bản sửa, lưu lý do cho tác giả; bài vẫn da_dang", async () => {
      const id = await daDang(hocVien, undefined, "Bản đang hiện.");
      const slug = String((await bai(id)).slug);
      await viet.sua(hocVien, id, { noi_dung_md: "Bản sửa không được duyệt." }, auditCua(hocVien));
      await duyet.tuChoi(giangVien, id, { ly_do: "Bản sửa làm mất ý chính" }, auditCua(giangVien));
      const row = await bai(id);
      expect(row.trang_thai).toBe("da_dang");
      expect(row.noi_dung_md).toBe("Bản đang hiện.");
      expect(row.ban_sua_md).toBeNull();
      expect(row.ly_do_tu_choi).toBe("Bản sửa làm mất ý chính");
      expect((await doc.getBai(nguoiDoc, slug)).noi_dung_md).toBe("Bản đang hiện.");
      expect((await viet.banCuaToi(hocVien, id)).ly_do_tu_choi).toBe("Bản sửa làm mất ý chính");
    });
  });

  describe("gỡ bài (H11)", () => {
    it("da_dang ⇒ go kèm lý do: biến khỏi route đọc, cờ Bé Thông tắt; bản sửa đang chờ cũng bỏ", async () => {
      const id = await daDang(hocVien);
      const slug = String((await bai(id)).slug);
      await duyet.capNhatQuanTri(quanTri, id, { cho_be_thong: true }, auditCua(quanTri));
      await viet.sua(hocVien, id, { noi_dung_md: "Bản sửa sẽ bị bỏ khi gỡ." }, auditCua(hocVien));
      await duyet.go(giangVien, id, { ly_do: "Thông tin đã lỗi thời" }, auditCua(giangVien));
      const row = await bai(id);
      expect(row.trang_thai).toBe("go");
      expect(row.ly_do_go).toBe("Thông tin đã lỗi thời");
      expect(row.cho_be_thong).toBe(false);
      expect(row.ban_sua_md).toBeNull();
      expect(await docDuoc(slug)).toBe(false);
      expect(await kiemAudit("web.thu_vien.bai_go", id)).toBe(1);
    });

    it("chỉ bài đã đăng mới gỡ được; gỡ hai lần ⇒ 409", async () => {
      const id = await choDuyet(hocVien);
      expect(await codeOf(() => duyet.go(giangVien, id, { ly_do: "Gỡ nhầm bài" }, auditCua(giangVien)))).toBe("INVALID_STATE_TRANSITION");
      await duyet.duyet(giangVien, id, {}, auditCua(giangVien));
      await duyet.go(giangVien, id, { ly_do: "Thông tin đã lỗi thời" }, auditCua(giangVien));
      expect(await codeOf(() => duyet.go(giangVien, id, { ly_do: "Gỡ lần hai" }, auditCua(giangVien)))).toBe("INVALID_STATE_TRANSITION");
    });
  });

  describe("quản trị cờ (H12)", () => {
    it("bật cờ Bé Thông, ghim, đổi nhóm trên bài đã đăng; ghi audit trước/sau", async () => {
      const id = await daDang(hocVien);
      const kq = await duyet.capNhatQuanTri(quanTri, id, { cho_be_thong: true, ghim: true, nhom: "ky-thuat" }, auditCua(quanTri));
      expect(kq).toMatchObject({ cho_be_thong: true, ghim: true, nhom: "ky-thuat" });
      const log = (await q<{ before_state: Record<string, unknown>; after_state: Record<string, unknown> }>(
        "SELECT before_state, after_state FROM he_thong.audit_logs WHERE action = 'web.thu_vien.bai_doi_co' AND resource_id = $1", [id],
      ))[0]!;
      expect(log.before_state).toMatchObject({ cho_be_thong: false, ghim: false });
      expect(log.after_state).toMatchObject({ cho_be_thong: true, ghim: true, nhom: "ky-thuat" });
    });

    it("bật cờ Bé Thông khi bài chưa đăng ⇒ 409, không đổi gì", async () => {
      const id = await choDuyet(hocVien);
      expect(await codeOf(() => duyet.capNhatQuanTri(quanTri, id, { cho_be_thong: true }, auditCua(quanTri)))).toBe("INVALID_STATE_TRANSITION");
      expect((await bai(id)).cho_be_thong).toBe(false);
      expect(await kiemAudit("web.thu_vien.bai_doi_co", id)).toBe(0);
    });

    it("bài đội: đổi cờ Bé Thông ⇒ 409 THU_VIEN_BAI_NGUON_REPO; ghim và nhóm đổi được; duyệt và từ chối ⇒ 409 cùng mã", async () => {
      const id = (await q<{ id: string }>(
        "INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, nhom, trang_thai, dang_luc, cho_be_thong, repo_path) VALUES ($1, $2, 'Bài đội thử', 'x', 'chia-se', 'da_dang', now(), true, $3) RETURNING id",
        [`bai-doi-${suffix}`, hocVien.userId, `Z9-thu-${suffix}.md`],
      ))[0]!.id;
      created.bai.push(id);
      expect(await codeOf(() => duyet.capNhatQuanTri(quanTri, id, { cho_be_thong: false }, auditCua(quanTri)))).toBe("THU_VIEN_BAI_NGUON_REPO");
      expect(await codeOf(() => duyet.duyet(giangVien, id, {}, auditCua(giangVien)))).toBe("THU_VIEN_BAI_NGUON_REPO");
      expect(await codeOf(() => duyet.tuChoi(giangVien, id, { ly_do: "Không nhận bài đội" }, auditCua(giangVien)))).toBe("THU_VIEN_BAI_NGUON_REPO");
      await expect(duyet.capNhatQuanTri(quanTri, id, { ghim: true, nhom: "ky-thuat" }, auditCua(quanTri))).resolves.toMatchObject({ ghim: true, nhom: "ky-thuat", cho_be_thong: true });
    });

    it("bài đội: gỡ ⇒ 409 THU_VIEN_BAI_NGUON_REPO, bài vẫn đã đăng với cờ Bé Thông, không có dòng audit gỡ", async () => {
      const id = (await q<{ id: string }>(
        "INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, nhom, trang_thai, dang_luc, cho_be_thong, repo_path) VALUES ($1, $2, 'Bài đội gỡ thử', 'x', 'chia-se', 'da_dang', now(), true, $3) RETURNING id",
        [`bai-doi-go-${suffix}`, hocVien.userId, `Z8-go-${suffix}.md`],
      ))[0]!.id;
      created.bai.push(id);
      for (const nguoi of [giangVien, quanTri]) {
        expect(await codeOf(() => duyet.go(nguoi, id, { ly_do: "Gỡ thử bài đội" }, auditCua(nguoi)))).toBe("THU_VIEN_BAI_NGUON_REPO");
      }
      expect(await bai(id)).toMatchObject({ trang_thai: "da_dang", cho_be_thong: true });
      expect(await kiemAudit("web.thu_vien.bai_go", id)).toBe(0);
    });

    it("câu UPDATE gỡ của repository không đụng bài đội (0 dòng), kể cả khi service không chặn trước", async () => {
      const id = (await q<{ id: string }>(
        "INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, nhom, trang_thai, dang_luc, cho_be_thong, repo_path) VALUES ($1, $2, 'Bài đội repo thử', 'x', 'chia-se', 'da_dang', now(), true, $3) RETURNING id",
        [`bai-doi-repo-${suffix}`, hocVien.userId, `Z7-repo-${suffix}.md`],
      ))[0]!.id;
      created.bai.push(id);
      const dongDuLieu = prisma as never;
      const soDong = await prisma.$transaction((tx) => new ThuVienDuyetRepository(dongDuLieu).go(tx as never, BigInt(id), "Gỡ thẳng ở repository"));
      expect(soDong).toBe(0);
      expect(await bai(id)).toMatchObject({ trang_thai: "da_dang", cho_be_thong: true });
    });
  });

  describe("hàng chờ duyệt (H11)", () => {
    it("có bài mới và bài đã đăng có bản sửa, cũ nhất trước; không có nháp, bài đã duyệt, bài đã xoá hay bài đội", async () => {
      const a = await choDuyet(hocVien);
      const b = await daDang(nguoiDoc);
      await viet.sua(nguoiDoc, b, { noi_dung_md: "Bản sửa chờ duyệt." }, auditCua(nguoiDoc));
      const c = await daDang(hocVien);
      const nhap = (await viet.taoNhap(hocVien, { tieu_de: "Một bài nháp riêng", nhom: "chia-se", noi_dung_md: "x" })).id;
      created.bai.push(nhap);

      const ds = await duyet.choDuyet(giangVien);
      const ids = ds.map((x) => x.id);
      expect(ids).toEqual(expect.arrayContaining([a, b]));
      expect(ids).not.toContain(c);
      expect(ids).not.toContain(nhap);
      expect(ds.find((x) => x.id === a)).toMatchObject({ loai: "bai_moi" });
      expect(ds.find((x) => x.id === b)).toMatchObject({ loai: "ban_sua" });
      const mocs = ds.map((x) => x.gui_luc.getTime());
      expect(mocs).toEqual([...mocs].sort((x, y) => x - y));
    });

    it("chi tiết cho người duyệt đọc nguyên bài và bản sửa; bài không nằm trong hàng chờ ⇒ 404", async () => {
      const id = await daDang(hocVien, undefined, "Bản đang hiện.");
      await viet.sua(hocVien, id, { tieu_de: "Tiêu đề bản sửa mới", noi_dung_md: "Nội dung bản sửa." }, auditCua(hocVien));
      const ct = await duyet.chiTietChoDuyet(giangVien, id);
      expect(ct).toMatchObject({ loai: "ban_sua", noi_dung_md: "Bản đang hiện.", tieu_de: "Tiêu đề bản sửa mới" });
      expect(ct.ban_sua).toMatchObject({ noi_dung_md: "Nội dung bản sửa." });
      const nhap = (await viet.taoNhap(hocVien, { tieu_de: "Nháp không vào hàng chờ", nhom: "chia-se", noi_dung_md: "x" })).id;
      created.bai.push(nhap);
      expect(await codeOf(() => duyet.chiTietChoDuyet(giangVien, nhap))).toBe("NOT_FOUND");
    });
  });

  describe("câu gợi ý Hỏi Bé Thông (DC pr5c H5–H6)", () => {
    it("người duyệt thấy câu gợi ý của bài mới trong chi tiết hàng chờ", async () => {
      const id = (await viet.taoNhap(hocVien, { tieu_de: "Bài mới có câu gợi ý", nhom: "chia-se", noi_dung_md: "x", goi_y_hoi_be_thong: "Gợi ý giúp em cách áp dụng." })).id;
      created.bai.push(id);
      await viet.gui(hocVien, id, auditCua(hocVien));
      expect((await duyet.chiTietChoDuyet(giangVien, id)).goi_y_hoi_be_thong).toBe("Gợi ý giúp em cách áp dụng.");
    });

    it("quản trị đổi câu gợi ý của bài đã đăng (rỗng ⇒ NULL), audit có trước/sau; giảng viên ⇒ 403", async () => {
      const id = await daDang(hocVien);
      const kq = await duyet.capNhatQuanTri(quanTri, id, adminBaiBodySchema.parse({ goi_y_hoi_be_thong: "  Câu gợi ý quản trị đặt  " }), auditCua(quanTri));
      expect(kq.goi_y_hoi_be_thong).toBe("Câu gợi ý quản trị đặt");
      expect((await bai(id)).goi_y_hoi_be_thong).toBe("Câu gợi ý quản trị đặt");
      const log = (await q<{ before_state: Record<string, unknown>; after_state: Record<string, unknown> }>(
        "SELECT before_state, after_state FROM he_thong.audit_logs WHERE action = 'web.thu_vien.bai_doi_co' AND resource_id = $1", [id],
      ))[0]!;
      expect(log.before_state).toMatchObject({ goi_y_hoi_be_thong: null });
      expect(log.after_state).toMatchObject({ goi_y_hoi_be_thong: "Câu gợi ý quản trị đặt" });
      await duyet.capNhatQuanTri(quanTri, id, adminBaiBodySchema.parse({ goi_y_hoi_be_thong: "" }), auditCua(quanTri));
      expect((await bai(id)).goi_y_hoi_be_thong).toBeNull();
      expect(await codeOf(() => duyet.capNhatQuanTri(giangVien, id, { goi_y_hoi_be_thong: "x" }, auditCua(giangVien)))).toBe("FORBIDDEN");
      expect(adminBaiBodySchema.safeParse({ goi_y_hoi_be_thong: "a".repeat(301) }).success).toBe(false);
    });

    it("bài đội: đổi câu gợi ý ⇒ 409 THU_VIEN_BAI_NGUON_REPO, cột giữ nguyên", async () => {
      const id = (await q<{ id: string }>(
        "INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, nhom, trang_thai, dang_luc, cho_be_thong, repo_path, goi_y_hoi_be_thong) VALUES ($1, $2, 'Bài đội có gợi ý', 'x', 'chia-se', 'da_dang', now(), true, $3, 'Câu từ kho') RETURNING id",
        [`bai-doi-goi-y-${suffix}`, hocVien.userId, `Z6-goi-y-${suffix}.md`],
      ))[0]!.id;
      created.bai.push(id);
      expect(await codeOf(() => duyet.capNhatQuanTri(quanTri, id, { goi_y_hoi_be_thong: "Câu khác" }, auditCua(quanTri)))).toBe("THU_VIEN_BAI_NGUON_REPO");
      expect((await bai(id)).goi_y_hoi_be_thong).toBe("Câu từ kho");
    });
  });

  describe("audit cùng transaction (H13)", () => {
    it("ghi audit lỗi ⇒ trạng thái bài không đổi", async () => {
      const id = await choDuyet(hocVien);
      const hong = { write: async () => { throw new Error("audit hỏng"); } } as unknown as AuditWriterService;
      const prismaService = prisma as never;
      const dich = new ThuVienDuyetService(new ThuVienAccessService(prismaService), new ThuVienDuyetRepository(prismaService), new ThuVienVietRepository(prismaService), prismaService, fakeStorage, hong, new ThuVienKhoService(), thongBao);
      await expect(dich.duyet(giangVien, id, {}, auditCua(giangVien))).rejects.toThrow("audit hỏng");
      await expect(dich.tuChoi(giangVien, id, { ly_do: "Cần viết lại" }, auditCua(giangVien))).rejects.toThrow("audit hỏng");
      const row = await bai(id);
      expect(row.trang_thai).toBe("cho_duyet");
      expect(row.duyet_boi).toBeNull();
      expect(row.dang_luc).toBeNull();
    });
  });
});
