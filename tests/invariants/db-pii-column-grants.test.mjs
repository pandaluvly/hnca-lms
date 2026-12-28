// =============================================================================
// L3 — TEST BẤT BIẾN: quyền cột của ba role ứng dụng trên bảng dữ liệu học viên ⊆ danh sách đã duyệt.
//
// Với mỗi role (`hnca_api_user`, `hnca_worker_user`, `hnca_zalobot_user`) × mỗi bảng trong
// `PII_TABLES` × mỗi quyền `SELECT`/`INSERT`/`UPDATE`, test gọi `has_column_privilege` cho TỪNG cột thật của
// bảng (đọc từ `pg_attribute`, không từ danh sách) rồi so với `tests/invariants/lib/pii-column-grants.mjs`.
// Soi cột thật chứ không soi cột trong danh sách: cột mới thêm vào bảng mà role tự hưởng quyền mức bảng
// cũng bị bắt. `has_column_privilege` đã tính cả quyền thừa hưởng từ quyền bảng và PUBLIC.
//
// DB đo là cụm Postgres "giống prod" RIÊNG (`db/prodlike/setup.sh`) qua `PRODLIKE_DATABASE_URL`, không phải
// `DATABASE_URL`: role Postgres là đối tượng cấp CỤM, nên các test `db-*` tự CREATE/DROP ROLE trên DB test
// sẽ đổi quyền ta đo. Test chỉ đọc catalog; không đổi schema hay quyền nên không lấy `db-grant-lock`.
//
// Role vắng, bảng vắng, danh sách thiếu ô, hoặc danh sách nêu cột không còn tồn tại đều là ĐỎ.
// Schema `auth` (Better Auth) ngoài phạm vi.
// =============================================================================
import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";
import { PII_COLUMN_GRANTS, PII_PRIVS, PII_ROLES, PII_TABLES, WORKER_READABLE_TABLES, WORKER_UNREAD_PII_TABLES } from "./lib/pii-column-grants.mjs";
import { loiHinhDangWorker, soQuyenWorkerMoiBang } from "./lib/worker-table-privileges.mjs";

const { Client } = pg;

/**
 * Các cột role có quyền mà danh sách không cho, và các cột danh sách nêu mà bảng không có.
 * @param {string[]} columns cột thật của bảng
 * @param {Set<string>} granted cột role thật sự có quyền
 * @param {string[] | "*"} allowed ô trong danh sách đã duyệt
 */
function soCot(columns, granted, allowed) {
  const real = new Set(columns);
  const thua = allowed === "*" ? [] : columns.filter((c) => granted.has(c) && !allowed.includes(c));
  const khongCoThat = allowed === "*" ? [] : allowed.filter((c) => !real.has(c));
  return { thua, khongCoThat };
}

/** Hình dạng danh sách: đủ role × bảng × quyền, không dư bảng, ô là mảng chuỗi hoặc "*". */
function loiHinhDang(grants, roles, tables, privs) {
  const loi = [];
  for (const role of roles) {
    const theoRole = grants[role];
    if (!theoRole) { loi.push(`danh sách thiếu role ${role}`); continue; }
    for (const t of Object.keys(theoRole)) {
      if (!tables.includes(t)) loi.push(`${role}: bảng ${t} nằm trong danh sách nhưng không thuộc PII_TABLES`);
    }
    for (const t of tables) {
      const theoBang = theoRole[t];
      if (!theoBang) { loi.push(`${role}: danh sách thiếu bảng ${t}`); continue; }
      for (const p of privs) {
        const o = theoBang[p];
        const hopLe = o === "*" || (Array.isArray(o) && o.every((c) => typeof c === "string"));
        if (!hopLe) loi.push(`${role} ${t}: ô ${p} phải là mảng tên cột hoặc "*"`);
      }
    }
  }
  for (const role of Object.keys(grants)) {
    if (!roles.includes(role)) loi.push(`danh sách có role ${role} ngoài PII_ROLES`);
  }
  return loi;
}

test("bộ so sánh: cột thừa quyền và cột không còn tồn tại đều bị bắt, \"*\" và cột được cho thì không", () => {
  const cols = ["id", "sdt", "ho_ten"];
  assert.deepEqual(soCot(cols, new Set(["id", "sdt"]), ["id"]), { thua: ["sdt"], khongCoThat: [] });
  assert.deepEqual(soCot(cols, new Set(["id"]), ["id", "cccd"]), { thua: [], khongCoThat: ["cccd"] });
  assert.deepEqual(soCot(cols, new Set(["id", "sdt", "ho_ten"]), "*"), { thua: [], khongCoThat: [] });
  assert.deepEqual(soCot(cols, new Set(), []), { thua: [], khongCoThat: [] });
  // Cột mới (`cccd`) role hưởng nhờ quyền mức bảng, danh sách ghi cột tường minh: phải bị bắt.
  assert.deepEqual(soCot([...cols, "cccd"], new Set([...cols, "cccd"]), cols), { thua: ["cccd"], khongCoThat: [] });
});

