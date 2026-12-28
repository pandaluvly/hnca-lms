#!/usr/bin/env node
/**
 * Đối chiếu "bảng code GHI vào" và "bảng code ĐỌC từ" với "quyền đã KHAI BÁO" (`db/grants/*.sql`).
 *
 * ── VẤN ĐỀ NÓ ĐÓNG ────────────────────────────────────────────────────────────
 * Role và quyền ở repo này luôn tạo tay ngoài migration, nên thêm một tính năng
 * ghi bảng mới mà quên cấp quyền thì KHÔNG có gì đỏ. Ngày 2026-09-09 đã trả
 * giá: `session_release` hỏng 100% số nhịp suốt hai ngày vì thiếu đúng một dòng
 * `GRANT UPDATE ON lop_hoc.cohort_sessions`.
 *
 * ── VÌ SAO SO VỚI FILE, KHÔNG SO VỚI DB CỦA CI ───────────────────────────────
 * CI cố ý `GRANT ALL PRIVILEGES` (xem `db/grants/hnca_worker_user.sql`), nên
 * mọi phép kiểm chạy trên DB của CI đều luôn xanh — vô dụng. Nguồn sự thật là
 * file khai báo; `--against-db` là phép kiểm THỨ HAI, chạy tay trên prod.
 *
 * ── GIỚI HẠN, NÓI TRƯỚC ─────────────────────────────────────────────────────
 * 1. CHỈ phủ `hnca_worker_user`. `apps/api` ghi qua Prisma nên không có chuỗi
 *    SQL để đọc — cần cách khác, chưa làm.
 * 2. Chỉ thấy SQL viết THẲNG dạng `INSERT INTO he_thong.x`. Câu lệnh ghép động
 *    (`\`UPDATE ${schema}.${table}\``) sẽ LỌT. Đây là phép kiểm chặn lỗi hay
 *    gặp, không phải bằng chứng đầy đủ — đừng đọc nó thành "đã phủ hết".
 *    Ngoại lệ duy nhất được mô hình hoá: cron lease-reclaim ghép tên bảng/cột từ
 *    `LEASE_RECLAIM_JOBS` (`docLeaseReclaim`). Helper `renewLease`/`assertLeaseHeld`
 *    cũng ghép tên bảng từ tham số nhưng chưa có call site nào; có call site mới
 *    thì script ĐỎ (không đoán bảng/cột) cho tới khi người sửa mô hình hoá nó.
 * 3. Chế độ `--against-db` dùng HAI ngữ nghĩa khác nhau, có chủ đích nhưng phải
 *    biết: phần BẢNG đọc `role_table_grants` nên chỉ thấy grant TRỰC TIẾP (quyền
 *    kế thừa/PUBLIC bị báo nhầm là thiếu); phần SEQUENCE dùng
 *    `has_sequence_privilege` nên là quyền HIỆU LỰC (kế thừa/PUBLIC che được
 *    việc thiếu grant trực tiếp). Quyền mức CỘT chỉ được phủ cho bảng manifest khai
 *    `GRANT UPDATE|SELECT|INSERT (cột...)` (kiểm 4 + `column_privileges`); bảng khác không.
 *    Repo này hôm nay không dùng group role lẫn grant cho PUBLIC, nên khác biệt
 *    đó chưa cắn — nhưng đừng đọc kết quả như thể nó đã phủ.
 */

import { readFileSync, readdirSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Schema nghiệp vụ — khớp danh sách trong `.github/workflows/ci.yml`. */
const SCHEMAS = ["he_thong", "lop_hoc", "dang_ky", "ho_tro"];

/**
 * Nơi code của worker sống. Mọi `packages/*` đều tính, vì worker chạy code
 * trong đó bằng CHÍNH connection của mình — quyền là của role, không của
 * package.
 *
 * QUÉT ĐỘNG, không liệt kê tay: một danh sách chép cứng sẽ im lặng bỏ sót
 * package mới, tức lặp lại đúng loại lỗi mà script này sinh ra để chặn.
 */
function thuMucNguon() {
  const dirs = ["apps/worker/src"];
  let pkgs = [];
  try {
    pkgs = readdirSync(join(repoRoot, "packages"), { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch {
    pkgs = [];
  }
  for (const p of pkgs.sort()) dirs.push(join("packages", p, "src"));
  return dirs;
}

const MANIFEST = "db/grants/hnca_worker_user.sql";
const ROLE = "hnca_worker_user";

/**
 * File test bị loại: fixture integration dựng/dọn dữ liệu bằng connection
 * `postgres` (owner), không phải role worker. Tính chúng vào sẽ đòi quyền mà
 * production KHÔNG được có — phép kiểm tự đẩy hệ thống rời xa least-privilege.
 */
function laFileTest(duongDan) {
  return /\.spec\.ts$|\.test\.ts$|[/\\]__tests__[/\\]|[/\\]test[/\\]/.test(duongDan);
}

function quetFile(dir, ket = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return ket; // thư mục không tồn tại (package bị xoá) — không làm vỡ cả lượt chạy
  }
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "node_modules" || e.name === "dist") continue;
      quetFile(full, ket);
    } else if ([".ts", ".mts", ".js", ".mjs"].includes(extname(e.name))) {
      ket.push(full);
    }
  }
  return ket;
}


/**
 * Các cột được gán trong `UPDATE <bảng> [alias] SET a = ..., b = ...` — `phanSau` là chuỗi ngay sau tên bảng.
 * Dừng ở `WHERE`/`FROM`/`RETURNING`/`;`/dấu nháy ngược ngoài ngoặc. Trả `null` nếu không đọc được (không thấy `SET`,
 * hoặc dạng `(a, b) = (...)`, hoặc ghép `${}`): người gọi coi đó là LỖI chứ không coi là "không ghi cột nào", vì
 * cột đọc sót là quyền cột kiểm sót.
 */
