import { PrismaClient } from "@prisma/client";
import { Client } from "pg";
import { dongBoKhoHangLoat } from "./dong-bo-kho-hang-loat";
import { noiDungChoKho } from "./thu-vien-kho";
import { ThuVienKhoService } from "./thu-vien-kho.service";

/**
 * Nạp kho hàng loạt cho bài viết đã tách khỏi repo (`.ai/DC-tach-bai-doi-khoi-repo.md`): PostgreSQL thật, ghi bằng quyền
 * của `hnca_api_user`; fixture đi qua kết nối chủ sở hữu. Mọi lần gọi đều giới hạn `chiId` vào bài của file này để không
 * đụng dữ liệu của test khác trên DB test dùng chung.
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

describe("dongBoKhoHangLoat — nạp kho Bé Thông cho bài viết thiếu dòng kho", () => {
  let db: Client;
  let prisma: PrismaClient;
  const kho = new ThuVienKhoService();
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const created = { users: [] as string[], bai: [] as string[] };
  let tacGia = "";
  let soBai = 0;

  const q = async <T extends Record<string, unknown>>(text: string, values: unknown[] = []): Promise<T[]> => (await db.query<T>(text, values)).rows;

  async function bai(f: { trangThai?: string; choBeThong?: boolean; xoaMem?: boolean; repoPath?: string | null; loai?: string; maBai?: string | null } = {}) {
    soBai += 1;
    const trangThai = f.trangThai ?? "da_dang";
    const id = (await q<{ id: string }>(
      `INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, phu_de, noi_dung_md, trang_thai, ly_do_go, dang_luc, cho_be_thong, xoa_luc, repo_path, loai, ma_bai)
       VALUES ($1, $2, $3, 'Phụ đề', $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
      [
        `kho-hl-${suffix}-${soBai}`, tacGia, `Bài nạp kho ${soBai} ${suffix}`, `Nội dung bài ${soBai}.`, trangThai,
        trangThai === "go" ? "Trùng bài" : null, trangThai === "da_dang" ? new Date() : null, f.choBeThong ?? trangThai === "da_dang",
        f.xoaMem ? new Date() : null, f.repoPath ?? null, f.loai ?? "bai", f.maBai ?? null,
      ],
    ))[0]!.id;
    created.bai.push(id);
    return id;
  }
  const khoSong = (baiId: string) =>
    q<{ id: string; noi_dung: string; ingest_status: string; scope: string }>(
      "SELECT id::text, noi_dung, ingest_status, scope FROM lop_hoc.knowledge_documents WHERE nguon = 'bai_viet' AND bai_viet_id = $1 AND deleted_at IS NULL",
      [baiId],
    );

  beforeAll(async () => {
    db = new Client({ connectionString: fixtureUrl });
    await db.connect();
    prisma = new PrismaClient({ datasources: { db: { url: apiUrl } } });
    tacGia = (await q<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Tác giả nạp kho') RETURNING id", [`kho-hl-${suffix}@example.test`]))[0]!.id;
    created.users.push(tacGia);
  });

  afterAll(async () => {
    await q("DELETE FROM lop_hoc.knowledge_documents WHERE bai_viet_id = ANY($1::bigint[])", [created.bai]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.bai_viet WHERE id = ANY($1::bigint[])", [created.bai]).catch(() => undefined);
    await q("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1::bigint[])", [created.users]).catch(() => undefined);
    await prisma.$disconnect();
    await db.end();
  });

  it("chọn đúng bài cần nạp; chạy thử không ghi; --ghi tạo đúng một dòng mỗi bài, nội dung như luồng web; chạy lại không tạo thêm", async () => {
    const can1 = await bai({ maBai: "N1" });
    const can2 = await bai();
    const daCoKho = await bai();
    await prisma.$transaction((tx) => kho.dongBoKho(tx, BigInt(daCoKho)));
    const daGo = await bai({ trangThai: "go" });
    const tatCo = await bai({ choBeThong: false });
    const xoaMem = await bai({ xoaMem: true });
    const conRepo = await bai({ repoPath: `N9-kho-hl-${suffix}.md` });
    const video = await bai({ loai: "video" });
    const cuaFile = [can1, can2, daCoKho, daGo, tatCo, xoaMem, conRepo, video].map(BigInt);

    const thu = await dongBoKhoHangLoat(prisma, kho, false, cuaFile);
    expect(thu).toEqual({ canNap: [can1, can2], daNap: 0 });
    expect(await khoSong(can1)).toEqual([]);

    const ghi = await dongBoKhoHangLoat(prisma, kho, true, cuaFile);
    expect(ghi).toEqual({ canNap: [can1, can2], daNap: 2 });
    for (const id of [can1, can2]) {
      const rows = await khoSong(id);
      expect(rows).toHaveLength(1);
      const b = (await q<{ tieu_de: string; phu_de: string | null; noi_dung_md: string }>("SELECT tieu_de, phu_de, noi_dung_md FROM lop_hoc.bai_viet WHERE id = $1", [id]))[0]!;
      expect(rows[0]).toMatchObject({ noi_dung: noiDungChoKho(b.tieu_de, b.phu_de, b.noi_dung_md), ingest_status: "pending", scope: "global" });
    }
    for (const id of [daGo, tatCo, xoaMem, conRepo, video]) expect(await khoSong(id)).toEqual([]);
    expect(await khoSong(daCoKho)).toHaveLength(1);

    expect(await dongBoKhoHangLoat(prisma, kho, true, cuaFile)).toEqual({ canNap: [], daNap: 0 });
    expect(await khoSong(can1)).toHaveLength(1);
  });

  it("chiId chỉ nạp đúng bài được nêu", async () => {
    const a = await bai();
    const b = await bai();
    expect(await dongBoKhoHangLoat(prisma, kho, true, [BigInt(a)])).toEqual({ canNap: [a], daNap: 1 });
    expect(await khoSong(a)).toHaveLength(1);
    expect(await khoSong(b)).toEqual([]);
  });
});
