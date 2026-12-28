// =============================================================================
// L3 — TEST BẤT BIẾN: quyền tối thiểu của `hnca_api_user` trên 4 schema nghiệp vụ.
//
// `hnca_api_user` chỉ được SELECT/INSERT/UPDATE trên 4 schema nghiệp vụ (he_thong, lop_hoc,
// dang_ky, ho_tro — cùng danh sách `scripts/check-db-grants.mjs` dùng), cộng DELETE trên đúng
// bảng khai trong `DELETE_ALLOWLIST` (`tests/invariants/lib/db-delete-allowlists.mjs`, module
// dùng chung với `code-delete-allowlist.test.mjs`). KHÔNG bao giờ TRUNCATE/TRIGGER/REFERENCES —
// dù cấp trực tiếp trên bảng, qua default privileges theo schema, default privileges TOÀN CỤC
// (`ALTER DEFAULT PRIVILEGES FOR ROLE ...` không khai `IN SCHEMA`), hay cấp cho PUBLIC thay vì
// thẳng cho role (PUBLIC áp dụng cho MỌI role, kể cả role này).
//
// Schema `auth` (Better Auth) CỐ Ý ngoài phạm vi: migration 013 tự giữ DELETE cho role trên 4
// bảng của schema đó theo thiết kế riêng, tách biệt với 4 schema nghiệp vụ ở đây.
//
// Đọc quyền THẬT qua `has_table_privilege`/`pg_default_acl` trên chính DB đang kết nối — KHÔNG
// bỏ qua (skip) khi thiếu `DATABASE_URL`: một rào không chạy thì không phải rào. Chưa có DB test
// tương đương ⇒ xem `.ai/RAO-CUNG.md` mục "DB test local — quyền tối thiểu" để dựng nhanh.
//
// GIỚI HẠN, NÓI TRƯỚC: test này chỉ đọc quyền trên DB nó ĐANG kết nối. Chạy trên DB CI thì canh
// đúng bộ CI cấp qua `db/grants/hnca_api_user.ci-baseline.sql` + migration — KHÔNG canh được
// quyền cấp TAY trên production ngoài đường đó (xem `db/migrations/README.md`).
// =============================================================================
import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";
import { DELETE_ALLOWLIST } from "./lib/db-delete-allowlists.mjs";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;

const SCHEMAS = ["he_thong", "lop_hoc", "dang_ky", "ho_tro"];
const ROLE = "hnca_api_user";
const API_DELETE_ALLOWLIST = DELETE_ALLOWLIST[ROLE];

const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) {
  throw new Error(
    "db-least-privilege.test.mjs cần DATABASE_URL; không bỏ qua (skip) test này — " +
      "xem .ai/RAO-CUNG.md mục \"DB test local — quyền tối thiểu\" để dựng DB test tương đương CI.",
  );
}
assertNotProductionDatabase(DATABASE_URL, "db-least-privilege.test.mjs");

async function withClient(fn) {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  await acquireGrantLock(client);
  try {
    return await fn(client);
  } finally {
    await releaseGrantLock(client);
    await client.end();
  }
}

async function danhSachBang(client) {
  const { rows } = await client.query(
    `SELECT table_schema, table_name FROM information_schema.tables
      WHERE table_schema = ANY($1) AND table_type = 'BASE TABLE'
      ORDER BY 1, 2`,
    [SCHEMAS],
  );
  return rows.map((r) => `${r.table_schema}.${r.table_name}`);
}

/** `has_table_privilege(role, ...)` đã tự tính CẢ quyền cấp cho PUBLIC (đo thật: GRANT ... TO
 *  PUBLIC làm hàm này trả true cho MỌI role) — không cần soi PUBLIC riêng ở cấp bảng. */
async function coQuyenBang(client, bang, quyen) {
  const { rows } = await client.query(`SELECT has_table_privilege($1, $2, $3) AS co`, [ROLE, bang, quyen]);
  return rows[0].co;
}

test("hnca_api_user KHÔNG có TRUNCATE trên bất kỳ bảng nào trong 4 schema nghiệp vụ", async () => {
  await withClient(async (client) => {
    const bang = await danhSachBang(client);
    const viPham = [];
    for (const b of bang) {
      if (await coQuyenBang(client, b, "TRUNCATE")) viPham.push(b);
    }
    assert.deepEqual(
      viPham,
      [],
      `${ROLE} có TRUNCATE trên bảng: ${JSON.stringify(viPham)} — TRUNCATE không nằm trong bất kỳ ` +
        `luồng ghi thật nào của apps/api, REVOKE lại.`,
    );
  });
});

test("hnca_api_user KHÔNG có DELETE trên bảng nào ngoài DELETE_ALLOWLIST", async () => {
  await withClient(async (client) => {
    const bang = await danhSachBang(client);
    const viPham = [];
    for (const b of bang) {
      if (API_DELETE_ALLOWLIST.has(b)) continue;
      if (await coQuyenBang(client, b, "DELETE")) viPham.push(b);
    }
    assert.deepEqual(
      viPham,
      [],
      `${ROLE} có DELETE trên bảng KHÔNG nằm trong DELETE_ALLOWLIST: ${JSON.stringify(viPham)} — ` +
        `chỉ [${[...API_DELETE_ALLOWLIST].join(", ")}] được phép. Bảng mới cần DELETE thì nêu lý do và ` +
        `thêm vào DELETE_ALLOWLIST.${ROLE} trong tests/invariants/lib/db-delete-allowlists.mjs, ` +
        `đừng chỉ GRANT trên prod.`,
    );
  });
});