function docCotSet(phanSau) {
  const dau = phanSau.match(/^(?:\s+(?!SET\b)(?:AS\s+)?[a-z_][a-z0-9_]*)?\s+SET\s+/i);
  if (!dau) return null;
  const doan = [];
  let sau = 0;
  let hienTai = "";
  let sauNhay = null;
  const chuoi = phanSau.slice(dau[0].length);
  for (let i = 0; i < chuoi.length; i += 1) {
    const ch = chuoi[i];
    if (sauNhay) {
      hienTai += ch;
      if (ch === sauNhay) sauNhay = null;
      continue;
    }
    if (ch === "'") {
      sauNhay = ch;
      hienTai += ch;
      continue;
    }
    if (ch === "$" && chuoi[i + 1] === "{") return null;
    if (ch === "(") sau += 1;
    if (ch === ")") sau -= 1;
    if (sau === 0) {
      if (ch === "`" || ch === ";") break;
      if (/\s/.test(ch) && /^\s+(WHERE|FROM|RETURNING)\b/i.test(chuoi.slice(i))) break;
      if (ch === ",") {
        doan.push(hienTai);
        hienTai = "";
        continue;
      }
    }
    hienTai += ch;
  }
  doan.push(hienTai);
  const cot = [];
  for (const d of doan) {
    const m = d.match(/^\s*([a-z_][a-z0-9_]*)\s*=(?!>)/i);
    if (!m) return null;
    cot.push(m[1].toLowerCase());
  }
  return cot;
}

/**
 * Các cột trong `INSERT INTO <bảng> (a, b, ...)` — `phanSau` là chuỗi ngay sau tên bảng. Trả `null` nếu không có danh
 * sách cột tường minh hoặc danh sách ghép `${}`: người gọi coi đó là LỖI, vì INSERT không nêu cột là INSERT mọi cột.
 */
function docCotInsert(phanSau) {
  const m = phanSau.match(/^\s*\(([^)]*)\)/);
  if (!m || m[1].includes("${")) return null;
  const cot = m[1].split(",").map((c) => c.trim().toLowerCase());
  return cot.every((c) => /^[a-z_][a-z0-9_]*$/.test(c)) ? cot : null;
}

/** `INSERT INTO`/`UPDATE`/`DELETE FROM` + `schema.bang` → {bang → Set(quyền)}. */
function docQuyenCodeCan() {
  const canh = new Map();
  const schemaAlt = SCHEMAS.join("|");
  const re = new RegExp(
    String.raw`\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(${schemaAlt})\.([a-z_][a-z0-9_]*)`,
    "gi",
  );

  for (const dir of thuMucNguon()) {
    for (const file of quetFile(join(repoRoot, dir))) {
      const duongDan = relative(repoRoot, file);
      if (laFileTest(duongDan)) continue;
      const noiDung = readFileSync(file, "utf8");
      for (const m of noiDung.matchAll(re)) {
        const lenh = m[1].toUpperCase().replace(/\s+/g, " ");
        const quyen = lenh.startsWith("INSERT") ? "INSERT" : lenh.startsWith("DELETE") ? "DELETE" : "UPDATE";
        const bang = `${m[2].toLowerCase()}.${m[3].toLowerCase()}`;
        if (!canh.has(bang)) canh.set(bang, { quyen: new Set(), noi: new Set(), cotSet: new Map(), khongDocCot: new Set(), cotInsert: new Map(), khongDocCotInsert: new Set() });
        const mucTieu = canh.get(bang);
        mucTieu.quyen.add(quyen);
        mucTieu.noi.add(duongDan);
        if (quyen === "INSERT") {
          const cot = docCotInsert(noiDung.slice(m.index + m[0].length));
          if (cot === null) mucTieu.khongDocCotInsert.add(duongDan);
          else for (const c of cot) {
            if (!mucTieu.cotInsert.has(c)) mucTieu.cotInsert.set(c, new Set());
            mucTieu.cotInsert.get(c).add(duongDan);
          }
        }
        if (quyen === "UPDATE") {
          const cot = docCotSet(noiDung.slice(m.index + m[0].length));
          if (cot === null) mucTieu.khongDocCot.add(duongDan);
          else for (const c of cot) {
            if (!mucTieu.cotSet.has(c)) mucTieu.cotSet.set(c, new Set());
            mucTieu.cotSet.get(c).add(duongDan);
          }
        }
      }
    }
  }
  return canh;
}

/**
 * `FROM`/`JOIN`/`, ` + `schema.bảng` trong SQL của code → {bảng → Set(file)}. Bỏ dòng chú thích và tên theo sau bởi `(` (hàm
 * trong `FROM schema.ham()`). Chỉ thấy SQL viết thẳng tên bảng; tên ghép động (`${schema}.${table}`) lọt, như phần ghi.
 */
function docBangCodeDoc() {
  const doc = new Map();
  const schemaAlt = SCHEMAS.join("|");
  const re = new RegExp(String.raw`\b(?:FROM|JOIN)\s+(${schemaAlt})\.([a-z_][a-z0-9_]*)\b(?!\s*\()|,\s*(${schemaAlt})\.([a-z_][a-z0-9_]*)\b(?!\s*\()`, "gi");
  for (const dir of thuMucNguon()) {
    for (const file of quetFile(join(repoRoot, dir))) {
      const duongDan = relative(repoRoot, file);
      if (laFileTest(duongDan)) continue;
      const noiDung = readFileSync(file, "utf8")
        .split("\n")
        .filter((d) => !/^\s*(\/\/|\*|\/\*)/.test(d))
        .join("\n");
      for (const m of noiDung.matchAll(re)) {
        const bang = `${(m[1] ?? m[3]).toLowerCase()}.${(m[2] ?? m[4]).toLowerCase()}`;
        if (!doc.has(bang)) doc.set(bang, new Set());
        doc.get(bang).add(duongDan);
      }
    }
  }
  return doc;
}

/**
 * Tách danh sách role sau `TO`. Bóc `WITH GRANT OPTION` TRƯỚC khi split — bản
 * đầu để nguyên nên cụm đó dính vào tên role cuối và dòng GRANT hợp lệ bị bỏ
 * qua (reviewer bắt 2026-09-09).
 *
 * Hậu quả là ĐỎ OAN, không phải xanh giả: bỏ qua một dòng khai hợp lệ làm
 * script tưởng chưa khai ⇒ báo "code ghi mà chưa khai", và ở `--against-db`
 * còn báo thêm "DB THỪA". Vẫn phải sửa — cảnh báo sai làm người ta ngừng tin
 * cảnh báo thật, đúng thứ cả file này viết ra để tránh.
 */
