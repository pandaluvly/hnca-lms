// L3 — migration 076 (viết bài, duyệt, đồng bộ sang kho Bé Thông, đồng bộ bài đội từ repo), trên Postgres thật.
//
// Canh bảy việc (`.ai/DC-thu-vien-pr2-viet-duyet.md` H1–H5, H17):
//  1. `bai_viet.repo_path`: CHECK mẫu tên tệp, UNIQUE.
//  2. `chk_kd_nguon` nhánh `bai_viet`: mỗi cột bắt buộc/cấm đều có ca đỏ; hai nhánh cũ (upload, repo qua `kho_repo_them`) vẫn đi qua.
//  3. UNIQUE từng phần `bai_viet_id`: hai bản sống ⇒ đỏ; bản xoá mềm + bản sống ⇒ xanh.
//  4. Dọn dữ liệu: dòng upload xoá mềm mất `bai_viet_id`, dòng upload sống giữ; điền `repo_path` 63 bài đội, lệch số lượng ⇒ RAISE.
//  5. Quyền: máy nạp chỉ EXECUTE hai hàm đồng bộ, không có quyền bảng nào trên bài viết; api/worker/zalo-bot/PUBLIC không EXECUTE hàm nào
//     của 076; api UPDATE được `knowledge_documents` nhưng không DELETE.
//  6. Hàm `thu_vien_repo_dong_bo` / `thu_vien_repo_go_vang` chạy bằng role ingestion thật.
//  7. Áp lại 076 hai lần, và 075 → 076 liên tiếp (075 thu hẹp CHECK nguồn, 076 mở lại), không lỗi.
//
// Mọi ca chạy trong MỘT transaction rồi ROLLBACK. File nằm trong ISOLATED của `scripts/run-l3-invariants.sh`
// (áp lại migration khoá bảng tới hết transaction).
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;
const API_USER_URL = process.env.TEST_HNCA_API_USER_URL;
const WORKER_USER_URL = process.env.TEST_HNCA_WORKER_USER_URL;

if (!DATABASE_URL) throw new Error("db-thu-vien-076.test.mjs cần DATABASE_URL của DB test.");
if (!API_USER_URL) throw new Error("db-thu-vien-076.test.mjs cần TEST_HNCA_API_USER_URL (kết nối bằng hnca_api_user).");
if (!WORKER_USER_URL) throw new Error("db-thu-vien-076.test.mjs cần TEST_HNCA_WORKER_USER_URL (kết nối bằng hnca_worker_user).");
assertNotProductionDatabase(DATABASE_URL, "db-thu-vien-076.test.mjs");
assertNotProductionDatabase(API_USER_URL, "db-thu-vien-076.test.mjs (TEST_HNCA_API_USER_URL)");
assertNotProductionDatabase(WORKER_USER_URL, "db-thu-vien-076.test.mjs (TEST_HNCA_WORKER_USER_URL)");

const migrationBody = (name) =>
  readFileSync(new URL(`../../db/migrations/${name}`, import.meta.url), "utf8")
    .replace(/^BEGIN;$/m, "")
    .replace(/^COMMIT;$/m, "");
const SQL_075 = migrationBody("075_knowledge_documents_nguon_repo.sql");
const SQL_076 = migrationBody("076_thu_vien_viet_bai.sql");
const SQL_078 = migrationBody("078_bai_viet_goi_y_hoi_be_thong.sql");
const SQL_072 = migrationBody("072_thu_vien.sql");

/** 63 tên tệp bài đội khai trong thân migration (khối `v_tep`). */
const DANH_SACH_63 = [...SQL_076.matchAll(/^\s+'([A-Z][0-9]+[A-Z]?-[a-z0-9-]+\.md)',?$/gm)].map((m) => m[1]);

const INGESTION = "hnca_ingestion_user";
const HAM_DONG_BO = "lop_hoc.thu_vien_repo_dong_bo(text, text, text, jsonb, text)";
const HAM_GO_VANG = "lop_hoc.thu_vien_repo_go_vang(text[])";
const HAM_TRO_GIUP = ["lop_hoc.thu_vien_repo_la_bai(text)", "lop_hoc.thu_vien_repo_slug(text)", "lop_hoc.thu_vien_repo_nhom(text)"];
const TAT_CA_HAM = [HAM_DONG_BO, HAM_GO_VANG, ...HAM_TRO_GIUP];
const sha = (s) => createHash("sha256").update(s, "utf8").digest("hex");

async function withClient(url, fn, { lock = false } = {}) {
  const client = new Client({ connectionString: url });
  await client.connect();
  if (lock) await acquireGrantLock(client);
  try {
    await client.query("BEGIN");
    return await fn(client);
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    if (lock) await releaseGrantLock(client);
    await client.end();
  }
}
const withSuperuser = (fn, opts = { lock: true }) => withClient(DATABASE_URL, fn, opts);