test("hnca_api_user KHÔNG có TRIGGER/REFERENCES trên bất kỳ bảng nào trong 4 schema nghiệp vụ", async () => {
  await withClient(async (client) => {
    const bang = await danhSachBang(client);
    const viPham = [];
    for (const b of bang) {
      for (const priv of ["TRIGGER", "REFERENCES"]) {
        if (await coQuyenBang(client, b, priv)) viPham.push(`${b} (${priv})`);
      }
    }
    assert.deepEqual(
      viPham,
      [],
      `${ROLE} có TRIGGER/REFERENCES trên bảng: ${JSON.stringify(viPham)} — TRIGGER cho phép tự tạo ` +
        `trigger để nuốt câm ghi/audit (xem migration 010), REFERENCES không có luồng thật nào cần. ` +
        `REVOKE lại.`,
    );
  });
});

test("default privileges (4 schema + toàn cục) KHÔNG cấp DELETE/TRUNCATE/TRIGGER/REFERENCES cho hnca_api_user hay PUBLIC", async () => {
  await withClient(async (client) => {
    // LEFT JOIN + `nspname IS NULL`: default privilege khai bằng `ALTER DEFAULT PRIVILEGES FOR
    // ROLE ...` KHÔNG kèm `IN SCHEMA` lưu với `defaclnamespace = 0`, INNER JOIN sẽ loại hẳn dòng
    // đó khỏi kết quả — nó vẫn áp dụng cho bảng mới trong 4 schema nghiệp vụ (trừ khi schema đó
    // tự có default riêng đè lên), nên phải canh, không phải chờ có bảng thật mới bắt được.
    const { rows } = await client.query(
      `SELECT n.nspname AS schema, d.defaclacl::text AS acl
         FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
        WHERE d.defaclobjtype = 'r' AND (n.nspname IS NULL OR n.nspname = ANY($1))`,
      [SCHEMAS],
    );
    // Ký hiệu ACL của Postgres: r=SELECT, a=INSERT, w=UPDATE, d=DELETE, D=TRUNCATE,
    // x=REFERENCES, t=TRIGGER. aclitem PUBLIC có phần trước dấu `=` RỖNG (vd `=dD/postgres`).
    const CAM = ["d", "D", "x", "t"];
    const viPham = [];
    for (const r of rows) {
      const nhan = r.schema ?? "(toàn cục — FOR ROLE không khai IN SCHEMA)";
      const items = (r.acl ?? "").replace(/^\{|\}$/g, "").split(",");
      for (const item of items) {
        const m = /^([^=]*)=([a-zA-Z]*)\//.exec(item);
        if (!m) continue;
        const [, nguoiNhan, quyen] = m;
        const laApiUser = nguoiNhan === ROLE;
        const laPublic = nguoiNhan === "";
        if (!laApiUser && !laPublic) continue;
        const bi = CAM.filter((p) => quyen.includes(p));
        if (bi.length > 0) {
          viPham.push(`${nhan}: ${laPublic ? "PUBLIC" : ROLE} đang có "${quyen}" (cấm: ${bi.join(",")})`);
        }
      }
    }
    assert.deepEqual(
      viPham,
      [],
      `Default privileges cấp DELETE/TRUNCATE/TRIGGER/REFERENCES cho ${ROLE} hoặc PUBLIC: ` +
        `${JSON.stringify(viPham)} — bảng nghiệp vụ TẠO SAU sẽ tự động dính quyền xoá/sửa cấu trúc mà ` +
        `không migration nào khai. Sửa: ALTER DEFAULT PRIVILEGES [IN SCHEMA <schema>] GRANT SELECT, ` +
        `INSERT, UPDATE ON TABLES TO ${ROLE}; (và REVOKE tương ứng khỏi PUBLIC nếu có).`,
    );
  });
});

test("hnca_api_user chỉ SELECT trên view zalo_display_names, và không có quyền gì trên assistant_turns_id_seq", async () => {
  await withClient(async (client) => {
    const { rows } = await client.query(
      `SELECT has_table_privilege($1, 'he_thong.zalo_display_names', 'SELECT') AS view_select,
              has_table_privilege($1, 'he_thong.zalo_display_names', 'INSERT') AS view_insert,
              has_table_privilege($1, 'he_thong.zalo_display_names', 'UPDATE') AS view_update,
              has_sequence_privilege($1, 'he_thong.assistant_turns_id_seq', 'USAGE') AS seq_usage,
              has_sequence_privilege($1, 'he_thong.assistant_turns_id_seq', 'SELECT') AS seq_select,
              has_sequence_privilege($1, 'he_thong.assistant_turns_id_seq', 'UPDATE') AS seq_update`,
      [ROLE],
    );
    assert.deepEqual(
      rows[0],
      {
        view_select: true,
        view_insert: false,
        view_update: false,
        seq_usage: false,
        seq_select: false,
        seq_update: false,
      },
      `${ROLE}: zalo_display_names là view chỉ đọc (migration 023), assistant_turns dùng identity nên ` +
        `API không cần quyền trên sequence (migration 025/028). Nguồn quyền: ` +
        `db/grants/hnca_api_user.ci-baseline.sql.`,
    );
  });
});