function docDanhSachRole(chuoi) {
  return chuoi
    .replace(/\s+with\s+grant\s+option\s*$/i, "")
    .split(",")
    .map((r) => r.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Đọc `GRANT USAGE ON ALL SEQUENCES IN SCHEMA <ds> TO <role>` — trả về tập
 * schema đã khai. Bản đầu KHÔNG đọc dòng này, nên manifest khai một đằng mà
 * `--against-db` không bao giờ đối chiếu, vẫn in "khớp".
 */
function docSchemaKhaiAllSequences() {
  const sql = readFileSync(join(repoRoot, MANIFEST), "utf8")
    .split("\n")
    .filter((d) => !d.trimStart().startsWith("--"))
    .join("\n");
  const re = /GRANT\s+USAGE\s+ON\s+ALL\s+SEQUENCES\s+IN\s+SCHEMA\s+([^;]+?)\s+TO\s+([^;]+?)\s*;/gi;
  const ket = new Set();
  for (const m of sql.matchAll(re)) {
    if (!docDanhSachRole(m[2]).includes(ROLE)) continue;
    for (const sc of m[1].split(",").map((x) => x.trim().toLowerCase())) {
      if (SCHEMAS.includes(sc)) ket.add(sc);
    }
  }
  return ket;
}

/**
 * Đọc `GRANT USAGE ON SEQUENCE <schema.seq>, ... TO <role>` — trả về tập sequence đã khai
 * từng cái cho role, để `--against-db` đối chiếu được.
 */
function docSequenceKhai() {
  const sql = readFileSync(join(repoRoot, MANIFEST), "utf8")
    .split("\n")
    .filter((d) => !d.trimStart().startsWith("--"))
    .join("\n");
  const re = /GRANT\s+USAGE\s+ON\s+SEQUENCE\s+([^;]+?)\s+TO\s+([^;]+?)\s*;/gi;
  const ket = new Set();
  for (const m of sql.matchAll(re)) {
    if (!docDanhSachRole(m[2]).includes(ROLE)) continue;
    for (const seq of m[1].split(",").map((x) => x.trim().toLowerCase())) {
      if (seq) ket.add(seq);
    }
  }
  return ket;
}

/** Đọc `GRANT <quyền> ON <schema.bảng> TO <role>` trong file khai báo. */
function docQuyenDaKhai() {
  const khai = new Map();
  const sql = readFileSync(join(repoRoot, MANIFEST), "utf8")
    .split("\n")
    .filter((d) => !d.trimStart().startsWith("--"))
    .join("\n");

  // `TO ...` PHẢI được đọc và khớp đúng role: bản đầu dừng ở chữ `TO`, nên một
  // dòng `GRANT ... TO hnca_api_user` vẫn được tính là đã khai cho worker —
  // phép kiểm xanh trong khi prod vẫn thiếu quyền (reviewer bắt 2026-09-09).
  const re = new RegExp(
    String.raw`GRANT\s+([A-Z,\s]+?)\s+ON\s+(${SCHEMAS.join("|")})\.([a-z_][a-z0-9_]*)\s+TO\s+([^;]+?)\s*;`,
    "gi",
  );
  for (const m of sql.matchAll(re)) {
    if (!docDanhSachRole(m[4]).includes(ROLE)) continue;
    const bang = `${m[2].toLowerCase()}.${m[3].toLowerCase()}`;
    const quyen = m[1]
      .split(",")
      .map((q) => q.trim().toUpperCase())
      .filter(Boolean);
    if (!khai.has(bang)) khai.set(bang, new Set());
    for (const q of quyen) khai.get(bang).add(q);
  }
  return khai;
}


/**
 * Đọc quyền cấp theo CỘT: `GRANT UPDATE (a, b) ON <schema.bảng> TO <role>` → {bảng → {quyền → Set(cột)}}.
 * Bảng có dòng như vậy được coi là "cấp theo cột": code UPDATE bảng đó chỉ được gán đúng các cột đã khai, và DB thật
 * không được có UPDATE mức bảng (kiểm 4 và `--against-db`).
 */
function docQuyenCot() {
  const khai = new Map();
  const sql = readFileSync(join(repoRoot, MANIFEST), "utf8")
    .split("\n")
    .filter((d) => !d.trimStart().startsWith("--"))
    .join("\n");
  const re = new RegExp(
    String.raw`GRANT\s+(INSERT|UPDATE|SELECT)\s*\(([^)]*)\)\s+ON\s+(${SCHEMAS.join("|")})\.([a-z_][a-z0-9_]*)\s+TO\s+([^;]+?)\s*;`,
    "gi",
  );
  for (const m of sql.matchAll(re)) {
    if (!docDanhSachRole(m[5]).includes(ROLE)) continue;
    const bang = `${m[3].toLowerCase()}.${m[4].toLowerCase()}`;
    const quyen = m[1].toUpperCase();
    if (!khai.has(bang)) khai.set(bang, new Map());
    if (!khai.get(bang).has(quyen)) khai.get(bang).set(quyen, new Set());
    for (const c of m[2].split(",").map((x) => x.trim().toLowerCase()).filter(Boolean)) khai.get(bang).get(quyen).add(c);
  }
  return khai;
}

const LEASE_CONFIG = "apps/worker/src/config/constants.ts";
const LEASE_REPOSITORY = "apps/worker/src/modules/reconciliation/lease-reclaim.repository.ts";
const LEASE_HELPER = "apps/worker/src/runtime/lease.ts";

/** Từ khoá/hằng SQL không phải tên cột khi đọc WHERE, RETURNING và vế phải của SET. */
const TU_KHOA_SQL = new Set([
  "where", "and", "or", "not", "null", "is", "in", "true", "false", "returning", "between", "like", "ilike",
  "any", "all", "exists", "select", "from", "as", "interval", "current_timestamp", "case", "when", "then", "else", "end",
]);

/** Tên cột đứng trần (không tiền tố `x.`, không `$n`, không theo sau bởi `(`) trong một đoạn biểu thức SQL. */
function docCotTran(doan) {
  const sach = doan.replace(/'(?:[^']|'')*'/g, " ");
  const cot = new Set();
  for (const m of sach.matchAll(/(?<![.$\w])([a-z_][a-z0-9_]*)\b(?!\s*\()/gi)) {
    const ten = m[1].toLowerCase();
    if (!TU_KHOA_SQL.has(ten)) cot.add(ten);
  }
  return [...cot];
}

/**
 * Cột một câu `UPDATE ... SET ... WHERE ... RETURNING ...` ĐỌC: vế phải của SET, WHERE, RETURNING. `phanSau` là chuỗi
 * ngay sau tên bảng, kết thúc ở dấu nháy ngược đóng template.
 */
function docCotDocCuaUpdate(phanSau) {
  const het = phanSau.search(/[`;]/);
  const sql = het === -1 ? phanSau : phanSau.slice(0, het);
  const set = sql.match(/\bSET\b([\s\S]*?)(?=\bWHERE\b|\bRETURNING\b|$)/i)?.[1] ?? "";
  const conLai = sql.slice(sql.search(/\bWHERE\b|\bRETURNING\b/i) === -1 ? sql.length : sql.search(/\bWHERE\b|\bRETURNING\b/i));
  const veTrai = /(?:^|,)\s*[a-z_][a-z0-9_]*\s*=(?!>)/gi;
  return docCotTran(set.replace(veTrai, " ") + " " + conLai);
}

/**
 * Cron lease-reclaim ghép `UPDATE ${config.schema}.${config.table} SET ${config.statusColumn} = …` từ từng phần tử của
 * `LEASE_RECLAIM_JOBS`, nên `docQuyenCodeCan`/`docBangCodeDoc` không thấy. Hàm này đọc CẢ HAI nguồn (mảng cấu hình và mẫu
 * SQL trong repository), thế từng job vào mẫu, rồi đọc câu đã thế bằng cùng bộ đọc với SQL viết thẳng. Không tìm thấy
 * mảng, mẫu, hoặc còn `${…}` chưa thế được ⇒ trả `loi` (script ĐỎ) chứ không im lặng bỏ qua — nếu không, đổi tên mảng là
 * đủ để cả cron rời khỏi tầm nhìn của phép kiểm.
 * @returns {{ jobs: {bang: string, cotSet: string[] | null, cotDoc: string[]}[], loi: string[] }}
 */
function docLeaseReclaim() {
  const loi = [];
  const jobs = [];
  let cauHinh;
  let repo;
  try {
    cauHinh = readFileSync(join(repoRoot, LEASE_CONFIG), "utf8");
    repo = readFileSync(join(repoRoot, LEASE_REPOSITORY), "utf8");
  } catch (err) {
    return { jobs, loi: [`không đọc được ${LEASE_CONFIG} hoặc ${LEASE_REPOSITORY}: ${err.message}`] };
  }
  const mang = cauHinh.match(/export\s+const\s+LEASE_RECLAIM_JOBS\s*=\s*\[([\s\S]*?)\n\]\s*as\s+const/);
  if (!mang) return { jobs, loi: [`không thấy \`export const LEASE_RECLAIM_JOBS = [...] as const\` trong ${LEASE_CONFIG}`] };
  const mau = repo.match(/`(\s*UPDATE\s+\$\{config\.schema\}\.\$\{config\.table\}[\s\S]*?)`/);
  if (!mau) return { jobs, loi: [`không thấy mẫu \`UPDATE \${config.schema}.\${config.table} …\` trong ${LEASE_REPOSITORY}`] };

  const khoiJob = [...mang[1].matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]);
  if (khoiJob.length === 0) loi.push(`LEASE_RECLAIM_JOBS trong ${LEASE_CONFIG} không có phần tử nào đọc được`);
  for (const khoi of khoiJob) {
    const lay = (khoa) => khoi.match(new RegExp(String.raw`\b${khoa}\s*:\s*"([a-z_][a-z0-9_]*)"`))?.[1];
    const ten = lay("name") ?? "(không tên)";
    const [schema, table, statusColumn] = [lay("schema"), lay("table"), lay("statusColumn")];
    if (!schema || !table || !statusColumn || !SCHEMAS.includes(schema)) {
      loi.push(`job ${ten} trong LEASE_RECLAIM_JOBS thiếu schema/table/statusColumn dạng chuỗi hằng (schema thuộc ${SCHEMAS.join("/")})`);
      continue;
    }
    const sql = mau[1]
      .replaceAll("${config.schema}", schema)
      .replaceAll("${config.table}", table)
      .replaceAll("${config.statusColumn}", statusColumn);
    if (sql.includes("${")) {
      loi.push(`mẫu SQL trong ${LEASE_REPOSITORY} còn nội suy chưa mô hình hoá (job ${ten}): ${sql.match(/\$\{[^}]*\}/)[0]}`);
      continue;
    }
    const phanSau = sql.slice(sql.search(new RegExp(String.raw`\b${table}\b`)) + table.length);
    jobs.push({ bang: `${schema}.${table}`, cotSet: docCotSet(phanSau), cotDoc: docCotDocCuaUpdate(phanSau) });
  }
  return { jobs, loi };
}

/** File (ngoài test và chính helper) gọi `renewLease`/`assertLeaseHeld`: hai hàm này ghép tên bảng từ tham số. */
function docCallSiteLeaseHelper() {
  const ket = [];
  for (const dir of thuMucNguon()) {
    for (const file of quetFile(join(repoRoot, dir))) {
      const duongDan = relative(repoRoot, file);
      if (laFileTest(duongDan) || duongDan === LEASE_HELPER) continue;
      const code = readFileSync(file, "utf8")
        .split("\n")
        .filter((d) => !/^\s*(\/\/|\*|\/\*)/.test(d))
        .join("\n");
      if (/\b(?:renewLease|assertLeaseHeld)\s*[(<]/.test(code)) ket.push(duongDan);
    }
  }
  return ket;
}

/** Lỗi môi trường (chọn nhầm DB, chưa provision role) — KHÁC lệch quyền. */
class LoiMoiTruong extends Error {}

async function docQuyenTrenDb(khai, schemaKhaiAllSeq, seqKhai, khaiCot) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("--against-db cần DATABASE_URL trỏ tới DB muốn kiểm.");
    process.exit(2);
  }
  // `import`/`connect` NẰM TRONG try: cả hai ném được (thiếu `pg`, sai DSN, DB
  // từ chối) và bản trước để chúng thoát ra thành stack trace trần — người
  // chạy không biết mình sai DSN hay quyền thật sự lệch (reviewer bắt 2026-09-09).
  let client;
  try {
    const { default: pg } = await import("pg");
    client = new pg.Client({ connectionString: url });
    await client.connect();
  } catch (err) {
    // `connect()` ném thì client có thể đã mở socket dở — đóng luôn cho sạch.
    // `client?.` vì `new pg.Client` cũng ném được (DSN không parse nổi), khi đó
    // biến còn `undefined`. Đây chính là lối thoát mà bản trước bỏ sót, khiến
    // câu "đóng trước MỌI lối ra" thành sai (reviewer bắt 2026-09-09, vòng 6).
    await client?.end().catch(() => {});
    console.error(
      `\n❌ Không kết nối được DB để so quyền: ${err instanceof Error ? err.message : String(err)}\n` +
        `   Đây là lỗi MÔI TRƯỜNG (DSN/mạng/thiếu gói \`pg\`), KHÔNG phải lệch quyền.`,
    );
    process.exit(2);
  }

  // Mọi `client.query()` bên dưới cũng ném được (mất kết nối giữa chừng, thiếu
  // quyền đọc catalog, DB không có schema mong đợi). Bản trước chỉ bọc
  // `connect()` nên lỗi query vẫn thoát ra thành stack trace trần — người chạy
  // không phân biệt được "môi trường sai" với "quyền thật sự lệch"
  // (reviewer bắt 2026-09-09, vòng 4).
  // KHÔNG dùng `finally` để đóng connection: `process.exit()` kết thúc process
  // NGAY, `finally` không chạy — nên câu "finally luôn đóng" sẽ là lời hứa suông
  // (reviewer bắt 2026-09-09, vòng 5). Đóng TƯỜNG MINH trước mỗi lối ra.
  try {
    const ket = await soQuyen(client, schemaKhaiAllSeq, seqKhai, khaiCot);
    await client.end().catch(() => {});
    return ket;
  } catch (err) {
    await client.end().catch(() => {});
    console.error(
      err instanceof LoiMoiTruong
        ? `\n❌ ${err.message}`
        : `\n❌ Lỗi khi truy vấn catalog để so quyền: ${err instanceof Error ? err.message : String(err)}\n` +
            `   Đây là lỗi MÔI TRƯỜNG/quyền đọc catalog, KHÔNG phải kết luận về quyền của ${ROLE}.`,
    );
    process.exit(2);
  }
}

