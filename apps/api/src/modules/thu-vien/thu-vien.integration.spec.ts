import { PrismaClient } from "@prisma/client";
import { Client } from "pg";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { AuditWriterService } from "../audit/audit-writer.service";
import type { AuditContext } from "../audit/audit.types";
import { MCP_TOOLS, type McpCallContext } from "../mcp/mcp-tools.registry";
import { McpService } from "../mcp/mcp.service";
import type { StorageService } from "../storage/storage.service";
import { ThuVienAccessService } from "./thu-vien-access.service";
import { ThuVienRepository } from "./thu-vien.repository";
import { ThuVienService } from "./thu-vien.service";

/**
 * Mục Tài liệu, phần đọc (`.ai/DC-thu-vien-pr1-doc-bai.md` T2): dịch vụ thật, PostgreSQL thật, ghi/đọc bằng quyền thật của
 * `hnca_api_user`; fixture đi qua kết nối chủ sở hữu. R2 là bản giả ký URL dạng `https://signed.test/<key>?ttl=<giây>`.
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

jest.setTimeout(120_000);

const fakeStorage = {
  signDownloadUrl: async (key: string, ttl: number, response?: { contentDisposition: string }) =>
    `https://signed.test/${key}?ttl=${ttl}${response ? `&cd=${encodeURIComponent(response.contentDisposition)}` : ""}`,
} as unknown as StorageService;

const AUDIT: AuditContext = { actorId: null, kenh: "web", ipAddress: null, userAgent: null };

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

describe("Thư viện (đọc) — dịch vụ thật as hnca_api_user", () => {
  let db: Client;
  let prisma: PrismaClient;
  let service: ThuVienService;
  let repository: ThuVienRepository;
  let mcp: McpService;
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const created = { users: [] as string[], bai: [] as string[], sach: [] as string[], cohorts: [] as string[], enrollments: [] as string[] };
  let courseId = "";
  let versionId = "";
  let tacGia: string;
  let nguoiDoc: ResolvedWebUser;
  let sequence = 0;

  async function q<T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<T[]> {
    return (await db.query<T>(text, values)).rows;
  }
  async function user(label: string): Promise<string> {
    const id = (await q<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id", [`tv-${label}-${suffix}@example.test`, `TV ${label}`]))[0]!.id;
    created.users.push(id);
    return id;
  }
  async function enrolledUser(label: string, status: string | null): Promise<ResolvedWebUser> {
    const id = await user(label);
    if (status !== null) {
      const cohortId = (await q<{ id: string }>(
        "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, status) VALUES ($1, $2, $3, $4, current_date, 'in_progress') RETURNING id",
        [courseId, versionId, `TV-${label}-${suffix}`, `Lớp ${label}`],
      ))[0]!.id;
      created.cohorts.push(cohortId);
      const enrollmentId = (await q<{ id: string }>("INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, $3, now()) RETURNING id", [id, cohortId, status]))[0]!.id;
      created.enrollments.push(enrollmentId);
    }
    return asUser(id, ["student"]);
  }
  async function bai(fields: { trangThai?: string; dangLuc?: string | null; ghim?: boolean; xoaMem?: boolean; tieuDe?: string; noiDung?: string; slug?: string; tacGiaId?: string; anhBiaKey?: string | null; repoPath?: string | null; maBai?: string | null } = {}) {
    sequence += 1;
    const slug = fields.slug ?? `tv-${suffix}-${sequence}`;
    const trangThai = fields.trangThai ?? "da_dang";
    const lyDo = trangThai === "tu_choi" ? "Cần sửa" : null;
    const lyDoGo = trangThai === "go" ? "Trùng bài" : null;
    const dangLuc = fields.dangLuc === undefined ? (trangThai === "da_dang" ? new Date().toISOString() : null) : fields.dangLuc;
    const id = (await q<{ id: string }>(
      `INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, trang_thai, ly_do_tu_choi, ly_do_go, dang_luc, ghim, xoa_luc, anh_bia_key, repo_path, ma_bai)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
      [slug, fields.tacGiaId ?? tacGia, fields.tieuDe ?? `Bài số ${sequence} ${suffix}`, fields.noiDung ?? "Nội dung bài", trangThai, lyDo, lyDoGo, dangLuc, fields.ghim ?? false, fields.xoaMem ? new Date() : null, fields.anhBiaKey ?? null, fields.repoPath ?? null, fields.maBai ?? null],
    ))[0]!.id;
    created.bai.push(id);
    return { id, slug };
  }
  async function sach(fields: { hien?: boolean; xoaMem?: boolean; fileKey?: string | null; link?: string | null } = {}) {
    sequence += 1;
    const fileKey = fields.fileKey ?? null;
    const id = (await q<{ id: string }>(
      `INSERT INTO lop_hoc.thu_vien_sach (tieu_de, tac_gia, tom_tat_md, link_chinh_thuc, file_key, file_mime, file_size_bytes, quyen_phat_hanh, quyen_ghi_chu, hien, xoa_luc, tao_boi)
       VALUES ($1, 'Tác giả', 'Tóm tắt', $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [
        `Sách ${sequence} ${suffix}`, fields.link === undefined ? (fileKey === null ? "https://example.com/mua" : null) : fields.link,
        fileKey, fileKey === null ? null : "application/pdf", fileKey === null ? null : 1000,
        fileKey === null ? null : "tac_gia_cho_phep", fileKey === null ? null : "Tác giả đồng ý",
        fields.hien ?? true, fields.xoaMem ? new Date() : null, tacGia,
      ],
    ))[0]!.id;
    created.sach.push(id);
    return id;
  }
  async function slugsOf(page: { items: Array<{ slug: string }> }): Promise<string[]> {
    return page.items.map((item) => item.slug);
  }

  beforeAll(async () => {
    db = new Client({ connectionString: fixtureUrl });
    await db.connect();
    prisma = new PrismaClient({ datasources: { db: { url: apiUrl } } });
    const prismaService = prisma as never;
    repository = new ThuVienRepository(prismaService);
    service = new ThuVienService(new ThuVienAccessService(prismaService), repository, fakeStorage, prismaService, new AuditWriterService());
    mcp = new McpService({} as never, {} as never, {} as never, {} as never, {} as never, {} as never, service, {} as never);

    courseId = (await q<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Khoá thư viện') RETURNING id", [`tv-course-${suffix}`]))[0]!.id;
    versionId = (await q<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'TV v1') RETURNING id", [courseId, `tv-${suffix}`]))[0]!.id;
    tacGia = await user("tac-gia");
    nguoiDoc = await enrolledUser("doc", "active");
  });

  afterAll(async () => {
    const ids = <T>(list: T[]) => list;
    await q("DELETE FROM lop_hoc.binh_luan WHERE bai_viet_id = ANY($1::bigint[])", [ids(created.bai)]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.bai_viet_anh WHERE bai_viet_id = ANY($1::bigint[])", [ids(created.bai)]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.bai_viet_thich WHERE bai_viet_id = ANY($1::bigint[])", [ids(created.bai)]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.theo_doi_tac_gia WHERE tac_gia_id = ANY($1::bigint[])", [ids(created.users)]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.bai_viet WHERE id = ANY($1::bigint[])", [ids(created.bai)]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.thu_vien_sach WHERE id = ANY($1::bigint[])", [ids(created.sach)]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.enrollments WHERE id = ANY($1::bigint[])", [ids(created.enrollments)]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.cohorts WHERE id = ANY($1::bigint[])", [ids(created.cohorts)]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [versionId]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.courses WHERE id = $1", [courseId]).catch(() => undefined);
    // Người có dòng audit (tải sách) không xoá được vì audit_logs bất biến; bỏ qua từng người.
    for (const id of created.users) await q("DELETE FROM he_thong.nguoi_dung WHERE id = $1", [id]).catch(() => undefined);
    await db.end();
    await prisma.$disconnect();
  });

  describe("cổng quyền đọc (H6)", () => {
    const CHO_PHEP = ["active", "completed"];
    const TU_CHOI = ["pending", "withdrawn", "refunded", "suspended"];

    it.each(CHO_PHEP)("ghi danh %s đọc được mọi route", async (status) => {
      const u = await enrolledUser(`ok-${status}`, status);
      await expect(service.listBai(u, {})).resolves.toBeDefined();
      await expect(service.tim(u, "xx")).resolves.toBeDefined();
      await expect(service.listSach(u)).resolves.toBeDefined();
    });

    it.each(TU_CHOI)("ghi danh %s ⇒ THU_VIEN_KHONG_CO_QUYEN (403) ở mọi route", async (status) => {
      const u = await enrolledUser(`no-${status}`, status);
      const b = await bai();
      const s = await sach({ fileKey: "thu-vien/sach/x.pdf" });
      const runs = [
        () => service.listBai(u, {}),
        () => service.getBai(u, b.slug),
        () => service.tim(u, "xx"),
        () => service.getTacGia(u, BigInt(tacGia), undefined),
        () => service.listSach(u),
        () => service.getSach(u, BigInt(s)),
        () => service.taiSach(u, BigInt(s), AUDIT),
      ];
      for (const run of runs) expect(await codeOf(run)).toBe("THU_VIEN_KHONG_CO_QUYEN");
    });

    it("chưa ghi danh lớp nào ⇒ 403; có ghi danh hỏng ở lớp này nhưng active ở lớp khác ⇒ đọc được", async () => {
      const chua = await enrolledUser("chua-ghi-danh", null);
      expect(await codeOf(() => service.listBai(chua, {}))).toBe("THU_VIEN_KHONG_CO_QUYEN");
      const nhieu = await enrolledUser("nhieu-lop", "withdrawn");
      expect(await codeOf(() => service.listBai(nhieu, {}))).toBe("THU_VIEN_KHONG_CO_QUYEN");
      const cohortId = (await q<{ id: string }>(
        "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, status) VALUES ($1, $2, $3, 'Lớp 2', current_date, 'in_progress') RETURNING id",
        [courseId, versionId, `TV-nhieu2-${suffix}`],
      ))[0]!.id;
      created.cohorts.push(cohortId);
      created.enrollments.push((await q<{ id: string }>("INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, 'completed', now()) RETURNING id", [nhieu.userId, cohortId]))[0]!.id);
      await expect(service.listBai(nhieu, {})).resolves.toBeDefined();
    });

    it("coQuyenDoc (cờ `co_quyen_thu_vien` của /me) khớp đúng bảng quyền: active/completed/staff = true, còn lại = false", async () => {
      const access = new ThuVienAccessService(prisma as never);
      for (const status of [...CHO_PHEP, ...TU_CHOI]) {
        const u = await enrolledUser(`cq-${status}`, status);
        expect(await access.coQuyenDoc(u)).toBe(CHO_PHEP.includes(status));
      }
      expect(await access.coQuyenDoc(await enrolledUser("cq-chua", null))).toBe(false);
      expect(await access.coQuyenDoc(asUser(await user("cq-staff"), ["trainer"]))).toBe(true);
    });

    it.each(["trainer", "mentor", "academic_admin", "super_admin"])("%s đọc được không cần ghi danh", async (role) => {
      const u = asUser(await user(`staff-${role}`), [role]);
      await expect(service.listBai(u, {})).resolves.toBeDefined();
      await expect(service.listSach(u)).resolves.toBeDefined();
    });
  });

  describe("chỉ bài da_dang chưa xoá mềm", () => {
    it("nhap, cho_duyet, tu_choi, go, xoá mềm ⇒ không có trong danh sách, tìm kiếm; NOT_FOUND khi mở, kể cả tác giả; cả qua MCP", async () => {
      const marker = `an${Math.random().toString(36).slice(2, 10)}`;
      const hien = await bai({ tieuDe: `Hiện ${marker}` });
      const an = [
        await bai({ trangThai: "nhap", tieuDe: `Nháp ${marker}` }),
        await bai({ trangThai: "cho_duyet", tieuDe: `Chờ ${marker}` }),
        await bai({ trangThai: "tu_choi", tieuDe: `Cần sửa ${marker}` }),
        await bai({ trangThai: "go", tieuDe: `Gỡ ${marker}`, dangLuc: new Date().toISOString() }),
        await bai({ xoaMem: true, tieuDe: `Xoá mềm ${marker}` }),
      ];
      const tacGiaStaff = asUser(tacGia, ["trainer"]);
      const list = await slugsOf(await service.listBai(nguoiDoc, { tac_gia: tacGia }));
      expect(list).toContain(hien.slug);
      for (const a of an) expect(list).not.toContain(a.slug);

      const found = (await service.tim(nguoiDoc, marker)).map((item) => item.slug);
      expect(found).toEqual([hien.slug]);

      for (const a of an) {
        expect(await codeOf(() => service.getBai(nguoiDoc, a.slug))).toBe("NOT_FOUND");
        expect(await codeOf(() => service.getBai(tacGiaStaff, a.slug))).toBe("NOT_FOUND");
      }
      await expect(service.getBai(nguoiDoc, hien.slug)).resolves.toMatchObject({ slug: hien.slug });

      // Cùng quy tắc qua MCP: không lộ bài ẩn, kể cả người viết.
      const ctx: McpCallContext = { actor: nguoiDoc, audit: AUDIT };
      const tool = (name: string) => MCP_TOOLS.find((t) => t.name === name)!;
      const call = async (name: string, args: unknown, c: McpCallContext = ctx) => {
        const result = await mcp.callTool(tool(name), args, c);
        return { isError: result.isError === true, body: JSON.parse((result.content[0] as { text: string }).text) as Record<string, unknown> };
      };
      for (const a of an) {
        const r = await call("library_read_article", { slug: a.slug }, { actor: tacGiaStaff, audit: AUDIT });
        expect(r.isError).toBe(true);
        expect((r.body.error as { code: string }).code).toBe("NOT_FOUND");
      }
      const search = await call("library_search", { q: marker });
      expect((search.body as unknown as Array<{ slug: string }>).map((b) => b.slug)).toEqual([hien.slug]);
      const mcpList = await call("library_list", { tac_gia: tacGia });
      const mcpSlugs = (mcpList.body.bai as Array<{ slug: string }>).map((b) => b.slug);
      expect(mcpSlugs).toContain(hien.slug);
      for (const a of an) expect(mcpSlugs).not.toContain(a.slug);
    });
  });

  describe("phân trang", () => {
    it("25 bài, 3 bài cùng dang_luc vắt qua ranh giới trang ⇒ đủ 25, không lặp; bài ghim đứng đầu", async () => {
      const author = await user("trang");
      const base = Date.parse("2026-03-01T00:00:00Z");
      const micro = (offsetSeconds: number, us = "000000") => `${new Date(base + offsetSeconds * 1000).toISOString().slice(0, 19)}.${us}+00`;
      const expected: string[] = [];
      const ghim = await bai({ tacGiaId: author, ghim: true, dangLuc: micro(-10_000), tieuDe: `Ghim cũ ${suffix}` });
      expected.push(ghim.slug);
      // 24 bài thường, mới nhất trước. Vị trí (tính cả bài ghim) 19, 20, 21 cùng dang_luc, cùng một micro-giây.
      for (let i = 0; i < 24; i += 1) {
        const cungNhau = i >= 17 && i <= 19;
        const dangLuc = cungNhau ? micro(5_000 - 17 * 10, "123456") : micro(5_000 - i * 10, i === 5 ? "000001" : "000000");
        const b = await bai({ tacGiaId: author, dangLuc, tieuDe: `Bài trang ${i} ${suffix}` });
        expected.push(b.slug);
      }
      // Thứ tự đúng: ghim trước; rồi dang_luc giảm dần; bằng nhau thì id giảm dần.
      const idOf = (slug: string) => BigInt(created.bai[created.bai.length - 25 + expected.indexOf(slug)]!);
      const nhom3 = expected.slice(18, 21).sort((a, b) => (idOf(a) < idOf(b) ? 1 : -1));
      const thuTu = [...expected.slice(0, 18), ...nhom3, ...expected.slice(21)];

      const trang1 = await service.listBai(nguoiDoc, { tac_gia: author });
      expect(trang1.items).toHaveLength(20);
      expect(trang1.next_cursor).not.toBeNull();
      expect(trang1.items[0]!.slug).toBe(ghim.slug);
      expect(trang1.items[0]!.ghim).toBe(true);
      const trang2 = await service.listBai(nguoiDoc, { tac_gia: author, cursor: trang1.next_cursor! });
      expect(trang2.items).toHaveLength(5);
      expect(trang2.next_cursor).toBeNull();

      const gop = [...(await slugsOf(trang1)), ...(await slugsOf(trang2))];
      expect(new Set(gop).size).toBe(25);
      expect(gop).toEqual(thuTu);
    });

    it("cursor sai ⇒ VALIDATION_FAILED", async () => {
      for (const cursor of ["khong-phai-cursor", Buffer.from('{"g":2,"d":"x","i":"1"}').toString("base64url"), Buffer.from('{"g":0,"d":"2026-03-01T00:00:00.000000Z","i":"abc"}').toString("base64url"),
        Buffer.from('{"g":0,"d":"2026-13-45T00:00:00.000000Z","i":"1"}').toString("base64url"),
        Buffer.from('{"g":0,"d":"2026-02-30T00:00:00.000000Z","i":"1"}').toString("base64url"),
        Buffer.from('{"g":0,"d":"0000-01-01T00:00:00.000000Z","i":"1"}').toString("base64url")]) {
        expect(await codeOf(() => service.listBai(nguoiDoc, { cursor }))).toBe("VALIDATION_FAILED");
      }
    });

    it("lọc theo nhóm", async () => {
      const marker = `nhom${suffix}`;
      const author = await user("nhom");
      await q("INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, trang_thai, dang_luc, nhom) VALUES ($1, $2, 'Bài nhóm A', 'x', 'da_dang', now(), 'buoi-mentor')", [`${marker}-a`, author]);
      await q("INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, trang_thai, dang_luc, nhom) VALUES ($1, $2, 'Bài nhóm B', 'x', 'da_dang', now(), 'ky-thuat')", [`${marker}-b`, author]);
      const page = await service.listBai(nguoiDoc, { tac_gia: author, nhom: "buoi-mentor" });
      expect(await slugsOf(page)).toEqual([`${marker}-a`]);
      created.bai.push(...(await q<{ id: string }>("SELECT id FROM lop_hoc.bai_viet WHERE slug LIKE $1", [`${marker}-%`])).map((r) => r.id));
    });
  });

  describe("tổng quan (cột phải danh sách)", () => {
    async function themBai(tacGiaId: string, nhom: string | null, tuyChon: { trangThai?: string; xoaMem?: boolean } = {}): Promise<void> {
      sequence += 1;
      const trangThai = tuyChon.trangThai ?? "da_dang";
      const id = (await q<{ id: string }>(
        `INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, trang_thai, dang_luc, nhom, xoa_luc, ly_do_tu_choi)
         VALUES ($1, $2, $3, 'x', $4, $5, $6, $7, $8) RETURNING id`,
        [`tv-${suffix}-tq-${sequence}`, tacGiaId, `Tổng quan ${sequence}`, trangThai, trangThai === "da_dang" ? new Date().toISOString() : null, nhom, tuyChon.xoaMem ? new Date() : null, trangThai === "tu_choi" ? "Cần sửa" : null],
      ))[0]!.id;
      created.bai.push(id);
    }
    const soBai = (tq: { nhom: Array<{ nhom: string; so_bai: number }> }, nhom: string) => tq.nhom.find((n) => n.nhom === nhom)?.so_bai ?? 0;

    it("số bài theo nhóm chỉ đếm bài da_dang chưa xoá mềm có nhóm; bài nhap, tu_choi, xoá mềm, không nhóm không tính", async () => {
      const truoc = await service.tongQuan(nguoiDoc);
      const nguoi = await user("tq-nhom");
      await themBai(nguoi, "van-hanh");
      await themBai(nguoi, "van-hanh");
      await themBai(nguoi, "van-hanh");
      await themBai(nguoi, "van-hanh", { trangThai: "nhap" });
      await themBai(nguoi, "van-hanh", { trangThai: "tu_choi" });
      await themBai(nguoi, "van-hanh", { xoaMem: true });
      await themBai(nguoi, null);
      const sau = await service.tongQuan(nguoiDoc);
      expect(soBai(sau, "van-hanh") - soBai(truoc, "van-hanh")).toBe(3);
      expect(sau.nhom.every((n) => n.so_bai > 0)).toBe(true);
      const dem = sau.nhom.map((n) => n.so_bai);
      expect(dem).toEqual([...dem].sort((a, b) => b - a));
    });

    it("tác giả nổi bật: tối đa 3, nhiều bài đăng nhất trước; số bài chỉ tính bài người đọc thấy được", async () => {
      const nhieu = await user("tq-nhieu");
      const ngIt = await user("tq-it");
      for (let i = 0; i < 4; i += 1) await themBai(nhieu, "tra-cuu");
      await themBai(nhieu, "tra-cuu", { trangThai: "nhap" });
      await themBai(ngIt, "tra-cuu");
      const tatCa = await repository.tacGiaNhieuBaiNhat(10_000, BigInt(nguoiDoc.userId));
      const dongNhieu = tatCa.find((r) => r.id.toString() === nhieu);
      expect(dongNhieu?.so_bai).toBe(4);
      expect(tatCa.find((r) => r.id.toString() === ngIt)?.so_bai).toBe(1);
      expect(tatCa.map((r) => r.so_bai)).toEqual([...tatCa.map((r) => r.so_bai)].sort((a, b) => b - a));
      const tq = await service.tongQuan(nguoiDoc);
      expect(tq.tac_gia_noi_bat.length).toBeLessThanOrEqual(3);
      expect(tq.tac_gia_noi_bat.map((t) => ({ id: t.id, so_bai: t.so_bai }))).toEqual(
        tatCa.slice(0, 3).map((r) => ({ id: r.id.toString(), so_bai: r.so_bai })),
      );
    });

    it("cùng cổng quyền đọc: người chưa ghi danh lớp nào ⇒ THU_VIEN_KHONG_CO_QUYEN", async () => {
      const chuaHoc = await enrolledUser("tq-chua", null);
      expect(await codeOf(() => service.tongQuan(chuaHoc))).toBe("THU_VIEN_KHONG_CO_QUYEN");
    });
  });

  describe("tìm kiếm", () => {
    it("q chứa % hoặc _ là chữ thường, không khớp tất cả; tối đa 10 bài", async () => {
      const marker = `tk${Math.random().toString(36).slice(2, 8)}`;
      const phanTram = await bai({ tieuDe: `Giảm ${marker} 100%% chi phí` });
      const gach = await bai({ tieuDe: `Có ${marker} dấu_gạch` });
      const cach = await bai({ tieuDe: `Có ${marker} dấu gạch` });
      const thuong = await bai({ tieuDe: `Bài thường ${marker} abc` });
      const hit = async (text: string) => (await service.tim(nguoiDoc, text)).map((b) => b.slug);

      // `%` và `_` là chữ thường: "100%%" chỉ khớp bài có đúng "100%%"; "dấu_gạch" không khớp "dấu gạch".
      expect(await hit(`${marker} 100%%`)).toEqual([phanTram.slug]);
      expect(await hit("%%")).toContain(phanTram.slug);
      expect(await hit("%%")).not.toContain(thuong.slug);
      expect(await hit(`${marker} dấu_gạch`)).toEqual([gach.slug]);
      expect(await hit(`${marker} dấu gạch`)).toEqual([cach.slug]);
      expect(await hit(marker.toUpperCase())).toHaveLength(4);

      for (let i = 0; i < 12; i += 1) await bai({ tieuDe: `Nhiều ${marker}z bài ${i}` });
      expect(await hit(`${marker}z`)).toHaveLength(10);
    });

    it("tiêu đề khớp đứng trước nội dung khớp", async () => {
      const marker = `th${Math.random().toString(36).slice(2, 8)}`;
      const trongNoiDung = await bai({ tieuDe: `Không liên quan ${suffix}`, noiDung: `Có chữ ${marker} ở thân bài`, dangLuc: new Date(Date.now() + 60_000).toISOString() });
      const trongTieuDe = await bai({ tieuDe: `Tiêu đề ${marker}`, dangLuc: new Date(Date.now() - 60_000).toISOString() });
      expect((await service.tim(nguoiDoc, marker)).map((b) => b.slug)).toEqual([trongTieuDe.slug, trongNoiDung.slug]);
    });
  });

  describe("trang đọc, ảnh, tác giả", () => {
    it("trả câu gợi ý hỏi Bé Thông của bài; bài chưa có câu thì null", async () => {
      const coCau = await bai();
      const khongCau = await bai();
      await q("UPDATE lop_hoc.bai_viet SET goi_y_hoi_be_thong = $2 WHERE id = $1", [coCau.id, "Câu gợi ý của bài này"]);
      expect((await service.getBai(nguoiDoc, coCau.slug)).goi_y_hoi_be_thong).toBe("Câu gợi ý của bài này");
      expect((await service.getBai(nguoiDoc, khongCau.slug)).goi_y_hoi_be_thong).toBeNull();
    });

    it("trả số thích, mình đã thích chưa, ảnh của chính bài với URL ký 5 phút; ảnh bài khác không có URL", async () => {
      const a = await bai({ anhBiaKey: `thu-vien/bia/${suffix}.png`, noiDung: "xem ![x](anh:1)" });
      const khac = await bai();
      const anhA = (await q<{ id: string }>("INSERT INTO lop_hoc.bai_viet_anh (bai_viet_id, r2_key, mime, size_bytes, tao_boi) VALUES ($1, $2, 'image/png', 10, $3) RETURNING id", [a.id, `thu-vien/anh/${suffix}/a.png`, tacGia]))[0]!.id;
      const anhKhac = (await q<{ id: string }>("INSERT INTO lop_hoc.bai_viet_anh (bai_viet_id, r2_key, mime, size_bytes, tao_boi) VALUES ($1, $2, 'image/png', 10, $3) RETURNING id", [khac.id, `thu-vien/anh/${suffix}/khac.png`, tacGia]))[0]!.id;
      await q("UPDATE lop_hoc.bai_viet SET noi_dung_md = $2 WHERE id = $1", [a.id, `Ảnh mình ![a](anh:${anhA}) và ảnh của bài khác ![k](anh:${anhKhac})`]);
      const u2 = await enrolledUser("thich", "active");
      await q("INSERT INTO lop_hoc.bai_viet_thich (bai_viet_id, user_id) VALUES ($1, $2), ($1, $3)", [a.id, u2.userId, nguoiDoc.userId]);
      await q("INSERT INTO lop_hoc.binh_luan (bai_viet_id, user_id, noi_dung) VALUES ($1, $2, 'ok'), ($1, $2, 'đã xoá')", [a.id, u2.userId]);
      await q("UPDATE lop_hoc.binh_luan SET xoa_luc = now() WHERE bai_viet_id = $1 AND noi_dung = 'đã xoá'", [a.id]);

      const detail = await service.getBai(u2, a.slug);
      expect(detail).toMatchObject({ id: a.id, so_thich: 2, da_thich: true, so_binh_luan: 1, anh_bia_url: `https://signed.test/thu-vien/bia/${suffix}.png?ttl=300` });
      expect(detail.anh).toEqual([{ id: anhA, url: `https://signed.test/thu-vien/anh/${suffix}/a.png?ttl=300` }]);
      expect(detail.anh.map((x) => x.id)).not.toContain(anhKhac);
      expect(detail.tac_gia).toMatchObject({ id: tacGia, ho_ten: "TV tac-gia" });
      const chuaThich = await enrolledUser("chua-thich", "active");
      expect((await service.getBai(chuaThich, a.slug)).da_thich).toBe(false);
      // Danh sách mang ảnh bìa ký, null khi không có.
      const list = (await service.listBai(chuaThich, { tac_gia: tacGia })).items;
      expect(list.find((i) => i.slug === a.slug)?.anh_bia_url).toContain("ttl=300");
      expect(list.find((i) => i.slug === khac.slug)?.anh_bia_url).toBeNull();
    });

    it("ma_bai (082): bài mang mã A8B/F10/A3 ⇒ đúng mã, bài không mã ⇒ null, ở danh sách, tìm kiếm, trang tác giả và chi tiết; không lộ repo_path", async () => {
      const author = await user("ma-bai");
      const marker = `mb${Math.random().toString(36).slice(2, 10)}`;
      const a8b = await bai({ tacGiaId: author, tieuDe: `Đội A8B ${marker}`, maBai: "A8B" });
      const f10 = await bai({ tacGiaId: author, tieuDe: `Đội F10 ${marker}`, maBai: "F10" });
      const a3 = await bai({ tacGiaId: author, tieuDe: `Đội A3 ${marker}`, repoPath: `A3-${marker}.md`, maBai: "A3" });
      const nguoiViet = await bai({ tacGiaId: author, tieuDe: `Người viết ${marker}` });
      const mongDoi = new Map([[a8b.slug, "A8B"], [f10.slug, "F10"], [a3.slug, "A3"], [nguoiViet.slug, null]]);

      const khongLoRepoPath = (value: unknown) => {
        expect(JSON.stringify(value)).not.toContain("repo_path");
        expect(JSON.stringify(value)).not.toContain(marker + ".md");
      };
      const maTheoSlug = (items: Array<{ slug: string; ma_bai: string | null }>) =>
        new Map(items.filter((i) => mongDoi.has(i.slug)).map((i) => [i.slug, i.ma_bai]));

      const list = await service.listBai(nguoiDoc, { tac_gia: author });
      expect(maTheoSlug(list.items)).toEqual(mongDoi);
      khongLoRepoPath(list);

      const timThay = await service.tim(nguoiDoc, marker);
      expect(maTheoSlug(timThay)).toEqual(mongDoi);
      khongLoRepoPath(timThay);

      const trangTacGia = await service.getTacGia(nguoiDoc, BigInt(author), undefined);
      expect(maTheoSlug(trangTacGia.bai)).toEqual(mongDoi);
      khongLoRepoPath(trangTacGia);

      for (const [slug, ma] of mongDoi) {
        const detail = await service.getBai(nguoiDoc, slug);
        expect(detail.ma_bai).toBe(ma);
        expect(Object.keys(detail)).not.toContain("repo_path");
        khongLoRepoPath(detail);
      }
    });

    it("link ngắn theo mã: mở bài bằng mã viết thường; slug khớp thắng mã; hai bài cùng mã ⇒ bài id nhỏ; bài chưa đăng ⇒ NOT_FOUND", async () => {
      const author = await user("ma-link");
      const ma = () => `Q${Math.floor(Math.random() * 1e9)}`;

      const maRieng = ma();
      const coMa = await bai({ tacGiaId: author, maBai: maRieng });
      expect((await service.getBai(nguoiDoc, maRieng.toLowerCase())).slug).toBe(coMa.slug);

      const maDungSlug = ma();
      await bai({ tacGiaId: author, maBai: maDungSlug });
      const slugGiongMa = await bai({ tacGiaId: author, slug: maDungSlug.toLowerCase() });
      expect((await service.getBai(nguoiDoc, maDungSlug.toLowerCase())).slug).toBe(slugGiongMa.slug);

      const maChung = ma();
      const truoc = await bai({ tacGiaId: author, maBai: maChung });
      await bai({ tacGiaId: author, maBai: maChung });
      expect((await service.getBai(nguoiDoc, maChung.toLowerCase())).slug).toBe(truoc.slug);

      const maNhap = ma();
      await bai({ tacGiaId: author, maBai: maNhap, trangThai: "nhap" });
      expect(await codeOf(() => service.getBai(nguoiDoc, maNhap.toLowerCase()))).toBe("NOT_FOUND");
    });

    it("trang tác giả: giới thiệu, số người theo dõi, bài đã đăng; người chưa đăng bài nào ⇒ NOT_FOUND", async () => {
      const author = await user("tg2");
      await q("UPDATE he_thong.nguoi_dung SET gioi_thieu_ngan = 'Giảng viên mẫu' WHERE id = $1", [author]);
      const b = await bai({ tacGiaId: author });
      await bai({ tacGiaId: author, trangThai: "nhap" });
      const f1 = await user("f1");
      const f2 = await user("f2");
      await q("INSERT INTO lop_hoc.theo_doi_tac_gia (nguoi_theo_doi_id, tac_gia_id) VALUES ($1, $2), ($3, $2)", [f1, author, f2]);
      const page = await service.getTacGia(nguoiDoc, BigInt(author), undefined);
      expect(page.tac_gia).toMatchObject({ id: author, ho_ten: "TV tg2", gioi_thieu_ngan: "Giảng viên mẫu" });
      expect(page.so_nguoi_theo_doi).toBe(2);
      expect(page.bai.map((i) => i.slug)).toEqual([b.slug]);

      const chuaDang = await user("chua-dang");
      expect(await codeOf(() => service.getTacGia(nguoiDoc, BigInt(chuaDang), undefined))).toBe("NOT_FOUND");
      expect(await codeOf(() => service.getTacGia(nguoiDoc, 999_999_999n, undefined))).toBe("NOT_FOUND");
      await q("DELETE FROM lop_hoc.theo_doi_tac_gia WHERE tac_gia_id = $1", [author]);
    });
  });

  describe("sách", () => {
    it("sách ẩn hoặc xoá mềm ⇒ không có trong danh sách, NOT_FOUND khi mở", async () => {
      const hien = await sach();
      const an = await sach({ hien: false });
      const xoa = await sach({ xoaMem: true });
      const ids = (await service.listSach(nguoiDoc)).map((s) => s.id);
      expect(ids).toContain(hien);
      expect(ids).not.toContain(an);
      expect(ids).not.toContain(xoa);
      await expect(service.getSach(nguoiDoc, BigInt(hien))).resolves.toMatchObject({ id: hien, co_file_tai: false, link_chinh_thuc: "https://example.com/mua" });
      for (const id of [an, xoa, "999999999"]) expect(await codeOf(() => service.getSach(nguoiDoc, BigInt(id)))).toBe("NOT_FOUND");
      for (const id of [an, xoa]) expect(await codeOf(() => service.taiSach(nguoiDoc, BigInt(id), AUDIT))).toBe("NOT_FOUND");
    });

    it("không có file_key ⇒ NOT_FOUND và không ghi audit; có file ⇒ link attachment 5 phút và một dòng audit mỗi lần tải", async () => {
      const khongFile = await sach();
      const coFile = await sach({ fileKey: `thu-vien/sach/${suffix}.pdf`, link: null });
      const tai = nguoiDoc;
      const auditCount = async (id: string) =>
        Number((await q<{ n: string }>("SELECT count(*)::text AS n FROM he_thong.audit_logs WHERE action = 'web.thu_vien.sach_tai' AND resource_type = 'thu_vien_sach' AND resource_id = $1", [id]))[0]!.n);

      expect(await codeOf(() => service.taiSach(tai, BigInt(khongFile), { ...AUDIT, actorId: BigInt(tai.userId) }))).toBe("NOT_FOUND");
      expect(await auditCount(khongFile)).toBe(0);

      const ctx: AuditContext = { actorId: BigInt(tai.userId), kenh: "web", ipAddress: "203.0.113.5", userAgent: "jest" };
      const first = await service.taiSach(tai, BigInt(coFile), ctx);
      expect(first.het_han_sau_giay).toBe(300);
      expect(first.url).toContain(`https://signed.test/thu-vien/sach/${suffix}.pdf?ttl=300`);
      expect(decodeURIComponent(first.url)).toContain(`attachment; filename="sach-${coFile}.pdf"`);
      await service.taiSach(tai, BigInt(coFile), ctx);
      expect(await auditCount(coFile)).toBe(2);
      const row = (await q<{ actor_id: string; kenh: string }>("SELECT actor_id::text, kenh FROM he_thong.audit_logs WHERE action = 'web.thu_vien.sach_tai' AND resource_id = $1 ORDER BY id LIMIT 1", [coFile]))[0]!;
      expect(row).toEqual({ actor_id: tai.userId, kenh: "web" });
      expect((await service.getSach(tai, BigInt(coFile))).co_file_tai).toBe(true);
    });
  });

  describe("MCP", () => {
    const tool = (name: string) => MCP_TOOLS.find((t) => t.name === name)!;
    const run = async (name: string, args: unknown, actor: ResolvedWebUser) => {
      const result = await mcp.callTool(tool(name), args, { actor, audit: AUDIT });
      return { isError: result.isError === true, body: JSON.parse((result.content[0] as { text: string }).text) as Record<string, unknown> };
    };

    it("người chưa từng học gọi library_* ⇒ THU_VIEN_KHONG_CO_QUYEN", async () => {
      const u = await enrolledUser("mcp-khong", "pending");
      const b = await bai();
      for (const [name, args] of [["library_list", {}], ["library_read_article", { slug: b.slug }], ["library_search", { q: "xx" }]] as const) {
        const r = await run(name, args, u);
        expect(r.isError).toBe(true);
        expect((r.body.error as { code: string }).code).toBe("THU_VIEN_KHONG_CO_QUYEN");
      }
    });

    it("library_read_article trả đúng {tieu_de, phu_de, nhom, tac_gia, noi_dung_md}; library_list trang đầu kèm sách, trang sau không", async () => {
      const b = await bai({ noiDung: "# Nội dung gốc\n\nDòng 2" });
      const r = await run("library_read_article", { slug: b.slug }, nguoiDoc);
      expect(r.isError).toBe(false);
      expect(Object.keys(r.body).sort()).toEqual(["nhom", "noi_dung_md", "phu_de", "tac_gia", "tieu_de"]);
      expect(r.body.noi_dung_md).toBe("# Nội dung gốc\n\nDòng 2");

      const first = await run("library_list", {}, nguoiDoc);
      expect(first.body).toHaveProperty("sach");
      const next = first.body.next_cursor as string | null;
      if (next !== null) expect((await run("library_list", { cursor: next }, nguoiDoc)).body).not.toHaveProperty("sach");
    });

    it("tool đăng ký đúng ba tên và chỉ đọc", () => {
      const lib = MCP_TOOLS.filter((t) => t.name.startsWith("library_"));
      expect(lib.map((t) => t.name).sort()).toEqual(["library_list", "library_read_article", "library_search"]);
      expect(lib.every((t) => t.readOnly)).toBe(true);
    });
  });
});