async function expectReject(client, sql, params, code, constraint) {
  await client.query("SAVEPOINT expect_reject");
  await assert.rejects(client.query(sql, params), (err) => {
    assert.equal(err.code, code, `mã lỗi ${err.code} (${err.message})`);
    if (constraint) assert.equal(err.constraint, constraint);
    return true;
  });
  await client.query("ROLLBACK TO SAVEPOINT expect_reject");
}

async function expectOk(client, sql, params) {
  await client.query("SAVEPOINT expect_ok");
  const result = await client.query(sql, params);
  await client.query("ROLLBACK TO SAVEPOINT expect_ok");
  return result;
}

async function ensureRoles(client) {
  for (const role of ["hnca_api_user", "hnca_worker_user", "hnca_zalobot_user", INGESTION]) {
    const { rows } = await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [role]);
    if (rows.length === 0) await client.query(`CREATE ROLE ${role}`);
  }
}

async function seedUser(client) {
  const marker = `l3-076-${randomUUID()}`;
  const { rows: [u] } = await client.query("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id", [`${marker}@example.test`, marker]);
  return { marker, userId: u.id };
}

async function insertBai(client, userId, marker, extra = {}) {
  const cols = { slug: `${marker}-${randomUUID().slice(0, 8)}`, tac_gia_id: userId, tieu_de: "Tiêu đề hợp lệ", noi_dung_md: "Nội dung", ...extra };
  const keys = Object.keys(cols);
  const { rows: [r] } = await client.query(
    `INSERT INTO lop_hoc.bai_viet (${keys.join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
    keys.map((k) => cols[k]),
  );
  return r.id;
}

const KD_BAI_VIET = `INSERT INTO lop_hoc.knowledge_documents
  (scope, title, mime_type, file_size_bytes, nguon, bai_viet_id, content_sha256, noi_dung, ingest_status)
  VALUES ('global', 'Bài viết', 'text/markdown', 10, 'bai_viet', $1, $2, $3, 'pending') RETURNING id`;
const SHA_OK = "a".repeat(64);

/** Chạy `fn` bằng role ingestion thật. Lỗi giữa chừng ⇒ quay về savepoint (trả cả role), rồi ném lại lỗi gốc. */
async function asIngestion(client, fn) {
  await client.query("SAVEPOINT as_ingestion");
  await client.query(`SET LOCAL ROLE ${INGESTION}`);
  try {
    const kq = await fn();
    await client.query("RESET ROLE");
    await client.query("RELEASE SAVEPOINT as_ingestion");
    return kq;
  } catch (err) {
    await client.query("ROLLBACK TO SAVEPOINT as_ingestion");
    await client.query("RELEASE SAVEPOINT as_ingestion");
    throw err;
  }
}

test("076: danh sách 63 tệp khai trong migration đủ, không trùng, mỗi tệp là bài hợp lệ", async () => {
  assert.equal(DANH_SACH_63.length, 63);
  assert.equal(new Set(DANH_SACH_63).size, 63);
  await withSuperuser(async (client) => {
    const { rows: [r] } = await client.query(
      "SELECT count(*)::int AS n, count(DISTINCT lop_hoc.thu_vien_repo_slug(t)) ::int AS slugs FROM unnest($1::text[]) AS t WHERE lop_hoc.thu_vien_repo_la_bai(t)",
      [DANH_SACH_63],
    );
    assert.deepEqual(r, { n: 63, slugs: 63 });
  });
});

test("076: áp thân migration hai lần liên tiếp, và 075 → 076, không lỗi; CHECK nguồn mở lại ba giá trị", async () => {
  await withSuperuser(async (client) => {
    await ensureRoles(client);
    await client.query(SQL_076);
    await client.query(SQL_076);
    await client.query(SQL_075);
    await expectReject(client, KD_BAI_VIET, ["1", SHA_OK, "x"], "23514");
    await client.query(SQL_076);
    const { rows: [u] } = await client.query("SELECT 1");
    assert.equal(u["?column?"], 1);
  });
});

test("076 H1 bai_viet.repo_path: đúng mẫu thì qua; sai mẫu bị CHECK; trùng bị UNIQUE; NULL nhiều dòng được", async () => {
  await withSuperuser(async (client) => {
    const { marker, userId } = await seedUser(client);
    await insertBai(client, userId, marker, { repo_path: "A1-bai-mot.md" });
    await insertBai(client, userId, marker);
    await insertBai(client, userId, marker);
    for (const xau of ["a1-bai.md", "A-bai.md", "A1-bai.txt", "1A-bai.md", "AA1-bai.md", "A1bai.md", ""]) {
      await expectReject(client, "INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, repo_path) VALUES ($1, $2, 'Tiêu đề hợp lệ', 'x', $3)", [`${marker}-x-${randomUUID().slice(0, 6)}`, userId, xau], "23514", "chk_bai_viet_repo_path");
    }
    for (const dung of ["A8B-bai.md", "G0C-bai.md", "T1-bai.md"]) {
      await expectOk(client, "INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, repo_path) VALUES ($1, $2, 'Tiêu đề hợp lệ', 'x', $3)", [`${marker}-y-${randomUUID().slice(0, 6)}`, userId, dung]);
    }
    await expectReject(client, "INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, repo_path) VALUES ($1, $2, 'Tiêu đề hợp lệ', 'x', 'A1-bai-mot.md')", [`${marker}-z`, userId], "23505", "uq_bai_viet_repo_path");
  });
});

test("076 H2 chk_kd_nguon nhánh bai_viet: mỗi cột bắt buộc/cấm có ca đỏ, ca đúng đi qua; hai nhánh cũ vẫn chạy", async () => {
  await withSuperuser(async (client) => {
    await ensureRoles(client);
    // Role ingestion có thể vừa được tạo ở dòng trên (DB mới chưa có role lúc áp migration, như job rao-cung của CI): quyền hàm
    // do khối DO của 075 và 076 cấp khi role đã tồn tại, nên áp lại hai file đó (075 trước, 076 sau để CHECK mở lại).
    await client.query(SQL_075);
    await client.query(SQL_076);
    const { marker, userId } = await seedUser(client);
    const baiId = await insertBai(client, userId, marker);
    const INS = (cols) => {
      const c = { scope: "global", title: "Bài viết", mime_type: "text/markdown", file_size_bytes: 10, nguon: "bai_viet", bai_viet_id: baiId, content_sha256: SHA_OK, noi_dung: "x", ...cols };
      const keys = Object.keys(c);
      return [`INSERT INTO lop_hoc.knowledge_documents (${keys.join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")})`, keys.map((k) => c[k])];
    };
    const ok = (cols) => expectOk(client, ...INS(cols));
    const bad = (cols, constraint = "chk_kd_nguon") => expectReject(client, ...INS(cols), "23514", constraint);

    await ok({});
    await ok({ uploaded_by: userId });
    await bad({ bai_viet_id: null });
    await bad({ noi_dung: null });
    await bad({ content_sha256: null });
    await bad({ content_sha256: "xyz" });
    await bad({ content_sha256: "A".repeat(64) });
    await bad({ storage_key: "x/y.md" });
    await bad({ repo_path: "A1-bai.md" });
    await bad({ mime_type: "application/pdf" });
    await bad({ scope: "course", course_id: -1 });
    await bad({ scope: "cohort", cohort_id: -1 });
    await expectReject(client, ...INS({ nguon: "khac" }), "23514");

    // Hai nhánh cũ: repo qua kho_repo_them (chạy bằng role ingestion), upload như 031.
    const id = await asIngestion(client, async () => (await client.query("SELECT lop_hoc.kho_repo_them('A1-kho.md', 'Bài kho', '# Bài kho')")).rows[0].kho_repo_them);
    assert.ok(id);
    await expectOk(client, "INSERT INTO lop_hoc.knowledge_documents (scope, title, storage_key, mime_type, file_size_bytes, uploaded_by) VALUES ('global', 'Tệp', 'k/a.pdf', 'application/pdf', 10, $1)", [userId]);
  });
});