/** Thân phép so — tách riêng để `docQuyenTrenDb` bọc được MỌI lỗi query. */
async function soQuyen(client, schemaKhaiAllSeq, seqKhai, khaiCot) {
    // Role KHÔNG tồn tại: `has_sequence_privilege` ném 42704 và script chết kèm
    // stack trace, còn phép so bảng thì lặng lẽ báo "DB thiếu tất cả" — cả hai
    // đều che mất nguyên nhân thật. Nói thẳng, và exit 2 (lỗi cấu hình) chứ
    // KHÔNG exit 1 (lệch quyền) — hai thứ này đòi hai cách xử lý khác nhau.
    const { rows: coRole } = await client.query(`SELECT 1 FROM pg_roles WHERE rolname = $1`, [ROLE]);
    if (coRole.length === 0) {
      // NÉM, không `exit` tại chỗ: gom mọi lối ra về một nơi biết đóng
      // connection trước khi thoát.
      throw new LoiMoiTruong(
        `Role "${ROLE}" KHÔNG tồn tại trên DB đang kết nối.\n` +
          `   Đây là lỗi CHỌN NHẦM DB (hoặc role chưa provision), không phải lệch quyền.\n` +
          `   DB test của repo này không có role đó — \`--against-db\` là để chạy trên production.`,
      );
    }
    const { rows } = await client.query(
      `SELECT table_schema, table_name, privilege_type
         FROM information_schema.role_table_grants
        WHERE grantee = $1 AND table_schema = ANY($2)
          AND privilege_type IN ('INSERT','UPDATE','DELETE')`,
      [ROLE, SCHEMAS],
    );
    const that = new Map();
    for (const r of rows) {
      const bang = `${r.table_schema}.${r.table_name}`;
      if (!that.has(bang)) that.set(bang, new Set());
      that.get(bang).add(r.privilege_type);
    }

    // ── SEQUENCE, hai phép soi khác nhau (bản đầu bỏ qua hẳn mà vẫn in "khớp").
    const thieuSeq = [];

    // (a) Manifest khai `GRANT USAGE ON ALL SEQUENCES IN SCHEMA x` thì phải đối
    // chiếu THẬT. Bản trước chỉ khai trong file mà không bao giờ so — khai cho
    // đẹp thì không phải phép canh (reviewer bắt 2026-09-09).
    for (const sc of [...schemaKhaiAllSeq].sort()) {
      const { rows } = await client.query(
        // Nguồn phải là `pg_sequences` chứ KHÔNG phải `pg_class` lọc
        // `relkind='S'`: Postgres không bảo đảm áp điều kiện trước hàm, nên bản
        // dùng pg_class ném `42809 "pg_toast_… is not a sequence"` — đo được
        // khi chạy thật, không bản đọc code nào thấy.
        `SELECT s.seq
           FROM (SELECT schemaname || '.' || sequencename AS seq
                   FROM pg_sequences WHERE schemaname = $1) s
          WHERE NOT has_sequence_privilege($2, s.seq, 'USAGE')
          ORDER BY 1`,
        [sc, ROLE],
      );
      for (const r of rows) {
        thieuSeq.push(`DB THIẾU: ${r.seq} USAGE (manifest khai ALL SEQUENCES IN SCHEMA ${sc})`);
      }
    }

    // (a') Sequence khai từng cái bằng `GRANT USAGE ON SEQUENCE` phải có USAGE thật.
    for (const seq of [...seqKhai].sort()) {
      const { rows: ok } = await client.query(
        `SELECT to_regclass($2) IS NOT NULL AND has_sequence_privilege($1, $2, 'USAGE') AS co`,
        [ROLE, seq],
      );
      if (!ok[0]?.co) thieuSeq.push(`DB THIẾU: ${seq} USAGE (manifest khai GRANT USAGE ON SEQUENCE)`);
    }

    // (b) Bảng dùng `serial`/`nextval` mà role ĐƯỢC KHAI INSERT thì BẮT BUỘC
    // có USAGE. Giới hạn đúng vào bảng đã khai INSERT — bản trước soi MỌI bảng
    // serial trong schema, tức báo cả bảng worker không bao giờ ghi.
    // Hôm nay danh sách này RỖNG: 4 bảng worker INSERT đều dùng
    // `GENERATED ALWAYS AS IDENTITY`, và đã ĐO rằng identity không đòi USAGE.
    for (const [bang, quyen] of [...khai].sort()) {
      if (!quyen.has("INSERT")) continue;
      const [sc, tb] = bang.split(".");
      const { rows } = await client.query(
        `SELECT pg_get_serial_sequence($1, c.column_name) AS seq
           FROM information_schema.columns c
          WHERE c.table_schema = $2 AND c.table_name = $3
            AND c.column_default LIKE 'nextval%'`,
        [`${sc}.${tb}`, sc, tb],
      );
      for (const r of rows) {
        if (!r.seq) continue;
        const { rows: ok } = await client.query(`SELECT has_sequence_privilege($1, $2, 'USAGE') AS co`, [ROLE, r.seq]);
        if (!ok[0]?.co) {
          thieuSeq.push(`DB THIẾU: ${bang} dùng serial (${r.seq}) mà role KHÔNG có USAGE — INSERT sẽ hỏng`);
        }
      }
    }

  // ── QUYỀN CỘT: chỉ cho bảng manifest khai `GRANT UPDATE|SELECT|INSERT (cột...)`. `column_privileges` liệt kê CẢ cột có quyền nhờ
  // cấp mức bảng, nên quyền mức bảng còn sót hiện ra ở đây là "DB THỪA cột" bên cạnh "DB THỪA ..." ở phần bảng.
  const cot = new Map();
  for (const [bang, quyenTheoCot] of khaiCot) {
    for (const quyen of ["UPDATE", "SELECT", "INSERT"]) {
      if (!quyenTheoCot.has(quyen)) continue;
      const [sc, tb] = bang.split(".");
      const { rows: cols } = await client.query(
        `SELECT column_name FROM information_schema.column_privileges
          WHERE grantee = $1 AND table_schema = $2 AND table_name = $3 AND privilege_type = $4`,
        [ROLE, sc, tb, quyen],
      );
      cot.set(`${bang}|${quyen}`, new Set(cols.map((r) => r.column_name)));
    }
  }

  // ── ĐỌC: bảng/view mà role có SELECT (mức bảng hoặc mức cột), hiệu lực — gồm cả quyền kế thừa/PUBLIC.
  const { rows: docRows } = await client.query(
    `SELECT c.relnamespace::regnamespace::text || '.' || c.relname AS bang
       FROM pg_class c
      WHERE c.relnamespace::regnamespace::text = ANY($2)
        AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
        AND has_any_column_privilege($1, c.oid, 'SELECT')`,
    [ROLE, SCHEMAS],
  );
  const docDb = new Set(docRows.map((r) => r.bang));

  return { that, thieuSeq, cot, docDb };
}

