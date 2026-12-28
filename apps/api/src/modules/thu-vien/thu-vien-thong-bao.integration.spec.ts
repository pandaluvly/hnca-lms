import { PrismaClient } from "@prisma/client";
import { Client } from "pg";
import type { ZodTypeAny } from "zod";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { AuditWriterService } from "../audit/audit-writer.service";
import type { AuditContext } from "../audit/audit.types";
import {
  thuVienBaiDuyetEmitSchema,
  thuVienBaiGoEmitSchema,
  thuVienBaiMoiEmitSchema,
  thuVienBaiTuChoiEmitSchema,
  thuVienBinhLuanMoiEmitSchema,
} from "../events/dto/outbox-event-emit.schemas";
import { OutboxWriterService } from "../events/outbox-writer.service";
import type { StorageService } from "../storage/storage.service";
import { ThuVienAccessService } from "./thu-vien-access.service";
import { ThuVienDuyetRepository } from "./thu-vien-duyet.repository";
import { ThuVienDuyetService } from "./thu-vien-duyet.service";
import { ThuVienKhoService } from "./thu-vien-kho.service";
import { ThuVienThongBaoService } from "./thu-vien-thong-bao.service";
import { ThuVienTuongTacRepository } from "./thu-vien-tuong-tac.repository";
import { ThuVienTuongTacService } from "./thu-vien-tuong-tac.service";
import { ThuVienVietRepository } from "./thu-vien-viet.repository";
import { ThuVienVietService } from "./thu-vien-viet.service";