test("076 H2 UNIQUE từng phần bai_viet_id: hai bản sống ⇒ 23505; bản xoá mềm + bản sống ⇒ xanh; bài khác không đụng nhau", async () => {
  await withSuperuser(async (client) => {
    const { marker, userId } = await seedUser(client);
    const baiA = await insertBai(client, userId, marker);
    const baiB = await insertBai(client, userId, marker);
    await client.query(KD_BAI_VIET, [baiA, SHA_OK, "một"]);
    await expectReject(client, KD_BAI_VIET, [baiA, "b".repeat(64), "hai"], "23505", "uq_knowledge_documents_bai_viet");
    await expectOk(client, KD_BAI_VIET, [baiB, SHA_OK, "một"]);

    await client.query("UPDATE lop_hoc.knowledge_documents SET deleted_at = now() WHERE bai_viet_id = $1", [baiA]);
    await client.query(KD_BAI_VIET, [baiA, "b".repeat(64), "bản mới"]);
    const { rows: [{ n }] } = await client.query("SELECT count(*)::int AS n FROM lop_hoc.knowledge_documents WHERE bai_viet_id = $1", [baiA]);
    assert.equal(n, 2);
    await expectReject(client, KD_BAI_VIET, [baiA, "c".repeat(64), "bản thứ ba"], "23505", "uq_knowledge_documents_bai_viet");
  });
});