test("hình dạng danh sách: thiếu role/bảng/quyền, bảng dư, ô sai kiểu đều bị bắt", () => {
  const ok = { r: { a: { SELECT: [], UPDATE: "*" } } };
  assert.deepEqual(loiHinhDang(ok, ["r"], ["a"], ["SELECT", "UPDATE"]), []);
  assert.equal(loiHinhDang({}, ["r"], ["a"], ["SELECT"]).length, 1);
  assert.equal(loiHinhDang({ r: {} }, ["r"], ["a"], ["SELECT"]).length, 1);
  assert.equal(loiHinhDang({ r: { a: { SELECT: [] } } }, ["r"], ["a"], ["SELECT", "UPDATE"]).length, 1);
  assert.equal(loiHinhDang({ r: { a: { SELECT: [] }, b: { SELECT: [] } } }, ["r"], ["a"], ["SELECT"]).length, 1);
  assert.equal(loiHinhDang({ r: { a: { SELECT: "id" } } }, ["r"], ["a"], ["SELECT"]).length, 1);
  assert.equal(loiHinhDang({ r: { a: { SELECT: [] } }, x: {} }, ["r"], ["a"], ["SELECT"]).length, 1);
});

test("hình dạng danh sách thật: đủ 3 role × PII_TABLES × SELECT/INSERT/UPDATE", () => {
  assert.deepEqual(loiHinhDang(PII_COLUMN_GRANTS, PII_ROLES, PII_TABLES, PII_PRIVS), []);
});

const PRODLIKE_DATABASE_URL = process.env.PRODLIKE_DATABASE_URL;

if (!PRODLIKE_DATABASE_URL) {
  throw new Error(
    "db-pii-column-grants.test.mjs cần PRODLIKE_DATABASE_URL; không bỏ qua (skip) test này — " +
      "xem .ai/RAO-CUNG.md mục \"Cụm Postgres giống prod\" để dựng cụm bằng db/prodlike/setup.sh.",
  );
}

/** Đo một lần cho mọi test DB: role có mặt, cột thật, và cột nào role có quyền gì. */
let doPromise;
async function doQuyen() {
  doPromise ??= (async () => {
    const client = new Client({ connectionString: PRODLIKE_DATABASE_URL });
    await client.connect();
    try {
      const { rows: [db] } = await client.query(
        `SELECT current_database() AS ten, coalesce(shobj_description(oid, 'pg_database'), '') AS dau
           FROM pg_database WHERE datname = current_database()`,
      );
      const { rows: roleRows } = await client.query("SELECT rolname FROM pg_roles WHERE rolname = ANY($1)", [PII_ROLES]);
      const roleCo = new Set(roleRows.map((r) => r.rolname));
      const bang = {};
      for (const t of PII_TABLES) {
        const { rows: cols } = await client.query(
          `SELECT attname FROM pg_attribute
            WHERE attrelid = to_regclass($1) AND attnum > 0 AND NOT attisdropped ORDER BY attnum`,
          [t],
        );
        bang[t] = { columns: cols.map((c) => c.attname), granted: {} };
        if (cols.length === 0) continue;
        for (const role of PII_ROLES) {
          if (!roleCo.has(role)) continue;
          const { rows } = await client.query(
            `SELECT a.attname, p.priv
               FROM pg_attribute a CROSS JOIN unnest($3::text[]) AS p(priv)
              WHERE a.attrelid = to_regclass($1) AND a.attnum > 0 AND NOT a.attisdropped
                AND has_column_privilege($2::text, a.attrelid, a.attnum, p.priv)`,
            [t, role, PII_PRIVS],
          );
          bang[t].granted[role] = Object.fromEntries(PII_PRIVS.map((p) => [p, new Set()]));
          for (const r of rows) bang[t].granted[role][r.priv].add(r.attname);
        }
      }
      return { ten: db.ten, dau: db.dau, roleCo, bang };
    } finally {
      await client.end();
    }
  })();
  return doPromise;
}