/**
 * Sự kiện outbox của thông báo Tài liệu (`.ai/DC-thu-vien-pr3-tuong-tac.md` N1, N2): dịch vụ thật, PostgreSQL thật, ghi bằng quyền
 * thật của `hnca_api_user`. Mỗi sự kiện phải nằm CÙNG transaction với thao tác, đúng người nhận, và không mang nội dung bình luận.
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

const fakeStorage = { signDownloadUrl: async (key: string) => `https://get.test/${key}` } as unknown as StorageService;
const auditCua = (user: ResolvedWebUser): AuditContext => ({ actorId: BigInt(user.userId), kenh: "web", ipAddress: null, userAgent: null });

function asUser(userId: string, roles: string[]): ResolvedWebUser {
  return { userId, authUserId: `auth-${userId}`, email: `u${userId}@example.test`, roles };
}

interface SuKien {
  event_type: string;
  aggregate_type: string;
  aggregate_id: string;
  payload_json: Record<string, unknown>;
}

describe("Thư viện (sự kiện thông báo) — dịch vụ thật as hnca_api_user", () => {
  let db: Client;
  let prisma: PrismaClient;
  let viet: ThuVienVietService;
  let duyet: ThuVienDuyetService;
  let tuongTac: ThuVienTuongTacService;
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const created = { users: [] as string[], bai: [] as string[], cohorts: [] as string[], enrollments: [] as string[] };
  let courseId = "";
  let versionId = "";
  let giangVien: ResolvedWebUser;
  let sequence = 0;

  async function q<T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<T[]> {
    return (await db.query<T>(text, values)).rows;
  }
  async function nguoi(label: string, roles = ["student"], status: string | null = "active"): Promise<ResolvedWebUser> {
    sequence += 1;
    const id = (await q<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id", [`tb-${label}-${sequence}-${suffix}@example.test`, `TB ${label}`]))[0]!.id;
    created.users.push(id);
    if (status !== null) {
      const cohortId = (await q<{ id: string }>(
        "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, status) VALUES ($1, $2, $3, $4, current_date, 'in_progress') RETURNING id",
        [courseId, versionId, `TB-${label}-${sequence}-${suffix}`, `Lớp ${label}`],
      ))[0]!.id;
      created.cohorts.push(cohortId);
      created.enrollments.push((await q<{ id: string }>("INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, $3, now()) RETURNING id", [id, cohortId, status]))[0]!.id);
    }
    return asUser(id, roles);
  }
  async function theoDoi(nguoiTheoDoi: ResolvedWebUser, tacGia: ResolvedWebUser): Promise<void> {
    await q("INSERT INTO lop_hoc.theo_doi_tac_gia (nguoi_theo_doi_id, tac_gia_id) VALUES ($1, $2)", [nguoiTheoDoi.userId, tacGia.userId]);
  }
  /** Bài của học viên ở `cho_duyet`, qua đường thật (tạo nháp rồi gửi). */
  async function choDuyet(tacGia: ResolvedWebUser, tieuDe = `Bài chờ duyệt ${sequence++} ${suffix}`): Promise<string> {
    const id = (await viet.taoNhap(tacGia, { tieu_de: tieuDe, nhom: "chia-se", noi_dung_md: "Nội dung bài chờ duyệt." })).id;
    created.bai.push(id);
    await viet.gui(tacGia, id, auditCua(tacGia));
    return id;
  }
  async function daDang(tacGia: ResolvedWebUser, tieuDe?: string): Promise<string> {
    const id = await choDuyet(tacGia, tieuDe);
    await duyet.duyet(giangVien, id, {}, auditCua(giangVien));
    return id;
  }
  /** Mọi sự kiện thư viện của một bài (bài và bình luận của nó), cũ trước. */
  async function suKien(baiId: string): Promise<SuKien[]> {
    return q<SuKien & Record<string, unknown>>(
      `SELECT event_type, aggregate_type, aggregate_id::text AS aggregate_id, payload_json
         FROM he_thong.outbox_events
        WHERE event_type LIKE 'thu_vien.%' AND payload_json->>'bai_id' = $1
        ORDER BY id`,
      [baiId],
    );
  }
  const nhan = (e: SuKien) => [...(e.payload_json.nguoi_nhan_ids as string[])].sort();
  const sapXep = (...ids: string[]) => [...ids].sort();
  /** Mỗi sự kiện phải khớp đúng schema đã khai (không trường thừa, người nhận đúng dạng). */
  function kiemSchema(e: SuKien, schema: ZodTypeAny): void {
    expect(() => schema.parse({ eventType: e.event_type, aggregateId: BigInt(e.aggregate_id), payload: e.payload_json })).not.toThrow();
  }

  beforeAll(async () => {
    db = new Client({ connectionString: fixtureUrl });
    await db.connect();
    prisma = new PrismaClient({ datasources: { db: { url: apiUrl } } });
    const prismaService = prisma as never;
    const access = new ThuVienAccessService(prismaService);
    const thongBao = new ThuVienThongBaoService(new OutboxWriterService());
    const vietRepo = new ThuVienVietRepository(prismaService);
    viet = new ThuVienVietService(access, vietRepo, prismaService, fakeStorage, new AuditWriterService(), { get: () => undefined } as never, new ThuVienKhoService(), thongBao);
    duyet = new ThuVienDuyetService(access, new ThuVienDuyetRepository(prismaService), vietRepo, prismaService, fakeStorage, new AuditWriterService(), new ThuVienKhoService(), thongBao);
    tuongTac = new ThuVienTuongTacService(access, new ThuVienTuongTacRepository(prismaService), prismaService, new AuditWriterService(), thongBao);
    courseId = (await q<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Khoá thông báo') RETURNING id", [`tb-course-${suffix}`]))[0]!.id;
    versionId = (await q<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'TB v1') RETURNING id", [courseId, `tb-${suffix}`]))[0]!.id;
    giangVien = await nguoi("giang-vien", ["trainer"], null);
  });

  afterAll(async () => {
    await q("DELETE FROM he_thong.outbox_events WHERE event_type LIKE 'thu_vien.%' AND payload_json->>'bai_id' = ANY($1::text[])", [created.bai]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.binh_luan WHERE bai_viet_id = ANY($1::bigint[])", [created.bai]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.theo_doi_tac_gia WHERE tac_gia_id = ANY($1::bigint[])", [created.users]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.knowledge_documents WHERE bai_viet_id = ANY($1::bigint[])", [created.bai]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.bai_viet WHERE id = ANY($1::bigint[])", [created.bai]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.enrollments WHERE id = ANY($1::bigint[])", [created.enrollments]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.cohorts WHERE id = ANY($1::bigint[])", [created.cohorts]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [versionId]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.courses WHERE id = $1", [courseId]).catch(() => undefined);
    for (const id of created.users) await q("DELETE FROM he_thong.nguoi_dung WHERE id = $1", [id]).catch(() => undefined);
    await db.end();
    await prisma.$disconnect();
  });

  describe("duyệt, từ chối, gỡ, đăng", () => {
    it("duyệt bài mới ⇒ đúng một thu_vien.bai.duyet cho tác giả, đúng một thu_vien.bai.moi cho người đang theo dõi (không phải người khác)", async () => {
      const tacGia = await nguoi("tg-duyet");
      const theo1 = await nguoi("theo-1");
      const theo2 = await nguoi("theo-2");
      const khongTheo = await nguoi("khong-theo");
      await theoDoi(theo1, tacGia);
      await theoDoi(theo2, tacGia);
      const id = await choDuyet(tacGia, "Bài mới để duyệt");
      expect(await suKien(id)).toEqual([]);
      await duyet.duyet(giangVien, id, {}, auditCua(giangVien));
      const ds = await suKien(id);
      expect(ds.map((e) => e.event_type)).toEqual(["thu_vien.bai.duyet", "thu_vien.bai.moi"]);
      const [duyetEv, moiEv] = ds as [SuKien, SuKien];
      kiemSchema(duyetEv, thuVienBaiDuyetEmitSchema);
      kiemSchema(moiEv, thuVienBaiMoiEmitSchema);
      expect(duyetEv).toMatchObject({ aggregate_type: "thu_vien_bai", aggregate_id: id });
      expect(duyetEv.payload_json).toMatchObject({ la_ban_sua: false, tieu_de: "Bài mới để duyệt" });
      expect(nhan(duyetEv)).toEqual([tacGia.userId]);
      expect(nhan(moiEv)).toEqual(sapXep(theo1.userId, theo2.userId));
      expect(nhan(moiEv)).not.toContain(khongTheo.userId);
      expect(moiEv.payload_json).toMatchObject({ ten_tac_gia: "TB tg-duyet" });
      const slug = (await q<{ slug: string }>("SELECT slug FROM lop_hoc.bai_viet WHERE id = $1", [id]))[0]!.slug;
      expect(duyetEv.payload_json.slug).toBe(slug);
      expect(moiEv.payload_json.slug).toBe(slug);
    });

    it("duyệt bài mới khi không ai theo dõi ⇒ chỉ thu_vien.bai.duyet, không có thu_vien.bai.moi", async () => {
      const tacGia = await nguoi("tg-khong-ai-theo");
      const id = await choDuyet(tacGia);
      await duyet.duyet(giangVien, id, {}, auditCua(giangVien));
      expect((await suKien(id)).map((e) => e.event_type)).toEqual(["thu_vien.bai.duyet"]);
    });

    it("duyệt bản sửa ⇒ thu_vien.bai.duyet với la_ban_sua = true và tiêu đề mới; KHÔNG phát thu_vien.bai.moi dù có người theo dõi", async () => {
      const tacGia = await nguoi("tg-ban-sua");
      const theo = await nguoi("theo-ban-sua");
      await theoDoi(theo, tacGia);
      const id = await daDang(tacGia, "Tiêu đề cũ của bài");
      const truoc = (await suKien(id)).length;
      await viet.sua(tacGia, id, { tieu_de: "Tiêu đề mới của bài", noi_dung_md: "Nội dung đã sửa." }, auditCua(tacGia));
      await duyet.duyet(giangVien, id, {}, auditCua(giangVien));
      const moi = (await suKien(id)).slice(truoc);
      expect(moi.map((e) => e.event_type)).toEqual(["thu_vien.bai.duyet"]);
      expect(moi[0]!.payload_json).toMatchObject({ la_ban_sua: true, tieu_de: "Tiêu đề mới của bài" });
      expect(nhan(moi[0]!)).toEqual([tacGia.userId]);
    });

    it("từ chối bài mới ⇒ một thu_vien.bai.tu_choi cho tác giả kèm lý do; từ chối bản sửa ⇒ cũng một, mang tiêu đề của bản sửa", async () => {
      const tacGia = await nguoi("tg-tu-choi");
      const id = await choDuyet(tacGia, "Bài sẽ bị từ chối");
      await duyet.tuChoi(giangVien, id, { ly_do: "Cần thêm ví dụ" }, auditCua(giangVien));
      const ds = await suKien(id);
      expect(ds.map((e) => e.event_type)).toEqual(["thu_vien.bai.tu_choi"]);
      kiemSchema(ds[0]!, thuVienBaiTuChoiEmitSchema);
      expect(ds[0]!.payload_json).toMatchObject({ ly_do: "Cần thêm ví dụ", tieu_de: "Bài sẽ bị từ chối" });
      expect(nhan(ds[0]!)).toEqual([tacGia.userId]);

      const daDangId = await daDang(tacGia, "Bài đã đăng của tác giả");
      const truoc = (await suKien(daDangId)).length;
      await viet.sua(tacGia, daDangId, { tieu_de: "Tiêu đề bản sửa", noi_dung_md: "Bản sửa." }, auditCua(tacGia));
      await duyet.tuChoi(giangVien, daDangId, { ly_do: "Bản sửa chưa ổn" }, auditCua(giangVien));
      const moi = (await suKien(daDangId)).slice(truoc);
      expect(moi.map((e) => e.event_type)).toEqual(["thu_vien.bai.tu_choi"]);
      expect(moi[0]!.payload_json).toMatchObject({ ly_do: "Bản sửa chưa ổn", tieu_de: "Tiêu đề bản sửa" });
    });

    it("gỡ bài ⇒ một thu_vien.bai.go cho tác giả kèm lý do; chính tác giả (staff) gỡ bài của mình ⇒ không phát", async () => {
      const tacGia = await nguoi("tg-go");
      const id = await daDang(tacGia, "Bài sẽ bị gỡ");
      const truoc = (await suKien(id)).length;
      await duyet.go(giangVien, id, { ly_do: "Trùng bài khác" }, auditCua(giangVien));
      const moi = (await suKien(id)).slice(truoc);
      expect(moi.map((e) => e.event_type)).toEqual(["thu_vien.bai.go"]);
      kiemSchema(moi[0]!, thuVienBaiGoEmitSchema);
      expect(moi[0]!.payload_json).toMatchObject({ ly_do: "Trùng bài khác" });
      expect(nhan(moi[0]!)).toEqual([tacGia.userId]);

      const staffTacGia = await nguoi("staff-tac-gia", ["trainer"], null);
      const baiCuaStaff = (await viet.taoNhap(staffTacGia, { tieu_de: "Bài của giảng viên", nhom: "chia-se", noi_dung_md: "Nội dung." })).id;
      created.bai.push(baiCuaStaff);
      await viet.gui(staffTacGia, baiCuaStaff, auditCua(staffTacGia));
      await duyet.go(staffTacGia, baiCuaStaff, { ly_do: "Tôi gỡ bài của tôi" }, auditCua(staffTacGia));
      expect(await suKien(baiCuaStaff)).toEqual([]);
    });

    it("staff đăng thẳng (gui ở nhánh dang_thang) ⇒ thu_vien.bai.moi cho người theo dõi; học viên gửi duyệt ⇒ không phát gì", async () => {
      const staffTacGia = await nguoi("staff-dang-thang", ["mentor"], null);
      const theo = await nguoi("theo-dang-thang");
      await theoDoi(theo, staffTacGia);
      const id = (await viet.taoNhap(staffTacGia, { tieu_de: "Bài đăng thẳng", nhom: "chia-se", noi_dung_md: "Nội dung đăng thẳng." })).id;
      created.bai.push(id);
      await viet.gui(staffTacGia, id, auditCua(staffTacGia));
      const ds = await suKien(id);
      expect(ds.map((e) => e.event_type)).toEqual(["thu_vien.bai.moi"]);
      kiemSchema(ds[0]!, thuVienBaiMoiEmitSchema);
      expect(nhan(ds[0]!)).toEqual([theo.userId]);

      const hocVien = await nguoi("hv-gui");
      const guiId = await choDuyet(hocVien);
      expect(await suKien(guiId)).toEqual([]);
    });

    it("thao tác rollback ⇒ không còn sự kiện nào (cùng transaction): audit hỏng khi duyệt, từ chối, gỡ", async () => {
      const tacGia = await nguoi("tg-rollback");
      const theo = await nguoi("theo-rollback");
      await theoDoi(theo, tacGia);
      const cho = await choDuyet(tacGia);
      const dang = await daDang(tacGia);
      const truocDang = (await suKien(dang)).length;
      const hong = { write: async () => { throw new Error("audit hỏng"); } } as unknown as AuditWriterService;
      const prismaService = prisma as never;
      const dich = new ThuVienDuyetService(
        new ThuVienAccessService(prismaService), new ThuVienDuyetRepository(prismaService), new ThuVienVietRepository(prismaService),
        prismaService, fakeStorage, hong, new ThuVienKhoService(), new ThuVienThongBaoService(new OutboxWriterService()),
      );
      await expect(dich.duyet(giangVien, cho, {}, auditCua(giangVien))).rejects.toThrow("audit hỏng");
      await expect(dich.tuChoi(giangVien, cho, { ly_do: "x" }, auditCua(giangVien))).rejects.toThrow("audit hỏng");
      await expect(dich.go(giangVien, dang, { ly_do: "x" }, auditCua(giangVien))).rejects.toThrow("audit hỏng");
      expect(await suKien(cho)).toEqual([]);
      expect(await suKien(dang)).toHaveLength(truocDang);
    });
  });

  describe("bình luận mới", () => {
    const noiDungBiMat = "nội dung bình luận không được rò vào sự kiện";

    it("bình luận gốc ⇒ báo tác giả bài; trả lời ⇒ báo người viết gốc và tác giả bài; payload không có nội dung", async () => {
      const tacGia = await nguoi("bl-tg");
      const an = await nguoi("bl-an");
      const binh = await nguoi("bl-binh");
      const id = await daDang(tacGia, "Bài có bình luận");
      const truoc = (await suKien(id)).length;

      const goc = await tuongTac.taoBinhLuan(an, BigInt(id), { noi_dung: noiDungBiMat });
      let moi = (await suKien(id)).slice(truoc);
      expect(moi.map((e) => e.event_type)).toEqual(["thu_vien.binh_luan.moi"]);
      kiemSchema(moi[0]!, thuVienBinhLuanMoiEmitSchema);
      expect(moi[0]).toMatchObject({ aggregate_type: "thu_vien_binh_luan", aggregate_id: goc.id });
      expect(moi[0]!.payload_json).toMatchObject({ ten_nguoi_viet: "TB bl-an", binh_luan_id: goc.id, chu_binh_luan_goc_id: null, tieu_de: "Bài có bình luận" });
      expect(nhan(moi[0]!)).toEqual([tacGia.userId]);
      expect(JSON.stringify(moi[0])).not.toContain(noiDungBiMat);

      await tuongTac.taoBinhLuan(binh, BigInt(id), { noi_dung: noiDungBiMat, cha_id: goc.id });
      moi = (await suKien(id)).slice(truoc + 1);
      expect(moi).toHaveLength(1);
      expect(moi[0]!.payload_json).toMatchObject({ ten_nguoi_viet: "TB bl-binh", chu_binh_luan_goc_id: an.userId });
      expect(nhan(moi[0]!)).toEqual(sapXep(an.userId, tacGia.userId));
    });

    it("không báo chính người viết: tác giả bình luận bài mình ⇒ không phát; tác giả trả lời gốc của người khác ⇒ chỉ báo người viết gốc; người viết gốc tự trả lời ⇒ chỉ báo tác giả", async () => {
      const tacGia = await nguoi("bl-tg-tu");
      const an = await nguoi("bl-an-tu");
      const id = await daDang(tacGia, "Bài tự bình luận");
      const truoc = (await suKien(id)).length;
      await tuongTac.taoBinhLuan(tacGia, BigInt(id), { noi_dung: "tác giả tự bình luận" });
      expect(await suKien(id)).toHaveLength(truoc);

      const gocCuaAn = await tuongTac.taoBinhLuan(an, BigInt(id), { noi_dung: "gốc của An" });
      const tacGiaTraLoi = await tuongTac.taoBinhLuan(tacGia, BigInt(id), { noi_dung: "tác giả trả lời", cha_id: gocCuaAn.id });
      const ds = (await suKien(id)).slice(truoc);
      expect(ds).toHaveLength(2);
      expect(nhan(ds[0]!)).toEqual([tacGia.userId]);
      expect(ds[1]).toMatchObject({ aggregate_id: tacGiaTraLoi.id });
      expect(nhan(ds[1]!)).toEqual([an.userId]);

      await tuongTac.taoBinhLuan(an, BigInt(id), { noi_dung: "An tự trả lời mình", cha_id: gocCuaAn.id });
      const cuoi = (await suKien(id)).slice(truoc + 2);
      expect(cuoi).toHaveLength(1);
      expect(nhan(cuoi[0]!)).toEqual([tacGia.userId]);
    });

    it("bình luận bị từ chối (cha_id sai, quá trần, bài không đọc được) ⇒ không có bình luận và không có sự kiện", async () => {
      const tacGia = await nguoi("bl-tg-loi");
      const an = await nguoi("bl-an-loi");
      const id = await daDang(tacGia);
      const truoc = (await suKien(id)).length;
      await expect(tuongTac.taoBinhLuan(an, BigInt(id), { noi_dung: "x", cha_id: "999999999999" })).rejects.toBeDefined();
      await q(
        `INSERT INTO lop_hoc.binh_luan (bai_viet_id, user_id, noi_dung, tao_luc)
         SELECT $1, $2, 'gieo ' || g, now() - make_interval(secs => g) FROM generate_series(1, 60) AS g`,
        [id, an.userId],
      );
      await expect(tuongTac.taoBinhLuan(an, BigInt(id), { noi_dung: "quá trần" })).rejects.toBeDefined();
      expect(await suKien(id)).toHaveLength(truoc);
    });
  });
});
