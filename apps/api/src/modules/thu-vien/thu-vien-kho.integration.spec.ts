import { createHash } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { Client } from "pg";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { AuditWriterService } from "../audit/audit-writer.service";
import type { AuditContext } from "../audit/audit.types";
import type { StorageService } from "../storage/storage.service";
import { ThuVienAccessService } from "./thu-vien-access.service";
import { ThuVienDuyetRepository } from "./thu-vien-duyet.repository";
import { ThuVienDuyetService } from "./thu-vien-duyet.service";
import { ThuVienKhoService } from "./thu-vien-kho.service";
import { ThuVienVietRepository } from "./thu-vien-viet.repository";
import { ThuVienVietService } from "./thu-vien-viet.service";
import { OutboxWriterService } from "../events/outbox-writer.service";
import { ThuVienThongBaoService } from "./thu-vien-thong-bao.service";

/**
 * Đồng bộ bài viết sang kho Bé Thông (`.ai/DC-thu-vien-pr2-viet-duyet.md` T4, H14): dịch vụ thật, PostgreSQL thật, ghi bằng
 * quyền thật của `hnca_api_user`; fixture đi qua kết nối chủ sở hữu.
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
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

function asUser(userId: string, roles: string[]): ResolvedWebUser {
  return { userId, authUserId: `auth-${userId}`, email: `u${userId}@example.test`, roles };
}
interface DongKho extends Record<string, unknown> {
  id: string;
  title: string;
  noi_dung: string;
  content_sha256: string;
  ingest_status: string;
  deleted: boolean;
  uploaded_by: string | null;
  scope: string;
  mime_type: string;
  file_size_bytes: string;
}

describe("Thư viện (đồng bộ kho Bé Thông) — dịch vụ thật as hnca_api_user", () => {
  let db: Client;
  let prisma: PrismaClient;
  let viet: ThuVienVietService;
  let duyet: ThuVienDuyetService;
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const created = { users: [] as string[], bai: [] as string[], kho: [] as string[], cohorts: [] as string[], enrollments: [] as string[] };
  let courseId = "";
  let versionId = "";
  let hocVien: ResolvedWebUser;
  let giangVien: ResolvedWebUser;
  let quanTri: ResolvedWebUser;
  let soTest = 0;

  async function q<T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<T[]> {
    return (await db.query<T>(text, values)).rows;
  }
  async function user(label: string): Promise<string> {
    const id = (await q<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id", [`tv4-${label}-${suffix}@example.test`, `TV4 ${label}`]))[0]!.id;
    created.users.push(id);
    return id;
  }
  async function enrolled(label: string): Promise<ResolvedWebUser> {
    const id = await user(label);
    const cohortId = (await q<{ id: string }>(
      "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, status) VALUES ($1, $2, $3, $4, current_date, 'in_progress') RETURNING id",
      [courseId, versionId, `TV4-${label}-${suffix}`, `Lớp ${label}`],
    ))[0]!.id;
    created.cohorts.push(cohortId);
    created.enrollments.push((await q<{ id: string }>("INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, 'active', now()) RETURNING id", [id, cohortId]))[0]!.id);
    return asUser(id, ["student"]);
  }
  const bai = async (id: string) => (await q<Record<string, unknown>>("SELECT * FROM lop_hoc.bai_viet WHERE id = $1", [id]))[0]!;
  const khoCua = (baiId: string) =>
    q<DongKho>(
      `SELECT id::text, title, noi_dung, content_sha256, ingest_status, deleted_at IS NOT NULL AS deleted, uploaded_by::text, scope, mime_type, file_size_bytes::text
         FROM lop_hoc.knowledge_documents WHERE nguon = 'bai_viet' AND bai_viet_id = $1 ORDER BY id`,
      [baiId],
    );
  const khoSong = async (baiId: string) => (await khoCua(baiId)).filter((d) => !d.deleted);
  const toanBoKhoRepo = () =>
    q("SELECT id::text, repo_path, content_sha256, ingest_status, deleted_at FROM lop_hoc.knowledge_documents WHERE nguon = 'repo' ORDER BY id");

  /** Bài đã đăng của học viên, chưa bật cờ Bé Thông. */
  async function daDang(tacGia: ResolvedWebUser, tieuDe: string, md: string, phuDe?: string): Promise<string> {
    const id = (await viet.taoNhap(tacGia, { tieu_de: tieuDe, phu_de: phuDe, nhom: "chia-se", noi_dung_md: md })).id;
    created.bai.push(id);
    // Học viên gửi ⇒ chờ duyệt; staff gửi ⇒ đăng thẳng.
    if ((await viet.gui(tacGia, id, auditCua(tacGia))).trang_thai === "cho_duyet") await duyet.duyet(giangVien, id, {}, auditCua(giangVien));
    return id;
  }
  const batCo = (id: string) => duyet.capNhatQuanTri(quanTri, id, { cho_be_thong: true }, auditCua(quanTri));
  const tatCo = (id: string) => duyet.capNhatQuanTri(quanTri, id, { cho_be_thong: false }, auditCua(quanTri));

  beforeAll(async () => {
    db = new Client({ connectionString: fixtureUrl });
    await db.connect();
    prisma = new PrismaClient({ datasources: { db: { url: apiUrl } } });
    const prismaService = prisma as never;
    const access = new ThuVienAccessService(prismaService);
    const kho = new ThuVienKhoService();
    const vietRepo = new ThuVienVietRepository(prismaService);
    viet = new ThuVienVietService(access, vietRepo, prismaService, fakeStorage, new AuditWriterService(), { get: () => undefined } as never, kho, thongBao);
    duyet = new ThuVienDuyetService(access, new ThuVienDuyetRepository(prismaService), vietRepo, prismaService, fakeStorage, new AuditWriterService(), kho, thongBao);
    courseId = (await q<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Khoá đồng bộ kho') RETURNING id", [`tv4-course-${suffix}`]))[0]!.id;
    versionId = (await q<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'TV4 v1') RETURNING id", [courseId, `tv4-${suffix}`]))[0]!.id;
    giangVien = asUser(await user("giang-vien"), ["trainer"]);
    quanTri = asUser(await user("quan-tri"), ["academic_admin"]);
  });

  beforeEach(async () => {
    soTest += 1;
    hocVien = await enrolled(`hoc-vien-${soTest}`);
  });

  afterAll(async () => {
    await q("DELETE FROM lop_hoc.knowledge_documents WHERE bai_viet_id = ANY($1::bigint[])", [created.bai]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.knowledge_documents WHERE id = ANY($1::bigint[])", [created.kho]).catch(() => undefined);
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

  it("bài đã đăng nhưng chưa bật cờ ⇒ kho không có dòng nào", async () => {
    const id = await daDang(hocVien, "Bài chưa bật cờ Bé Thông", "Nội dung.");
    expect(await khoCua(id)).toHaveLength(0);
  });

  it("bật cờ ⇒ đúng một dòng kho pending: văn bản đúng khuôn, sha256 tính trong DB, tác giả là người tải", async () => {
    const id = await daDang(hocVien, "Cách viết đề bài cho AI", "Nói rõ vai và đầu ra.", "Ba bước ngắn");
    await batCo(id);
    const dong = await khoSong(id);
    expect(dong).toHaveLength(1);
    const khuon = "# Cách viết đề bài cho AI\n\nBa bước ngắn\n\nNói rõ vai và đầu ra.";
    expect(dong[0]).toMatchObject({ title: "Cách viết đề bài cho AI", noi_dung: khuon, ingest_status: "pending", scope: "global", mime_type: "text/markdown", uploaded_by: hocVien.userId });
    expect(dong[0]!.content_sha256).toBe(sha(khuon));
    expect(Number(dong[0]!.file_size_bytes)).toBe(Buffer.byteLength(khuon, "utf8"));
  });

  it("ảnh anh:<id> trong bài chỉ còn chú thích chữ trong kho", async () => {
    const id = (await viet.taoNhap(hocVien, { tieu_de: "Bài có ảnh minh hoạ", nhom: "chia-se", noi_dung_md: "Mở đầu." })).id;
    created.bai.push(id);
    const anhId = (await q<{ id: string }>(
      "INSERT INTO lop_hoc.bai_viet_anh (bai_viet_id, r2_key, mime, size_bytes, tao_boi) VALUES ($1, $2, 'image/png', 10, $3) RETURNING id",
      [id, `thu-vien/anh/${id}/${suffix}.png`, hocVien.userId],
    ))[0]!.id;
    const md = `Mở đầu.\n\n![Sơ đồ ba bước](anh:${anhId})\n\nKết.`;
    await viet.sua(hocVien, id, { noi_dung_md: md }, auditCua(hocVien));
    await viet.gui(hocVien, id, auditCua(hocVien));
    await duyet.duyet(giangVien, id, {}, auditCua(giangVien));
    await batCo(id);
    const [dong] = await khoSong(id);
    expect(dong!.noi_dung).toBe("# Bài có ảnh minh hoạ\n\nMở đầu.\n\nSơ đồ ba bước\n\nKết.");
    expect(dong!.noi_dung).not.toContain("anh:");
    expect((await bai(id)).noi_dung_md).toContain(`anh:${anhId}`);
  });

  it("sửa nội dung bài đã bật cờ ⇒ bản cũ xoá mềm, bản mới pending; sửa không đổi chữ ⇒ không thêm dòng", async () => {
    const id = await daDang(giangVien, "Bài của giảng viên có cờ", "Bản một.");
    await batCo(id);
    const [cu] = await khoSong(id);
    await viet.sua(giangVien, id, { noi_dung_md: "Bản hai." }, auditCua(giangVien));
    const sau = await khoCua(id);
    expect(sau).toHaveLength(2);
    expect(sau.find((d) => d.id === cu!.id)!.deleted).toBe(true);
    const [moi] = await khoSong(id);
    expect(moi).toMatchObject({ noi_dung: "# Bài của giảng viên có cờ\n\nBản hai.", ingest_status: "pending" });
    expect(moi!.id).not.toBe(cu!.id);

    await duyet.capNhatQuanTri(quanTri, id, { nhom: "ky-thuat" }, auditCua(quanTri));
    expect(await khoCua(id)).toHaveLength(2);
  });

  it("duyệt bản sửa của học viên ⇒ kho theo bản mới; bản sửa chưa duyệt thì kho giữ bản cũ", async () => {
    const id = await daDang(hocVien, "Bài học viên có bản sửa", "Bản đang hiện.");
    await batCo(id);
    await viet.sua(hocVien, id, { noi_dung_md: "Bản sửa chờ duyệt." }, auditCua(hocVien));
    expect((await khoSong(id))[0]!.noi_dung).toBe("# Bài học viên có bản sửa\n\nBản đang hiện.");
    await duyet.duyet(giangVien, id, {}, auditCua(giangVien));
    const dong = await khoSong(id);
    expect(dong).toHaveLength(1);
    expect(dong[0]!.noi_dung).toBe("# Bài học viên có bản sửa\n\nBản sửa chờ duyệt.");
  });

  it("từ chối bản sửa ⇒ kho không đổi", async () => {
    const id = await daDang(hocVien, "Bài học viên bản sửa bị từ chối", "Bản đang hiện.");
    await batCo(id);
    const truoc = await khoCua(id);
    await viet.sua(hocVien, id, { noi_dung_md: "Bản sửa sẽ bị từ chối." }, auditCua(hocVien));
    await duyet.tuChoi(giangVien, id, { ly_do: "Bản sửa làm mất ý chính" }, auditCua(giangVien));
    expect(await khoCua(id)).toEqual(truoc);
  });

  it("tắt cờ ⇒ không còn bản sống; bật lại ⇒ lại đúng một bản sống", async () => {
    const id = await daDang(hocVien, "Bài bật tắt cờ nhiều lần", "Nội dung.");
    await batCo(id);
    await tatCo(id);
    expect(await khoSong(id)).toHaveLength(0);
    await batCo(id);
    expect(await khoSong(id)).toHaveLength(1);
    expect(await khoCua(id)).toHaveLength(2);
  });

  it("gỡ bài ⇒ không còn bản sống", async () => {
    const id = await daDang(hocVien, "Bài sẽ bị gỡ khỏi kho", "Nội dung.");
    await batCo(id);
    await duyet.go(giangVien, id, { ly_do: "Thông tin đã lỗi thời" }, auditCua(giangVien));
    expect(await khoSong(id)).toHaveLength(0);
    expect((await bai(id)).cho_be_thong).toBe(false);
  });

  it("bài đội: kho `nguon = repo` không đổi dù ghim, đổi nhóm; gỡ bị chặn (409) và cũng không đổi gì", async () => {
    const path = `Z8-kho-${suffix}.md`;
    const baiId = (await q<{ id: string }>(
      "INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, nhom, trang_thai, dang_luc, cho_be_thong, repo_path) VALUES ($1, $2, 'Bài đội về kho', 'x', 'chia-se', 'da_dang', now(), true, $3) RETURNING id",
      [`bai-doi-kho-${suffix}`, hocVien.userId, path],
    ))[0]!.id;
    created.bai.push(baiId);
    const noiDung = "# Bài đội về kho\n\nx";
    const khoId = (await q<{ id: string }>(
      "INSERT INTO lop_hoc.knowledge_documents (scope, title, mime_type, file_size_bytes, nguon, repo_path, content_sha256, noi_dung, ingest_status) VALUES ('global', 'Bài đội về kho', 'text/markdown', $1, 'repo', $2, $3, $4, 'ingested') RETURNING id",
      [Buffer.byteLength(noiDung), path, sha(noiDung), noiDung],
    ))[0]!.id;
    created.kho.push(khoId);
    const truoc = await toanBoKhoRepo();

    await duyet.capNhatQuanTri(quanTri, baiId, { ghim: true, nhom: "ky-thuat" }, auditCua(quanTri));
    await expect(duyet.go(giangVien, baiId, { ly_do: "Gỡ bài đội thử" }, auditCua(giangVien))).rejects.toMatchObject({ code: "THU_VIEN_BAI_NGUON_REPO" });

    expect(await toanBoKhoRepo()).toEqual(truoc);
    expect(await khoCua(baiId)).toHaveLength(0);
  });

  it("lỗi đồng bộ kho giữa transaction ⇒ không có bài da_dang + cờ mà thiếu dòng kho (cờ không đổi)", async () => {
    const id = await daDang(hocVien, "Bài lỗi khi đồng bộ kho", "Nội dung.");
    const hong = { dongBoKho: async () => { throw new Error("kho hỏng"); } } as unknown as ThuVienKhoService;
    const prismaService = prisma as never;
    const access = new ThuVienAccessService(prismaService);
    const dich = new ThuVienDuyetService(access, new ThuVienDuyetRepository(prismaService), new ThuVienVietRepository(prismaService), prismaService, fakeStorage, new AuditWriterService(), hong, thongBao);
    await expect(dich.capNhatQuanTri(quanTri, id, { cho_be_thong: true }, auditCua(quanTri))).rejects.toThrow("kho hỏng");
    expect((await bai(id)).cho_be_thong).toBe(false);
    expect(await khoCua(id)).toHaveLength(0);

    // Duyệt bài mới cũng không để lại trạng thái nửa vời.
    const cho = (await viet.taoNhap(hocVien, { tieu_de: "Bài chờ duyệt kho hỏng", nhom: "chia-se", noi_dung_md: "x" })).id;
    created.bai.push(cho);
    await viet.gui(hocVien, cho, auditCua(hocVien));
    await expect(dich.duyet(giangVien, cho, {}, auditCua(giangVien))).rejects.toThrow("kho hỏng");
    expect((await bai(cho)).trang_thai).toBe("cho_duyet");
  });

  it("hai dòng kho sống cho một bài bị DB từ chối (UNIQUE từng phần)", async () => {
    const id = await daDang(hocVien, "Bài không được có hai dòng kho", "Nội dung.");
    await batCo(id);
    const [dong] = await khoSong(id);
    await expect(
      q(
        "INSERT INTO lop_hoc.knowledge_documents (scope, title, mime_type, file_size_bytes, nguon, bai_viet_id, content_sha256, noi_dung) VALUES ('global', 't', 'text/markdown', 1, 'bai_viet', $1, $2, 'x')",
        [id, sha("khác")],
      ),
    ).rejects.toThrow(/uq_knowledge_documents_bai_viet/);
    expect(dong).toBeDefined();
  });
});