test("076 H2 UNIQUE chỉ áp cho nguon='bai_viet': dòng upload còn sống nối cùng bài không chặn dòng bài viết, và ngược lại", async () => {
  await withSuperuser(async (client) => {
    await ensureRoles(client);
    const { marker, userId } = await seedUser(client);
    const bai = await insertBai(client, userId, marker);
    const UPLOAD = "INSERT INTO lop_hoc.knowledge_documents (scope, title, storage_key, mime_type, file_size_bytes, uploaded_by, bai_viet_id) VALUES ('global', $1, $2, 'text/markdown', 10, $3, $4)";
    await client.query(UPLOAD, ["Upload một", `${marker}/u1.md`, userId, bai]);
    await client.query(UPLOAD, ["Upload hai", `${marker}/u2.md`, userId, bai]); // upload không bị UNIQUE của bài viết
    await client.query(KD_BAI_VIET, [bai, SHA_OK, "dòng bài viết đầu tiên"]);
    await expectReject(client, KD_BAI_VIET, [bai, "b".repeat(64), "dòng bài viết thứ hai"], "23505", "uq_knowledge_documents_bai_viet");
  });
});

test("076 H3a: áp lại 076 bỏ bai_viet_id của dòng upload đã xoá mềm; dòng upload còn sống giữ nguyên liên kết", async () => {
  await withSuperuser(async (client) => {
    await ensureRoles(client);
    const { marker, userId } = await seedUser(client);
    const baiA = await insertBai(client, userId, marker);
    const baiB = await insertBai(client, userId, marker);
    const INS = "INSERT INTO lop_hoc.knowledge_documents (scope, title, storage_key, mime_type, file_size_bytes, uploaded_by, bai_viet_id, deleted_at) VALUES ('global', $1, $2, 'text/markdown', 10, $3, $4, $5) RETURNING id";
    const { rows: [daXoa] } = await client.query(INS, ["Đã xoá", `${marker}/a.md`, userId, baiA, new Date()]);
    const { rows: [conSong] } = await client.query(INS, ["Còn sống", `${marker}/b.md`, userId, baiB, null]);
    await client.query(SQL_076);
    const { rows } = await client.query("SELECT id, bai_viet_id FROM lop_hoc.knowledge_documents WHERE id = ANY($1::bigint[]) ORDER BY id", [[daXoa.id, conSong.id]]);
    assert.equal(rows.find((r) => r.id === daXoa.id).bai_viet_id, null);
    assert.equal(rows.find((r) => r.id === conSong.id).bai_viet_id, String(baiB));
  });
});

test("076 H3b: điền repo_path 63 bài đội theo slug; không có bài đội ⇒ đi qua; có bài đội mà khớp thiếu ⇒ RAISE, chưa ghi gì", async () => {
  await withSuperuser(async (client) => {
    const { marker, userId } = await seedUser(client);
    // H3b canh trạng thái trước 082: có cột `ma_bai` thì 076 không gắn repo_path (canh ở db-thu-vien-082.test.mjs).
    await client.query("ALTER TABLE lop_hoc.bai_viet DROP COLUMN IF EXISTS ma_bai");
    // Tách bài đội thật của DB (nếu DB test có) khỏi phép đếm: chỉ chạy trên DB chưa có slug nào trong danh sách.
    const { rows: [{ n: coSan }] } = await client.query(
      "SELECT count(*)::int AS n FROM lop_hoc.bai_viet b JOIN unnest($1::text[]) t(tep) ON b.slug = lop_hoc.thu_vien_repo_slug(t.tep)",
      [DANH_SACH_63],
    );
    assert.equal(coSan, 0, "DB test đã có bài trùng slug bài đội — dùng DB trống");

    // 0 cần, 0 khớp (DB mới, DB test): đi qua, không điền gì, không cảnh báo.
    const thongBao = [];
    const ghi = (n) => thongBao.push(`${n.severity}: ${n.message}`);
    client.on("notice", ghi);
    await client.query(SQL_076);
    client.off("notice", ghi);
    assert.ok(!thongBao.some((m) => m.includes("Migration 076")), `DB không có bài đội phải đi qua im lặng: ${JSON.stringify(thongBao)}`);
    assert.equal((await client.query("SELECT count(*)::int AS n FROM lop_hoc.bai_viet WHERE repo_path IS NOT NULL")).rows[0].n, 0);

    // Có bài đội (đã mang repo_path, ví dụ do máy nạp tạo) mà không bài nào khớp slug trong danh sách ⇒ RAISE, không đoán.
    await insertBai(client, userId, marker, { repo_path: "A1-bai-do-may-nap-tao.md" });
    await client.query("SAVEPOINT chi_repo_path");
    await assert.rejects(client.query(SQL_076), /khớp 0 bài đội/);
    await client.query("ROLLBACK TO SAVEPOINT chi_repo_path");
    await client.query("DELETE FROM lop_hoc.bai_viet WHERE repo_path = 'A1-bai-do-may-nap-tao.md'");

    const slugs = (await client.query("SELECT lop_hoc.thu_vien_repo_slug(t) AS s FROM unnest($1::text[]) t", [DANH_SACH_63])).rows.map((r) => r.s);
    for (const s of slugs.slice(0, 62)) await insertBai(client, userId, marker, { slug: s });
    await client.query("SAVEPOINT lech");
    await assert.rejects(client.query(SQL_076), /khớp 62 bài đội/);
    await client.query("ROLLBACK TO SAVEPOINT lech");
    const { rows: [{ n: daDien }] } = await client.query("SELECT count(*)::int AS n FROM lop_hoc.bai_viet WHERE repo_path IS NOT NULL");
    assert.equal(daDien, 0);

    await insertBai(client, userId, marker, { slug: slugs[62] });
    await client.query(SQL_076);
    const { rows } = await client.query("SELECT slug, repo_path FROM lop_hoc.bai_viet WHERE repo_path IS NOT NULL");
    assert.equal(rows.length, 63);
    for (const r of rows) assert.equal(r.repo_path, DANH_SACH_63[slugs.indexOf(r.slug)]);

    await client.query(SQL_076); // áp lại khi đã điền: vẫn 63, không lỗi
    const { rows: [{ n }] } = await client.query("SELECT count(*)::int AS n FROM lop_hoc.bai_viet WHERE repo_path IS NOT NULL");
    assert.equal(n, 63);
  });
});

