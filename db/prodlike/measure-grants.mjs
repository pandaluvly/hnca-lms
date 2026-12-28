// Đo quyền cột THẬT của ba role ứng dụng trên các bảng dữ liệu học viên (DR rao-tien-du-lieu-hoc-vien §4).
// Chỉ đọc catalog (`has_column_privilege`, đã tính cả quyền thừa hưởng từ quyền bảng và PUBLIC).
//
// Dùng:  node db/prodlike/measure-grants.mjs <DSN> [đường-dẫn-json]
//   In bảng tóm tắt ra stdout; có đối số thứ hai thì ghi thêm JSON đầy đủ vào file đó.
//
// Mỗi ô JSON là "*" (role có quyền mức bảng, tức mọi cột kể cả cột thêm sau này) hoặc mảng tên cột
// được cấp riêng (rỗng = không có). Bảng/role vắng ghi `null`.
import { realpathSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { Client } from "pg";

export const ROLES = ["hnca_api_user", "hnca_worker_user", "hnca_zalobot_user"];
export const PRIVS = ["SELECT", "INSERT", "UPDATE"];
export const TABLES = [
  "he_thong.nguoi_dung",
  "he_thong.zalo_links",
  "he_thong.zalo_link_requests",
  "he_thong.zalo_link_phone_attempts",
  "he_thong.telegram_accounts",
  "he_thong.user_birthday_profiles",
  "he_thong.zalo_inbox_events",
  "he_thong.assistant_turns",
  "he_thong.audit_logs",
  "lop_hoc.chung_nhan",
  "lop_hoc.assignment_submissions",
  "lop_hoc.submission_reviews",
  "lop_hoc.form_answers",
  "lop_hoc.zoom_participant_intervals",
  "lop_hoc.zoom_webhook_events",
  "ho_tro.escalation_tickets",
  "ho_tro.escalation_messages",
  "dang_ky.website_order_inbox",
  "dang_ky.payment_provider_events",
];

export async function measure(client) {
  const roleRows = await client.query("SELECT rolname FROM pg_roles WHERE rolname = ANY($1)", [ROLES]);
  const roleExists = new Set(roleRows.rows.map((r) => r.rolname));
  const out = {};
  for (const role of ROLES) {
    out[role] = {};
    for (const table of TABLES) {
      if (!roleExists.has(role)) { out[role][table] = null; continue; }
      const { rows: cols } = await client.query(
        `SELECT attname FROM pg_attribute
          WHERE attrelid = to_regclass($1) AND attnum > 0 AND NOT attisdropped ORDER BY attnum`,
        [table],
      );
      if (cols.length === 0) { out[role][table] = null; continue; }
      const cell = {};
      for (const priv of PRIVS) {
        const { rows: [t] } = await client.query("SELECT has_table_privilege($1, $2, $3) AS ok", [role, table, priv]);
        if (t.ok) { cell[priv] = "*"; continue; }
        const granted = [];
        for (const { attname } of cols) {
          const { rows: [c] } = await client.query(
            "SELECT has_column_privilege($1, $2, $3, $4) AS ok", [role, table, attname, priv],
          );
          if (c.ok) granted.push(attname);
        }
        cell[priv] = granted;
      }
      out[role][table] = cell;
    }
  }
  return out;
}

const ky = { SELECT: "S", INSERT: "I", UPDATE: "U" };
function o(cell) {
  if (cell === null) return "?";
  return PRIVS.map((p) => {
    const v = cell[p];
    return `${ky[p]}:${v === "*" ? "*" : v.length === 0 ? "-" : `${v.length}c`}`;
  }).join(" ");
}

export function render(m) {
  const w = Math.max(...TABLES.map((t) => t.length));
  const lines = [`${"bảng".padEnd(w)}  ${ROLES.map((r) => r.padEnd(14)).join("  ")}`];
  for (const t of TABLES) {
    lines.push(`${t.padEnd(w)}  ${ROLES.map((r) => o(m[r][t]).padEnd(14)).join("  ")}`);
  }
  lines.push("", "Chú giải: * = quyền mức bảng · Nc = N cột được cấp riêng · - = không có · ? = bảng hoặc role vắng");
  const chiTiet = [];
  for (const r of ROLES) for (const t of TABLES) for (const p of PRIVS) {
    const v = m[r][t]?.[p];
    if (Array.isArray(v) && v.length > 0) chiTiet.push(`${r} ${p} ${t}: ${v.join(", ")}`);
  }
  if (chiTiet.length > 0) lines.push("", "Quyền theo cột:", ...chiTiet);
  return lines.join("\n");
}

// So URL đã mã hoá của module với đường dẫn thật của argv[1] — ghép chuỗi `file://` thủ công sai khi đường dẫn
// có khoảng trắng hoặc ký tự cần mã hoá, và CLI im lặng thoát mã 0 mà không đo gì.
const chayTrucTiep = process.argv[1] !== undefined && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url;

if (chayTrucTiep) {
  const [dsn, jsonPath] = process.argv.slice(2);
  if (!dsn) {
    console.error("Dùng: node db/prodlike/measure-grants.mjs <DSN> [đường-dẫn-json]");
    process.exit(2);
  }
  const client = new Client({ connectionString: dsn });
  await client.connect();
  try {
    const m = await measure(client);
    console.log(render(m));
    if (jsonPath) writeFileSync(jsonPath, `${JSON.stringify(m, null, 2)}\n`);
    const thieu = ROLES.flatMap((r) => TABLES.filter((t) => m[r][t] === null).map((t) => `${r} ${t}`));
    if (thieu.length > 0) {
      console.error(`\n❌ ${thieu.length} ô thiếu bảng hoặc role — số đo không dùng được:\n  ${thieu.join("\n  ")}`);
      process.exitCode = 3;
    }
  } finally {
    await client.end();
  }
}
