import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import pg from "pg";
import { IngestionDb } from "./db.js";
import type { RepoImageStore } from "./r2-image-store.js";
import { readRepoDir } from "./repo-sync.js";
import { syncBaiVietFromRepo, type BaiVietSyncResult } from "./repo-bai-viet-sync.js";

// Chạy trên Postgres thật (DB test đã chạy `db/run-migrations.mjs`), kết nối ingestion bằng ĐÚNG role `hnca_ingestion_user`
// (SET ROLE qua tham số `options`). R2 là bản giả giữ trạng thái. THROW (không skip) khi thiếu DATABASE_URL hoặc DB không
// rõ ràng là DB test. Không đụng `knowledge_documents`. Giữ khoá `BAI_DOI_LOCK_KEY` suốt vòng đời: migration 076 từ chối áp
// khi DB có bài đội mà số bài khớp không đủ 63, nên `repo-sync.integration.spec.ts` (áp lại 076) chỉ áp khi spec này đã dọn xong.
const ADMIN_URL = process.env.DATABASE_URL;
if (!ADMIN_URL) {
  throw new Error("repo-bai-viet-sync.integration.spec.ts cần DATABASE_URL của DB test đã chạy migration (đến 078).");
}
const dbName = /\/([^/?]+)(\?.*)?$/.exec(ADMIN_URL)?.[1];
if (!dbName || dbName === "hnca" || !dbName.toLowerCase().includes("test")) {
  throw new Error(`repo-bai-viet-sync.integration.spec.ts: DATABASE_URL ("${dbName ?? "?"}") không rõ ràng là DB test — từ chối chạy.`);
}

const INGESTION_ROLE = "hnca_ingestion_user";
const GRANT_LOCK_KEY = 7_250_924_001; // cùng khoá với tests/invariants/lib/db-grant-lock.mjs
/** Giữ trong lúc DB có bài đội của spec này; luôn lấy TRƯỚC `GRANT_LOCK_KEY`. */
const BAI_DOI_LOCK_KEY = 7_250_924_002;
const MIGRATIONS = new URL("../../../db/migrations/", import.meta.url);

function ingestionUrl(): string {
  const url = new URL(ADMIN_URL!);
  url.searchParams.set("options", `-c role=${INGESTION_ROLE}`);
  return url.toString();
}

/** Bản giả của kho ảnh R2: nhớ khoá đã ghi, đếm HEAD/PUT. */
class FakeImages implements RepoImageStore {
  readonly objects = new Map<string, { bytes: number; contentType: string }>();
  heads = 0;
  puts: string[] = [];
  failPutWith: Error | null = null;

  async exists(key: string): Promise<boolean> {
    this.heads += 1;
    return this.objects.has(key);
  }

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    if (this.failPutWith) throw this.failPutWith;
    this.puts.push(key);
    this.objects.set(key, { bytes: body.length, contentType });
  }
}

const SVG_A = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>';
const SVG_B = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><circle r="5"/></svg>';
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

const admin = new pg.Client({ connectionString: ADMIN_URL });
const marker = `bv${Date.now().toString(36)}`;
let authorId: string;
let workDir: string;
let db: IngestionDb;
let dir: string;
let images: FakeImages;

const SEED = `A91-${marker}-goc.md`;
const slugOf = (file: string) => file.replace(/^[A-Z][0-9]+[A-Z]?-/, "").replace(/\.md$/, "");

interface BaiRow {
  id: string;
  slug: string;
  tieu_de: string;
  noi_dung_md: string;
  nhom: string | null;
  trang_thai: string;
  tac_gia_id: string;
  cho_be_thong: boolean;
  ghim: boolean;
  repo_path: string | null;
  ly_do_go: string | null;
  sua_luc: string;
  xmin: string;
  goi_y_hoi_be_thong: string | null;
}