test("076 quyền: ingestion chỉ EXECUTE hai hàm đồng bộ; api/worker/zalo-bot/PUBLIC không EXECUTE hàm nào của 076; ingestion không có quyền bảng bài viết", async () => {
  await withSuperuser(async (client) => {
    await ensureRoles(client);
    await client.query(SQL_072);
    await client.query(SQL_076);
    await client.query(SQL_078);
    const co = async (role, ham) => (await client.query("SELECT has_function_privilege($1, $2, 'EXECUTE') AS ok", [role, ham])).rows[0].ok;
    for (const ham of TAT_CA_HAM) {
      for (const role of ["hnca_api_user", "hnca_worker_user", "hnca_zalobot_user", "public"]) {
        assert.equal(await co(role, ham), false, `${role} không được EXECUTE ${ham}`);
      }
    }
    assert.equal(await co(INGESTION, HAM_DONG_BO), true);
    assert.equal(await co(INGESTION, HAM_GO_VANG), true);
    for (const ham of HAM_TRO_GIUP) assert.equal(await co(INGESTION, ham), false, `ingestion không gọi thẳng ${ham}`);

    for (const bang of ["lop_hoc.bai_viet", "lop_hoc.bai_viet_anh"]) {
      for (const dac of ["SELECT", "INSERT", "UPDATE", "DELETE"]) {
        assert.equal((await client.query("SELECT has_table_privilege($1, $2, $3) AS ok", [INGESTION, bang, dac])).rows[0].ok, false, `ingestion không ${dac} ${bang}`);
      }
    }
    // api chỉ có SELECT/INSERT/UPDATE knowledge_documents, không DELETE; còn ingestion không INSERT/DELETE.
    assert.equal((await client.query("SELECT has_table_privilege('hnca_api_user', 'lop_hoc.knowledge_documents', 'UPDATE') AS ok")).rows[0].ok, true);
    assert.equal((await client.query("SELECT has_table_privilege('hnca_api_user', 'lop_hoc.knowledge_documents', 'DELETE') AS ok")).rows[0].ok, false);
    assert.equal((await client.query("SELECT has_table_privilege($1, 'lop_hoc.knowledge_documents', 'INSERT') AS ok", [INGESTION])).rows[0].ok, false);
    assert.equal((await client.query("SELECT has_table_privilege($1, 'lop_hoc.knowledge_documents', 'DELETE') AS ok", [INGESTION])).rows[0].ok, false);
  });
});

test("076 quyền (kết nối thật): api không gọi được hàm đồng bộ (42501) nhưng UPDATE được knowledge_documents; worker không gọi được", async () => {
  await withClient(API_USER_URL, async (client) => {
    await expectReject(client, "SELECT lop_hoc.thu_vien_repo_go_vang(ARRAY['A1-x.md'])", [], "42501");
    await expectReject(client, "SELECT lop_hoc.thu_vien_repo_dong_bo('A1-x-bai.md', 'Tiêu đề hợp lệ', 'x', '[]'::jsonb, NULL)", [], "42501");
    await expectReject(client, "DELETE FROM lop_hoc.knowledge_documents WHERE id = -1", [], "42501");
    const res = await client.query("UPDATE lop_hoc.knowledge_documents SET deleted_at = deleted_at WHERE id = -1");
    assert.equal(res.rowCount, 0);
  });
  await withClient(WORKER_USER_URL, async (client) => {
    await expectReject(client, "SELECT lop_hoc.thu_vien_repo_go_vang(ARRAY['A1-x.md'])", [], "42501");
  });
});