function inThieu(tieuDe, thieu) {
  console.error(`\n❌ ${tieuDe}`);
  for (const d of thieu) console.error(`   ${d}`);
}

const againstDb = process.argv.includes("--against-db");
const canh = docQuyenCodeCan();
const khai = docQuyenDaKhai();
const khaiCot = docQuyenCot();
let hong = false;

// ── Cron lease-reclaim: nối phần ghi vào `canh` (cùng bộ kiểm 1/4/2 với SQL viết thẳng). Phần đọc đi riêng vì phải so
// với quyền SELECT THEO CỘT (kiểm 6) chứ không chỉ "bảng có SELECT".
const leaseReclaim = docLeaseReclaim();
const leaseDocCot = new Map();
for (const { bang, cotSet, cotDoc } of leaseReclaim.jobs) {
  if (!canh.has(bang)) canh.set(bang, { quyen: new Set(), noi: new Set(), cotSet: new Map(), khongDocCot: new Set(), cotInsert: new Map(), khongDocCotInsert: new Set() });
  const muc = canh.get(bang);
  muc.quyen.add("UPDATE");
  muc.noi.add(LEASE_REPOSITORY);
  if (cotSet === null) muc.khongDocCot.add(LEASE_REPOSITORY);
  else for (const c of cotSet) {
    if (!muc.cotSet.has(c)) muc.cotSet.set(c, new Set());
    muc.cotSet.get(c).add(LEASE_REPOSITORY);
  }
  if (!leaseDocCot.has(bang)) leaseDocCot.set(bang, new Map());
  for (const c of cotDoc) {
    if (!leaseDocCot.get(bang).has(c)) leaseDocCot.get(bang).set(c, new Set());
    leaseDocCot.get(bang).get(c).add(LEASE_REPOSITORY);
  }
}
{
  const thieu = [...leaseReclaim.loi];
  for (const f of docCallSiteLeaseHelper()) {
    thieu.push(
      `${f} gọi renewLease/assertLeaseHeld — hai hàm ghép tên bảng từ tham số nên phép kiểm không thấy bảng/cột chúng chạm. ` +
        `Mô hình hoá call site này trong ${"scripts/check-db-grants.mjs"} (docCallSiteLeaseHelper) rồi khai quyền trong ${MANIFEST}.`,
    );
  }
  if (thieu.length > 0) {
    hong = true;
    inThieu("Không đọc được cơ chế SQL ghép động của worker (lease-reclaim / helper lease)", thieu);
  }
}