test("DB đo là cụm giống prod do db/prodlike/setup.sh dựng, không phải DB khác", async () => {
  const { ten, dau } = await doQuyen();
  assert.notEqual(ten, "hnca", "PRODLIKE_DATABASE_URL trỏ vào DB production");
  assert.ok(
    dau.startsWith("hnca-prodlike:"),
    `DB "${ten}" không mang dấu của db/prodlike/setup.sh (COMMENT ON DATABASE) — từ chối đo quyền trên DB không rõ nguồn`,
  );
});

test("cả ba role ứng dụng đều tồn tại trên cụm giống prod", async () => {
  const { roleCo } = await doQuyen();
  assert.deepEqual(PII_ROLES.filter((r) => !roleCo.has(r)), [], "role vắng — cụm giống prod dựng chưa đủ");
});

test("mọi bảng dữ liệu học viên có mặt và danh sách chỉ nêu cột có thật", async () => {
  const { bang } = await doQuyen();
  assert.deepEqual(PII_TABLES.filter((t) => bang[t].columns.length === 0), [], "bảng vắng trên cụm giống prod");
  const khongCoThat = [];
  for (const role of PII_ROLES) {
    for (const t of PII_TABLES) {
      for (const p of PII_PRIVS) {
        const o = PII_COLUMN_GRANTS[role][t][p];
        const { khongCoThat: x } = soCot(bang[t].columns, new Set(), o);
        khongCoThat.push(...x.map((c) => `${role} ${p} ${t}.${c}`));
      }
    }
  }
  assert.deepEqual(khongCoThat, [], "danh sách nêu cột không còn trong bảng — dọn danh sách");
});

test("không role nào có quyền SELECT/INSERT/UPDATE trên cột ngoài danh sách đã duyệt", async () => {
  const { roleCo, bang } = await doQuyen();
  const thua = [];
  let soCotSoi = 0;
  let soQuyen = 0;
  for (const role of PII_ROLES) {
    if (!roleCo.has(role)) continue;
    for (const t of PII_TABLES) {
      const { columns, granted } = bang[t];
      soCotSoi += columns.length;
      for (const p of PII_PRIVS) {
        const co = granted[role]?.[p] ?? new Set();
        soQuyen += co.size;
        const { thua: x } = soCot(columns, co, PII_COLUMN_GRANTS[role][t][p]);
        thua.push(...x.map((c) => `${role} có ${p} trên ${t}.${c}`));
      }
    }
  }
  console.log(`db-pii-column-grants: đã soi ${soCotSoi} (role × cột), ${soQuyen} quyền cột đang có`);
  assert.ok(soCotSoi > 0 && soQuyen > 0, "soi 0 cột hoặc thấy 0 quyền — phép đo hỏng, test đang xanh rỗng");
  assert.deepEqual(
    thua,
    [],
    "role có quyền cột ngoài danh sách đã duyệt — sửa quyền DB, hoặc (nếu cố ý) thêm cột vào " +
      "tests/invariants/lib/pii-column-grants.mjs trong cùng diff để reviewer thấy",
  );
});

test("worker: bảy bảng không có truy vấn nào của worker không đọc được cột nào, kể cả bằng quyền mức bảng", async () => {
  const { roleCo, bang } = await doQuyen();
  assert.ok(roleCo.has("hnca_worker_user"), "role hnca_worker_user vắng trên cụm giống prod");
  assert.equal(WORKER_UNREAD_PII_TABLES.length, 7);
  const docDuoc = [];
  for (const t of WORKER_UNREAD_PII_TABLES) {
    assert.ok(PII_TABLES.includes(t), `${t} phải nằm trong PII_TABLES`);
    assert.ok(bang[t].columns.length > 0, `${t} vắng trên cụm giống prod`);
    const co = bang[t].granted.hnca_worker_user.SELECT;
    docDuoc.push(...[...co].map((c) => `${t}.${c}`));
  }
  assert.deepEqual(docDuoc, [], "hnca_worker_user đọc được cột của bảng mà apps/worker/src không nhắc tới");
});