test("076 H17 thu_vien_repo_dong_bo (role ingestion thật): tạo, không đổi, cập nhật, ảnh, lỗi", async () => {
  await withSuperuser(async (client) => {
    await ensureRoles(client);
    await client.query(SQL_072);
    await client.query(SQL_076);
    await client.query(SQL_078);
    const { marker, userId } = await seedUser(client);
    const goc = await insertBai(client, userId, marker, { repo_path: "A1-bai-goc.md" });
    const dongBo = (path, tieuDe, md, anh = []) =>
      asIngestion(client, async () => (await client.query("SELECT lop_hoc.thu_vien_repo_dong_bo($1, $2, $3, $4::jsonb, NULL) AS kq", [path, tieuDe, md, JSON.stringify(anh)])).rows[0].kq);
    const audit = async (baiId) => (await client.query("SELECT * FROM he_thong.audit_logs WHERE resource_type = 'thu_vien_bai' AND resource_id = $1 AND action = 'thu_vien.dong_bo_repo' ORDER BY id", [baiId])).rows;

    // Tạo: nhóm theo chữ đầu, slug theo tên tệp, tác giả = tác giả bài đội đã có, đã đăng, không đụng trạng thái bài khác.
    const path = "B7-bai-moi-cua-doi.md";
    assert.equal(await dongBo(path, "Bài mới của đội", "Nội dung một"), "tao");
    const { rows: [moi] } = await client.query("SELECT * FROM lop_hoc.bai_viet WHERE repo_path = $1", [path]);
    assert.equal(moi.slug, "bai-moi-cua-doi");
    assert.equal(moi.nhom, "noi-dung-thuong-hieu");
    assert.equal(moi.trang_thai, "da_dang");
    assert.equal(String(moi.tac_gia_id), String(userId));
    assert.equal(moi.noi_dung_md, "Nội dung một");
    assert.ok(moi.dang_luc);
    const a1 = await audit(moi.id);
    assert.equal(a1.length, 1);
    assert.equal(a1[0].actor_id, null);
    assert.equal(a1[0].after_state.hanh_dong, "tao");
    assert.ok(!JSON.stringify(a1[0]).includes("Nội dung một"), "audit không chứa nội dung bài");

    // Giống hệt ⇒ không ghi: sua_luc không đổi, không thêm audit.
    const suaLuc = moi.sua_luc;
    assert.equal(await dongBo(path, "Bài mới của đội", "Nội dung một"), "khong_doi");
    assert.equal((await client.query("SELECT sua_luc FROM lop_hoc.bai_viet WHERE id = $1", [moi.id])).rows[0].sua_luc.getTime(), suaLuc.getTime());
    assert.equal((await audit(moi.id)).length, 1);

    // Admin đã đổi nhóm/ghim/trạng thái ⇒ đồng bộ chỉ đổi tiêu đề + nội dung.
    await client.query("UPDATE lop_hoc.bai_viet SET nhom = 'tra-cuu', ghim = true, trang_thai = 'go', ly_do_go = 'Gỡ tay', cho_be_thong = false WHERE id = $1", [moi.id]);
    assert.equal(await dongBo(path, "Tiêu đề đổi", "Nội dung hai"), "cap_nhat");
    const { rows: [sau] } = await client.query("SELECT * FROM lop_hoc.bai_viet WHERE id = $1", [moi.id]);
    assert.equal(sau.tieu_de, "Tiêu đề đổi");
    assert.equal(sau.noi_dung_md, "Nội dung hai");
    assert.equal(sau.nhom, "tra-cuu");
    assert.equal(sau.ghim, true);
    assert.equal(sau.trang_thai, "go");
    assert.equal(sau.slug, "bai-moi-cua-doi");
    assert.equal(String(sau.tac_gia_id), String(userId));
    assert.equal((await audit(moi.id)).length, 2);

    // Bài không có repo_path không bao giờ bị đụng (kể cả khi trùng slug ⇒ lỗi, không ghi đè).
    const nguoiViet = await insertBai(client, userId, marker, { slug: "da-co-nguoi-viet", noi_dung_md: "của người viết" });
    await client.query("SAVEPOINT slug");
    await assert.rejects(dongBo("C1-da-co-nguoi-viet.md", "Tiêu đề hợp lệ", "x"), (err) => err.code === "23505");
    await client.query("ROLLBACK TO SAVEPOINT slug");
    assert.equal((await client.query("SELECT noi_dung_md FROM lop_hoc.bai_viet WHERE id = $1", [nguoiViet])).rows[0].noi_dung_md, "của người viết");
    assert.equal((await client.query("SELECT count(*)::int AS n FROM lop_hoc.bai_viet WHERE repo_path = 'C1-da-co-nguoi-viet.md'")).rows[0].n, 0);

    // Tên tệp không phải bài (T0-, sai mẫu, chữ đầu không có nhóm) ⇒ lỗi.
    for (const tep of ["T0-gioi-thieu-giang-vien.md", "readme.md", "Z1-khong-nhom.md"]) {
      await client.query("SAVEPOINT tep");
      await assert.rejects(dongBo(tep, "Tiêu đề hợp lệ", "x"), (err) => err.code === "22023", tep);
      await client.query("ROLLBACK TO SAVEPOINT tep");
    }
    // Tiêu đề sai độ dài ⇒ lỗi.
    await client.query("SAVEPOINT td");
    await assert.rejects(dongBo("D1-tieu-de-ngan.md", "Ngắn", "x"), (err) => err.code === "22023");
    await client.query("ROLLBACK TO SAVEPOINT td");

    // Ảnh: chỗ giữ ⇒ anh:<id>, tạo bai_viet_anh một lần; chạy lại không tạo thêm; thiếu ảnh ⇒ lỗi, nội dung bài giữ nguyên.
    const s1 = sha("<svg>1</svg>");
    const anh1 = { sha256: s1, r2_key: `thu-vien/anh-doi/${s1}.svg`, mime: "image/svg+xml", size_bytes: 12 };
    const mdAnh = `Có ảnh ![Sơ đồ](anh-repo:${s1}) và nữa ![Sơ đồ](anh-repo:${s1}).`;
    const pathAnh = "E1-bai-co-anh.md";
    assert.equal(await dongBo(pathAnh, "Bài có ảnh", mdAnh.replace(/\]\(anh-repo:/g, "](anh-repo:"), [anh1]), "tao");
    const { rows: [bAnh] } = await client.query("SELECT id, noi_dung_md FROM lop_hoc.bai_viet WHERE repo_path = $1", [pathAnh]);
    const anhRows = (await client.query("SELECT id, r2_key, mime, tao_boi FROM lop_hoc.bai_viet_anh WHERE bai_viet_id = $1", [bAnh.id])).rows;
    assert.equal(anhRows.length, 1);
    assert.equal(anhRows[0].r2_key, anh1.r2_key);
    assert.equal(String(anhRows[0].tao_boi), String(userId));
    assert.equal(bAnh.noi_dung_md, `Có ảnh ![Sơ đồ](anh:${anhRows[0].id}) và nữa ![Sơ đồ](anh:${anhRows[0].id}).`);
    assert.equal(await dongBo(pathAnh, "Bài có ảnh", mdAnh, [anh1]), "khong_doi");
    assert.equal((await client.query("SELECT count(*)::int AS n FROM lop_hoc.bai_viet_anh WHERE bai_viet_id = $1", [bAnh.id])).rows[0].n, 1);

    await client.query("SAVEPOINT thieu");
    await assert.rejects(dongBo(pathAnh, "Bài có ảnh", `${mdAnh} ![Thiếu](anh-repo:${sha("khác")})`, [anh1]), /thiếu ảnh cho chỗ giữ/);
    await client.query("ROLLBACK TO SAVEPOINT thieu");
    assert.equal((await client.query("SELECT noi_dung_md FROM lop_hoc.bai_viet WHERE id = $1", [bAnh.id])).rows[0].noi_dung_md, bAnh.noi_dung_md);

    // Ảnh sai khoá/mime/cỡ ⇒ lỗi.
    for (const hong of [{ ...anh1, r2_key: "thu-vien/anh-doi/khac.svg" }, { ...anh1, mime: "image/png" }, { ...anh1, size_bytes: 0 }, { ...anh1, size_bytes: 5242881 }]) {
      await client.query("SAVEPOINT hong");
      await assert.rejects(dongBo(pathAnh, "Bài có ảnh", mdAnh, [hong]), (err) => err.code === "22023");
      await client.query("ROLLBACK TO SAVEPOINT hong");
    }

    // Cùng nội dung ảnh ở bài khác: r2_key UNIQUE toàn bảng ⇒ lỗi và bài mới không được tạo.
    await client.query("SAVEPOINT chung");
    await assert.rejects(dongBo("E2-bai-dung-chung-anh.md", "Bài dùng chung ảnh", mdAnh, [anh1]), (err) => err.code === "23505");
    await client.query("ROLLBACK TO SAVEPOINT chung");
    assert.equal((await client.query("SELECT count(*)::int AS n FROM lop_hoc.bai_viet WHERE repo_path = 'E2-bai-dung-chung-anh.md'")).rows[0].n, 0);
    assert.ok(goc);
  });
});

