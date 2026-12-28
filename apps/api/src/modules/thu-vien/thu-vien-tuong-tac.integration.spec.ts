import { PrismaClient } from "@prisma/client";
import { Client } from "pg";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { AuditWriterService } from "../audit/audit-writer.service";
import type { StorageService } from "../storage/storage.service";
import { UsersRepository } from "../users/users.repository";
import { UsersService } from "../users/users.service";
import { updateGioiThieuBodySchema } from "../me/dto/update-gioi-thieu.dto";
import { ThuVienAccessService } from "./thu-vien-access.service";
import { ThuVienRepository } from "./thu-vien.repository";
import { ThuVienService } from "./thu-vien.service";
import { ThuVienTuongTacRepository } from "./thu-vien-tuong-tac.repository";
import { ThuVienTuongTacService } from "./thu-vien-tuong-tac.service";
import { OutboxWriterService } from "../events/outbox-writer.service";
import { ThuVienThongBaoService } from "./thu-vien-thong-bao.service";
import { taoBinhLuanBodySchema, suaBinhLuanBodySchema } from "./thu-vien.dto";
import type { AuditContext } from "../audit/audit.types";

/**
 * Mục Tài liệu, phần tương tác (`.ai/DC-thu-vien-pr3-tuong-tac.md` 3a): dịch vụ thật, PostgreSQL thật, ghi bằng quyền thật của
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

const auditCua = (user: ResolvedWebUser): AuditContext => ({ actorId: BigInt(user.userId), kenh: "web", ipAddress: null, userAgent: null });
const nghi = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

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

describe("Thư viện (tương tác) — dịch vụ thật as hnca_api_user", () => {
  let db: Client;
  let prisma: PrismaClient;
  let tuongTac: ThuVienTuongTacService;
  let doc: ThuVienService;
  let repository: ThuVienRepository;
  let users: UsersService;
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const created = { users: [] as string[], bai: [] as string[], cohorts: [] as string[], enrollments: [] as string[] };
  let courseId = "";
  let versionId = "";
  let tacGia: ResolvedWebUser;
  let sequence = 0;

  async function q<T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<T[]> {
    return (await db.query<T>(text, values)).rows;
  }
  async function user(label: string): Promise<string> {
    const id = (await q<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id", [`tt-${label}-${suffix}@example.test`, `TT ${label}`]))[0]!.id;
    created.users.push(id);
    return id;
  }
  /** Học viên có ghi danh `status` (hoặc không có ghi danh khi `null`). */
  async function hocVien(label: string, status: string | null = "active", roles = ["student"]): Promise<ResolvedWebUser> {
    const id = await user(label);
    if (status !== null) {
      const cohortId = (await q<{ id: string }>(
        "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, status) VALUES ($1, $2, $3, $4, current_date, 'in_progress') RETURNING id",
        [courseId, versionId, `TT-${label}-${suffix}`, `Lớp ${label}`],
      ))[0]!.id;
      created.cohorts.push(cohortId);
      created.enrollments.push((await q<{ id: string }>("INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, $3, now()) RETURNING id", [id, cohortId, status]))[0]!.id);
    }
    return asUser(id, roles);
  }
  async function bai(fields: { trangThai?: string; xoaMem?: boolean; tacGiaId?: string; tieuDe?: string } = {}) {
    sequence += 1;
    const trangThai = fields.trangThai ?? "da_dang";
    const id = (await q<{ id: string }>(
      `INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, trang_thai, ly_do_tu_choi, ly_do_go, dang_luc, xoa_luc)
       VALUES ($1, $2, $3, 'Nội dung bài', $4, $5, $6, $7, $8) RETURNING id`,
      [
        `tt-${suffix}-${sequence}`, fields.tacGiaId ?? tacGia.userId, fields.tieuDe ?? `Bài tương tác ${sequence} ${suffix}`, trangThai,
        trangThai === "tu_choi" ? "Cần sửa" : null, trangThai === "go" ? "Trùng bài" : null,
        trangThai === "da_dang" ? new Date().toISOString() : null, fields.xoaMem ? new Date() : null,
      ],
    ))[0]!.id;
    created.bai.push(id);
    return id;
  }
  const dem = async (bang: string, cot: string, id: string) => (await q<{ n: number }>(`SELECT count(*)::int AS n FROM lop_hoc.${bang} WHERE ${cot} = $1`, [id]))[0]!.n;

  beforeAll(async () => {
    db = new Client({ connectionString: fixtureUrl });
    await db.connect();
    prisma = new PrismaClient({ datasources: { db: { url: apiUrl } } });
    const prismaService = prisma as never;
    tuongTac = new ThuVienTuongTacService(new ThuVienAccessService(prismaService), new ThuVienTuongTacRepository(prismaService), prismaService, new AuditWriterService(), thongBao);
    repository = new ThuVienRepository(prismaService);
    doc = new ThuVienService(new ThuVienAccessService(prismaService), repository, fakeStorage, prismaService, new AuditWriterService());
    users = new UsersService(new UsersRepository(prismaService), prismaService);
    courseId = (await q<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Khoá tương tác') RETURNING id", [`tt-course-${suffix}`]))[0]!.id;
    versionId = (await q<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'TT v1') RETURNING id", [courseId, `tt-${suffix}`]))[0]!.id;
    tacGia = await hocVien("tac-gia", "active");
  });

  afterAll(async () => {
    await q("DELETE FROM lop_hoc.binh_luan WHERE bai_viet_id = ANY($1::bigint[])", [created.bai]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.bai_viet_thich WHERE bai_viet_id = ANY($1::bigint[])", [created.bai]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.theo_doi_tac_gia WHERE tac_gia_id = ANY($1::bigint[]) OR nguoi_theo_doi_id = ANY($1::bigint[])", [created.users]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.bai_viet WHERE id = ANY($1::bigint[])", [created.bai]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.enrollments WHERE id = ANY($1::bigint[])", [created.enrollments]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.cohorts WHERE id = ANY($1::bigint[])", [created.cohorts]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [versionId]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.courses WHERE id = $1", [courseId]).catch(() => undefined);
    // Người có dòng audit (xoá bình luận của staff) không xoá được vì audit_logs bất biến; bỏ qua từng người.
    for (const id of created.users) await q("DELETE FROM he_thong.nguoi_dung WHERE id = $1", [id]).catch(() => undefined);
    await db.end();
    await prisma.$disconnect();
  });

  describe("Thích (T1, T2)", () => {
    it("PUT thích ⇒ da_thich true và so_thich đếm đúng; PUT lặp không thêm dòng; DELETE bỏ thích, DELETE lặp vẫn 200", async () => {
      const nguoi = await hocVien("thich-1");
      const b = await bai();
      expect(await tuongTac.thich(nguoi, BigInt(b))).toEqual({ da_thich: true, so_thich: 1 });
      expect(await tuongTac.thich(nguoi, BigInt(b))).toEqual({ da_thich: true, so_thich: 1 });
      expect(await dem("bai_viet_thich", "bai_viet_id", b)).toBe(1);
      expect(await tuongTac.boThich(nguoi, BigInt(b))).toEqual({ da_thich: false, so_thich: 0 });
      expect(await tuongTac.boThich(nguoi, BigInt(b))).toEqual({ da_thich: false, so_thich: 0 });
      expect(await dem("bai_viet_thich", "bai_viet_id", b)).toBe(0);
    });

    it("tám PUT song song của cùng một người (hai tab) ⇒ một dòng, không lỗi; nhiều người cùng bấm ⇒ mỗi người một dòng", async () => {
      const b = await bai();
      const mot = await hocVien("thich-song-song");
      const ketQua = await Promise.all(Array.from({ length: 8 }, () => tuongTac.thich(mot, BigInt(b))));
      for (const r of ketQua) expect(r.da_thich).toBe(true);
      expect(await dem("bai_viet_thich", "bai_viet_id", b)).toBe(1);
      const nhieu = await Promise.all(Array.from({ length: 5 }, (_, i) => hocVien(`thich-nhieu-${i}`)));
      await Promise.all(nhieu.map((u) => tuongTac.thich(u, BigInt(b))));
      expect(await dem("bai_viet_thich", "bai_viet_id", b)).toBe(6);
    });

    it("thích bài của chính mình được; staff cũng thích được", async () => {
      const b = await bai({ tacGiaId: tacGia.userId });
      expect((await tuongTac.thich(tacGia, BigInt(b))).da_thich).toBe(true);
      const gv = await hocVien("thich-gv", null, ["trainer"]);
      expect((await tuongTac.thich(gv, BigInt(b))).so_thich).toBe(2);
    });

    it.each([["nhap"], ["cho_duyet"], ["tu_choi"], ["go"]])("bài %s ⇒ 404, không ghi dòng nào (cả thích lẫn bỏ thích)", async (trangThai) => {
      const nguoi = await hocVien(`thich-404-${trangThai}`);
      const b = await bai({ trangThai });
      expect(await codeOf(() => tuongTac.thich(nguoi, BigInt(b)))).toBe("NOT_FOUND");
      expect(await codeOf(() => tuongTac.boThich(nguoi, BigInt(b)))).toBe("NOT_FOUND");
      expect(await dem("bai_viet_thich", "bai_viet_id", b)).toBe(0);
    });

    it("bài xoá mềm và bài không tồn tại ⇒ 404", async () => {
      const nguoi = await hocVien("thich-xoa-mem");
      const b = await bai({ xoaMem: true });
      expect(await codeOf(() => tuongTac.thich(nguoi, BigInt(b)))).toBe("NOT_FOUND");
      expect(await codeOf(() => tuongTac.thich(nguoi, 999999999999n))).toBe("NOT_FOUND");
      expect(await dem("bai_viet_thich", "bai_viet_id", b)).toBe(0);
    });

    it.each(["pending", "withdrawn", "refunded", "suspended", null])("ghi danh %s ⇒ THU_VIEN_KHONG_CO_QUYEN, không ghi", async (status) => {
      const nguoi = await hocVien(`thich-403-${status}`, status);
      const b = await bai();
      expect(await codeOf(() => tuongTac.thich(nguoi, BigInt(b)))).toBe("THU_VIEN_KHONG_CO_QUYEN");
      expect(await codeOf(() => tuongTac.boThich(nguoi, BigInt(b)))).toBe("THU_VIEN_KHONG_CO_QUYEN");
      expect(await dem("bai_viet_thich", "bai_viet_id", b)).toBe(0);
    });
  });

  describe("Theo dõi tác giả (F1–F4)", () => {
    /** Một tác giả mới có đúng một bài đã đăng. */
    async function tacGiaCoBai(label: string): Promise<ResolvedWebUser> {
      const t = await hocVien(label);
      await bai({ tacGiaId: t.userId });
      return t;
    }

    it("PUT theo dõi ⇒ da_theo_doi true, đếm đúng; PUT lặp và 8 PUT song song ⇒ một dòng, không lỗi; DELETE bỏ, DELETE lặp vẫn 200", async () => {
      const t = await tacGiaCoBai("td-tac-gia");
      const nguoi = await hocVien("td-nguoi-1");
      expect(await tuongTac.theoDoi(nguoi, BigInt(t.userId))).toEqual({ da_theo_doi: true, so_nguoi_theo_doi: 1 });
      expect(await tuongTac.theoDoi(nguoi, BigInt(t.userId))).toEqual({ da_theo_doi: true, so_nguoi_theo_doi: 1 });
      const hai = await hocVien("td-nguoi-2");
      await Promise.all(Array.from({ length: 8 }, () => tuongTac.theoDoi(hai, BigInt(t.userId))));
      expect(await dem("theo_doi_tac_gia", "tac_gia_id", t.userId)).toBe(2);
      expect(await tuongTac.boTheoDoi(nguoi, BigInt(t.userId))).toEqual({ da_theo_doi: false, so_nguoi_theo_doi: 1 });
      expect(await tuongTac.boTheoDoi(nguoi, BigInt(t.userId))).toEqual({ da_theo_doi: false, so_nguoi_theo_doi: 1 });
    });

    it("tự theo dõi mình ⇒ 400 VALIDATION_FAILED, không ghi dòng nào", async () => {
      const t = await tacGiaCoBai("td-tu-theo");
      expect(await codeOf(() => tuongTac.theoDoi(t, BigInt(t.userId)))).toBe("VALIDATION_FAILED");
      expect(await dem("theo_doi_tac_gia", "tac_gia_id", t.userId)).toBe(0);
    });

    it("tác giả chưa có bài đọc được (chỉ nháp, đã gỡ, xoá mềm) hoặc không tồn tại ⇒ 404, không ghi", async () => {
      const nguoi = await hocVien("td-404");
      for (const trangThai of ["nhap", "cho_duyet", "tu_choi", "go"]) {
        const t = await hocVien(`td-404-${trangThai}`);
        await bai({ tacGiaId: t.userId, trangThai });
        expect(await codeOf(() => tuongTac.theoDoi(nguoi, BigInt(t.userId)))).toBe("NOT_FOUND");
        expect(await dem("theo_doi_tac_gia", "tac_gia_id", t.userId)).toBe(0);
      }
      const xoaMem = await hocVien("td-404-xoa-mem");
      await bai({ tacGiaId: xoaMem.userId, xoaMem: true });
      expect(await codeOf(() => tuongTac.theoDoi(nguoi, BigInt(xoaMem.userId)))).toBe("NOT_FOUND");
      expect(await codeOf(() => tuongTac.theoDoi(nguoi, 999999999999n))).toBe("NOT_FOUND");
    });

    it.each(["pending", "withdrawn", "refunded", "suspended", null])("ghi danh %s ⇒ THU_VIEN_KHONG_CO_QUYEN", async (status) => {
      const t = await tacGiaCoBai(`td-403-tg-${status}`);
      const nguoi = await hocVien(`td-403-${status}`, status);
      expect(await codeOf(() => tuongTac.theoDoi(nguoi, BigInt(t.userId)))).toBe("THU_VIEN_KHONG_CO_QUYEN");
      expect(await codeOf(() => tuongTac.boTheoDoi(nguoi, BigInt(t.userId)))).toBe("THU_VIEN_KHONG_CO_QUYEN");
      expect(await dem("theo_doi_tac_gia", "tac_gia_id", t.userId)).toBe(0);
    });

    it("bỏ theo dõi vẫn được khi tác giả không còn bài nào đọc được", async () => {
      const t = await hocVien("td-het-bai");
      const b = await bai({ tacGiaId: t.userId });
      const nguoi = await hocVien("td-het-bai-nguoi");
      await tuongTac.theoDoi(nguoi, BigInt(t.userId));
      await q("UPDATE lop_hoc.bai_viet SET trang_thai = 'go', ly_do_go = 'Gỡ' WHERE id = $1", [b]);
      expect(await tuongTac.boTheoDoi(nguoi, BigInt(t.userId))).toEqual({ da_theo_doi: false, so_nguoi_theo_doi: 0 });
    });

    it("GET tac-gia/:id có da_theo_doi (theo người xem) cạnh so_nguoi_theo_doi; GET bai/:slug có tac_gia.da_theo_doi", async () => {
      const t = await hocVien("td-doc-tg");
      const b = await bai({ tacGiaId: t.userId });
      const slug = (await q<{ slug: string }>("SELECT slug FROM lop_hoc.bai_viet WHERE id = $1", [b]))[0]!.slug;
      const theo = await hocVien("td-doc-theo");
      const khong = await hocVien("td-doc-khong");
      await tuongTac.theoDoi(theo, BigInt(t.userId));

      const trangTheo = await doc.getTacGia(theo, BigInt(t.userId), undefined);
      expect(trangTheo).toMatchObject({ so_nguoi_theo_doi: 1, da_theo_doi: true });
      expect(await doc.getTacGia(khong, BigInt(t.userId), undefined)).toMatchObject({ so_nguoi_theo_doi: 1, da_theo_doi: false });
      expect((await doc.getBai(theo, slug)).tac_gia.da_theo_doi).toBe(true);
      expect((await doc.getBai(khong, slug)).tac_gia.da_theo_doi).toBe(false);
      expect((await doc.getBai(t, slug)).tac_gia.da_theo_doi).toBe(false);
    });

    it("GET bai?dang_theo_doi=1 chỉ trả bài của tác giả đang theo dõi; không theo ai ⇒ rỗng", async () => {
      const a = await tacGiaCoBai("td-ds-a");
      const b = await tacGiaCoBai("td-ds-b");
      const c = await tacGiaCoBai("td-ds-c");
      const nguoi = await hocVien("td-ds-nguoi");
      expect((await doc.listBai(nguoi, { dang_theo_doi: "1" })).items).toEqual([]);
      await tuongTac.theoDoi(nguoi, BigInt(a.userId));
      await tuongTac.theoDoi(nguoi, BigInt(c.userId));
      const trang = await doc.listBai(nguoi, { dang_theo_doi: "1" });
      const tacGiaIds = trang.items.map((i) => i.tac_gia.id).sort();
      expect(tacGiaIds).toEqual([a.userId, c.userId].sort());
      expect(tacGiaIds).not.toContain(b.userId);
      // Kết hợp bộ lọc tác giả: chỉ tác giả được chọn VÀ đang theo dõi.
      expect((await doc.listBai(nguoi, { dang_theo_doi: "1", tac_gia: b.userId })).items).toEqual([]);
      expect((await doc.listBai(nguoi, { dang_theo_doi: "1", tac_gia: a.userId })).items).toHaveLength(1);
      // Không có `dang_theo_doi` thì danh sách vẫn đầy đủ.
      expect((await doc.listBai(nguoi, { tac_gia: b.userId })).items).toHaveLength(1);
    });

    it("bài của tác giả đang theo dõi nhưng đã gỡ thì không vào danh sách theo dõi", async () => {
      const t = await hocVien("td-ds-go");
      const b = await bai({ tacGiaId: t.userId });
      const nguoi = await hocVien("td-ds-go-nguoi");
      await tuongTac.theoDoi(nguoi, BigInt(t.userId));
      expect((await doc.listBai(nguoi, { dang_theo_doi: "1" })).items).toHaveLength(1);
      await q("UPDATE lop_hoc.bai_viet SET trang_thai = 'go', ly_do_go = 'Gỡ' WHERE id = $1", [b]);
      expect((await doc.listBai(nguoi, { dang_theo_doi: "1" })).items).toEqual([]);
    });
  });

  describe("Giới thiệu ngắn (F4)", () => {
    it("lưu giá trị đã trim; chuỗi rỗng hoặc null ⇒ null; đọc lại ở trang tác giả", async () => {
      const t = await hocVien("gt-tac-gia");
      await bai({ tacGiaId: t.userId });
      const parse = (v: unknown) => updateGioiThieuBodySchema.parse({ gioi_thieu_ngan: v }).gioi_thieu_ngan;
      expect(await users.capNhatGioiThieuNgan(BigInt(t.userId), parse("  Mentor mảng nội dung  "))).toBe("Mentor mảng nội dung");
      expect((await doc.getTacGia(t, BigInt(t.userId), undefined)).tac_gia.gioi_thieu_ngan).toBe("Mentor mảng nội dung");
      expect(await users.capNhatGioiThieuNgan(BigInt(t.userId), parse("   "))).toBeNull();
      expect((await doc.getTacGia(t, BigInt(t.userId), undefined)).tac_gia.gioi_thieu_ngan).toBeNull();
      expect(parse(null)).toBeNull();
    });

    it("GET /v1/me đọc được giới thiệu đã lưu (kể cả người chưa có bài đã đăng) và null sau khi xoá", async () => {
      const t = await hocVien("gt-me");
      expect((await users.getMeProfile(BigInt(t.userId))).gioiThieuNgan).toBeNull();
      await users.capNhatGioiThieuNgan(BigInt(t.userId), "Chia sẻ về vận hành");
      expect((await users.getMeProfile(BigInt(t.userId))).gioiThieuNgan).toBe("Chia sẻ về vận hành");
      await users.capNhatGioiThieuNgan(BigInt(t.userId), null);
      expect((await users.getMeProfile(BigInt(t.userId))).gioiThieuNgan).toBeNull();
    });

    it("PATCH /v1/me (đọc lại trong transaction) cũng trả gioiThieuNgan", async () => {
      const t = await hocVien("gt-me-patch");
      await users.capNhatGioiThieuNgan(BigInt(t.userId), "Câu giữ nguyên");
      const profile = await users.updateMyProfile(BigInt(t.userId), `09${Date.now().toString().slice(-8)}`, undefined);
      expect(profile.gioiThieuNgan).toBe("Câu giữ nguyên");
    });

    it("schema: tối đa 300 ký tự, bắt buộc có khoá, không nhận trường lạ", () => {
      expect(updateGioiThieuBodySchema.safeParse({ gioi_thieu_ngan: "a".repeat(300) }).success).toBe(true);
      expect(updateGioiThieuBodySchema.safeParse({ gioi_thieu_ngan: "a".repeat(301) }).success).toBe(false);
      expect(updateGioiThieuBodySchema.safeParse({}).success).toBe(false);
      expect(updateGioiThieuBodySchema.safeParse({ gioi_thieu_ngan: "x", ho_ten: "Đổi tên" }).success).toBe(false);
      expect(updateGioiThieuBodySchema.safeParse({ gioi_thieu_ngan: 5 }).success).toBe(false);
    });

    it("người không có quyền đọc Tài liệu không được gọi (cổng ở route /v1/me/gioi-thieu)", async () => {
      const nguoi = await hocVien("gt-403", "withdrawn");
      const access = new ThuVienAccessService(prisma as never);
      expect(await codeOf(() => access.assertCoQuyenDoc(nguoi))).toBe("THU_VIEN_KHONG_CO_QUYEN");
    });
  });

  describe("Tổng quan: tác giả nổi bật kèm theo dõi (cột phải tab Đang theo dõi)", () => {
    it("so_nguoi_theo_doi đếm theo mọi người; dang_theo_doi theo người xem (false ở chính tác giả); so_dang_theo_doi đếm người xem đang theo dõi", async () => {
      const tatCa = await repository.tacGiaNhieuBaiNhat(10_000, 0n);
      const soBaiMax = tatCa[0]?.so_bai ?? 0;
      const a = await hocVien("tq-a");
      const b = await hocVien("tq-b");
      for (let i = 0; i <= soBaiMax; i += 1) await bai({ tacGiaId: a.userId });
      await bai({ tacGiaId: b.userId });
      const nguoiTheo = await hocVien("tq-theo");
      const nguoiKhac = await hocVien("tq-khac");
      await tuongTac.theoDoi(nguoiTheo, BigInt(a.userId));
      await tuongTac.theoDoi(nguoiTheo, BigInt(b.userId));
      await tuongTac.theoDoi(nguoiKhac, BigInt(a.userId));

      const tuNguoiTheo = await doc.tongQuan(nguoiTheo);
      expect(tuNguoiTheo.so_dang_theo_doi).toBe(2);
      expect(tuNguoiTheo.tac_gia_noi_bat[0]).toMatchObject({ id: a.userId, so_nguoi_theo_doi: 2, dang_theo_doi: true });

      const tuNguoiKhac = await doc.tongQuan(nguoiKhac);
      expect(tuNguoiKhac.so_dang_theo_doi).toBe(1);
      expect(tuNguoiKhac.tac_gia_noi_bat[0]).toMatchObject({ id: a.userId, so_nguoi_theo_doi: 2, dang_theo_doi: true });

      const tuTacGia = await doc.tongQuan(a);
      expect(tuTacGia.so_dang_theo_doi).toBe(0);
      expect(tuTacGia.tac_gia_noi_bat[0]).toMatchObject({ id: a.userId, so_nguoi_theo_doi: 2, dang_theo_doi: false });

      const tuNguoiChuaTheo = await doc.tongQuan(await hocVien("tq-chua-theo"));
      expect(tuNguoiChuaTheo.so_dang_theo_doi).toBe(0);
      expect(tuNguoiChuaTheo.tac_gia_noi_bat[0]).toMatchObject({ id: a.userId, dang_theo_doi: false });

      const hang = (await repository.tacGiaNhieuBaiNhat(10_000, BigInt(nguoiTheo.userId))).find((r) => r.id.toString() === b.userId);
      expect(hang).toMatchObject({ so_bai: 1, so_nguoi_theo_doi: 1, dang_theo_doi: true });
    });
  });

  describe("Bình luận (B1–B7)", () => {
    const viet = (nguoi: ResolvedWebUser, baiId: string, noiDung: string, chaId?: string) =>
      tuongTac.taoBinhLuan(nguoi, BigInt(baiId), chaId === undefined ? { noi_dung: noiDung } : { noi_dung: noiDung, cha_id: chaId });
    const danhSach = async (nguoi: ResolvedWebUser, baiId: string, cursor?: string) => tuongTac.listBinhLuan(nguoi, BigInt(baiId), cursor);
    const nguoiXoa = async (id: string) => (await q<{ xoa_luc: Date | null; xoa_boi: string | null }>("SELECT xoa_luc, xoa_boi FROM lop_hoc.binh_luan WHERE id = $1", [id]))[0]!;
    const demAudit = async (id: string) => (await q<{ n: number }>("SELECT count(*)::int AS n FROM he_thong.audit_logs WHERE action = 'web.thu_vien.binh_luan_xoa' AND resource_id = $1", [id]))[0]!.n;
    /** Chèn `n` bình luận gốc của `userId` với `tao_luc` cách nay `phutTruoc` phút (bỏ qua trần: ghi bằng kết nối chủ sở hữu). */
    async function gieo(baiId: string, userId: string, n: number, phutTruoc: number): Promise<void> {
      await q(
        `INSERT INTO lop_hoc.binh_luan (bai_viet_id, user_id, noi_dung, tao_luc)
         SELECT $1, $2, 'gieo ' || g, now() - make_interval(mins => $3::int) - make_interval(secs => g) FROM generate_series(1, $4::int) AS g`,
        [baiId, userId, phutTruoc, n],
      );
    }

    it("viết gốc rồi trả lời: luồng một tầng, cũ trước, nhãn tác giả, cờ cua_toi và xoa_duoc theo người xem", async () => {
      const b = await bai({ tacGiaId: tacGia.userId });
      const an = await hocVien("bl-an");
      const binh = await hocVien("bl-binh");
      const gv = await hocVien("bl-gv", null, ["trainer"]);
      const goc = await viet(an, b, "Bài này hay quá");
      expect(goc).toMatchObject({ cha_id: null, noi_dung: "Bài này hay quá", da_sua: false, da_xoa: false, cua_toi: true, xoa_duoc: true });
      expect(goc.nguoi_viet).toMatchObject({ id: an.userId, ho_ten: "TT bl-an", la_tac_gia_bai: false });
      const traLoi1 = await viet(tacGia, b, "Cảm ơn bạn", goc.id);
      expect(traLoi1.cha_id).toBe(goc.id);
      expect(traLoi1.nguoi_viet?.la_tac_gia_bai).toBe(true);
      const traLoi2 = await viet(binh, b, "Mình cũng thấy vậy", goc.id);
      const goc2 = await viet(binh, b, "Một ý khác");

      const trangBinh = await danhSach(binh, b);
      expect(trangBinh.next_cursor).toBeNull();
      expect(trangBinh.items.map((i) => i.id)).toEqual([goc.id, goc2.id]);
      expect(trangBinh.items[0]!.tra_loi.map((r) => r.id)).toEqual([traLoi1.id, traLoi2.id]);
      expect(trangBinh.items[0]).toMatchObject({ cua_toi: false, xoa_duoc: false });
      expect(trangBinh.items[0]!.tra_loi[1]).toMatchObject({ cua_toi: true, xoa_duoc: true });
      expect(trangBinh.items[1]).toMatchObject({ cua_toi: true, xoa_duoc: true, tra_loi: [] });
      // Staff xoá được của bất kỳ ai nhưng không phải của mình.
      const trangGv = await danhSach(gv, b);
      expect(trangGv.items[0]).toMatchObject({ cua_toi: false, xoa_duoc: true });
      expect(trangGv.items[0]!.tra_loi.every((r) => r.xoa_duoc && !r.cua_toi)).toBe(true);
    });

    it("nội dung cắt khoảng trắng đầu cuối, lưu nguyên văn (không HTML hoá); body sai bị schema chặn", async () => {
      const b = await bai();
      const nguoi = await hocVien("bl-noi-dung");
      const dong = await tuongTac.taoBinhLuan(nguoi, BigInt(b), taoBinhLuanBodySchema.parse({ noi_dung: "  <b>đậm</b> & [link](https://example.com)  " }));
      expect(dong.noi_dung).toBe("<b>đậm</b> & [link](https://example.com)");
      expect((await q<{ noi_dung: string }>("SELECT noi_dung FROM lop_hoc.binh_luan WHERE id = $1", [dong.id]))[0]!.noi_dung).toBe("<b>đậm</b> & [link](https://example.com)");
      expect(taoBinhLuanBodySchema.safeParse({ noi_dung: "a".repeat(5000) }).success).toBe(true);
      for (const xau of [{ noi_dung: "" }, { noi_dung: "   " }, { noi_dung: "a".repeat(5001) }, {}, { noi_dung: "x", cha_id: "abc" }, { noi_dung: "x", nguoi_viet: "1" }]) {
        expect(taoBinhLuanBodySchema.safeParse(xau).success).toBe(false);
      }
      // Gọi thẳng service (không qua pipe): vẫn cắt khoảng trắng và không ghi bình luận trắng.
      expect((await viet(nguoi, b, "  khoảng trắng  ")).noi_dung).toBe("khoảng trắng");
      expect(await codeOf(() => viet(nguoi, b, "   "))).toBe("VALIDATION_FAILED");
      expect(await codeOf(() => viet(nguoi, b, "a".repeat(5001)))).toBe("VALIDATION_FAILED");
      expect(suaBinhLuanBodySchema.safeParse({ noi_dung: " " }).success).toBe(false);
      expect(suaBinhLuanBodySchema.safeParse({ noi_dung: "ok", cha_id: "1" }).success).toBe(false);
    });

    it("trả lời một trả lời ⇒ gắn vào gốc của nó, không có tầng ba", async () => {
      const b = await bai();
      const nguoi = await hocVien("bl-tang");
      const goc = await viet(nguoi, b, "gốc");
      const r1 = await viet(nguoi, b, "trả lời 1", goc.id);
      const r2 = await viet(nguoi, b, "trả lời của trả lời", r1.id);
      expect(r2.cha_id).toBe(goc.id);
      const trang = await danhSach(nguoi, b);
      expect(trang.items).toHaveLength(1);
      expect(trang.items[0]!.tra_loi.map((r) => r.id)).toEqual([r1.id, r2.id]);
    });

    it("cha_id của bài khác, không tồn tại, hoặc đã xoá ⇒ 404 và không ghi dòng nào", async () => {
      const b = await bai();
      const khac = await bai();
      const nguoi = await hocVien("bl-cha-sai");
      const gocKhac = await viet(nguoi, khac, "gốc ở bài khác");
      const gocDaXoa = await viet(nguoi, b, "sẽ xoá");
      await tuongTac.xoaBinhLuan(nguoi, BigInt(gocDaXoa.id), auditCua(nguoi));
      const truoc = await dem("binh_luan", "bai_viet_id", b);
      for (const chaId of [gocKhac.id, "999999999999", gocDaXoa.id]) {
        expect(await codeOf(() => viet(nguoi, b, "không được ghi", chaId))).toBe("NOT_FOUND");
      }
      expect(await dem("binh_luan", "bai_viet_id", b)).toBe(truoc);
      expect(await dem("binh_luan", "bai_viet_id", khac)).toBe(1);
    });

    it("trả lời một trả lời mà gốc của nó đã xoá ⇒ 404 (gốc phải chưa xoá)", async () => {
      const b = await bai();
      const nguoi = await hocVien("bl-goc-xoa");
      const goc = await viet(nguoi, b, "gốc");
      const r1 = await viet(nguoi, b, "trả lời", goc.id);
      await tuongTac.xoaBinhLuan(nguoi, BigInt(goc.id), auditCua(nguoi));
      expect(await codeOf(() => viet(nguoi, b, "nối tiếp", r1.id))).toBe("NOT_FOUND");
      expect(await codeOf(() => viet(nguoi, b, "nối tiếp vào gốc", goc.id))).toBe("NOT_FOUND");
    });

    it("sửa: chỉ người viết, bình luận chưa xoá; da_sua bật; học viên khác và staff ⇒ 404 và nội dung không đổi", async () => {
      const b = await bai();
      const an = await hocVien("bl-sua-an");
      const khac = await hocVien("bl-sua-khac");
      const gv = await hocVien("bl-sua-gv", null, ["trainer"]);
      const goc = await viet(an, b, "bản đầu");
      const daSua = await tuongTac.suaBinhLuan(an, BigInt(goc.id), { noi_dung: "bản sửa" });
      expect(daSua).toMatchObject({ noi_dung: "bản sửa", da_sua: true });
      for (const nguoiKhac of [khac, gv, tacGia]) {
        expect(await codeOf(() => tuongTac.suaBinhLuan(nguoiKhac, BigInt(goc.id), { noi_dung: "chiếm quyền" }))).toBe("NOT_FOUND");
      }
      expect((await q<{ noi_dung: string }>("SELECT noi_dung FROM lop_hoc.binh_luan WHERE id = $1", [goc.id]))[0]!.noi_dung).toBe("bản sửa");
      await tuongTac.xoaBinhLuan(an, BigInt(goc.id), auditCua(an));
      expect(await codeOf(() => tuongTac.suaBinhLuan(an, BigInt(goc.id), { noi_dung: "sửa sau khi xoá" }))).toBe("NOT_FOUND");
      expect(await codeOf(() => tuongTac.suaBinhLuan(an, 999999999999n, { noi_dung: "x" }))).toBe("NOT_FOUND");
    });

    it("xoá mềm: người viết xoá của mình; học viên khác ⇒ 404; staff xoá của người khác ⇒ có audit, không chép nội dung; gọi lặp ⇒ 200, không thêm audit", async () => {
      const b = await bai();
      const an = await hocVien("bl-xoa-an");
      const khac = await hocVien("bl-xoa-khac");
      const gv = await hocVien("bl-xoa-gv", null, ["mentor"]);
      const cuaAn = await viet(an, b, "bình luận bí mật của An");
      expect(await codeOf(() => tuongTac.xoaBinhLuan(khac, BigInt(cuaAn.id), auditCua(khac)))).toBe("NOT_FOUND");
      expect((await nguoiXoa(cuaAn.id)).xoa_luc).toBeNull();

      expect(await tuongTac.xoaBinhLuan(gv, BigInt(cuaAn.id), auditCua(gv))).toEqual({ id: cuaAn.id, da_xoa: true });
      const dong = await nguoiXoa(cuaAn.id);
      expect(dong.xoa_luc).not.toBeNull();
      expect(dong.xoa_boi).toBe(gv.userId);
      expect(await demAudit(cuaAn.id)).toBe(1);
      const audit = (await q<{ actor_id: string; after_state: Record<string, unknown>; before_state: unknown; reason: unknown; resource_type: string }>(
        "SELECT actor_id, after_state, before_state, reason, resource_type FROM he_thong.audit_logs WHERE action = 'web.thu_vien.binh_luan_xoa' AND resource_id = $1", [cuaAn.id],
      ))[0]!;
      expect(audit.actor_id).toBe(gv.userId);
      expect(audit.resource_type).toBe("thu_vien_binh_luan");
      expect(audit.after_state).toEqual({ bai_viet_id: b, binh_luan_id: cuaAn.id });
      expect(JSON.stringify(audit)).not.toContain("bí mật");
      // Gọi lặp: bởi staff, bởi người viết ⇒ 200; bởi học viên khác ⇒ vẫn 404; audit không thêm.
      expect(await tuongTac.xoaBinhLuan(gv, BigInt(cuaAn.id), auditCua(gv))).toEqual({ id: cuaAn.id, da_xoa: true });
      expect(await tuongTac.xoaBinhLuan(an, BigInt(cuaAn.id), auditCua(an))).toEqual({ id: cuaAn.id, da_xoa: true });
      expect(await codeOf(() => tuongTac.xoaBinhLuan(khac, BigInt(cuaAn.id), auditCua(khac)))).toBe("NOT_FOUND");
      expect(await demAudit(cuaAn.id)).toBe(1);
    });

    it("người viết xoá của mình và staff xoá bình luận của chính staff ⇒ không có audit", async () => {
      const b = await bai();
      const an = await hocVien("bl-khong-audit");
      const gv = await hocVien("bl-khong-audit-gv", null, ["academic_admin"]);
      const cuaAn = await viet(an, b, "của An");
      const cuaGv = await viet(gv, b, "của giảng viên");
      await tuongTac.xoaBinhLuan(an, BigInt(cuaAn.id), auditCua(an));
      await tuongTac.xoaBinhLuan(gv, BigInt(cuaGv.id), auditCua(gv));
      expect(await demAudit(cuaAn.id)).toBe(0);
      expect(await demAudit(cuaGv.id)).toBe(0);
    });

    it("gốc đã xoá mà còn trả lời ⇒ giữ chỗ (noi_dung và nguoi_viet là null); không còn trả lời chưa xoá ⇒ không trả; trả lời đã xoá không hiện", async () => {
      const b = await bai();
      const an = await hocVien("bl-giu-cho");
      const goc1 = await viet(an, b, "gốc 1 sẽ xoá, còn trả lời");
      const r1 = await viet(an, b, "trả lời giữ lại", goc1.id);
      const r2 = await viet(an, b, "trả lời sẽ xoá", goc1.id);
      const goc2 = await viet(an, b, "gốc 2 sẽ xoá, không trả lời");
      const goc3 = await viet(an, b, "gốc 3 sẽ xoá, trả lời cũng xoá");
      const r3 = await viet(an, b, "trả lời của gốc 3", goc3.id);
      for (const id of [goc1.id, r2.id, goc2.id, goc3.id, r3.id]) await tuongTac.xoaBinhLuan(an, BigInt(id), auditCua(an));

      const trang = await danhSach(an, b);
      expect(trang.items.map((i) => i.id)).toEqual([goc1.id]);
      const giuCho = trang.items[0]!;
      expect(giuCho).toMatchObject({ da_xoa: true, noi_dung: null, nguoi_viet: null, cua_toi: false, xoa_duoc: false });
      expect(giuCho.tra_loi.map((r) => r.id)).toEqual([r1.id]);
      expect(JSON.stringify(trang)).not.toContain("sẽ xoá");
    });

    it("trần 60 bình luận trong 60 phút: bình luận thứ 61 ⇒ 429 THU_VIEN_QUA_SO_BINH_LUAN; đếm cả bình luận đã xoá, không đếm bình luận quá 60 phút", async () => {
      const b = await bai();
      const nguoi = await hocVien("bl-tran");
      await gieo(b, nguoi.userId, 30, 90); // cũ hơn cửa sổ: không tính
      await gieo(b, nguoi.userId, 59, 5);
      await q("UPDATE lop_hoc.binh_luan SET xoa_luc = now(), xoa_boi = user_id WHERE user_id = $1 AND tao_luc > now() - interval '10 minutes' AND noi_dung IN ('gieo 1', 'gieo 2')", [nguoi.userId]);
      await viet(nguoi, b, "bình luận thứ 60"); // 59 trong cửa sổ ⇒ còn một chỗ
      expect(await codeOf(() => viet(nguoi, b, "bình luận thứ 61"))).toBe("THU_VIEN_QUA_SO_BINH_LUAN");
      const khac = await hocVien("bl-tran-khac");
      await expect(viet(khac, b, "người khác vẫn viết được")).resolves.toBeDefined();
      expect((await q<{ n: number }>("SELECT count(*)::int AS n FROM lop_hoc.binh_luan WHERE user_id = $1 AND tao_luc > now() - interval '60 minutes'", [nguoi.userId]))[0]!.n).toBe(60);
    });

    it("năm yêu cầu song song khi còn hai chỗ ⇒ đúng hai thành công, ba bị 429, tổng đúng 60 (khoá advisory nối tiếp việc đếm và ghi)", async () => {
      const b = await bai();
      const nguoi = await hocVien("bl-tran-song-song");
      await gieo(b, nguoi.userId, 58, 5);
      // Kéo dài khoảng giữa "đếm" và "ghi": không có khoá thì cả năm yêu cầu cùng đếm 58 rồi cùng ghi.
      class ChamSauKhiDem extends ThuVienTuongTacRepository {
        override async demBinhLuanTrongCuaSo(...args: Parameters<ThuVienTuongTacRepository["demBinhLuanTrongCuaSo"]>): Promise<number> {
          const n = await super.demBinhLuanTrongCuaSo(...args);
          await nghi(300);
          return n;
        }
      }
      const prismaService = prisma as never;
      const cham = new ThuVienTuongTacService(new ThuVienAccessService(prismaService), new ChamSauKhiDem(prismaService), prismaService, new AuditWriterService(), thongBao);
      const ketQua = await Promise.all(
        Array.from({ length: 5 }, (_, i) => codeOf(() => cham.taoBinhLuan(nguoi, BigInt(b), { noi_dung: `song song ${i}` }))),
      );
      expect(ketQua.filter((c) => c === null)).toHaveLength(2);
      expect(ketQua.filter((c) => c === "THU_VIEN_QUA_SO_BINH_LUAN")).toHaveLength(3);
      expect((await q<{ n: number }>("SELECT count(*)::int AS n FROM lop_hoc.binh_luan WHERE user_id = $1", [nguoi.userId]))[0]!.n).toBe(60);
    });

    it("phân trang: 50 gốc mỗi trang, cũ trước, không lặp không sót; mỗi gốc kèm đủ trả lời; cursor hỏng ⇒ 400", async () => {
      const b = await bai();
      const nguoi = await hocVien("bl-trang");
      await gieo(b, nguoi.userId, 52, 120);
      const gocIds = (await q<{ id: string }>("SELECT id FROM lop_hoc.binh_luan WHERE bai_viet_id = $1 ORDER BY tao_luc, id", [b])).map((r) => r.id);
      // Hai trả lời cho gốc cuối trang 1, một trả lời cho gốc ở trang 2.
      await q("INSERT INTO lop_hoc.binh_luan (bai_viet_id, cha_id, user_id, noi_dung) VALUES ($1, $2, $3, 'tl a'), ($1, $2, $3, 'tl b'), ($1, $4, $3, 'tl c')", [b, gocIds[49], nguoi.userId, gocIds[51]]);
      const trang1 = await danhSach(nguoi, b);
      expect(trang1.items).toHaveLength(50);
      expect(trang1.next_cursor).not.toBeNull();
      expect(trang1.items.map((i) => i.id)).toEqual(gocIds.slice(0, 50));
      expect(trang1.items[49]!.tra_loi).toHaveLength(2);
      const trang2 = await danhSach(nguoi, b, trang1.next_cursor!);
      expect(trang2.items.map((i) => i.id)).toEqual(gocIds.slice(50));
      expect(trang2.next_cursor).toBeNull();
      expect(trang2.items[1]!.tra_loi.map((r) => r.noi_dung)).toEqual(["tl c"]);
      for (const hong of ["khong-phai-cursor", Buffer.from(JSON.stringify({ t: "2026-13-45T00:00:00.000000Z", i: "1" })).toString("base64url")]) {
        expect(await codeOf(() => danhSach(nguoi, b, hong))).toBe("VALIDATION_FAILED");
      }
    });

    it.each([["nhap"], ["cho_duyet"], ["tu_choi"], ["go"]])("bài %s ⇒ 404 ở mọi route bình luận (kể cả staff), không ghi", async (trangThai) => {
      const b = await bai({ trangThai });
      const nguoi = await hocVien(`bl-404-${trangThai}`);
      const gv = await hocVien(`bl-404-gv-${trangThai}`, null, ["super_admin"]);
      // Bình luận có sẵn từ lúc bài còn đăng: sau khi gỡ, sửa/xoá chúng cũng 404.
      const cu = (await q<{ id: string }>("INSERT INTO lop_hoc.binh_luan (bai_viet_id, user_id, noi_dung) VALUES ($1, $2, 'bình luận cũ') RETURNING id", [b, nguoi.userId]))[0]!.id;
      for (const ai of [nguoi, gv]) {
        expect(await codeOf(() => danhSach(ai, b))).toBe("NOT_FOUND");
        expect(await codeOf(() => viet(ai, b, "viết vào bài không đọc được"))).toBe("NOT_FOUND");
        expect(await codeOf(() => tuongTac.suaBinhLuan(ai, BigInt(cu), { noi_dung: "sửa" }))).toBe("NOT_FOUND");
        expect(await codeOf(() => tuongTac.xoaBinhLuan(ai, BigInt(cu), auditCua(ai)))).toBe("NOT_FOUND");
      }
      expect(await dem("binh_luan", "bai_viet_id", b)).toBe(1);
      expect((await nguoiXoa(cu)).xoa_luc).toBeNull();
    });

    it("bài xoá mềm ⇒ 404", async () => {
      const b = await bai({ xoaMem: true });
      const nguoi = await hocVien("bl-404-xoa-mem");
      expect(await codeOf(() => danhSach(nguoi, b))).toBe("NOT_FOUND");
      expect(await codeOf(() => viet(nguoi, b, "x"))).toBe("NOT_FOUND");
    });

    it.each(["pending", "withdrawn", "refunded", "suspended", null])("ghi danh %s ⇒ THU_VIEN_KHONG_CO_QUYEN ở mọi route bình luận", async (status) => {
      const b = await bai();
      const nguoi = await hocVien(`bl-403-${status}`, status);
      const chu = await hocVien(`bl-403-chu-${status}`);
      const dong = await viet(chu, b, "của người khác");
      expect(await codeOf(() => danhSach(nguoi, b))).toBe("THU_VIEN_KHONG_CO_QUYEN");
      expect(await codeOf(() => viet(nguoi, b, "x"))).toBe("THU_VIEN_KHONG_CO_QUYEN");
      expect(await codeOf(() => tuongTac.suaBinhLuan(nguoi, BigInt(dong.id), { noi_dung: "x" }))).toBe("THU_VIEN_KHONG_CO_QUYEN");
      expect(await codeOf(() => tuongTac.xoaBinhLuan(nguoi, BigInt(dong.id), auditCua(nguoi)))).toBe("THU_VIEN_KHONG_CO_QUYEN");
      expect(await dem("binh_luan", "bai_viet_id", b)).toBe(1);
    });
  });
});
