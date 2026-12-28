import { PrismaClient } from "@prisma/client";
import { Client } from "pg";
import { ThuVienKhoService } from "../thu-vien/thu-vien-kho.service";
import { baiVietCuaTaiLieu } from "./bai-viet-cua-tai-lieu";

/**
 * Đường dẫn bài viết trong trích nguồn Bé Thông (`.ai/DC-tach-bai-doi-khoi-repo.md` D3): PostgreSQL thật, đọc bằng quyền của
 * `hnca_api_user`; fixture đi qua kết nối chủ sở hữu. Mã bài dùng số ngẫu nhiên để không đụng bài của test khác trên DB chung.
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

describe("baiVietCuaTaiLieu — mã bài viết thường hoặc slug", () => {
  let db: Client;
  let prisma: PrismaClient;
  const kho = new ThuVienKhoService();
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const created = { users: [] as string[], bai: [] as string[] };
  let tacGia = "";
  let soBai = 0;

  const q = async <T extends Record<string, unknown>>(text: string, values: unknown[] = []): Promise<T[]> => (await db.query<T>(text, values)).rows;
  const maNgauNhien = () => `Q${Math.floor(Math.random() * 1e9)}`;

  async function bai(f: { maBai?: string | null; slug?: string } = {}) {
    soBai += 1;
    const slug = f.slug ?? `duong-dan-${suffix}-${soBai}`;
    const id = (await q<{ id: string }>(
      `INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, trang_thai, dang_luc, cho_be_thong, ma_bai)
       VALUES ($1, $2, $3, 'Nội dung.', 'da_dang', now(), true, $4) RETURNING id`,
      [slug, tacGia, `Bài đường dẫn ${soBai} ${suffix}`, f.maBai ?? null],
    ))[0]!.id;
    created.bai.push(id);
    return { id, slug };
  }
  async function taiLieu(baiId: string): Promise<bigint> {
    await prisma.$transaction((tx) => kho.dongBoKho(tx, BigInt(baiId)));
    const row = (await q<{ id: string }>(
      "SELECT id::text FROM lop_hoc.knowledge_documents WHERE nguon = 'bai_viet' AND bai_viet_id = $1 AND deleted_at IS NULL",
      [baiId],
    ))[0]!;
    return BigInt(row.id);
  }

  beforeAll(async () => {
    db = new Client({ connectionString: fixtureUrl });
    await db.connect();
    prisma = new PrismaClient({ datasources: { db: { url: apiUrl } } });
    tacGia = (await q<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Tác giả đường dẫn') RETURNING id", [`duong-dan-${suffix}@example.test`]))[0]!.id;
    created.users.push(tacGia);
  });

  afterAll(async () => {
    await q("DELETE FROM lop_hoc.knowledge_documents WHERE bai_viet_id = ANY($1::bigint[])", [created.bai]).catch(() => undefined);
    await q("DELETE FROM lop_hoc.bai_viet WHERE id = ANY($1::bigint[])", [created.bai]).catch(() => undefined);
    await q("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1::bigint[])", [created.users]).catch(() => undefined);
    await prisma.$disconnect();
    await db.end();
  });

  it("mã riêng một bài ⇒ mã viết thường; mã trùng slug bài khác, mã của hai bài, bài không mã ⇒ slug; cờ song theo bài", async () => {
    const maRieng = maNgauNhien();
    const coMa = await bai({ maBai: maRieng });

    const maDungSlug = maNgauNhien();
    const maTrungSlug = await bai({ maBai: maDungSlug });
    await bai({ slug: maDungSlug.toLowerCase() });

    const maChung = maNgauNhien();
    const chung1 = await bai({ maBai: maChung });
    const chung2 = await bai({ maBai: maChung });

    const khongMa = await bai();
    const daTat = await bai({ maBai: maNgauNhien() });

    const ids = {
      coMa: await taiLieu(coMa.id),
      maTrungSlug: await taiLieu(maTrungSlug.id),
      chung1: await taiLieu(chung1.id),
      chung2: await taiLieu(chung2.id),
      khongMa: await taiLieu(khongMa.id),
      daTat: await taiLieu(daTat.id),
    };
    await q("UPDATE lop_hoc.bai_viet SET cho_be_thong = false WHERE id = $1", [daTat.id]);

    const kq = await baiVietCuaTaiLieu(prisma, Object.values(ids));
    const lay = (id: bigint) => kq.get(id.toString());
    expect(lay(ids.coMa)).toEqual({ duongDan: maRieng.toLowerCase(), song: true });
    expect(lay(ids.maTrungSlug)).toEqual({ duongDan: maTrungSlug.slug, song: true });
    expect(lay(ids.chung1)).toEqual({ duongDan: chung1.slug, song: true });
    expect(lay(ids.chung2)).toEqual({ duongDan: chung2.slug, song: true });
    expect(lay(ids.khongMa)).toEqual({ duongDan: khongMa.slug, song: true });
    expect(lay(ids.daTat)?.song).toBe(false);
    expect(kq.size).toBe(6);
  });

  it("không có id ⇒ không truy vấn, kết quả rỗng", async () => {
    expect((await baiVietCuaTaiLieu(prisma, [])).size).toBe(0);
  });
});