async function bai(file: string): Promise<BaiRow | undefined> {
  const { rows } = await admin.query<BaiRow>(
    `SELECT id::text, slug, tieu_de, noi_dung_md, nhom, trang_thai, tac_gia_id::text, cho_be_thong, ghim, repo_path, ly_do_go,
            goi_y_hoi_be_thong,
            sua_luc::text, xmin::text
       FROM lop_hoc.bai_viet WHERE slug = $1`,
    [slugOf(file)],
  );
  return rows[0];
}

async function auditCount(baiId: string): Promise<number> {
  const { rows } = await admin.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM he_thong.audit_logs
      WHERE action = 'thu_vien.dong_bo_repo' AND resource_type = 'thu_vien_bai' AND resource_id = $1`,
    [baiId],
  );
  return Number(rows[0]!.n);
}

function article(file: string, heading: string, body: string): string {
  return `# ${heading} ${marker}\n\n${body}\n`;
}

async function writeFiles(files: Record<string, string>): Promise<void> {
  await mkdir(join(dir, "hinh"), { recursive: true });
  for (const [name, content] of Object.entries(files)) await writeFile(join(dir, name), content, "utf8");
}

async function sync(): Promise<BaiVietSyncResult> {
  const errors: string[] = [];
  const snapshot = await readRepoDir(dir, errors);
  const result = await syncBaiVietFromRepo(db, images, dir, snapshot);
  result.errors.unshift(...errors);
  return result;
}

