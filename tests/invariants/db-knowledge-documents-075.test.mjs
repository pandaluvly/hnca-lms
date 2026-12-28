// L3 — migration 075 `knowledge_documents` nguồn repo (`.ai/DC-kho-tu-nap-tu-repo.md` D1, D2, D9), trên Postgres thật.
//
// Canh bốn việc:
//  1. Ma trận quyền sau 031 → 075 áp lại trên nền GRANT rộng (072 không đụng quyền hàm — kiểm bằng văn bản): `hnca_ingestion_user` không INSERT/DELETE/
//     UPDATE(deleted_at) trên bảng nhưng có EXECUTE hai hàm; api/worker/zalo-bot (và PUBLIC) không có EXECUTE.
//  2. `kho_repo_xoa_mem` chạy bằng role ingestion thật: dòng upload ⇒ false và không đổi; dòng repo ⇒ true + deleted_at.
//  3. `kho_repo_them`: cùng nội dung hai lần ⇒ cùng id, một dòng; đường dẫn sai mẫu ⇒ lỗi; sha256 và số byte do hàm tính.
//  4. CHECK `chk_kd_nguon` và UNIQUE từng phần: mỗi ca sai bị chặn đúng ràng buộc, mỗi ca đúng đi qua.
//
// Mọi ca chạy trong MỘT transaction rồi ROLLBACK (kể cả CREATE ROLE, GRANT, áp lại migration) nên không để lại gì.
// File nằm trong ISOLATED của `scripts/run-l3-invariants.sh` vì 075 khoá bảng `knowledge_documents` tới hết transaction.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) throw new Error("db-knowledge-documents-075.test.mjs cần DATABASE_URL của DB test đã chạy migration.");
assertNotProductionDatabase(DATABASE_URL, "db-knowledge-documents-075.test.mjs");

const TABLE = "lop_hoc.knowledge_documents";
const THEM = "lop_hoc.kho_repo_them(text, text, text)";
const XOA_MEM = "lop_hoc.kho_repo_xoa_mem(bigint)";
const INGESTION = "hnca_ingestion_user";

const migrationBody = (name) =>
  readFileSync(new URL(`../../db/migrations/${name}`, import.meta.url), "utf8")
    .replace(/^BEGIN;$/m, "")
    .replace(/^COMMIT;$/m, "");
const SQL_031 = migrationBody("031_knowledge_documents.sql");
const SQL_072 = migrationBody("072_thu_vien.sql");
const SQL_075 = migrationBody("075_knowledge_documents_nguon_repo.sql");

async function withTx(fn) {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  await acquireGrantLock(client);
  try {
    await client.query("BEGIN");
    return await fn(client);
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    await releaseGrantLock(client);
    await client.end();
  }
}

async function ensureRole(client, role) {
  const { rows } = await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [role]);
  if (rows.length === 0) await client.query(`CREATE ROLE ${role}`);
}

async function ensureRoles(client) {
  for (const role of ["hnca_api_user", "hnca_worker_user", "hnca_zalobot_user", INGESTION]) await ensureRole(client, role);
}

async function expectReject(client, sql, params, code, constraint) {
  await client.query("SAVEPOINT expect_reject");
  await assert.rejects(client.query(sql, params), (err) => {
    assert.equal(err.code, code, `mã lỗi ${err.code} (${err.message})`);
    if (constraint) assert.equal(err.constraint, constraint);
    return true;
  });
  await client.query("ROLLBACK TO SAVEPOINT expect_reject");
}

/** Chạy `fn` với quyền của role ingestion thật (SET LOCAL ROLE), rồi trả về quyền superuser. */
async function asIngestion(client, fn) {
  await client.query(`SET LOCAL ROLE ${INGESTION}`);
  try {
    return await fn();
  } finally {
    await client.query("RESET ROLE");
  }
}