// ── Kiểm 1: code ghi gì mà chưa khai? Đây là ca đã gây sự cố 2026-09-09.
{
  const thieu = [];
  for (const [bang, { quyen, noi }] of [...canh].sort()) {
    const daCo = new Set([...(khai.get(bang) ?? []), ...(khaiCot.get(bang)?.keys() ?? [])]);
    for (const q of [...quyen].sort()) {
      if (!daCo.has(q)) {
        thieu.push(`${bang} cần ${q} — code ghi ở: ${[...noi].sort().join(", ")}`);
      }
    }
  }
  if (thieu.length > 0) {
    hong = true;
    inThieu(
      `Code GHI nhưng ${MANIFEST} chưa khai quyền (${thieu.length} chỗ).\n` +
        `   Thêm dòng GRANT vào file đó, RỒI áp lên production — khai mà không áp thì prod vẫn hỏng.`,
      thieu,
    );
  }
}

// ── Kiểm 5: code ĐỌC bảng mà chưa khai SELECT (mức bảng hoặc mức cột). Worker không còn SELECT rộng, nên đọc một bảng
// mới mà quên khai là `permission denied` ở production trong khi DB của CI (GRANT ALL) vẫn xanh.
{
  const docCode = docBangCodeDoc();
  for (const bang of leaseDocCot.keys()) {
    if (!docCode.has(bang)) docCode.set(bang, new Set());
    docCode.get(bang).add(LEASE_REPOSITORY);
  }
  const thieu = [];
  for (const [bang, noi] of [...docCode].sort()) {
    const coSelect = khai.get(bang)?.has("SELECT") || khaiCot.get(bang)?.has("SELECT");
    if (!coSelect) thieu.push(`${bang} cần SELECT — code đọc ở: ${[...noi].sort().join(", ")}`);
  }
  if (thieu.length > 0) {
    hong = true;
    inThieu(
      `Code ĐỌC nhưng ${MANIFEST} chưa khai SELECT (${thieu.length} bảng).\n` +
        `   Thêm \`GRANT SELECT [(cột...)] ON <bảng> TO ${ROLE};\` — theo cột nếu bảng chứa dữ liệu học viên — RỒI áp lên production.`,
      thieu,
    );
  }
  const thua = [];
  for (const bang of [...new Set([...khai.keys(), ...khaiCot.keys()])].sort()) {
    const coSelect = khai.get(bang)?.has("SELECT") || khaiCot.get(bang)?.has("SELECT");
    if (coSelect && !docCode.has(bang) && !canh.has(bang)) thua.push(`${bang} khai SELECT nhưng không code nào đọc`);
  }
  if (thua.length > 0) {
    console.warn(`\n⚠️  Quyền đọc khai mà không dùng (${thua.length}) — không làm đỏ, nhưng lệch least-privilege:`);
    for (const d of thua) console.warn(`   ${d}`);
  }
}