test("076 H17 tác giả bài mới = đúng MỘT tac_gia_id trên các bài có repo_path; không bài đội nào hoặc nhiều hơn một tác giả ⇒ RAISE", async () => {
  await withSuperuser(async (client) => {
    await ensureRoles(client);
    await client.query(SQL_072);
    await client.query(SQL_076);
    await client.query(SQL_078);
    const { marker, userId } = await seedUser(client);
    const { userId: nguoiKhac } = await seedUser(client);
    const dongBo = (path) =>
      asIngestion(client, async () => (await client.query("SELECT lop_hoc.thu_vien_repo_dong_bo($1, 'Tiêu đề hợp lệ', 'x', '[]'::jsonb, NULL) AS kq", [path])).rows[0].kq);
    const biTuChoi = async (path, mau) => {
      await client.query("SAVEPOINT tac_gia");
      await assert.rejects(dongBo(path), mau);
      await client.query("ROLLBACK TO SAVEPOINT tac_gia");
      assert.equal((await client.query("SELECT count(*)::int AS n FROM lop_hoc.bai_viet WHERE repo_path = $1", [path])).rows[0].n, 0, "bài không được tạo");
    };

    // Không bài đội nào ⇒ RAISE.
    await biTuChoi("A2-khong-co-bai-doi.md", /chưa có bài đội nào/);

    // Hai tác giả, một bên đông hơn ⇒ vẫn RAISE (không chọn theo "phổ biến").
    await insertBai(client, userId, marker, { repo_path: "A1-bai-mot.md" });
    await insertBai(client, userId, marker, { repo_path: "A3-bai-hai.md" });
    await insertBai(client, nguoiKhac, marker, { repo_path: "A4-bai-ba.md" });
    await biTuChoi("A5-hai-tac-gia.md", /nhiều hơn một tác giả/);

    // Một tác giả (kể cả bài đã xoá mềm của họ) ⇒ tạo được, tác giả đúng người đó.
    await client.query("DELETE FROM lop_hoc.bai_viet WHERE repo_path = 'A4-bai-ba.md'");
    assert.equal(await dongBo("A5-mot-tac-gia.md"), "tao");
    const { rows: [moi] } = await client.query("SELECT tac_gia_id, duyet_boi FROM lop_hoc.bai_viet WHERE repo_path = 'A5-mot-tac-gia.md'");
    assert.equal(String(moi.tac_gia_id), String(userId));
    assert.equal(String(moi.duyet_boi), String(userId));
  });
});

