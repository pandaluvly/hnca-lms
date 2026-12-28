import { PrismaClient } from "@prisma/client";
import { Client } from "pg";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { AuditWriterService } from "../audit/audit-writer.service";
import type { AuditContext } from "../audit/audit.types";
import { R2PreconditionFailedError } from "../storage/r2.client";
import type { StorageService } from "../storage/storage.service";
import { ThuVienAccessService } from "./thu-vien-access.service";
import { suaBaiBodySchema, taoBaiBodySchema, type TaoBaiBody } from "./thu-vien-viet.dto";
import { ThuVienKhoService } from "./thu-vien-kho.service";
import { ThuVienVietRepository } from "./thu-vien-viet.repository";
import { ThuVienVietService, THU_VIEN_TOI_DA_LAN_GUI_MOI_NGAY } from "./thu-vien-viet.service";
import { ThuVienRepository } from "./thu-vien.repository";
import { ThuVienService } from "./thu-vien.service";
import { OutboxWriterService } from "../events/outbox-writer.service";
import { ThuVienThongBaoService } from "./thu-vien-thong-bao.service";

/**
 * Mục Tài liệu, phần viết bài (`.ai/DC-thu-vien-pr2-viet-duyet.md` T2): dịch vụ thật, PostgreSQL thật, ghi bằng quyền thật
 * của `hnca_api_user`; fixture đi qua kết nối chủ sở hữu. R2 là bản giả trong bộ nhớ có ETag theo phiên bản.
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

const objects = new Map<string, { bytes: Uint8Array; etag: string; sizeOverride?: number }>();
const commands: string[] = [];
const signCalls: Array<{ key: string; contentType: string; expiresInSeconds?: number }> = [];
let etagSeq = 0;
let afterRead: (() => void) | null = null;
function putObject(key: string, bytes: Uint8Array, sizeOverride?: number): void {
  etagSeq += 1;
  objects.set(key, { bytes, etag: `"v${etagSeq}"`, sizeOverride });
}
class FakePreconditionFailed extends R2PreconditionFailedError {}
const fakeStorage = {
  signUploadUrl: async (key: string, contentType: string, expiresInSeconds?: number) => {
    signCalls.push({ key, contentType, expiresInSeconds });
    return { url: `https://put.test/${encodeURIComponent(key)}`, expiresAt: new Date(Date.now() + (expiresInSeconds ?? 900) * 1000) };
  },
  signDownloadUrl: async (key: string) => `https://get.test/${key}`,
  headObject: async (key: string) => {
    commands.push(`HEAD ${key}`);
    const o = objects.get(key);
    return o ? { sizeBytes: o.sizeOverride ?? o.bytes.length, contentType: null, etag: o.etag } : null;
  },
  readObjectRange: async (key: string, range: { start: number; end: number } | { suffix: number }, ifMatch?: string) => {
    commands.push(`GET ${key}`);
    const o = objects.get(key);
    if (!o) return null;
    if (ifMatch !== undefined && ifMatch !== o.etag) throw new FakePreconditionFailed();
    const out = "suffix" in range ? o.bytes.subarray(Math.max(0, o.bytes.length - range.suffix)) : o.bytes.subarray(range.start, range.end + 1);
    const hook = afterRead;
    afterRead = null;
    hook?.();
    return out;
  },
  copyObjectIfMatch: async (source: string, destination: string, ifMatch: string) => {
    commands.push(`COPY ${source} -> ${destination}`);
    const o = objects.get(source);
    if (!o) return null;
    if (ifMatch !== o.etag) throw new FakePreconditionFailed();
    putObject(destination, o.bytes.slice(), o.sizeOverride);
    return true;
  },
  deleteObjects: async (keys: readonly string[]) => {
    commands.push(`DELETE ${keys.join(",")}`);
    for (const k of keys) objects.delete(k);
    return [...keys];
  },
} as unknown as StorageService;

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
async function detailsOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
    return undefined;
  } catch (error) {
    if (error instanceof HncaException) return error.details;
    throw error;
  }
}

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');

describe("Thư viện (viết bài) — dịch vụ thật as hnca_api_user", () => {
  let db: Client;
  let prisma: PrismaClient;
  let viet: ThuVienVietService;
  let doc: ThuVienService;
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const created = { users: [] as string[], bai: [] as string[], cohorts: [] as string[], enrollments: [] as string[] };
  let courseId = "";
  let versionId = "";
  let hocVien: ResolvedWebUser;
  let giangVien: ResolvedWebUser;
  let nguoiKhac: ResolvedWebUser;

  async function q<T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<T[]> {
    return (await db.query<T>(text, values)).rows;
  }
  async function user(label: string): Promise<string> {
    const id = (await q<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id", [`tv2-${label}-${suffix}@example.test`, `TV2 ${label}`]))[0]!.id;
    created.users.push(id);
    return id;
  }
  async function enrolled(label: string, status: string | null, roles = ["student"]): Promise<ResolvedWebUser> {
    const id = await user(label);
    if (status !== null) {
      const cohortId = (await q<{ id: string }>(
        "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, status) VALUES ($1, $2, $3, $4, current_date, 'in_progress') RETURNING id",
        [courseId, versionId, `TV2-${label}-${suffix}`, `Lớp ${label}`],
      ))[0]!.id;
      created.cohorts.push(cohortId);
      created.enrollments.push((await q<{ id: string }>("INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, $3, now()) RETURNING id", [id, cohortId, status]))[0]!.id);
    }
    return asUser(id, roles);
  }
  const bai = async (id: string) => (await q<Record<string, unknown>>("SELECT * FROM lop_hoc.bai_viet WHERE id = $1", [id]))[0]!;
  const track = (id: string) => {
    created.bai.push(id);
    return id;
  };
  const nhap = async (u: ResolvedWebUser, extra: Partial<{ tieu_de: string; noi_dung_md: string; nhom: TaoBaiBody["nhom"] }> = {}) =>
    track((await viet.taoNhap(u, { tieu_de: extra.tieu_de ?? `Bài thử ${Math.random().toString(36).slice(2, 8)}`, nhom: extra.nhom === undefined ? "chia-se" : extra.nhom, noi_dung_md: extra.noi_dung_md ?? "Nội dung bài thử." })).id);
  const homNay = () => q<{ n: number }>("SELECT count(*)::int AS n FROM he_thong.audit_logs WHERE action = 'web.thu_vien.bai_gui' AND actor_id = ANY($1::bigint[])", [created.users]);

  beforeAll(async () => {
    db = new Client({ connectionString: fixtureUrl });
    await db.connect();
    prisma = new PrismaClient({ datasources: { db: { url: apiUrl } } });
    const prismaService = prisma as never;
    const access = new ThuVienAccessService(prismaService);
    const config = { get: (key: string) => (key === "R2_PUBLIC_BASE_URL" ? "https://anh.example.test" : undefined) } as never;
    viet = new ThuVienVietService(access, new ThuVienVietRepository(prismaService), prismaService, fakeStorage, new AuditWriterService(), config, new ThuVienKhoService(), thongBao);
    doc = new ThuVienService(access, new ThuVienRepository(prismaService), fakeStorage, prismaService, new AuditWriterService());
    courseId = (await q<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Khoá viết bài') RETURNING id", [`tv2-course-${suffix}`]))[0]!.id;
    versionId = (await q<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'TV2 v1') RETURNING id", [courseId, `tv2-${suffix}`]))[0]!.id;
    hocVien = await enrolled("hoc-vien", "active");
    nguoiKhac = await enrolled("nguoi-khac", "completed");
    giangVien = asUser(await user("giang-vien"), ["trainer"]);
  });

  afterAll(async () => {
    await q("DELETE FROM lop_hoc.knowledge_documents WHERE bai_viet_id = ANY($1::bigint[])", [created.bai]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.bai_viet_anh WHERE bai_viet_id = ANY($1::bigint[])", [created.bai]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.binh_luan WHERE bai_viet_id = ANY($1::bigint[])", [created.bai]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.bai_viet_thich WHERE bai_viet_id = ANY($1::bigint[])", [created.bai]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.bai_viet WHERE id = ANY($1::bigint[])", [created.bai]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.enrollments WHERE id = ANY($1::bigint[])", [created.enrollments]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.cohorts WHERE id = ANY($1::bigint[])", [created.cohorts]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [versionId]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.courses WHERE id = $1", [courseId]).catch(() => undefined);
    // Người có dòng audit không xoá được vì audit_logs bất biến; bỏ qua từng người.
    for (const id of created.users) await q("DELETE FROM he_thong.nguoi_dung WHERE id = $1", [id]).catch(() => undefined);
    await db.end();
    await prisma.$disconnect();
  });

  beforeEach(() => {
    objects.clear();
    commands.length = 0;
    signCalls.length = 0;
    afterRead = null;
  });

  describe("cổng quyền (DR §4): chưa từng học ⇒ THU_VIEN_KHONG_CO_QUYEN ở mọi route", () => {
    it.each(["pending", "withdrawn", "refunded", "suspended", null])("ghi danh %s", async (status) => {
      const u = await enrolled(`khong-quyen-${status ?? "chua"}`, status);
      const b = await nhap(hocVien);
      const runs = [
        () => viet.taoNhap(u, { tieu_de: "Bài của người không có quyền", noi_dung_md: "x" }),
        () => viet.sua(u, b, { tieu_de: "Tiêu đề mới của bài" }, auditCua(u)),
        () => viet.gui(u, b, auditCua(u)),
        () => viet.xoaNhap(u, b),
        () => viet.cuaToi(u, {}),
        () => viet.banCuaToi(u, b),
        () => viet.xinUrlAnh(u, b, { mime: "image/png", size_bytes: 10 }),
        () => viet.xacNhanAnh(u, b, "123e4567-e89b-12d3-a456-426614174000.png"),
      ];
      for (const run of runs) expect(await codeOf(run)).toBe("THU_VIEN_KHONG_CO_QUYEN");
    });
  });

  describe("tạo, sửa, gửi, xoá (H6, H7)", () => {
    it("học viên: tạo ⇒ nhap; gửi ⇒ cho_duyet (không bao giờ da_dang); gửi lại ⇒ 409", async () => {
      const id = await nhap(hocVien, { tieu_de: "Cách mình viết đề bài cho AI" });
      expect((await bai(id)).trang_thai).toBe("nhap");
      expect((await bai(id)).slug).toBe("cach-minh-viet-de-bai-cho-ai");
      const sau = await viet.gui(hocVien, id, auditCua(hocVien));
      expect(sau.trang_thai).toBe("cho_duyet");
      const row = await bai(id);
      expect(row.trang_thai).toBe("cho_duyet");
      expect(row.dang_luc).toBeNull();
      expect(row.duyet_boi).toBeNull();
      expect(await codeOf(() => viet.gui(hocVien, id, auditCua(hocVien)))).toBe("INVALID_STATE_TRANSITION");
      expect(await codeOf(() => viet.sua(hocVien, id, { tieu_de: "Tiêu đề khác hẳn" }, auditCua(hocVien)))).toBe("INVALID_STATE_TRANSITION");
      expect(await codeOf(() => viet.xoaNhap(hocVien, id))).toBe("INVALID_STATE_TRANSITION");
    });

    it("giảng viên: gửi ⇒ da_dang thẳng, ghi duyet_boi là chính mình và dang_luc", async () => {
      const id = await nhap(giangVien, { tieu_de: "Bài của giảng viên đăng thẳng" });
      const sau = await viet.gui(giangVien, id, auditCua(giangVien));
      expect(sau.trang_thai).toBe("da_dang");
      const row = await bai(id);
      expect(row.trang_thai).toBe("da_dang");
      expect(String(row.duyet_boi)).toBe(giangVien.userId);
      expect(row.dang_luc).not.toBeNull();
      // Sửa bài mình đang da_dang ⇒ ghi thẳng, không có bản sửa.
      await viet.sua(giangVien, id, { tieu_de: "Bài của giảng viên đã sửa" }, auditCua(giangVien));
      const sua = await bai(id);
      expect(sua.tieu_de).toBe("Bài của giảng viên đã sửa");
      expect(sua.ban_sua_md).toBeNull();
    });

    it("trùng tiêu đề ⇒ slug thêm hậu tố; staff đăng thì slug theo tiêu đề lúc đăng", async () => {
      const tieuDe = `Tiêu đề trùng ${suffix}`;
      const a = await nhap(hocVien, { tieu_de: tieuDe });
      const b = await nhap(nguoiKhac, { tieu_de: tieuDe });
      const slugA = String((await bai(a)).slug);
      expect(String((await bai(b)).slug)).toBe(`${slugA}-2`);
      const g = await nhap(giangVien, { tieu_de: "Tên tạm của bài" });
      await viet.sua(giangVien, g, { tieu_de: "Tên chính thức của bài" }, auditCua(giangVien));
      await viet.gui(giangVien, g, auditCua(giangVien));
      expect(String((await bai(g)).slug)).toBe("ten-chinh-thuc-cua-bai");
    });

    it("gửi cần nhóm và nội dung", async () => {
      const khongNhom = await nhap(hocVien, { nhom: null });
      expect(await codeOf(() => viet.gui(hocVien, khongNhom, auditCua(hocVien)))).toBe("VALIDATION_FAILED");
      const rong = await nhap(hocVien, { noi_dung_md: "   " });
      expect(await codeOf(() => viet.gui(hocVien, rong, auditCua(hocVien)))).toBe("VALIDATION_FAILED");
      expect((await bai(khongNhom)).trang_thai).toBe("nhap");
    });

    it("sửa bài tu_choi giữ trạng thái; gửi lại ⇒ cho_duyet và xoá lý do", async () => {
      const id = await nhap(hocVien);
      await q("UPDATE lop_hoc.bai_viet SET trang_thai = 'tu_choi', ly_do_tu_choi = 'Cần thêm ví dụ' WHERE id = $1", [id]);
      await viet.sua(hocVien, id, { noi_dung_md: "Đã thêm ví dụ." }, auditCua(hocVien));
      expect((await bai(id)).trang_thai).toBe("tu_choi");
      expect((await bai(id)).noi_dung_md).toBe("Đã thêm ví dụ.");
      await viet.gui(hocVien, id, auditCua(hocVien));
      const row = await bai(id);
      expect(row.trang_thai).toBe("cho_duyet");
      expect(row.ly_do_tu_choi).toBeNull();
    });

    it("xoá: chỉ nháp, là xoá mềm; bài đã xoá biến mất khỏi 'bài của tôi' và 404", async () => {
      const id = await nhap(hocVien);
      expect((await viet.cuaToi(hocVien, {})).map((x) => x.id)).toContain(id);
      await viet.xoaNhap(hocVien, id);
      const row = await bai(id);
      expect(row.xoa_luc).not.toBeNull();
      expect(row.trang_thai).toBe("nhap");
      expect((await viet.cuaToi(hocVien, {})).map((x) => x.id)).not.toContain(id);
      expect(await codeOf(() => viet.banCuaToi(hocVien, id))).toBe("NOT_FOUND");
      expect(await codeOf(() => viet.xoaNhap(hocVien, id))).toBe("NOT_FOUND");
      const daGui = await nhap(hocVien);
      await viet.gui(hocVien, daGui, auditCua(hocVien));
      expect(await codeOf(() => viet.xoaNhap(hocVien, daGui))).toBe("INVALID_STATE_TRANSITION");
    });

    it("bài của người khác ⇒ 404 ở mọi route, kể cả staff", async () => {
      const id = await nhap(hocVien);
      for (const nguoi of [nguoiKhac, giangVien]) {
        const runs = [
          () => viet.sua(nguoi, id, { tieu_de: "Tiêu đề của người lạ" }, auditCua(nguoi)),
          () => viet.gui(nguoi, id, auditCua(nguoi)),
          () => viet.xoaNhap(nguoi, id),
          () => viet.banCuaToi(nguoi, id),
          () => viet.xinUrlAnh(nguoi, id, { mime: "image/png", size_bytes: 10 }),
          () => viet.xacNhanAnh(nguoi, id, "123e4567-e89b-12d3-a456-426614174000.png"),
        ];
        for (const run of runs) expect(await codeOf(run)).toBe("NOT_FOUND");
      }
      expect((await viet.cuaToi(nguoiKhac, {})).map((x) => x.id)).not.toContain(id);
    });

    it("bài không tồn tại ⇒ 404", async () => {
      expect(await codeOf(() => viet.banCuaToi(hocVien, "999999999999"))).toBe("NOT_FOUND");
    });

    it("'bài của tôi' lọc theo trạng thái và cho thấy lý do", async () => {
      const u = await enrolled("loc-trang-thai", "active");
      const a = await nhap(u);
      const b = await nhap(u);
      await q("UPDATE lop_hoc.bai_viet SET trang_thai = 'tu_choi', ly_do_tu_choi = 'Sai chính tả nhiều' WHERE id = $1", [b]);
      expect((await viet.cuaToi(u, {})).map((x) => x.id).sort()).toEqual([a, b].sort());
      const chiTuChoi = await viet.cuaToi(u, { trang_thai: "tu_choi" });
      expect(chiTuChoi).toHaveLength(1);
      expect(chiTuChoi[0]).toMatchObject({ id: b, trang_thai: "tu_choi", ly_do_tu_choi: "Sai chính tả nhiều", co_ban_sua: false, la_bai_doi: false });
      expect((await viet.banCuaToi(u, b)).ly_do_tu_choi).toBe("Sai chính tả nhiều");
    });
  });

  describe("'bài của tôi' kèm số thích và số bình luận", () => {
    const dangBai = (id: string) => q("UPDATE lop_hoc.bai_viet SET trang_thai = 'da_dang', dang_luc = now() WHERE id = $1", [id]);
    const thich = async (baiId: string, soNguoi: number, label: string) => {
      for (let i = 0; i < soNguoi; i += 1) {
        await q("INSERT INTO lop_hoc.bai_viet_thich (bai_viet_id, user_id) VALUES ($1, $2)", [baiId, await user(`${label}-${i}`)]);
      }
    };
    const binhLuan = async (baiId: string, nguoiId: string, xoa: boolean) =>
      q("INSERT INTO lop_hoc.binh_luan (bai_viet_id, user_id, noi_dung, xoa_luc) VALUES ($1, $2, 'Bình luận thử', $3)", [baiId, nguoiId, xoa ? new Date() : null]);

    it("so_thich đếm dòng thích; so_binh_luan chỉ đếm bình luận chưa xoá; hai phép đếm không nhân chéo nhau", async () => {
      const u = await enrolled("cua-toi-dem", "active");
      const co = await nhap(u);
      await dangBai(co);
      await thich(co, 3, "cua-toi-thich");
      const nguoiBinhLuan = await user("cua-toi-bl");
      await binhLuan(co, nguoiBinhLuan, false);
      await binhLuan(co, nguoiBinhLuan, false);
      await binhLuan(co, nguoiBinhLuan, true);
      const chua = await nhap(u);

      const rows = await viet.cuaToi(u, {});
      expect(rows.find((x) => x.id === co)).toMatchObject({ trang_thai: "da_dang", so_thich: 3, so_binh_luan: 2 });
      expect(rows.find((x) => x.id === chua)).toMatchObject({ trang_thai: "nhap", so_thich: 0, so_binh_luan: 0 });
    });

    it("số đếm của bài người khác không lọt vào danh sách của mình; số ở danh sách khớp số ở trang tác giả", async () => {
      const u = await enrolled("cua-toi-khop", "active");
      const mot = await nhap(u);
      await dangBai(mot);
      await thich(mot, 2, "cua-toi-khop-t");
      await binhLuan(mot, await user("cua-toi-khop-bl"), false);
      const cuaNguoiKhac = await nhap(nguoiKhac);
      await dangBai(cuaNguoiKhac);
      await thich(cuaNguoiKhac, 4, "cua-toi-khac-t");

      const rows = await viet.cuaToi(u, {});
      expect(rows.map((x) => x.id)).toEqual([mot]);
      const trangTacGia = await doc.getTacGia(u, BigInt(u.userId), undefined);
      expect(trangTacGia.bai.map((x) => ({ so_thich: x.so_thich, so_binh_luan: x.so_binh_luan }))).toEqual(
        rows.map((x) => ({ so_thich: x.so_thich, so_binh_luan: x.so_binh_luan })),
      );
    });
  });

  describe("câu gợi ý Hỏi Bé Thông (DC pr5c H1–H4)", () => {
    const tao = (u: ResolvedWebUser, goiY: unknown) =>
      viet.taoNhap(u, taoBaiBodySchema.parse({ tieu_de: `Bài có câu gợi ý ${Math.random().toString(36).slice(2, 8)}`, nhom: "chia-se", noi_dung_md: "x", goi_y_hoi_be_thong: goiY }));

    it("tạo kèm câu gợi ý (cắt khoảng trắng) ⇒ ghi cột, trả về ở chi tiết của tác giả", async () => {
      const kq = await tao(hocVien, "  Em đang có [danh sách món], gợi ý thực đơn tuần sau.  ");
      const id = track(kq.id);
      expect(kq.goi_y_hoi_be_thong).toBe("Em đang có [danh sách món], gợi ý thực đơn tuần sau.");
      expect((await bai(id)).goi_y_hoi_be_thong).toBe("Em đang có [danh sách món], gợi ý thực đơn tuần sau.");
      expect((await viet.banCuaToi(hocVien, id)).goi_y_hoi_be_thong).toBe("Em đang có [danh sách món], gợi ý thực đơn tuần sau.");
    });

    it("tạo không có câu gợi ý ⇒ NULL; PATCH vắng trường giữ nguyên; PATCH chuỗi rỗng ⇒ NULL", async () => {
      const id = track((await tao(hocVien, undefined)).id);
      expect((await bai(id)).goi_y_hoi_be_thong).toBeNull();
      await viet.sua(hocVien, id, suaBaiBodySchema.parse({ goi_y_hoi_be_thong: "Câu gợi ý mới" }), auditCua(hocVien));
      expect((await bai(id)).goi_y_hoi_be_thong).toBe("Câu gợi ý mới");
      await viet.sua(hocVien, id, suaBaiBodySchema.parse({ tieu_de: "Đổi tiêu đề, giữ câu gợi ý" }), auditCua(hocVien));
      expect((await bai(id)).goi_y_hoi_be_thong).toBe("Câu gợi ý mới");
      const sau = await viet.sua(hocVien, id, suaBaiBodySchema.parse({ goi_y_hoi_be_thong: "   " }), auditCua(hocVien));
      expect(sau.goi_y_hoi_be_thong).toBeNull();
      expect((await bai(id)).goi_y_hoi_be_thong).toBeNull();
    });

    it("trần 300 ký tự sau khi cắt: 300 nhận, 301 bị Zod chặn", () => {
      expect(suaBaiBodySchema.parse({ goi_y_hoi_be_thong: ` ${"a".repeat(300)} ` }).goi_y_hoi_be_thong).toHaveLength(300);
      expect(suaBaiBodySchema.safeParse({ goi_y_hoi_be_thong: "a".repeat(301) }).success).toBe(false);
      expect(taoBaiBodySchema.safeParse({ tieu_de: "Tiêu đề đủ dài", goi_y_hoi_be_thong: "a".repeat(301) }).success).toBe(false);
    });

    it("học viên sửa câu gợi ý của bài đã đăng ⇒ 400, cột không đổi, không tạo bản sửa", async () => {
      const u = await enrolled("goi-y-bai-dang", "active");
      const id = track((await tao(u, "Câu gợi ý lúc đăng")).id);
      await q("UPDATE lop_hoc.bai_viet SET trang_thai = 'da_dang', dang_luc = now() WHERE id = $1", [id]);
      for (const goiY of ["Câu gợi ý khác", null]) {
        expect(await codeOf(() => viet.sua(u, id, suaBaiBodySchema.parse({ goi_y_hoi_be_thong: goiY }), auditCua(u)))).toBe("VALIDATION_FAILED");
      }
      const row = await bai(id);
      expect(row.goi_y_hoi_be_thong).toBe("Câu gợi ý lúc đăng");
      expect(row.ban_sua_md).toBeNull();
    });

    it("giảng viên sửa câu gợi ý của bài mình đã đăng ⇒ ghi thẳng", async () => {
      const id = track((await tao(giangVien, "Câu gợi ý ban đầu")).id);
      await viet.gui(giangVien, id, auditCua(giangVien));
      await viet.sua(giangVien, id, suaBaiBodySchema.parse({ goi_y_hoi_be_thong: "Câu gợi ý đã sửa" }), auditCua(giangVien));
      const row = await bai(id);
      expect(row.goi_y_hoi_be_thong).toBe("Câu gợi ý đã sửa");
      expect(row.ban_sua_md).toBeNull();
    });
  });

  describe("bài đã đăng của học viên: bản sửa (H7)", () => {
    it("route đọc vẫn trả bản cũ tới khi duyệt; tác giả thấy bản sửa", async () => {
      const u = await enrolled("sua-bai-dang", "active");
      const id = await nhap(u, { tieu_de: "Bản gốc của bài", noi_dung_md: "Nội dung gốc" });
      await q("UPDATE lop_hoc.bai_viet SET trang_thai = 'da_dang', dang_luc = now() WHERE id = $1", [id]);
      const slug = String((await bai(id)).slug);

      const sau = await viet.sua(u, id, { tieu_de: "Tiêu đề bản sửa", noi_dung_md: "Nội dung bản sửa" }, auditCua(u));
      expect(sau.trang_thai).toBe("da_dang");
      expect(sau.co_ban_sua).toBe(true);
      expect(sau.ban_sua).toEqual({ tieu_de: "Tiêu đề bản sửa", phu_de: null, noi_dung_md: "Nội dung bản sửa" });

      const docBai = await doc.getBai(nguoiKhac, slug);
      expect(docBai.tieu_de).toBe("Bản gốc của bài");
      expect(docBai.noi_dung_md).toBe("Nội dung gốc");
      const row = await bai(id);
      expect(row.tieu_de).toBe("Bản gốc của bài");
      expect(row.ban_sua_md).toBe("Nội dung bản sửa");

      // Sửa tiếp khi bản sửa đang chờ: gộp vào bản sửa, bản đang hiện vẫn nguyên.
      await viet.sua(u, id, { noi_dung_md: "Nội dung bản sửa lần hai" }, auditCua(u));
      const hai = await viet.banCuaToi(u, id);
      expect(hai.ban_sua).toEqual({ tieu_de: "Tiêu đề bản sửa", phu_de: null, noi_dung_md: "Nội dung bản sửa lần hai" });
      expect((await doc.getBai(nguoiKhac, slug)).noi_dung_md).toBe("Nội dung gốc");
    });

    it("không đổi nhóm của bài đã đăng; lần lưu bản sửa đầu tiên tính một lần gửi, các lần sau thì không", async () => {
      const u = await enrolled("ban-sua-dem", "active");
      const id = await nhap(u);
      await q("UPDATE lop_hoc.bai_viet SET trang_thai = 'da_dang', dang_luc = now() WHERE id = $1", [id]);
      expect(await codeOf(() => viet.sua(u, id, { nhom: "tra-cuu" }, auditCua(u)))).toBe("VALIDATION_FAILED");
      const truoc = (await q<{ n: number }>("SELECT count(*)::int AS n FROM he_thong.audit_logs WHERE action = 'web.thu_vien.bai_gui' AND actor_id = $1", [u.userId]))[0]!.n;
      await viet.sua(u, id, { noi_dung_md: "Lần một" }, auditCua(u));
      await viet.sua(u, id, { noi_dung_md: "Lần hai" }, auditCua(u));
      const sau = (await q<{ n: number }>("SELECT count(*)::int AS n FROM he_thong.audit_logs WHERE action = 'web.thu_vien.bai_gui' AND actor_id = $1", [u.userId]))[0]!.n;
      expect(sau - truoc).toBe(1);
    });

    it("bài go ⇒ không sửa được", async () => {
      const u = await enrolled("sua-bai-go", "active");
      const id = await nhap(u);
      await q("UPDATE lop_hoc.bai_viet SET trang_thai = 'go', ly_do_go = 'Trùng bài' WHERE id = $1", [id]);
      expect(await codeOf(() => viet.sua(u, id, { noi_dung_md: "Sửa bài đã gỡ" }, auditCua(u)))).toBe("INVALID_STATE_TRANSITION");
    });
  });

  describe("bài chưa đăng không lộ cho người khác (route đọc của PR 1 chạy lại)", () => {
    it.each(["nhap", "cho_duyet", "tu_choi", "go"])("%s ⇒ 404 ở getBai, vắng ở danh sách và tìm kiếm", async (trangThai) => {
      const u = await enrolled(`an-${trangThai}`, "active");
      const tieuDe = `Bài ẩn ${trangThai} ${suffix}`;
      const id = await nhap(u, { tieu_de: tieuDe });
      await q("UPDATE lop_hoc.bai_viet SET trang_thai = $2, ly_do_tu_choi = $3, ly_do_go = $4 WHERE id = $1", [id, trangThai, trangThai === "tu_choi" ? "Lý do" : null, trangThai === "go" ? "Lý do" : null]);
      const slug = String((await bai(id)).slug);
      expect(await codeOf(() => doc.getBai(nguoiKhac, slug))).toBe("NOT_FOUND");
      expect(await codeOf(() => doc.getBai(giangVien, slug))).toBe("NOT_FOUND");
      expect((await doc.listBai(nguoiKhac, {})).items.map((x) => x.slug)).not.toContain(slug);
      expect((await doc.tim(nguoiKhac, tieuDe.slice(0, 20))).map((x) => x.slug)).not.toContain(slug);
    });

    it("nháp đã xoá mềm ⇒ 404", async () => {
      const u = await enrolled("an-xoa-mem", "active");
      const id = await nhap(u);
      await viet.xoaNhap(u, id);
      const slug = String((await bai(id)).slug);
      expect(await codeOf(() => doc.getBai(nguoiKhac, slug))).toBe("NOT_FOUND");
    });
  });

  describe("nội dung (H8)", () => {
    const loiVoiDong = async (md: string) => ((await detailsOf(() => viet.taoNhap(hocVien, { tieu_de: "Bài có nội dung nguy hiểm", noi_dung_md: md }))) as { loi: unknown[] } | undefined)?.loi;

    it("<script>, link javascript:, ảnh data: ⇒ VALIDATION_FAILED kèm đúng dòng và loại; không tạo bài", async () => {
      const truoc = (await q<{ n: number }>("SELECT count(*)::int AS n FROM lop_hoc.bai_viet WHERE tac_gia_id = $1", [hocVien.userId]))[0]!.n;
      const md = ["Dòng 1", "", "<script>alert(1)</script>", "", "[bấm](javascript:alert(1))", "", "![x](data:image/png;base64,AAAA)", "", "![y](anh:12345)"].join("\n");
      expect(await codeOf(() => viet.taoNhap(hocVien, { tieu_de: "Bài có nội dung nguy hiểm", noi_dung_md: md }))).toBe("VALIDATION_FAILED");
      expect(await loiVoiDong(md)).toEqual([
        { dong: 3, loai: "html_tho" },
        { dong: 5, loai: "lien_ket_nguy_hiem" },
        { dong: 7, loai: "anh_nguy_hiem" },
        { dong: 9, loai: "anh_khong_hop_le" },
      ]);
      const sau = (await q<{ n: number }>("SELECT count(*)::int AS n FROM lop_hoc.bai_viet WHERE tac_gia_id = $1", [hocVien.userId]))[0]!.n;
      expect(sau).toBe(truoc);
    });

    it("sửa cũng bị kiểm; nội dung cũ của bài giữ nguyên", async () => {
      const id = await nhap(hocVien, { noi_dung_md: "Bản an toàn" });
      expect(await codeOf(() => viet.sua(hocVien, id, { noi_dung_md: "x\n\n<iframe src=y></iframe>" }, auditCua(hocVien)))).toBe("VALIDATION_FAILED");
      expect((await bai(id)).noi_dung_md).toBe("Bản an toàn");
    });

    it("ảnh của bài khác ⇒ anh_khong_hop_le; ảnh của chính bài (đã xác nhận) ⇒ qua", async () => {
      const a = await nhap(hocVien);
      const b = await nhap(hocVien);
      const anhA = await anhDaTai(hocVien, a);
      expect(await codeOf(() => viet.sua(hocVien, b, { noi_dung_md: `![x](anh:${anhA.id})` }, auditCua(hocVien)))).toBe("VALIDATION_FAILED");
      await expect(viet.sua(hocVien, a, { noi_dung_md: `![x](anh:${anhA.id})` }, auditCua(hocVien))).resolves.toBeDefined();
    });

    it("giới hạn độ dài và nhóm: lớp zod chặn trước service, CHECK của DB giữ lại khi lọt qua", async () => {
      const hopLe = { tieu_de: "Tiêu đề hợp lệ", noi_dung_md: "x" };
      expect(taoBaiBodySchema.safeParse(hopLe).success).toBe(true);
      expect(taoBaiBodySchema.safeParse({ ...hopLe, tieu_de: "x".repeat(4) }).success).toBe(false);
      expect(taoBaiBodySchema.safeParse({ ...hopLe, tieu_de: "x".repeat(151) }).success).toBe(false);
      expect(taoBaiBodySchema.safeParse({ ...hopLe, phu_de: "x".repeat(301) }).success).toBe(false);
      expect(taoBaiBodySchema.safeParse({ ...hopLe, noi_dung_md: "x".repeat(200_001) }).success).toBe(false);
      expect(taoBaiBodySchema.safeParse({ ...hopLe, nhom: "khong-co-nhom-nay" }).success).toBe(false);
      expect(suaBaiBodySchema.safeParse({}).success).toBe(false);

      const chenNhomSai = () =>
        q("INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, nhom, noi_dung_md) VALUES ($1, $2, 'Tiêu đề hợp lệ', 'khong-co-nhom-nay', '')", [`nhom-sai-${Date.now()}`, hocVien.userId]);
      await expect(chenNhomSai()).rejects.toThrow(/chk_bai_viet_nhom/);
    });
  });

  describe("ảnh (H10)", () => {
    it("tải đủ hai bước: PUT thẳng khoá cuối (URL sống 5 phút) → HEAD + magic bytes → ghi bai_viet_anh; gọi lại không nhân đôi", async () => {
      const id = await nhap(hocVien);
      const xin = await viet.xinUrlAnh(hocVien, id, { mime: "image/png", size_bytes: PNG.length });
      expect(xin.anh_id).toMatch(/^[0-9a-f-]{36}\.png$/);
      expect(xin.max_size_bytes).toBe(5 * 1024 * 1024);
      expect(signCalls).toEqual([{ key: `thu-vien/anh/${id}/${xin.anh_id}`, contentType: "image/png", expiresInSeconds: 300 }]);
      expect(decodeURIComponent(xin.upload_url)).toBe(`https://put.test/thu-vien/anh/${id}/${xin.anh_id}`);
      expect(Math.round((new Date(xin.expires_at).getTime() - Date.now()) / 1000)).toBeLessThanOrEqual(300);
      expect(Math.round((new Date(xin.expires_at).getTime() - Date.now()) / 1000)).toBeGreaterThan(290);
      putObject(`thu-vien/anh/${id}/${xin.anh_id}`, PNG);

      const xong = await viet.xacNhanAnh(hocVien, id, xin.anh_id);
      expect(xong.url).toBe(`https://get.test/thu-vien/anh/${id}/${xin.anh_id}`);
      const rows = await q("SELECT * FROM lop_hoc.bai_viet_anh WHERE bai_viet_id = $1", [id]);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ r2_key: `thu-vien/anh/${id}/${xin.anh_id}`, mime: "image/png", size_bytes: String(PNG.length), tao_boi: hocVien.userId });
      expect(objects.has(`thu-vien/anh/${id}/${xin.anh_id}`)).toBe(true);
      expect(commands.some((c) => c.startsWith("COPY"))).toBe(false);

      const lai = await viet.xacNhanAnh(hocVien, id, xin.anh_id);
      expect(lai.id).toBe(xong.id);
      expect(await q("SELECT 1 FROM lop_hoc.bai_viet_anh WHERE bai_viet_id = $1", [id])).toHaveLength(1);
      expect((await viet.banCuaToi(hocVien, id)).anh.map((x) => x.id)).toEqual([xong.id]);
    });

    it("sai loại, quá 5 MB, SVG từ học viên ⇒ từ chối ngay khi xin URL, không cấp khoá nào", async () => {
      const id = await nhap(hocVien);
      expect(await codeOf(() => viet.xinUrlAnh(hocVien, id, { mime: "application/pdf", size_bytes: 10 }))).toBe("INVALID_MIME_TYPE");
      expect(await codeOf(() => viet.xinUrlAnh(hocVien, id, { mime: "image/bmp", size_bytes: 10 }))).toBe("INVALID_MIME_TYPE");
      expect(await codeOf(() => viet.xinUrlAnh(hocVien, id, { mime: "image/png", size_bytes: 5 * 1024 * 1024 + 1 }))).toBe("FILE_SIZE_EXCEEDS_LIMIT");
      expect(await codeOf(() => viet.xinUrlAnh(hocVien, id, { mime: "image/svg+xml", size_bytes: 100 }))).toBe("INVALID_MIME_TYPE");
      expect(commands).toEqual([]);
    });

    it("staff được tải SVG", async () => {
      const id = await nhap(giangVien);
      const xin = await viet.xinUrlAnh(giangVien, id, { mime: "image/svg+xml", size_bytes: SVG.length });
      putObject(`thu-vien/anh/${id}/${xin.anh_id}`, SVG);
      const xong = await viet.xacNhanAnh(giangVien, id, xin.anh_id);
      expect((await q<{ mime: string }>("SELECT mime FROM lop_hoc.bai_viet_anh WHERE id = $1", [xong.id]))[0]!.mime).toBe("image/svg+xml");
    });

    it("SVG đưa lên bằng anh_id .svg của học viên ⇒ từ chối ở bước xác nhận", async () => {
      const id = await nhap(hocVien);
      putObject(`thu-vien/anh/${id}/123e4567-e89b-12d3-a456-426614174000.svg`, SVG);
      expect(await codeOf(() => viet.xacNhanAnh(hocVien, id, "123e4567-e89b-12d3-a456-426614174000.svg"))).toBe("INVALID_MIME_TYPE");
      expect(await q("SELECT 1 FROM lop_hoc.bai_viet_anh WHERE bai_viet_id = $1", [id])).toHaveLength(0);
    });

    it("magic bytes không khớp mime ⇒ 422, object tạm bị xoá, không có dòng ảnh", async () => {
      const id = await nhap(hocVien);
      const xin = await viet.xinUrlAnh(hocVien, id, { mime: "image/png", size_bytes: 100 });
      putObject(`thu-vien/anh/${id}/${xin.anh_id}`, new TextEncoder().encode("<html><script>alert(1)</script></html>"));
      expect(await codeOf(() => viet.xacNhanAnh(hocVien, id, xin.anh_id))).toBe("UNPROCESSABLE_ENTITY");
      expect(objects.has(`thu-vien/anh/${id}/${xin.anh_id}`)).toBe(false);
      expect(objects.has(`thu-vien/anh/${id}/${xin.anh_id}`)).toBe(false);
      expect(await q("SELECT 1 FROM lop_hoc.bai_viet_anh WHERE bai_viet_id = $1", [id])).toHaveLength(0);
    });

    it("HEAD báo quá 5 MB hoặc 0 byte ⇒ 422 và object tạm bị xoá", async () => {
      const id = await nhap(hocVien);
      for (const [cho, kich] of [["to", 5 * 1024 * 1024 + 1], ["rong", 0]] as const) {
        const xin = await viet.xinUrlAnh(hocVien, id, { mime: "image/png", size_bytes: 100 });
        putObject(`thu-vien/anh/${id}/${xin.anh_id}`, cho === "rong" ? new Uint8Array() : PNG, kich);
        expect(await codeOf(() => viet.xacNhanAnh(hocVien, id, xin.anh_id))).toBe("UNPROCESSABLE_ENTITY");
        expect(objects.has(`thu-vien/anh/${id}/${xin.anh_id}`)).toBe(false);
      }
    });

    it("chưa tải gì lên ⇒ OBJECT_NOT_FOUND_ON_STORAGE", async () => {
      const id = await nhap(hocVien);
      const xin = await viet.xinUrlAnh(hocVien, id, { mime: "image/png", size_bytes: 100 });
      expect(await codeOf(() => viet.xacNhanAnh(hocVien, id, xin.anh_id))).toBe("OBJECT_NOT_FOUND_ON_STORAGE");
    });

    it("tệp bị ghi đè giữa lúc đọc chữ ký và lúc ghi dòng ảnh ⇒ không ghi dòng ảnh, object bị xoá", async () => {
      const id = await nhap(hocVien);
      const xin = await viet.xinUrlAnh(hocVien, id, { mime: "image/png", size_bytes: 100 });
      const tam = `thu-vien/anh/${id}/${xin.anh_id}`;
      putObject(tam, PNG);
      afterRead = () => putObject(tam, new TextEncoder().encode("<script>alert(1)</script>"));
      expect(await codeOf(() => viet.xacNhanAnh(hocVien, id, xin.anh_id))).toBe("OBJECT_NOT_FOUND_ON_STORAGE");
      expect(objects.has(`thu-vien/anh/${id}/${xin.anh_id}`)).toBe(false);
      expect(await q("SELECT 1 FROM lop_hoc.bai_viet_anh WHERE bai_viet_id = $1", [id])).toHaveLength(0);
    });

    it("anh_id của bài này không dùng được ở bài khác", async () => {
      const a = await nhap(hocVien);
      const b = await nhap(hocVien);
      const xin = await viet.xinUrlAnh(hocVien, a, { mime: "image/png", size_bytes: PNG.length });
      putObject(`thu-vien/anh/${a}/${xin.anh_id}`, PNG);
      expect(await codeOf(() => viet.xacNhanAnh(hocVien, b, xin.anh_id))).toBe("OBJECT_NOT_FOUND_ON_STORAGE");
    });

    it("bài đang chờ duyệt ⇒ không thêm ảnh (409)", async () => {
      const id = await nhap(hocVien);
      await viet.gui(hocVien, id, auditCua(hocVien));
      expect(await codeOf(() => viet.xinUrlAnh(hocVien, id, { mime: "image/png", size_bytes: 10 }))).toBe("INVALID_STATE_TRANSITION");
    });
  });

  describe("ảnh bìa (DC anh-bia A1–A5)", () => {
    const GIF = new TextEncoder().encode("GIF89a\0\0\0\0");
    const JPG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);
    const WEBP = new TextEncoder().encode("RIFF\0\0\0\0WEBP");

    /** Đi đủ ba bước tải ảnh của route thật; trả dòng `bai_viet_anh` đã ghi. */
    async function taiAnh(u: ResolvedWebUser, baiId: string, mime: string, bytes: Uint8Array) {
      const xin = await viet.xinUrlAnh(u, baiId, { mime, size_bytes: bytes.length });
      const khoa = `thu-vien/anh/${baiId}/${xin.anh_id}`;
      putObject(khoa, bytes);
      const xong = await viet.xacNhanAnh(u, baiId, xin.anh_id);
      return { id: xong.id, khoa };
    }
    const bia = (body: unknown) => suaBaiBodySchema.parse(body);
    const khoaBia = async (id: string) => (await bai(id)).anh_bia_key;
    const dangBai = (id: string) => q("UPDATE lop_hoc.bai_viet SET trang_thai = 'da_dang', dang_luc = now() WHERE id = $1", [id]);

    it("đặt ảnh của chính bài (JPG, PNG, WEBP) ⇒ anh_bia_key đúng r2_key; chi tiết trả anh_bia; anh_bia_id một mình là body hợp lệ", async () => {
      const id = await nhap(hocVien);
      for (const [mime, bytes] of [["image/jpeg", JPG], ["image/png", PNG], ["image/webp", WEBP]] as const) {
        const anh = await taiAnh(hocVien, id, mime, bytes);
        const sau = await viet.sua(hocVien, id, bia({ anh_bia_id: anh.id }), auditCua(hocVien));
        expect(await khoaBia(id)).toBe(anh.khoa);
        expect(sau.anh_bia).toEqual({ id: anh.id, url: `https://get.test/${anh.khoa}` });
        expect((await viet.banCuaToi(hocVien, id)).anh_bia).toEqual(sau.anh_bia);
      }
      expect((await viet.banCuaToi(hocVien, id)).anh).toHaveLength(3);
    });

    it("bài đã đăng của giảng viên: đổi ảnh bìa ghi thẳng, danh sách và trang đọc trả anh_bia_url", async () => {
      const id = await nhap(giangVien, { tieu_de: "Bài có ảnh bìa đăng thẳng" });
      await viet.gui(giangVien, id, auditCua(giangVien));
      const anh = await taiAnh(giangVien, id, "image/png", PNG);
      const sau = await viet.sua(giangVien, id, bia({ anh_bia_id: anh.id }), auditCua(giangVien));
      expect(sau.trang_thai).toBe("da_dang");
      expect(sau.ban_sua).toBeNull();
      expect(await khoaBia(id)).toBe(anh.khoa);
      const slug = String((await bai(id)).slug);
      expect((await doc.getBai(nguoiKhac, slug)).anh_bia_url).toBe(`https://get.test/${anh.khoa}`);
      const trongDanhSach = (await doc.listBai(nguoiKhac, {} as never)).items.find((x) => x.slug === slug);
      expect(trongDanhSach?.anh_bia_url).toBe(`https://get.test/${anh.khoa}`);
    });

    it("null ⇒ bỏ ảnh bìa, dòng ảnh và tệp R2 vẫn còn; đặt lại được", async () => {
      const id = await nhap(hocVien);
      const anh = await taiAnh(hocVien, id, "image/png", PNG);
      await viet.sua(hocVien, id, bia({ anh_bia_id: anh.id }), auditCua(hocVien));
      commands.length = 0;
      const sau = await viet.sua(hocVien, id, bia({ anh_bia_id: null }), auditCua(hocVien));
      expect(await khoaBia(id)).toBeNull();
      expect(sau.anh_bia).toBeNull();
      expect(sau.anh).toHaveLength(1);
      expect(objects.has(anh.khoa)).toBe(true);
      expect(commands.filter((c) => c.startsWith("DELETE"))).toEqual([]);
      expect(await q("SELECT 1 FROM lop_hoc.bai_viet_anh WHERE id = $1", [anh.id])).toHaveLength(1);
      await viet.sua(hocVien, id, bia({ anh_bia_id: anh.id }), auditCua(hocVien));
      expect(await khoaBia(id)).toBe(anh.khoa);
    });

    it("trường khác vắng ⇒ giữ ảnh bìa; sửa cùng lúc tiêu đề và ảnh bìa ⇒ cả hai ghi", async () => {
      const id = await nhap(hocVien);
      const anh = await taiAnh(hocVien, id, "image/png", PNG);
      await viet.sua(hocVien, id, bia({ tieu_de: "Tiêu đề có ảnh bìa", anh_bia_id: anh.id }), auditCua(hocVien));
      expect(await khoaBia(id)).toBe(anh.khoa);
      expect((await bai(id)).tieu_de).toBe("Tiêu đề có ảnh bìa");
      await viet.sua(hocVien, id, bia({ phu_de: "Phụ đề mới" }), auditCua(hocVien));
      expect(await khoaBia(id)).toBe(anh.khoa);
    });

    it("ảnh của bài khác ⇒ 404 NOT_FOUND và anh_bia_key không đổi", async () => {
      const a = await nhap(hocVien);
      const b = await nhap(hocVien);
      const anhA = await taiAnh(hocVien, a, "image/png", PNG);
      const anhB = await taiAnh(hocVien, b, "image/png", PNG);
      await viet.sua(hocVien, b, bia({ anh_bia_id: anhB.id }), auditCua(hocVien));
      expect(await codeOf(() => viet.sua(hocVien, b, bia({ anh_bia_id: anhA.id }), auditCua(hocVien)))).toBe("NOT_FOUND");
      expect(await khoaBia(b)).toBe(anhB.khoa);
      expect(await khoaBia(a)).toBeNull();
    });

    it("ảnh của bài người khác ⇒ cùng 404, không phân biệt được với id không có", async () => {
      const cuaToi = await nhap(hocVien);
      const cuaNguoiKhac = await nhap(nguoiKhac);
      const anhLa = await taiAnh(nguoiKhac, cuaNguoiKhac, "image/png", PNG);
      const loi = (anhId: string) => detailsOf(() => viet.sua(hocVien, cuaToi, bia({ anh_bia_id: anhId }), auditCua(hocVien)));
      expect(await codeOf(() => viet.sua(hocVien, cuaToi, bia({ anh_bia_id: anhLa.id }), auditCua(hocVien)))).toBe("NOT_FOUND");
      expect(await codeOf(() => viet.sua(hocVien, cuaToi, bia({ anh_bia_id: "9223372036854775807" }), auditCua(hocVien)))).toBe("NOT_FOUND");
      expect(await loi(anhLa.id)).toEqual(await loi("9223372036854775807"));
      expect(await khoaBia(cuaToi)).toBeNull();
    });

    it("ảnh mới PUT lên R2 nhưng chưa qua bước xong ⇒ không có dòng bai_viet_anh ⇒ 404", async () => {
      const id = await nhap(hocVien);
      const xin = await viet.xinUrlAnh(hocVien, id, { mime: "image/png", size_bytes: PNG.length });
      putObject(`thu-vien/anh/${id}/${xin.anh_id}`, PNG);
      expect(await q("SELECT 1 FROM lop_hoc.bai_viet_anh WHERE bai_viet_id = $1", [id])).toHaveLength(0);
      const chuaCo = (await q<{ id: string }>("SELECT (COALESCE(max(id), 0) + 1)::text AS id FROM lop_hoc.bai_viet_anh"))[0]!.id;
      expect(await codeOf(() => viet.sua(hocVien, id, bia({ anh_bia_id: chuaCo }), auditCua(hocVien)))).toBe("NOT_FOUND");
      expect(await khoaBia(id)).toBeNull();
    });

    it("GIF và SVG ⇒ 400 INVALID_MIME_TYPE, anh_bia_key không đổi", async () => {
      const hv = await nhap(hocVien);
      const gif = await taiAnh(hocVien, hv, "image/gif", GIF);
      const png = await taiAnh(hocVien, hv, "image/png", PNG);
      await viet.sua(hocVien, hv, bia({ anh_bia_id: png.id }), auditCua(hocVien));
      expect(await codeOf(() => viet.sua(hocVien, hv, bia({ anh_bia_id: gif.id }), auditCua(hocVien)))).toBe("INVALID_MIME_TYPE");
      expect(await khoaBia(hv)).toBe(png.khoa);

      const gv = await nhap(giangVien);
      const svg = await taiAnh(giangVien, gv, "image/svg+xml", SVG);
      expect(await codeOf(() => viet.sua(giangVien, gv, bia({ anh_bia_id: svg.id }), auditCua(giangVien)))).toBe("INVALID_MIME_TYPE");
      expect(await khoaBia(gv)).toBeNull();
    });

    it("anh_bia_id sai dạng bị Zod chặn; trường lạ vẫn bị .strict() chặn", () => {
      for (const sai of ["abc", "0", "-1", "1.5", "", 12, "9223372036854775808"]) {
        expect(suaBaiBodySchema.safeParse({ anh_bia_id: sai }).success).toBe(false);
      }
      expect(suaBaiBodySchema.safeParse({ anh_bia_id: "12" }).success).toBe(true);
      expect(suaBaiBodySchema.safeParse({ anh_bia_id: null }).success).toBe(true);
      expect(suaBaiBodySchema.safeParse({ anh_bia_key: "thu-vien/anh/1/x.png" }).success).toBe(false);
    });

    it("bài video ⇒ 404; bài đội ⇒ 409 THU_VIEN_BAI_NGUON_REPO", async () => {
      const video = await nhap(giangVien);
      const anhV = await taiAnh(giangVien, video, "image/png", PNG);
      await q("UPDATE lop_hoc.bai_viet SET loai = 'video' WHERE id = $1", [video]);
      expect(await codeOf(() => viet.sua(giangVien, video, bia({ anh_bia_id: anhV.id }), auditCua(giangVien)))).toBe("NOT_FOUND");
      expect(await khoaBia(video)).toBeNull();
      const doi = await nhap(giangVien);
      const anhD = await taiAnh(giangVien, doi, "image/png", PNG);
      await q("UPDATE lop_hoc.bai_viet SET repo_path = $2, trang_thai = 'da_dang', dang_luc = now(), cho_be_thong = true WHERE id = $1", [doi, `Q${Math.floor(Math.random() * 9000 + 1000)}-anh-bia-${suffix.replace(/[^a-z0-9]/g, "")}.md`]);
      expect(await codeOf(() => viet.sua(giangVien, doi, bia({ anh_bia_id: anhD.id }), auditCua(giangVien)))).toBe("THU_VIEN_BAI_NGUON_REPO");
      expect(await khoaBia(doi)).toBeNull();
    });

    it("học viên + bài đã đăng ⇒ 400 VALIDATION_FAILED (cả null), bản đang hiện và bản sửa không đổi", async () => {
      const u = await enrolled("anh-bia-bai-dang", "active");
      const id = await nhap(u);
      const anh = await taiAnh(u, id, "image/png", PNG);
      await viet.sua(u, id, bia({ anh_bia_id: anh.id }), auditCua(u));
      await dangBai(id);
      const truoc = await bai(id);
      for (const anhBia of [anh.id, null, "9223372036854775807"]) {
        const run = () => viet.sua(u, id, bia({ anh_bia_id: anhBia }), auditCua(u));
        expect(await codeOf(run)).toBe("VALIDATION_FAILED");
      }
      expect(await codeOf(() => viet.sua(u, id, bia({ tieu_de: "Bản sửa kèm ảnh bìa", anh_bia_id: null }), auditCua(u)))).toBe("VALIDATION_FAILED");
      const sau = await bai(id);
      expect(sau.anh_bia_key).toBe(anh.khoa);
      expect(sau.ban_sua_md).toBeNull();
      expect(sau.ban_sua_tieu_de).toBeNull();
      expect(sau.tieu_de).toBe(truoc.tieu_de);
    });

    it("học viên: nháp, cần sửa ghi thẳng; chờ duyệt ⇒ 409", async () => {
      const u = await enrolled("anh-bia-trang-thai", "active");
      const id = await nhap(u);
      const anh = await taiAnh(u, id, "image/png", PNG);
      await viet.gui(u, id, auditCua(u));
      await q("UPDATE lop_hoc.bai_viet SET trang_thai = 'tu_choi', ly_do_tu_choi = 'Cần chỉnh' WHERE id = $1", [id]);
      await viet.sua(u, id, bia({ anh_bia_id: anh.id }), auditCua(u));
      expect(await khoaBia(id)).toBe(anh.khoa);
      await viet.gui(u, id, auditCua(u));
      expect(await codeOf(() => viet.sua(u, id, bia({ anh_bia_id: null }), auditCua(u)))).toBe("INVALID_STATE_TRANSITION");
      expect(await khoaBia(id)).toBe(anh.khoa);
    });

    it("giảng viên sửa ảnh bìa bài đã đăng ⇒ đổi thẳng, không tạo bản sửa; bài của người khác ⇒ 404", async () => {
      const id = await nhap(giangVien);
      await viet.gui(giangVien, id, auditCua(giangVien));
      const anh1 = await taiAnh(giangVien, id, "image/png", PNG);
      const anh2 = await taiAnh(giangVien, id, "image/jpeg", JPG);
      await viet.sua(giangVien, id, bia({ anh_bia_id: anh1.id }), auditCua(giangVien));
      await viet.sua(giangVien, id, bia({ anh_bia_id: anh2.id }), auditCua(giangVien));
      const row = await bai(id);
      expect(row.anh_bia_key).toBe(anh2.khoa);
      expect(row.ban_sua_md).toBeNull();
      expect(await codeOf(() => viet.sua(nguoiKhac, id, bia({ anh_bia_id: null }), auditCua(nguoiKhac)))).toBe("NOT_FOUND");
      expect((await bai(id)).anh_bia_key).toBe(anh2.khoa);
    });

    it("anh_bia_key không khớp dòng ảnh nào (dữ liệu cũ) ⇒ chi tiết trả anh_bia null", async () => {
      const id = await nhap(hocVien);
      await taiAnh(hocVien, id, "image/png", PNG);
      await q("UPDATE lop_hoc.bai_viet SET anh_bia_key = 'thu-vien/anh/khong-co-dong-nao.png' WHERE id = $1", [id]);
      expect((await viet.banCuaToi(hocVien, id)).anh_bia).toBeNull();
    });

    it("hai lần đặt ảnh bìa cùng lúc cho cùng bài ⇒ xếp hàng, kết quả là một trong hai ảnh", async () => {
      const id = await nhap(hocVien);
      const a = await taiAnh(hocVien, id, "image/png", PNG);
      const b = await taiAnh(hocVien, id, "image/jpeg", JPG);
      await Promise.all([
        viet.sua(hocVien, id, bia({ anh_bia_id: a.id }), auditCua(hocVien)),
        viet.sua(hocVien, id, bia({ anh_bia_id: b.id }), auditCua(hocVien)),
      ]);
      expect([a.khoa, b.khoa]).toContain(await khoaBia(id));
    });
  });

  describe("bài đội (repo_path) ⇒ 409 THU_VIEN_BAI_NGUON_REPO ở mọi route ghi (H7)", () => {
    it("tác giả bài đội cũng không sửa, gửi, xoá, tải ảnh được", async () => {
      const id = await nhap(giangVien);
      await q("UPDATE lop_hoc.bai_viet SET repo_path = $2, trang_thai = 'da_dang', dang_luc = now(), cho_be_thong = true WHERE id = $1", [id, `Q${Math.floor(Math.random() * 9000 + 1000)}-bai-doi-${suffix.replace(/[^a-z0-9]/g, "")}.md`]);
      const runs = [
        () => viet.sua(giangVien, id, { tieu_de: "Tiêu đề của bài đội" }, auditCua(giangVien)),
        () => viet.gui(giangVien, id, auditCua(giangVien)),
        () => viet.xoaNhap(giangVien, id),
        () => viet.xinUrlAnh(giangVien, id, { mime: "image/png", size_bytes: 10 }),
        () => viet.xacNhanAnh(giangVien, id, "123e4567-e89b-12d3-a456-426614174000.png"),
      ];
      for (const run of runs) expect(await codeOf(run)).toBe("THU_VIEN_BAI_NGUON_REPO");
      expect((await viet.cuaToi(giangVien, {})).find((x) => x.id === id)?.la_bai_doi).toBe(true);
    });
  });

  describe("chặn spam (H9): tối đa 10 lần gửi duyệt mỗi ngày mỗi người", () => {
    it("lần thứ 11 trong ngày ⇒ THU_VIEN_QUA_SO_LAN_GUI, bài vẫn là nháp; người khác không bị ảnh hưởng", async () => {
      const u = await enrolled("spam", "active");
      for (let i = 0; i < THU_VIEN_TOI_DA_LAN_GUI_MOI_NGAY; i += 1) {
        const id = await nhap(u);
        expect((await viet.gui(u, id, auditCua(u))).trang_thai).toBe("cho_duyet");
      }
      const thu11 = await nhap(u);
      expect(await codeOf(() => viet.gui(u, thu11, auditCua(u)))).toBe("THU_VIEN_QUA_SO_LAN_GUI");
      expect((await bai(thu11)).trang_thai).toBe("nhap");
      const khac = await nhap(hocVien);
      expect((await viet.gui(hocVien, khac, auditCua(hocVien))).trang_thai).toBe("cho_duyet");
    });

    it("mười lượt gửi chạy đồng thời: đúng 10 lượt qua khi chỉ còn đủ chỗ cho 10", async () => {
      const u = await enrolled("spam-song-song", "active");
      const ids = await Promise.all(Array.from({ length: 12 }, () => nhap(u)));
      const kq = await Promise.all(ids.map((id) => codeOf(() => viet.gui(u, id, auditCua(u)))));
      expect(kq.filter((c) => c === null)).toHaveLength(THU_VIEN_TOI_DA_LAN_GUI_MOI_NGAY);
      expect(kq.filter((c) => c === "THU_VIEN_QUA_SO_LAN_GUI")).toHaveLength(2);
    });

    it("đếm theo ngày giờ Việt Nam: lượt gửi trước 0h hôm nay (giờ VN) không tính, lượt sau 0h tính", async () => {
      const u = await enrolled("spam-gio-vn", "active");
      const vnDauNgay = "(date_trunc('day', now() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh')";
      for (let i = 0; i < THU_VIEN_TOI_DA_LAN_GUI_MOI_NGAY; i += 1) {
        await q(`INSERT INTO he_thong.audit_logs (actor_id, kenh, action, resource_type, resource_id, created_at) VALUES ($1, 'web', 'web.thu_vien.bai_gui', 'thu_vien_bai', $2, ${vnDauNgay} - interval '1 second')`, [u.userId, 1 + i]);
      }
      const homNay = await nhap(u);
      expect((await viet.gui(u, homNay, auditCua(u))).trang_thai).toBe("cho_duyet");
      for (let i = 0; i < THU_VIEN_TOI_DA_LAN_GUI_MOI_NGAY - 1; i += 1) {
        await q(`INSERT INTO he_thong.audit_logs (actor_id, kenh, action, resource_type, resource_id, created_at) VALUES ($1, 'web', 'web.thu_vien.bai_gui', 'thu_vien_bai', $2, ${vnDauNgay} + interval '1 second')`, [u.userId, 100 + i]);
      }
      const them = await nhap(u);
      expect(await codeOf(() => viet.gui(u, them, auditCua(u)))).toBe("THU_VIEN_QUA_SO_LAN_GUI");
    });

    it("staff đăng thẳng không bị trần", async () => {
      for (let i = 0; i < THU_VIEN_TOI_DA_LAN_GUI_MOI_NGAY + 2; i += 1) {
        const id = await nhap(giangVien, { tieu_de: `Bài staff số ${i} ${suffix}` });
        expect((await viet.gui(giangVien, id, auditCua(giangVien))).trang_thai).toBe("da_dang");
      }
      expect((await homNay()).length).toBeGreaterThan(0);
    });
  });

  async function anhDaTai(u: ResolvedWebUser, baiId: string) {
    const xin = await viet.xinUrlAnh(u, baiId, { mime: "image/png", size_bytes: PNG.length });
    putObject(`thu-vien/anh/${baiId}/${xin.anh_id}`, PNG);
    return viet.xacNhanAnh(u, baiId, xin.anh_id);
  }
});