async function newUser(client) {
  const marker = `kd075-${Math.random().toString(36).slice(2)}`;
  const { rows } = await client.query("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id", [
    `${marker}@example.test`,
    marker,
  ]);
  return rows[0].id;
}

async function insertUpload(client, userId, overrides = {}) {
  const { rows } = await client.query(
    `INSERT INTO ${TABLE} (scope, title, storage_key, mime_type, file_size_bytes, uploaded_by)
     VALUES ('global', $1, $2, 'application/pdf', 1024, $3) RETURNING id`,
    [overrides.title ?? "Sổ tay upload", overrides.storageKey ?? `kd075/${Math.random()}.pdf`, userId],
  );
  return rows[0].id;
}

const sha = (text) => createHash("sha256").update(text, "utf8").digest("hex");

test("075: sau 031 → 075 áp lại trên nền GRANT rộng, ingestion chỉ có EXECUTE hai hàm; role khác và PUBLIC không có", async () => {
  // 031 và 072 chỉ đụng quyền BẢNG; không câu nào của chúng chạm quyền hàm, nên áp lại chúng không làm mất EXECUTE của 075.
  // 072 không được áp lại ở đây: nó khoá các bảng bài viết và nguoi_dung tới hết transaction và bị deadlock với các ca
  // không giữ khoá grant của db-thu-vien-072 khi hai file chạy song song. CI áp lại 075 ngay sau 072 (ci.yml).
  for (const [name, sql] of [["031", SQL_031], ["072", SQL_072]]) {
    assert.doesNotMatch(sql, /\bON\s+(ALL\s+)?FUNCTIONS?\b/i, `${name} không được GRANT/REVOKE trên hàm`);
    assert.doesNotMatch(sql, /kho_repo_/, `${name} không được nhắc hàm của 075`);
  }
  await withTx(async (client) => {
    await ensureRoles(client);
    await client.query(SQL_031);
    await client.query(SQL_075);

    // Nền GRANT rộng như CI/prod đã từng có, cộng EXECUTE cho PUBLIC (mặc định của CREATE FUNCTION khi thiếu REVOKE).
    for (const role of ["hnca_api_user", "hnca_worker_user", "hnca_zalobot_user", INGESTION]) {
      await client.query(`GRANT ALL ON ${TABLE} TO ${role}`);
      await client.query(`GRANT ALL ON ALL FUNCTIONS IN SCHEMA lop_hoc TO ${role}`);
    }
    await client.query(`GRANT EXECUTE ON FUNCTION ${THEM} TO PUBLIC`);
    await client.query(`GRANT EXECUTE ON FUNCTION ${XOA_MEM} TO PUBLIC`);

    await client.query(SQL_031);
    await client.query(SQL_075);

    const has = async (role, fn) =>
      (await client.query("SELECT has_function_privilege($1, $2, 'EXECUTE') AS ok", [role, fn])).rows[0].ok;
    for (const fn of [THEM, XOA_MEM]) {
      assert.equal(await has(INGESTION, fn), true, `${INGESTION} phải có EXECUTE ${fn}`);
      for (const role of ["hnca_api_user", "hnca_worker_user", "hnca_zalobot_user"]) {
        assert.equal(await has(role, fn), false, `${role} không được EXECUTE ${fn}`);
      }
    }
    await client.query("CREATE ROLE kd075_khong_quyen");
    for (const fn of [THEM, XOA_MEM]) {
      assert.equal(await has("kd075_khong_quyen", fn), false, `role không quyền không được EXECUTE ${fn} (PUBLIC phải bị thu)`);
    }

    const priv = async (privilege) =>
      (await client.query("SELECT has_table_privilege($1, $2, $3) AS ok", [INGESTION, TABLE, privilege])).rows[0].ok;
    assert.equal(await priv("SELECT"), true);
    for (const privilege of ["INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"]) {
      assert.equal(await priv(privilege), false, `${INGESTION} không được ${privilege} mức bảng`);
    }
    const col = async (column) =>
      (await client.query("SELECT has_column_privilege($1, $2, $3, 'UPDATE') AS ok", [INGESTION, TABLE, column])).rows[0].ok;
    for (const column of ["ingest_status", "ingested_at"]) assert.equal(await col(column), true, `UPDATE ${column}`);
    for (const column of ["deleted_at", "noi_dung", "repo_path", "content_sha256", "nguon", "title"]) {
      assert.equal(await col(column), false, `không được UPDATE ${column}`);
    }
  });
});