// ── Kiểm 4: bảng cấp UPDATE THEO CỘT — code chỉ được gán đúng các cột đã khai, và không được vừa cấp mức bảng.
// Kiểm 1 chỉ hỏi "có quyền UPDATE bảng này không"; với bảng cấp theo cột, thiếu một cột vẫn làm `UPDATE ... SET cột_đó`
// hỏng ở production (`permission denied for table`) mà kiểm 1 xanh.
{
  const thieu = [];
  for (const [bang, quyenTheoCot] of [...khaiCot].sort()) {
    const cotKhai = quyenTheoCot.get("UPDATE");
    if (!cotKhai) continue;
    if (khai.get(bang)?.has("UPDATE")) {
      thieu.push(`${bang}: vừa GRANT UPDATE mức bảng vừa GRANT UPDATE (cột) — quyền mức bảng làm danh sách cột vô nghĩa`);
    }
    const muc = canh.get(bang);
    if (!muc) continue;
    for (const f of [...muc.khongDocCot].sort()) {
      thieu.push(`${bang}: không đọc được danh sách cột SET của một câu UPDATE trong ${f} — viết lại dạng \`SET cột = ...\` thẳng`);
    }
    for (const [cot, noi] of [...muc.cotSet].sort()) {
      if (!cotKhai.has(cot)) thieu.push(`${bang} cột ${cot} bị UPDATE nhưng chưa khai GRANT UPDATE (${cot}) — code ghi ở: ${[...noi].sort().join(", ")}`);
    }
    for (const cot of [...cotKhai].sort()) {
      if (!muc.cotSet.has(cot)) console.warn(`\n⚠️  ${bang} khai UPDATE (${cot}) nhưng không câu UPDATE nào gán cột đó — quyền thừa.`);
    }
  }
  // INSERT theo cột: cùng luật. `INSERT INTO bảng (cột...)` chỉ được nêu cột đã khai, và phải nêu cột tường minh.
  for (const [bang, quyenTheoCot] of [...khaiCot].sort()) {
    const cotKhai = quyenTheoCot.get("INSERT");
    if (!cotKhai) continue;
    if (khai.get(bang)?.has("INSERT")) {
      thieu.push(`${bang}: vừa GRANT INSERT mức bảng vừa GRANT INSERT (cột) — quyền mức bảng làm danh sách cột vô nghĩa`);
    }
    const muc = canh.get(bang);
    if (!muc) continue;
    for (const f of [...muc.khongDocCotInsert].sort()) {
      thieu.push(`${bang}: không đọc được danh sách cột của một câu INSERT trong ${f} — viết dạng \`INSERT INTO bảng (cột, ...)\` thẳng`);
    }
    for (const [cot, noi] of [...muc.cotInsert].sort()) {
      if (!cotKhai.has(cot)) thieu.push(`${bang} cột ${cot} bị INSERT nhưng chưa khai GRANT INSERT (${cot}) — code ghi ở: ${[...noi].sort().join(", ")}`);
    }
    for (const cot of [...cotKhai].sort()) {
      if (!muc.cotInsert.has(cot)) console.warn(`\n⚠️  ${bang} khai INSERT (${cot}) nhưng không câu INSERT nào nêu cột đó — quyền thừa.`);
    }
  }
  if (thieu.length > 0) {
    hong = true;
    inThieu(`Quyền UPDATE/INSERT theo cột lệch với code (${thieu.length} chỗ)`, thieu);
  }
}