test("076 H17 thu_vien_repo_go_vang (role ingestion thật): chỉ gỡ bài đội đang da_dang mà tệp biến mất; không đụng bài khác", async () => {
  await withSuperuser(async (client) => {
    await ensureRoles(client);
    await client.query(SQL_076);
    const { marker, userId } = await seedUser(client);
    const dang = { trang_thai: "da_dang", dang_luc: new Date(), cho_be_thong: true };
    const conTep = await insertBai(client, userId, marker, { repo_path: "A1-con-tep.md", ...dang });
    const matTep = await insertBai(client, userId, marker, { repo_path: "A2-mat-tep.md", ...dang });
    const daGo = await insertBai(client, userId, marker, { repo_path: "A3-da-go.md", trang_thai: "go", ly_do_go: "Gỡ tay" });
    const daXoa = await insertBai(client, userId, marker, { repo_path: "A4-da-xoa.md", ...dang, xoa_luc: new Date() });
    const nguoiViet = await insertBai(client, userId, marker, dang);
    const nhap = await insertBai(client, userId, marker, { trang_thai: "nhap" });

    const goVang = (conLai) => asIngestion(client, async () => (await client.query("SELECT lop_hoc.thu_vien_repo_go_vang($1::text[]) AS kq", [conLai])).rows[0].kq);
    assert.deepEqual(await goVang(["A1-con-tep.md"]), ["A2-mat-tep.md"]);

    const trangThai = async (id) => (await client.query("SELECT trang_thai, ly_do_go, cho_be_thong FROM lop_hoc.bai_viet WHERE id = $1", [id])).rows[0];
    assert.equal((await trangThai(conTep)).trang_thai, "da_dang");
    assert.deepEqual(await trangThai(matTep), { trang_thai: "go", ly_do_go: "Tệp nguồn đã bị bỏ khỏi kho bài của đội.", cho_be_thong: false });
    assert.equal((await trangThai(daGo)).ly_do_go, "Gỡ tay");
    assert.equal((await trangThai(daXoa)).trang_thai, "da_dang");
    assert.equal((await trangThai(nguoiViet)).trang_thai, "da_dang");
    assert.equal((await trangThai(nhap)).trang_thai, "nhap");
    const audits = (await client.query("SELECT resource_id, actor_id FROM he_thong.audit_logs WHERE action = 'thu_vien.dong_bo_repo' AND resource_id = ANY($1::bigint[])", [[conTep, matTep, daGo, daXoa, nguoiViet, nhap]])).rows;
    assert.deepEqual(audits.map((a) => String(a.resource_id)), [String(matTep)]);
    assert.equal(audits[0].actor_id, null);

    assert.deepEqual(await goVang(["A1-con-tep.md"]), [], "chạy lại không gỡ thêm gì");

    for (const rong of [[], null]) {
      await client.query("SAVEPOINT rong");
      await assert.rejects(goVang(rong), (err) => err.code === "22023");
      await client.query("ROLLBACK TO SAVEPOINT rong");
    }
  });
});