test("075: kho_repo_xoa_mem bằng role ingestion — dòng upload không đổi, dòng repo xoá mềm", async () => {
  await withTx(async (client) => {
    await ensureRoles(client);
    await client.query(SQL_031);
    await client.query(SQL_075);
    const userId = await newUser(client);
    const uploadId = await insertUpload(client, userId);

    const xoaUpload = await asIngestion(client, async () => (await client.query(`SELECT lop_hoc.kho_repo_xoa_mem($1) AS ok`, [uploadId])).rows[0].ok);
    assert.equal(xoaUpload, false, "dòng upload không bao giờ bị hàm đụng");
    const { rows: [conLai] } = await client.query(`SELECT deleted_at FROM ${TABLE} WHERE id = $1`, [uploadId]);
    assert.equal(conLai.deleted_at, null, "dòng upload phải còn nguyên");

    const repoId = await asIngestion(client, async () =>
      (await client.query("SELECT lop_hoc.kho_repo_them('G1-bai-mot.md', 'Bài một', '# Bài một\nNội dung') AS id")).rows[0].id,
    );
    const lanMot = await asIngestion(client, async () => (await client.query(`SELECT lop_hoc.kho_repo_xoa_mem($1) AS ok`, [repoId])).rows[0].ok);
    assert.equal(lanMot, true);
    const { rows: [daXoa] } = await client.query(`SELECT deleted_at FROM ${TABLE} WHERE id = $1`, [repoId]);
    assert.notEqual(daXoa.deleted_at, null, "dòng repo phải có deleted_at");
    const lanHai = await asIngestion(client, async () => (await client.query(`SELECT lop_hoc.kho_repo_xoa_mem($1) AS ok`, [repoId])).rows[0].ok);
    assert.equal(lanHai, false, "xoá lần hai không còn gì để đổi");
    const khongCo = await asIngestion(client, async () => (await client.query("SELECT lop_hoc.kho_repo_xoa_mem(-1) AS ok")).rows[0].ok);
    assert.equal(khongCo, false);

    // Role ingestion không có đường tắt: INSERT, xoá mềm, DELETE trực tiếp đều bị từ chối.
    await asIngestion(client, async () => {
      await expectReject(
        client,
        `INSERT INTO ${TABLE} (scope, title, mime_type, file_size_bytes, nguon, repo_path, content_sha256, noi_dung)
         VALUES ('global', 'x', 'text/markdown', 1, 'repo', 'G1-x.md', repeat('a', 64), 'x')`,
        [],
        "42501",
      );
      await expectReject(client, `UPDATE ${TABLE} SET deleted_at = now() WHERE id = $1`, [uploadId], "42501");
      await expectReject(client, `DELETE FROM ${TABLE} WHERE id = $1`, [uploadId], "42501");
    });
  });
});