// ── Kiểm 6: bảng cấp SELECT THEO CỘT mà cron lease-reclaim đọc (WHERE, RETURNING, vế phải SET) — mọi cột nó đọc phải nằm
// trong danh sách cột đã khai. Kiểm 5 chỉ hỏi "bảng có SELECT không"; thiếu một cột vẫn làm UPDATE … WHERE cột đó hỏng ở
// production (`permission denied for table`) mà kiểm 5 xanh.
{
  const thieu = [];
  for (const [bang, cotDoc] of [...leaseDocCot].sort()) {
    const cotKhai = khaiCot.get(bang)?.get("SELECT");
    if (!cotKhai) continue;
    for (const [cot, noi] of [...cotDoc].sort()) {
      if (!cotKhai.has(cot)) thieu.push(`${bang} cột ${cot} bị đọc nhưng chưa khai GRANT SELECT (${cot}) — code đọc ở: ${[...noi].sort().join(", ")}`);
    }
    for (const cot of [...cotKhai].sort()) {
      if (!cotDoc.has(cot)) console.warn(`\n⚠️  ${bang} khai SELECT (${cot}) nhưng cron lease-reclaim không đọc cột đó — quyền thừa nếu không truy vấn nào khác đọc.`);
    }
  }
  if (thieu.length > 0) {
    hong = true;
    inThieu(`Quyền SELECT theo cột lệch với cron lease-reclaim (${thieu.length} chỗ)`, thieu);
  }
}

// ── Kiểm 2: khai rồi mà không code nào ghi ⇒ quyền thừa. CẢNH BÁO, không đỏ:
// quyền thừa không làm hỏng gì ngay, và có ca hợp lệ (tính năng sắp tới).
{
  const thua = [];
  for (const [bang, quyen] of [...khai].sort()) {
    const can = canh.get(bang)?.quyen ?? new Set();
    for (const q of [...quyen].sort()) {
      if (q === "SELECT" || q === "USAGE") continue;
      if (!can.has(q)) thua.push(`${bang} khai ${q} nhưng không code nào ghi`);
    }
  }
  if (thua.length > 0) {
    console.warn(`\n⚠️  Quyền khai mà không dùng (${thua.length}) — không làm đỏ, nhưng lệch least-privilege:`);
    for (const d of thua) console.warn(`   ${d}`);
  }
}

// ── Kiểm 3 (tuỳ chọn): khai báo vs DB thật. Chạy tay, KHÔNG chạy trong CI vì
// DB của CI cố ý grant rộng nên kết quả vô nghĩa.
if (againstDb) {
  const { that, thieuSeq, cot, docDb } = await docQuyenTrenDb(khai, docSchemaKhaiAllSequences(), docSequenceKhai(), khaiCot);
  const lech = [...thieuSeq];
  for (const [bang, quyen] of [...khai].sort()) {
    for (const q of [...quyen].sort()) {
      if (!["INSERT", "UPDATE", "DELETE"].includes(q)) continue;
      if (!(that.get(bang) ?? new Set()).has(q)) lech.push(`DB THIẾU: ${bang} ${q}`);
    }
  }
  for (const [bang, quyen] of [...that].sort()) {
    for (const q of [...quyen].sort()) {
      if (!(khai.get(bang) ?? new Set()).has(q)) lech.push(`DB THỪA (chưa khai): ${bang} ${q}`);
    }
  }
  for (const [khoa, trenDb] of [...cot].sort()) {
    const [bang, quyen] = khoa.split("|");
    const khaiCotBang = khaiCot.get(bang).get(quyen);
    for (const c of [...khaiCotBang].sort()) if (!trenDb.has(c)) lech.push(`DB THIẾU: ${bang} ${quyen} (${c})`);
    for (const c of [...trenDb].sort()) if (!khaiCotBang.has(c)) lech.push(`DB THỪA (chưa khai): ${bang} ${quyen} (${c})`);
  }
  const khaiDoc = new Set([...khai].filter(([, q]) => q.has("SELECT")).map(([b]) => b));
  for (const [bang, q] of khaiCot) if (q.has("SELECT")) khaiDoc.add(bang);
  for (const bang of [...khaiDoc].sort()) if (!docDb.has(bang)) lech.push(`DB THIẾU: ${bang} SELECT`);
  for (const bang of [...docDb].sort()) if (!khaiDoc.has(bang)) lech.push(`DB THỪA (chưa khai): ${bang} SELECT`);
  if (lech.length > 0) {
    hong = true;
    inThieu(`Khai báo và DB thật LỆCH nhau (${lech.length} chỗ)`, lech);
  } else {
    // NÓI ĐÚNG THỨ ĐÃ SO, không nói "khớp" trống trơn: quyền mức CỘT chỉ so
    // cho bảng manifest khai `GRANT UPDATE|SELECT|INSERT (cột...)`; phép so KHÔNG phủ quyền
    // cột của bảng khác, quyền kế thừa qua group role, và quyền cấp cho PUBLIC.
    // Các thứ đó có thể làm DB khác khai báo mà dòng này vẫn xanh.
    console.log(
      "✅ DB khớp " + MANIFEST + " cho role " + ROLE + ".\n" +
        "   ĐÃ so, và HAI NỬA DÙNG HAI NGỮ NGHĨA KHÁC NHAU — đọc kỹ trước khi tin:\n" +
        "     • BẢNG (INSERT/UPDATE/DELETE): đọc `role_table_grants`, chỉ thấy quyền cấp TRỰC TIẾP\n" +
        "       cho role. Quyền role có được nhờ kế thừa group hoặc PUBLIC sẽ bị báo là THIẾU.\n" +
        "     • SEQUENCE (USAGE): dùng `has_sequence_privilege`, tức quyền HIỆU LỰC — nên quyền đến\n" +
        "       từ group role hoặc PUBLIC sẽ CHE việc thiếu grant trực tiếp.\n" +
        "     • ĐỌC (SELECT): `has_any_column_privilege` — quyền HIỆU LỰC, gồm kế thừa/PUBLIC; bảng khai SELECT mức cột còn được so từng cột.\n" +
        "   Quyền mức CỘT chỉ được so cho bảng manifest khai `GRANT UPDATE|SELECT|INSERT (cột...)`; bảng khác KHÔNG so quyền cột.",
    );
  }
}

if (hong) {
  console.error("");
  process.exit(1);
}
console.log(
  `✅ ${canh.size} bảng code ghi và ${docBangCodeDoc().size} bảng code đọc, tất cả đã khai trong ${MANIFEST}.` +
    (againstDb ? "" : "  (chưa kiểm DB thật — thêm --against-db)"),
);