describe("đồng bộ bài đội từ repo vào bai_viet (DB thật, role hnca_ingestion_user, R2 giả)", () => {
  let othersBefore: Array<{ id: string; trang_thai: string; ly_do_go: string | null; cho_be_thong: boolean }>;

  before(async () => {
    await admin.connect();
    await admin.query("SELECT pg_advisory_lock($1)", [BAI_DOI_LOCK_KEY]);
    await admin.query("SELECT pg_advisory_lock($1)", [GRANT_LOCK_KEY]);
    try {
      await admin.query(`DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${INGESTION_ROLE}') THEN CREATE ROLE ${INGESTION_ROLE}; END IF;
      END $$`);
      // 078 cấp EXECUTE cho chữ ký năm tham số; áp lại để role mới tạo ở trên cũng có quyền.
      await admin.query(await readFile(new URL("076_thu_vien_viet_bai.sql", MIGRATIONS), "utf8"));
      await admin.query(await readFile(new URL("078_bai_viet_goi_y_hoi_be_thong.sql", MIGRATIONS), "utf8"));
    } finally {
      await admin.query("SELECT pg_advisory_unlock($1)", [GRANT_LOCK_KEY]);
    }
    const user = await admin.query<{ id: string }>(
      "INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id::text",
      [`${marker}@example.test`, `Tác giả ${marker}`],
    );
    authorId = user.rows[0]!.id;
    // Các bài đội của spec khác trên DB dùng chung: hàm gỡ chạy trên mọi bài có `repo_path`, nên ghi lại để trả về như cũ.
    othersBefore = (
      await admin.query(
        `SELECT id::text, trang_thai, ly_do_go, cho_be_thong FROM lop_hoc.bai_viet WHERE repo_path IS NOT NULL AND slug NOT LIKE $1`,
        [`${marker}%`],
      )
    ).rows;
    workDir = await mkdtemp(join(tmpdir(), "bai-viet-sync-"));
  });

  after(async () => {
    await cleanup();
    for (const row of othersBefore) {
      await admin.query(`UPDATE lop_hoc.bai_viet SET trang_thai = $2, ly_do_go = $3, cho_be_thong = $4 WHERE id = $1`, [
        row.id,
        row.trang_thai,
        row.ly_do_go,
        row.cho_be_thong,
      ]);
    }
    await admin.query("DELETE FROM he_thong.nguoi_dung WHERE id = $1", [authorId]);
    await admin.query("SELECT pg_advisory_unlock($1)", [BAI_DOI_LOCK_KEY]);
    await admin.end();
    await rm(workDir, { recursive: true, force: true });
  });

  async function cleanup(): Promise<void> {
    const ids = `SELECT id FROM lop_hoc.bai_viet WHERE slug LIKE '%${marker}%'`;
    await admin.query(`DELETE FROM lop_hoc.bai_viet_anh WHERE bai_viet_id IN (${ids})`);
    await admin.query(`DELETE FROM lop_hoc.bai_viet WHERE id IN (${ids})`);
  }

  beforeEach(async () => {
    await cleanup();
    // Hàm đồng bộ lấy tác giả bài mới từ các bài đội đã có ⇒ gieo một bài đội gốc, ứng với tệp SEED luôn có trong thư mục.
    await admin.query(
      `INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, nhom, trang_thai, cho_be_thong, duyet_boi, duyet_luc, dang_luc, repo_path)
       VALUES ($1, $2, $3, 'Nội dung gốc.', 'lam-viec-voi-ai', 'da_dang', true, $2, now(), now(), $4)`,
      [slugOf(SEED), authorId, `Bài gốc ${marker}`, SEED],
    );
    db = new IngestionDb({ INGESTION_DATABASE_URL: ingestionUrl() });
    images = new FakeImages();
    dir = await mkdtemp(join(workDir, "dir-"));
    await writeFiles({ [SEED]: article(SEED, "Bài gốc", "Nội dung gốc.") });
  });

  afterEach(async () => {
    await db.close();
  });

  it("role ingestion không INSERT/UPDATE/DELETE trực tiếp được bai_viet và bai_viet_anh", async () => {
    const pool = new pg.Pool({ connectionString: ingestionUrl() });
    try {
      assert.equal((await pool.query<{ current_user: string }>("SELECT current_user")).rows[0]!.current_user, INGESTION_ROLE);
      const attempts = [
        `UPDATE lop_hoc.bai_viet SET tieu_de = 'Đổi trực tiếp' WHERE slug = '${slugOf(SEED)}'`,
        `UPDATE lop_hoc.bai_viet SET trang_thai = 'go', ly_do_go = 'x' WHERE slug = '${slugOf(SEED)}'`,
        `DELETE FROM lop_hoc.bai_viet WHERE slug = '${slugOf(SEED)}'`,
        `INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md) VALUES ('${marker}-lau', ${authorId}, 'Lách quyền', 'x')`,
        `INSERT INTO lop_hoc.bai_viet_anh (bai_viet_id, r2_key, mime, size_bytes, tao_boi) VALUES (1, 'k', 'image/png', 1, ${authorId})`,
        `SELECT 1 FROM lop_hoc.bai_viet LIMIT 1`,
      ];
      for (const sql of attempts) {
        await assert.rejects(pool.query(sql), (err: { code?: string }) => err.code === "42501", sql);
      }
    } finally {
      await pool.end();
    }
    assert.equal((await bai(SEED))!.tieu_de, `Bài gốc ${marker}`, "bài không bị đổi");
  });

  it("tệp mới ⇒ bài da_dang đúng nhóm, slug theo tên tệp, cho Bé Thông, tác giả của các bài đội, một dòng audit không người thực hiện", async () => {
    const file = `D92-${marker}-moi.md`;
    await writeFiles({ [file]: article(file, "Bài mới", "Thân bài mới.") });
    const result = await sync();
    assert.deepEqual(result.errors, []);
    assert.equal(result.created, 1);
    const row = (await bai(file))!;
    assert.equal(row.trang_thai, "da_dang");
    assert.equal(row.nhom, "khach-hang");
    assert.equal(row.repo_path, file);
    assert.equal(row.cho_be_thong, true);
    assert.equal(row.tac_gia_id, authorId);
    assert.equal(row.tieu_de, `Bài mới ${marker}`);
    assert.equal(row.noi_dung_md, "Thân bài mới.\n", "thân bài không có dòng tiêu đề");
    assert.equal(await auditCount(row.id), 1);
    const audit = await admin.query(
      `SELECT actor_id, kenh FROM he_thong.audit_logs WHERE action = 'thu_vien.dong_bo_repo' AND resource_id = $1`,
      [row.id],
    );
    assert.equal(audit.rows[0].actor_id, null);
    assert.equal(audit.rows[0].kenh, "worker");
  });

  it("sửa tệp ⇒ tiêu đề và nội dung đổi, slug/trạng thái/tác giả/nhóm/ghim giữ nguyên", async () => {
    await admin.query(`UPDATE lop_hoc.bai_viet SET ghim = true WHERE slug = $1`, [slugOf(SEED)]);
    const before = (await bai(SEED))!;
    await writeFiles({ [SEED]: article(SEED, "Bài gốc đã sửa", "Nội dung đã sửa.") });
    const result = await sync();
    assert.deepEqual(result.errors, []);
    assert.equal(result.updated, 1);
    const after = (await bai(SEED))!;
    assert.equal(after.tieu_de, `Bài gốc đã sửa ${marker}`);
    assert.equal(after.noi_dung_md, "Nội dung đã sửa.\n");
    for (const field of ["id", "slug", "trang_thai", "tac_gia_id", "nhom", "ghim", "cho_be_thong", "repo_path"] as const) {
      assert.equal(after[field], before[field], field);
    }
    assert.equal(await auditCount(after.id), 1);
  });

  it("câu gợi ý Hỏi Bé Thông: bài mới nhận câu đầu, bài sửa đổi câu, mất mục hoặc quá 300 ký tự ⇒ null", async () => {
    const file = `D91-${marker}-goi-y.md`;
    const withPrompt = (prompt: string) => `Nội dung.\n\n## Hỏi Bé Thông khi bị kẹt\nDẫn nhập.\n- “${prompt}”\n- “Câu sau.”`;
    await writeFiles({ [file]: article(file, "Bài có gợi ý", withPrompt("Câu hỏi đầu tiên?")) });
    await sync();
    assert.equal((await bai(file))!.goi_y_hoi_be_thong, "Câu hỏi đầu tiên?");

    await writeFiles({ [file]: article(file, "Bài có gợi ý", withPrompt("Câu hỏi đã sửa?")) });
    await sync();
    assert.equal((await bai(file))!.goi_y_hoi_be_thong, "Câu hỏi đã sửa?");

    await writeFiles({ [file]: article(file, "Bài có gợi ý", "Nội dung không còn mục gợi ý.") });
    await sync();
    assert.equal((await bai(file))!.goi_y_hoi_be_thong, null);

    await writeFiles({ [file]: article(file, "Bài có gợi ý", withPrompt("a".repeat(301))) });
    await sync();
    assert.equal((await bai(file))!.goi_y_hoi_be_thong, null);
  });

  it("chạy lại khi không đổi gì ⇒ không UPDATE (xmin giữ nguyên) và không thêm dòng audit", async () => {
    const file = `D93-${marker}-giu.md`;
    await writeFiles({ [file]: article(file, "Bài giữ", "Không đổi.") });
    await sync();
    const first = (await bai(file))!;
    const seedFirst = (await bai(SEED))!;
    const auditsBefore = [await auditCount(first.id), await auditCount(seedFirst.id)];

    const result = await sync();
    assert.deepEqual(result.errors, []);
    assert.equal(result.created + result.updated + result.removed, 0);
    assert.equal(result.unchanged, 2);
    const second = (await bai(file))!;
    assert.equal(second.xmin, first.xmin, "dòng không bị ghi");
    assert.equal(second.sua_luc, first.sua_luc);
    assert.deepEqual([await auditCount(first.id), await auditCount(seedFirst.id)], auditsBefore);
  });

  it("tệp bị xoá ⇒ bài chuyển go (cờ Bé Thông tắt, có lý do, một dòng audit); bài chỉ có tệp còn lại giữ nguyên", async () => {
    const file = `D94-${marker}-mat.md`;
    await writeFiles({ [file]: article(file, "Bài sẽ mất", "Rồi biến mất.") });
    await sync();
    const seedBefore = (await bai(SEED))!;
    await rm(join(dir, file));
    const result = await sync();
    assert.deepEqual(result.errors, []);
    assert.equal(result.removed, 1);
    const gone = (await bai(file))!;
    assert.equal(gone.trang_thai, "go");
    assert.equal(gone.cho_be_thong, false);
    assert.ok(gone.ly_do_go && gone.ly_do_go.length > 0);
    assert.equal(await auditCount(gone.id), 2, "một dòng lúc tạo, một dòng lúc gỡ");
    const seedAfter = (await bai(SEED))!;
    assert.equal(seedAfter.xmin, seedBefore.xmin, "bài còn tệp không bị ghi");

    const again = await sync();
    assert.equal(again.removed, 0, "bài đã go không bị gỡ lại");
    assert.equal(await auditCount(gone.id), 2);
  });

  it("bài không có repo_path không bị đụng: không đổi khi sửa, không bị gỡ khi tệp nào cũng không khớp", async () => {
    const ownSlug = `${marker}-nguoi-viet`;
    await admin.query(
      `INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, nhom, trang_thai, cho_be_thong, duyet_boi, duyet_luc, dang_luc)
       VALUES ($1, $2, $3, 'Bài do học viên viết.', 'chia-se', 'da_dang', true, $2, now(), now())`,
      [ownSlug, authorId, `Bài người viết ${marker}`],
    );
    const snapshotOf = async () =>
      JSON.stringify((await admin.query(`SELECT * FROM lop_hoc.bai_viet WHERE slug = $1`, [ownSlug])).rows[0]);
    const before = await snapshotOf();
    await writeFiles({ [SEED]: article(SEED, "Bài gốc sửa", "Sửa để chạy ghi.") });
    const result = await sync();
    assert.deepEqual(result.errors, []);
    assert.equal(result.updated, 1);
    assert.equal(await snapshotOf(), before);
  });

  it("slug của tệp mới trùng bài người viết ⇒ lỗi SQLSTATE 23505, bài kia không bị ghi đè, bài khác vẫn đồng bộ", async () => {
    const file = `D95-${marker}-trung.md`;
    const other = `D96-${marker}-khac.md`;
    await admin.query(
      `INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, trang_thai, duyet_boi, duyet_luc, dang_luc)
       VALUES ($1, $2, $3, 'Bài người viết giữ slug.', 'da_dang', $2, now(), now())`,
      [slugOf(file), authorId, `Bài giữ slug ${marker}`],
    );
    await writeFiles({ [file]: article(file, "Tệp trùng slug", "Không được ghi đè."), [other]: article(other, "Bài khác", "Vẫn vào.") });
    const result = await sync();
    assert.deepEqual(result.errors, [`repo_bai_sync sync_failed file=${file} code=23505`]);
    assert.equal(result.created, 1);
    assert.equal((await bai(file))!.noi_dung_md, "Bài người viết giữ slug.");
    assert.ok(await bai(other));
  });

  it("ảnh: link hinh/ thành anh:<id>, khoá R2 theo nội dung; hai tệp ảnh cùng nội dung chỉ PUT một lần; chạy lại không PUT nữa", async () => {
    const file = `D97-${marker}-anh.md`;
    await writeFiles({
      [file]: article(file, "Bài có ảnh", "![một](hinh/D97-1.svg)\n\n![hai](hinh/D97-2.svg)\n\n![ba](hinh/D97-3.svg)\n\n![mẫu](hinh/<ID>-<số>.svg)"),
      "hinh/D97-1.svg": SVG_A,
      "hinh/D97-2.svg": SVG_A,
      "hinh/D97-3.svg": SVG_B,
    });
    const first = await sync();
    assert.deepEqual(first.errors, []);
    assert.deepEqual([...images.puts].sort(), [`thu-vien/anh-doi/${sha(SVG_A)}.svg`, `thu-vien/anh-doi/${sha(SVG_B)}.svg`].sort());
    assert.equal(first.imagesUploaded, 2);
    assert.equal(first.imagesPresent, 1, "ảnh thứ hai cùng nội dung đã có sau lần PUT đầu");
    for (const object of images.objects.values()) assert.equal(object.contentType, "image/svg+xml");

    const row = (await bai(file))!;
    const rows = (
      await admin.query<{ id: string; r2_key: string; mime: string; size_bytes: string }>(
        `SELECT id::text, r2_key, mime, size_bytes::text FROM lop_hoc.bai_viet_anh WHERE bai_viet_id = $1 ORDER BY r2_key`,
        [row.id],
      )
    ).rows;
    assert.equal(rows.length, 2);
    const idA = rows.find((r) => r.r2_key.includes(sha(SVG_A)))!;
    const idB = rows.find((r) => r.r2_key.includes(sha(SVG_B)))!;
    assert.equal(idA.mime, "image/svg+xml");
    assert.equal(Number(idA.size_bytes), Buffer.byteLength(SVG_A));
    assert.ok(row.noi_dung_md.includes(`![một](anh:${idA.id})`));
    assert.ok(row.noi_dung_md.includes(`![hai](anh:${idA.id})`));
    assert.ok(row.noi_dung_md.includes(`![ba](anh:${idB.id})`));
    assert.ok(row.noi_dung_md.includes("![mẫu](hinh/<ID>-<số>.svg)"), "link không khớp mẫu ảnh để nguyên");
    assert.ok(!row.noi_dung_md.includes("anh-repo:"));

    const putsBefore = images.puts.length;
    const second = await sync();
    assert.deepEqual(second.errors, []);
    assert.equal(images.puts.length, putsBefore, "chạy lại không PUT");
    assert.equal(second.imagesUploaded, 0);
    assert.equal(second.unchanged, 2);
    const same = (await bai(file))!;
    assert.equal(same.xmin, row.xmin);
    assert.equal(
      Number((await admin.query(`SELECT count(*) FROM lop_hoc.bai_viet_anh WHERE bai_viet_id = $1`, [row.id])).rows[0].count),
      2,
    );
  });

  it("ảnh đã có sẵn trên R2 ⇒ không PUT", async () => {
    const file = `D98-${marker}-sanco.md`;
    images.objects.set(`thu-vien/anh-doi/${sha(SVG_A)}.svg`, { bytes: SVG_A.length, contentType: "image/svg+xml" });
    await writeFiles({ [file]: article(file, "Ảnh có sẵn", "![x](hinh/D98-1.svg)"), "hinh/D98-1.svg": SVG_A });
    const result = await sync();
    assert.deepEqual(result.errors, []);
    assert.deepEqual(images.puts, []);
    assert.equal(result.imagesPresent, 1);
    assert.equal(result.created, 1);
  });

  it("tệp ảnh thiếu trên đĩa ⇒ lỗi, bài giữ bản cũ, bài khác vẫn đồng bộ", async () => {
    const file = `D99-${marker}-thieu.md`;
    await writeFiles({ [file]: article(file, "Bài ổn", "Chưa có ảnh."), [SEED]: article(SEED, "Bài gốc", "Nội dung gốc.") });
    await sync();
    const before = (await bai(file))!;
    await writeFiles({
      [file]: article(file, "Bài ổn đã sửa", "![x](hinh/D99-1.svg)"),
      [SEED]: article(SEED, "Bài gốc", "Sửa bài gốc trong cùng lượt."),
    });
    const result = await sync();
    assert.deepEqual(result.errors, [`repo_bai_sync image_failed file=${file} code=missing cause=ENOENT`]);
    const after = (await bai(file))!;
    assert.equal(after.tieu_de, before.tieu_de);
    assert.equal(after.noi_dung_md, before.noi_dung_md);
    assert.equal(after.xmin, before.xmin);
    assert.equal((await bai(SEED))!.noi_dung_md, "Sửa bài gốc trong cùng lượt.\n");
    assert.deepEqual(images.puts, []);
  });

  it("PUT R2 lỗi ⇒ lỗi chỉ ghi tên lỗi, bài giữ bản cũ", async () => {
    const file = `D90-${marker}-r2.md`;
    await writeFiles({ [file]: article(file, "Bài R2", "Chưa ảnh.") });
    await sync();
    const before = (await bai(file))!;
    images.failPutWith = Object.assign(new Error("AccessDenied: bí mật không được lộ"), { name: "AccessDenied" });
    await writeFiles({ [file]: article(file, "Bài R2", "![x](hinh/D90-1.svg)"), "hinh/D90-1.svg": SVG_A });
    const result = await sync();
    assert.deepEqual(result.errors, [`repo_bai_sync image_failed file=${file} code=r2_failed cause=AccessDenied`]);
    assert.equal((await bai(file))!.noi_dung_md, before.noi_dung_md);
  });

  it("hàm SQL từ chối chỗ giữ ảnh không có trong p_anh (22023) và bài giữ bản cũ", async () => {
    const before = (await bai(SEED))!;
    await assert.rejects(
      db.dongBoBaiDoi(SEED, `Bài gốc ${marker}`, `Có ảnh: ![x](anh-repo:${"a".repeat(64)})`, [], null),
      (err: { code?: string }) => err.code === "22023",
    );
    const after = (await bai(SEED))!;
    assert.equal(after.noi_dung_md, before.noi_dung_md);
    assert.equal(after.xmin, before.xmin);
  });

  it("không có ảnh chụp thư mục ⇒ không làm gì, kể cả không gỡ bài", async () => {
    const before = (await bai(SEED))!;
    const result = await syncBaiVietFromRepo(db, images, dir, null);
    assert.deepEqual(result, {
      created: 0,
      updated: 0,
      unchanged: 0,
      removed: 0,
      imagesUploaded: 0,
      imagesPresent: 0,
      errors: [],
    });
    assert.equal((await bai(SEED))!.trang_thai, before.trang_thai);
  });

  it("bài lỗi riêng (thiếu tiêu đề) vẫn còn trong thư mục: không bị coi là đã xoá, lỗi chỉ có enum và tên tệp", async () => {
    const file = `D89-${marker}-hong.md`;
    await writeFiles({ [file]: article(file, "Bài sắp hỏng", "Còn tốt.") });
    await sync();
    await writeFiles({ [file]: "Không còn dòng tiêu đề nào.\n" });
    const result = await sync();
    assert.deepEqual(result.errors, [`repo_sync no_heading file=${file}`]);
    assert.equal(result.removed, 0);
    assert.equal((await bai(file))!.trang_thai, "da_dang");
  });

  it("tệp T0- và tệp không khớp mẫu tên bài không thành bài", async () => {
    await writeFiles({
      [`T0-${marker}-gioi-thieu.md`]: article("T0-x.md", "Hồ sơ nội bộ", "Không phải bài."),
      [`ghi-chu-${marker}.md`]: article("g.md", "Ghi chú", "Không khớp mẫu."),
    });
    const result = await sync();
    assert.deepEqual(result.errors, []);
    assert.equal(result.created, 0);
    assert.equal(
      Number((await admin.query(`SELECT count(*) FROM lop_hoc.bai_viet WHERE slug LIKE $1`, [`%${marker}%`])).rows[0].count),
      1,
      "chỉ còn bài gốc",
    );
  });
});