test("075: kho_repo_them — cùng nội dung hai lần cùng id, đường dẫn sai mẫu bị từ chối, sha256 và số byte do hàm tính", async () => {
  await withTx(async (client) => {
    await ensureRoles(client);
    await client.query(SQL_031);
    await client.query(SQL_075);

    const noiDung = "# Tiếng Việt có dấu\n\nCông cụ ✓ — đủ ký tự nhiều byte.\n";
    const them = (path, title, text) =>
      asIngestion(client, async () => (await client.query("SELECT lop_hoc.kho_repo_them($1, $2, $3) AS id", [path, title, text])).rows[0].id);

    const id1 = await them("G2-bai-hai.md", "Tiếng Việt có dấu", noiDung);
    const id2 = await them("G2-bai-hai.md", "Tiếng Việt có dấu", noiDung);
    assert.equal(id2, id1, "cùng (repo_path, nội dung) ⇒ cùng id");
    const { rows: dem } = await client.query(`SELECT count(*)::int AS n FROM ${TABLE} WHERE repo_path = 'G2-bai-hai.md'`);
    assert.equal(dem[0].n, 1, "chỉ một dòng");

    const { rows: [dong] } = await client.query(
      `SELECT nguon, scope, mime_type, ingest_status, content_sha256, file_size_bytes, noi_dung, uploaded_by, storage_key
         FROM ${TABLE} WHERE id = $1`,
      [id1],
    );
    assert.equal(dong.nguon, "repo");
    assert.equal(dong.scope, "global");
    assert.equal(dong.mime_type, "text/markdown");
    assert.equal(dong.ingest_status, "pending");
    assert.equal(dong.content_sha256, sha(noiDung), "sha256 do hàm tính");
    assert.equal(String(dong.file_size_bytes), String(Buffer.byteLength(noiDung, "utf8")), "số byte UTF-8 do hàm tính");
    assert.equal(dong.noi_dung, noiDung);
    assert.equal(dong.uploaded_by, null);
    assert.equal(dong.storage_key, null);

    const doi = await them("G2-bai-hai.md", "Tiếng Việt có dấu", `${noiDung}Thêm một dòng.\n`);
    assert.notEqual(doi, id1, "nội dung khác ⇒ bản mới");

    await client.query(`UPDATE ${TABLE} SET deleted_at = now() WHERE id = $1`, [id1]);
    const sauXoa = await them("G2-bai-hai.md", "Tiếng Việt có dấu", noiDung);
    assert.notEqual(sauXoa, id1, "bản đã xoá mềm không còn là dòng sống ⇒ chèn bản mới");

    for (const badPath of ["readme.md", "01-quy-chuan.md", "g2-thuong.md", "G2-bai.txt", "G-bai.md", "G2bai.md", ""]) {
      await asIngestion(client, async () => {
        await expectReject(client, "SELECT lop_hoc.kho_repo_them($1, 'Tiêu đề', 'nội dung')", [badPath], "22023");
      });
    }
    await asIngestion(client, async () => {
      await expectReject(client, "SELECT lop_hoc.kho_repo_them('G3-x.md', 'Tiêu đề', NULL)", [], "22023");
      await expectReject(client, "SELECT lop_hoc.kho_repo_them('G3-x.md', 'Tiêu đề', '')", [], "23514", "knowledge_documents_file_size_bytes_check");
      await expectReject(client, "SELECT lop_hoc.kho_repo_them('G3-x.md', '', 'nội dung')", [], "23514", "knowledge_documents_title_check");
    });
  });
});

