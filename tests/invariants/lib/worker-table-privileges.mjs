// Đo quyền THẬT của `hnca_worker_user` trên mọi bảng của bốn schema nghiệp vụ và so với danh sách đã duyệt
// (`WORKER_TABLE_PRIVILEGES`, `WORKER_DELETE_TABLES`, và ô worker của `PII_COLUMN_GRANTS`). Dùng chung cho
// `db-pii-column-grants` (cụm giống prod) và `db-worker-quyen-hep` (DB test, từ trạng thái rộng rồi áp file grants).
import { PII_COLUMN_GRANTS, PII_TABLES, WORKER_DELETE_TABLES, WORKER_TABLE_PRIVILEGES } from "./pii-column-grants.mjs";

export const WORKER_ROLE = "hnca_worker_user";
export const WORKER_SCHEMAS = ["he_thong", "lop_hoc", "dang_ky", "ho_tro"];
const COT_PRIVS = ["SELECT", "INSERT", "UPDATE"];
const BANG_PRIVS = ["DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"];

/** Ô đã duyệt của một bảng: quyền → `"*"` | mảng cột; quyền vắng = không được có. */
export function duyetCuaBang(bang) {
  const pii = PII_TABLES.includes(bang) ? PII_COLUMN_GRANTS[WORKER_ROLE][bang] : undefined;
  return pii ?? WORKER_TABLE_PRIVILEGES[bang] ?? {};
}

/** Lỗi hình dạng của danh sách đã duyệt: bảng nằm ở cả hai nguồn, hoặc bảng DELETE trùng nguồn không khai. */
export function loiHinhDangWorker() {
  const loi = [];
  for (const bang of Object.keys(WORKER_TABLE_PRIVILEGES)) {
    if (PII_TABLES.includes(bang)) loi.push(`${bang} nằm ở cả WORKER_TABLE_PRIVILEGES lẫn PII_COLUMN_GRANTS`);
    for (const [p, o] of Object.entries(WORKER_TABLE_PRIVILEGES[bang])) {
      if (!COT_PRIVS.includes(p)) loi.push(`${bang}: quyền ${p} không thuộc ${COT_PRIVS.join("/")}`);
      if (!(o === "*" || (Array.isArray(o) && o.length > 0 && o.every((c) => typeof c === "string")))) {
        loi.push(`${bang} ${p}: ô phải là "*" hoặc mảng cột không rỗng`);
      }
    }
  }
  for (const bang of WORKER_DELETE_TABLES) {
    if (!(bang in WORKER_TABLE_PRIVILEGES) && !PII_TABLES.includes(bang)) loi.push(`${bang} có DELETE nhưng không có ô nào khác`);
  }
  return loi;
}

/**
 * So quyền hiệu lực (`has_table_privilege` / `has_column_privilege` cho từng cột thật) của worker với danh sách đã duyệt.
 * Trả mảng mô tả lệch (rỗng = khớp) và số quyền đã soi, để test từ chối "đo 0 thứ".
 * @param {import("pg").Client} client kết nối superuser/owner
 */
export async function soQuyenWorkerMoiBang(client) {
  const { rows: bang } = await client.query(
    `SELECT c.relnamespace::regnamespace::text || '.' || c.relname AS ten, c.oid
       FROM pg_class c
      WHERE c.relnamespace::regnamespace::text = ANY($1::text[]) AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
      ORDER BY 1`,
    [WORKER_SCHEMAS],
  );
  const lech = [];
  let soQuyen = 0;
  const coMat = new Set(bang.map((b) => b.ten));
  for (const ten of [...Object.keys(WORKER_TABLE_PRIVILEGES), ...WORKER_DELETE_TABLES]) {
    if (!coMat.has(ten)) lech.push(`${ten} có trong danh sách đã duyệt nhưng không có trên DB`);
  }
  for (const { ten, oid } of bang) {
    const duyet = duyetCuaBang(ten);
    const { rows: cot } = await client.query(
      `SELECT a.attname AS cot, p.priv, has_column_privilege($2::text, $1::oid, a.attnum, p.priv) AS co
         FROM pg_attribute a CROSS JOIN unnest($3::text[]) AS p(priv)
        WHERE a.attrelid = $1::oid AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY a.attnum`,
      [oid, WORKER_ROLE, COT_PRIVS],
    );
    const cotCuaBang = [...new Set(cot.map((r) => r.cot))];
    for (const p of COT_PRIVS) {
      const o = duyet[p];
      const coThat = new Set(cot.filter((r) => r.priv === p && r.co).map((r) => r.cot));
      soQuyen += coThat.size;
      const duocPhep = o === undefined ? new Set() : o === "*" ? new Set(cotCuaBang) : new Set(o);
      for (const c of cotCuaBang) {
        if (coThat.has(c) && !duocPhep.has(c)) lech.push(`worker có ${p} trên ${ten}.${c} ngoài danh sách đã duyệt`);
        if (!coThat.has(c) && duocPhep.has(c)) lech.push(`worker thiếu ${p} trên ${ten}.${c} mà danh sách đã duyệt cho`);
      }
      if (Array.isArray(o)) for (const c of o) if (!cotCuaBang.includes(c)) lech.push(`danh sách đã duyệt nêu ${ten}.${c} (${p}) mà bảng không có cột đó`);
    }
    for (const p of BANG_PRIVS) {
      const { rows } = await client.query("SELECT has_table_privilege($1::text, $2::oid, $3) AS co", [WORKER_ROLE, oid, p]);
      const duocPhep = p === "DELETE" && WORKER_DELETE_TABLES.includes(ten);
      if (rows[0].co) soQuyen += 1;
      if (rows[0].co && !duocPhep) lech.push(`worker có ${p} trên ${ten} ngoài danh sách đã duyệt`);
      if (!rows[0].co && duocPhep) lech.push(`worker thiếu ${p} trên ${ten} mà danh sách đã duyệt cho`);
    }
  }
  return { lech, soQuyen, soBang: bang.length };
}