test("worker: bảng nào trong bốn schema nghiệp vụ mà worker đọc được đều nằm trong danh sách bảng worker dùng; bảng mới tạo không tự có SELECT", async () => {
  const client = new Client({ connectionString: PRODLIKE_DATABASE_URL });
  await client.connect();
  try {
    const { rows: docDuoc } = await client.query(
      `SELECT c.relnamespace::regnamespace::text || '.' || c.relname AS bang
         FROM pg_class c
        WHERE c.relnamespace::regnamespace::text = ANY($1::text[])
          AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
          AND has_any_column_privilege('hnca_worker_user', c.oid, 'SELECT')
        ORDER BY 1`,
      [["he_thong", "lop_hoc", "dang_ky", "ho_tro"]],
    );
    const ngoai = docDuoc.map((r) => r.bang).filter((b) => !WORKER_READABLE_TABLES.includes(b));
    assert.deepEqual(ngoai, [], "hnca_worker_user đọc được bảng ngoài WORKER_READABLE_TABLES — GRANT SELECT ON ALL TABLES quay lại?");
    assert.ok(docDuoc.length >= 20, `worker chỉ đọc được ${docDuoc.length} bảng — phép đo hỏng hoặc quyền bị thu quá tay`);

    const { rows: macDinh } = await client.query(
      `SELECT d.defaclnamespace::regnamespace::text AS schema, a.privilege_type
         FROM pg_default_acl d
         CROSS JOIN LATERAL aclexplode(d.defaclacl) a
        WHERE d.defaclobjtype = 'r'
          AND a.grantee = 'hnca_worker_user'::regrole
          AND d.defaclnamespace::regnamespace::text = ANY($1::text[])`,
      [["he_thong", "lop_hoc", "dang_ky", "ho_tro"]],
    );
    assert.deepEqual(macDinh, [], "ALTER DEFAULT PRIVILEGES còn cấp quyền bảng mới cho hnca_worker_user");
  } finally {
    await client.end();
  }
});

test("worker: không có quyền nào trên sequence nào, default ACL của sequence không cấp gì cho worker", async () => {
  const client = new Client({ connectionString: PRODLIKE_DATABASE_URL });
  await client.connect();
  try {
    const schemas = ["he_thong", "lop_hoc", "dang_ky", "ho_tro"];
    const { rows: tong } = await client.query(
      "SELECT count(*)::int AS n FROM pg_sequences WHERE schemaname = ANY($1::text[])",
      [schemas],
    );
    assert.ok(tong[0].n >= 20, `chỉ thấy ${tong[0].n} sequence — phép đo hỏng`);
    const { rows: coQuyen } = await client.query(
      `SELECT s.schemaname || '.' || s.sequencename || ' ' || p.priv AS quyen
         FROM pg_sequences s CROSS JOIN unnest(ARRAY['USAGE', 'SELECT', 'UPDATE']) AS p(priv)
        WHERE s.schemaname = ANY($1::text[])
          AND has_sequence_privilege('hnca_worker_user', s.schemaname || '.' || s.sequencename, p.priv)
        ORDER BY 1`,
      [schemas],
    );
    assert.deepEqual(coQuyen.map((r) => r.quyen), [], "hnca_worker_user còn quyền trên sequence — khối SEQUENCE trong db/grants/hnca_worker_user.sql đổi?");
    const { rows: macDinh } = await client.query(
      `SELECT d.defaclnamespace::regnamespace::text AS schema, a.privilege_type
         FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) a
        WHERE d.defaclobjtype = 'S' AND a.grantee = 'hnca_worker_user'::regrole
          AND d.defaclnamespace::regnamespace::text = ANY($1::text[])`,
      [schemas],
    );
    assert.deepEqual(macDinh, [], "ALTER DEFAULT PRIVILEGES còn cấp quyền sequence mới cho hnca_worker_user");
  } finally {
    await client.end();
  }
});

test("worker: danh sách quyền bảng đã duyệt có hình dạng đúng (không bảng ở hai nguồn, ô là \"*\" hoặc mảng cột)", () => {
  assert.deepEqual(loiHinhDangWorker(), []);
});

test("worker: quyền hiệu lực trên MỌI bảng bốn schema (SELECT/INSERT/UPDATE từng cột, DELETE/TRUNCATE/REFERENCES/TRIGGER) khớp đúng danh sách đã duyệt", async () => {
  const client = new Client({ connectionString: PRODLIKE_DATABASE_URL });
  await client.connect();
  try {
    const { lech, soQuyen, soBang } = await soQuyenWorkerMoiBang(client);
    console.log(`db-pii-column-grants: worker — đã soi ${soBang} bảng, ${soQuyen} quyền đang có`);
    assert.ok(soBang >= 60 && soQuyen >= 200, `chỉ soi ${soBang} bảng / ${soQuyen} quyền — phép đo hỏng, test đang xanh rỗng`);
    assert.deepEqual(
      lech,
      [],
      "quyền của hnca_worker_user lệch danh sách đã duyệt — sửa db/grants/hnca_worker_user.sql, hoặc (nếu cố ý) sửa " +
        "WORKER_TABLE_PRIVILEGES / PII_COLUMN_GRANTS trong tests/invariants/lib/pii-column-grants.mjs cùng diff",
    );
  } finally {
    await client.end();
  }
});