test("075: CHECK chk_kd_nguon và UNIQUE từng phần chặn dòng sai, cho dòng đúng đi qua", async () => {
  await withTx(async (client) => {
    await ensureRoles(client);
    await client.query(SQL_031);
    await client.query(SQL_075);
    const userId = await newUser(client);
    const hex = "a".repeat(64);

    const insertRepo = (overrides = {}) => {
      const row = {
        scope: "global",
        courseId: null,
        mime: "text/markdown",
        repoPath: "G4-ca-kiem.md",
        sha: hex,
        noiDung: "# Ca kiểm",
        uploadedBy: null,
        storageKey: null,
        nguon: "repo",
        ...overrides,
      };
      return [
        `INSERT INTO ${TABLE} (scope, course_id, title, mime_type, file_size_bytes, nguon, repo_path, content_sha256, noi_dung, uploaded_by, storage_key)
         VALUES ($1, $2, 'Ca kiểm', $3, 10, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [row.scope, row.courseId, row.mime, row.nguon, row.repoPath, row.sha, row.noiDung, row.uploadedBy, row.storageKey],
      ];
    };

    // Dòng đúng đi qua.
    const [okSql, okParams] = insertRepo();
    const { rows: [ok] } = await client.query(okSql, okParams);
    assert.ok(ok.id, "dòng repo hợp lệ phải chèn được");
    await insertUpload(client, userId);

    // Dòng sai bị chặn đúng ràng buộc.
    const cases = [
      ["repo có uploaded_by", insertRepo({ repoPath: "G4-b.md", uploadedBy: userId }), "chk_kd_nguon"],
      ["repo có storage_key", insertRepo({ repoPath: "G4-c.md", storageKey: "kd/x.md" }), "chk_kd_nguon"],
      ["repo scope=course", insertRepo({ repoPath: "G4-d.md", scope: "course", courseId: -1 }), "chk_kd_nguon"],
      ["repo mime không phải markdown", insertRepo({ repoPath: "G4-e.md", mime: "application/pdf" }), "chk_kd_nguon"],
      ["repo thiếu repo_path", insertRepo({ repoPath: null }), "chk_kd_nguon"],
      ["repo thiếu noi_dung", insertRepo({ repoPath: "G4-f.md", noiDung: null }), "chk_kd_nguon"],
      ["repo sha không phải hex 64", insertRepo({ repoPath: "G4-g.md", sha: "xyz" }), "chk_kd_nguon"],
      // Postgres kiểm CHECK theo thứ tự tên: `chk_kd_nguon` đứng trước `chk_kd_nguon_gia_tri` nên nó báo trước.
      ["nguon ngoài danh sách", insertRepo({ repoPath: "G4-h.md", nguon: "khac" }), "chk_kd_nguon"],
    ];
    for (const [name, [sql, params], constraint] of cases) {
      await client.query("SAVEPOINT ca");
      await assert.rejects(client.query(sql, params), (err) => {
        assert.equal(err.code, "23514", `${name}: mã lỗi ${err.code} (${err.message})`);
        assert.equal(err.constraint, constraint, `${name}: ràng buộc`);
        return true;
      });
      await client.query("ROLLBACK TO SAVEPOINT ca");
    }

    const uploadCases = [
      ["upload thiếu storage_key", `INSERT INTO ${TABLE} (scope, title, mime_type, file_size_bytes, uploaded_by) VALUES ('global', 'x', 'application/pdf', 10, $1)`, [userId]],
      ["upload thiếu uploaded_by", `INSERT INTO ${TABLE} (scope, title, storage_key, mime_type, file_size_bytes) VALUES ('global', 'x', 'kd/y.pdf', 'application/pdf', 10)`, []],
      ["upload mang noi_dung", `INSERT INTO ${TABLE} (scope, title, storage_key, mime_type, file_size_bytes, uploaded_by, noi_dung) VALUES ('global', 'x', 'kd/z.pdf', 'application/pdf', 10, $1, 'x')`, [userId]],
      ["upload mang repo_path", `INSERT INTO ${TABLE} (scope, title, storage_key, mime_type, file_size_bytes, uploaded_by, repo_path) VALUES ('global', 'x', 'kd/w.pdf', 'application/pdf', 10, $1, 'G4-z.md')`, [userId]],
    ];
    for (const [, sql, params] of uploadCases) await expectReject(client, sql, params, "23514", "chk_kd_nguon");

    // UNIQUE từng phần: hai dòng sống cùng (repo_path, sha) bị chặn; sau xoá mềm thì chèn lại được.
    const [dupSql, dupParams] = insertRepo();
    await expectReject(client, dupSql, dupParams, "23505", "uq_knowledge_documents_repo_ban_song");
    await client.query(`UPDATE ${TABLE} SET deleted_at = now() WHERE id = $1`, [ok.id]);
    const { rows: [lai] } = await client.query(dupSql, dupParams);
    assert.ok(lai.id, "sau xoá mềm bản cũ, chèn lại cùng (repo_path, sha) phải được");
  });
});
