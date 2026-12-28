// db/zoom-rieng-nhap-manifest.mjs
// =============================================================================
// Nhập các file riêng của bản ghi Zoom ĐÃ CHÉP TAY về R2 thành dòng `lop_hoc.zoom_recording_rieng` — `.ai/DC-zoom-keo-het-file-ghi-hinh.md` H6.
//
// Nguồn: `rieng/manifest.json` nằm cạnh các object `zoom-recordings/<lớp>/<buổi>/<băm>/rieng/<loại>/…` trên R2:
//   { meeting_uuid, auto_delete_date, files: [{ kind, id, ten_hien_thi, bat_dau, ket_thuc, bytes, key }] }
//   kind ∈ tieng-rieng | timeline | chat | summary | summary-buoc-tiep.
// Script chỉ đọc file manifest LOCAL (`--manifest <đường dẫn>`, lặp được); KHÔNG đọc R2, KHÔNG tải lại file, KHÔNG sửa object.
// `auto_delete_date` bị bỏ qua: không có việc tự xoá nào (H5).
//
// KHÔNG BAO GIỜ đọc `.env`: `DATABASE_URL` truyền tường minh trên dòng lệnh gọi script. Mặc định là CHẠY THỬ (đọc DB, in số
// dòng sẽ thêm / cập nhật / giữ nguyên, không ghi gì); chỉ ghi khi có `--yes`. Luôn in host/DB đích trước khi làm gì khác.
// Không chạy `--yes` trên prod khi chưa có Panda duyệt.
//
// Dùng:
//   DATABASE_URL=postgresql://... node db/zoom-rieng-nhap-manifest.mjs --manifest <manifest.json> [--manifest <khác.json>] [--yes]
//
// Kiểm TRƯỚC khi ghi (sai một điều là dừng, chưa ghi gì): `key` nằm đúng `zoom-recordings/<lớp>/<buổi>/<băm>/rieng/<thư mục kind>/…`;
// `<băm>` = 16 ký tự đầu sha256 của `meeting_uuid` (cùng cách job chép dựng khoá); buổi tồn tại và thuộc đúng lớp trong khoá;
// `id` là id file Zoom hợp lệ, không trùng trong manifest; `bytes` là số nguyên không âm.
//
// Chạy lại an toàn: khoá (meeting_uuid, id) đã có dòng `copied` cùng khoá R2 thì giữ nguyên; dòng đang `pending`/`failed` do
// webhook xếp hàng được chuyển thành `copied` trỏ vào object đã có (job chép không tải lại); dòng `copied` mà khoá R2 KHÁC là
// xung đột — dừng, không ghi đè. Ghi DB trong MỘT transaction.
//
// Gắn nhân sự (H3): với tiếng riêng, nếu tên hiển thị khớp ĐÚNG MỘT nhân sự của buổi (cùng luật `attachStaffByDisplayName` của
// worker) thì ghi `nhan_su_user_id`; không thì để trống.
// =============================================================================

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const FOLDER_TO_LOAI = {
  "tieng-rieng": "tieng_rieng",
  timeline: "timeline",
  chat: "chat",
  summary: "summary",
  "summary-buoc-tiep": "summary_buoc_tiep",
};
const KEY_PATTERN = /^zoom-recordings\/([0-9]{1,18})\/([0-9]{1,18})\/([0-9a-f]{16})\/rieng\/([a-z-]+)\/([A-Za-z0-9._-]{1,200})$/;
const ZOOM_FILE_ID = /^[A-Za-z0-9_-]{1,128}$/;

class Dung extends Error {
  constructor(message, exitCode = 1) {
    super(message);
    this.exitCode = exitCode;
  }
}

function parseArgs(argv) {
  const out = { yes: false, manifest: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const raw = argv[i];
    if (raw === "--yes") {
      out.yes = true;
      continue;
    }
    if (raw !== "--manifest") throw new Dung(`Tham số không nhận diện được: "${raw}"`, 2);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) throw new Dung(`Thiếu giá trị cho ${raw}`, 2);
    out.manifest.push(value);
    i += 1;
  }
  return out;
}

function describeTarget(databaseUrl) {
  try {
    const u = new URL(databaseUrl);
    return `${u.hostname}:${u.port || "5432"}/${u.pathname.replace(/^\//, "") || "(?)"}`;
  } catch {
    return "(DATABASE_URL không parse được dạng URL hợp lệ)";
  }
}

function isoOrNull(value, what) {
  if (value === undefined || value === null || value === "") return null;
  const parsed = new Date(String(value));
  if (Number.isNaN(parsed.getTime())) throw new Dung(`${what}: "${String(value).slice(0, 40)}" không phải giờ hợp lệ. Dừng, chưa ghi gì.`);
  return parsed.toISOString();
}

/**
 * Đọc và kiểm MỘT manifest thành danh sách dòng cần ghi; không đụng DB. Lỗi nói tên file manifest và vị trí trong `files`, không
 * in tên hiển thị.
 */
export function parseManifest(path) {
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Dung(`${path}: không đọc được JSON (${error instanceof Error ? error.message : "lỗi lạ"}). Dừng, chưa ghi gì.`);
  }
  const meetingUuid = manifest?.meeting_uuid;
  if (typeof meetingUuid !== "string" || meetingUuid === "") throw new Dung(`${path}: thiếu meeting_uuid. Dừng, chưa ghi gì.`);
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) throw new Dung(`${path}: files rỗng hoặc không phải mảng. Dừng, chưa ghi gì.`);
  const hash = createHash("sha256").update(meetingUuid).digest("hex").slice(0, 16);
  const seen = new Set();
  const rows = [];
  manifest.files.forEach((file, index) => {
    const where = `${path} files[${index}]`;
    if (typeof file !== "object" || file === null) throw new Dung(`${where}: không phải object. Dừng, chưa ghi gì.`);
    const loai = FOLDER_TO_LOAI[file.kind];
    if (!loai) throw new Dung(`${where}: kind "${String(file.kind).slice(0, 30)}" không thuộc ${Object.keys(FOLDER_TO_LOAI).join(" | ")}. Dừng, chưa ghi gì.`);
    if (typeof file.id !== "string" || !ZOOM_FILE_ID.test(file.id)) throw new Dung(`${where}: id không phải id file Zoom hợp lệ. Dừng, chưa ghi gì.`);
    if (seen.has(file.id)) throw new Dung(`${where}: id trùng trong manifest. Dừng, chưa ghi gì.`);
    seen.add(file.id);
    const key = typeof file.key === "string" ? KEY_PATTERN.exec(file.key) : null;
    if (!key || file.key.includes("..")) throw new Dung(`${where}: key không đúng dạng zoom-recordings/<lớp>/<buổi>/<băm>/rieng/<kind>/<tên>. Dừng, chưa ghi gì.`);
    const [, cohortId, sessionId, keyHash, folder, name] = key;
    if (keyHash !== hash) throw new Dung(`${where}: băm trong key không khớp meeting_uuid của manifest. Dừng, chưa ghi gì.`);
    if (FOLDER_TO_LOAI[folder] !== loai) throw new Dung(`${where}: thư mục "${folder}" của key không khớp kind. Dừng, chưa ghi gì.`);
    if (!Number.isSafeInteger(file.bytes) || file.bytes < 0) throw new Dung(`${where}: bytes phải là số nguyên không âm. Dừng, chưa ghi gì.`);
    // Cùng luật với `riengTenHienThi` của @hnca/shared: bỏ phần đầu `Audio only[ (…)] - ` mà Zoom đặt cho file tiếng riêng.
    const tenTho = typeof file.ten_hien_thi === "string" ? file.ten_hien_thi.trim().replace(/^Audio only(?: \([^)]*\))? -(?:\s+|$)/i, "").trim() : "";
    const tenHienThi = tenTho === "" ? null : Array.from(tenTho).slice(0, 200).join("");
    const dot = name.lastIndexOf(".");
    const extension = dot > 0 && /^[a-z0-9]{1,8}$/.test(name.slice(dot + 1)) ? name.slice(dot + 1) : null;
    rows.push({
      meetingUuid,
      zoomFileId: file.id,
      loai,
      cohortId,
      sessionId,
      key: file.key,
      bytes: file.bytes,
      tenHienThi,
      extension,
      batDau: isoOrNull(file.bat_dau, `${where}.bat_dau`),
      ketThuc: isoOrNull(file.ket_thuc, `${where}.ket_thuc`),
    });
  });
  return rows;
}

/**
 * @param {string[]} argv
 * @param {{ env?: Record<string, string | undefined>, log?: (s: string) => void, warn?: (s: string) => void }} [io]
 * @returns {Promise<number>} exit code
 */
export async function main(argv, io = {}) {
  const env = io.env ?? process.env;
  const log = io.log ?? ((line) => console.log(line));
  const warn = io.warn ?? io.log ?? ((line) => console.error(line));
  try {
    await chay(argv, env, log);
    return 0;
  } catch (error) {
    if (error instanceof Dung) {
      warn(error.message);
      return error.exitCode;
    }
    throw error;
  }
}

async function chay(argv, env, log) {
  const args = parseArgs(argv);
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Dung("Thiếu DATABASE_URL trong environment. Script này KHÔNG BAO GIỜ đọc .env — truyền DATABASE_URL tường minh trên dòng lệnh.");
  }
  if (args.manifest.length === 0) throw new Dung("Thiếu --manifest <đường dẫn manifest.json>.", 2);

  log(`→ Target DB : ${describeTarget(databaseUrl)}`);
  log(`→ Mode      : ${args.yes ? "GHI THẬT (--yes)" : "DRY RUN (thêm --yes để ghi)"}`);

  // ---- 1. Đọc và kiểm toàn bộ manifest TRƯỚC khi đụng DB ------------------------------------------------------------
  const rows = args.manifest.flatMap((path) => parseManifest(resolve(path)));
  const dup = new Set();
  for (const row of rows) {
    const id = `${row.meetingUuid}\u0000${row.zoomFileId}`;
    if (dup.has(id)) throw new Dung("Hai manifest cùng khai một file (meeting_uuid + id). Dừng, chưa ghi gì.");
    dup.add(id);
  }
  log(`→ Manifest  : ${args.manifest.length} file, ${rows.length} file riêng`);

  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    // ---- 2. Kiểm DB (chỉ đọc) -----------------------------------------------------------------------------------------
    const sessions = new Map();
    for (const row of rows) {
      const k = `${row.cohortId}/${row.sessionId}`;
      if (sessions.has(k)) continue;
      const found = (await client.query("SELECT 1 FROM lop_hoc.cohort_sessions WHERE id = $1::bigint AND cohort_id = $2::bigint", [row.sessionId, row.cohortId])).rowCount;
      if (found !== 1) throw new Dung(`Buổi ${row.sessionId} không tồn tại hoặc không thuộc lớp ${row.cohortId} (theo key). Dừng, chưa ghi gì.`);
      sessions.set(k, true);
    }
    const plan = { them: [], capNhat: [], giuNguyen: [] };
    for (const row of rows) {
      const cur = (
        await client.query("SELECT id, status, r2_key, cohort_session_id::text AS session_id, loai FROM lop_hoc.zoom_recording_rieng WHERE meeting_uuid = $1 AND zoom_file_id = $2", [
          row.meetingUuid,
          row.zoomFileId,
        ])
      ).rows[0];
      if (!cur) plan.them.push(row);
      else if (cur.session_id !== row.sessionId || cur.loai !== row.loai) throw new Dung(`File ${row.zoomFileId} đã có dòng thuộc buổi/loại khác (dòng #${cur.id}). Dừng, chưa ghi gì.`);
      else if (cur.status === "copied" && cur.r2_key === row.key) plan.giuNguyen.push(row);
      else if (cur.status === "copied") throw new Dung(`File ${row.zoomFileId} đã copied với khoá R2 KHÁC (dòng #${cur.id}). Dừng, không ghi đè.`);
      else plan.capNhat.push({ ...row, id: cur.id });
    }
    log(`→ Kế hoạch  : thêm ${plan.them.length}, chuyển pending/failed → copied ${plan.capNhat.length}, giữ nguyên ${plan.giuNguyen.length}`);
    if (!args.yes) {
      log("DRY RUN — không ghi gì. Chạy lại với --yes để nhập thật.");
      return;
    }

    // ---- 3. Ghi DB: MỘT transaction ----------------------------------------------------------------------------------
    await client.query("BEGIN");
    try {
      for (const row of plan.them) {
        await client.query(
          `INSERT INTO lop_hoc.zoom_recording_rieng
             (cohort_session_id, meeting_uuid, zoom_file_id, loai, ten_hien_thi, file_extension, file_size, recording_start, recording_end,
              r2_key, status, copied_at)
           VALUES ($1::bigint, $2, $3, $4, $5, $6, $7::bigint, $8::timestamptz, $9::timestamptz, $10, 'copied', now())
           ON CONFLICT (meeting_uuid, zoom_file_id) DO NOTHING`,
          [row.sessionId, row.meetingUuid, row.zoomFileId, row.loai, row.tenHienThi, row.extension, row.bytes, row.batDau, row.ketThuc, row.key],
        );
      }
      for (const row of plan.capNhat) {
        await client.query(
          `UPDATE lop_hoc.zoom_recording_rieng
              SET status = 'copied', r2_key = $2, copied_at = now(), file_size = $3::bigint, file_extension = COALESCE(file_extension, $4),
                  ten_hien_thi = COALESCE(ten_hien_thi, $5), recording_start = COALESCE(recording_start, $6::timestamptz),
                  recording_end = COALESCE(recording_end, $7::timestamptz), last_error_code = NULL, first_failed_at = NULL,
                  next_attempt_at = NULL, updated_at = now()
            WHERE id = $1::bigint AND status <> 'copied'`,
          [row.id, row.key, row.bytes, row.extension, row.tenHienThi, row.batDau, row.ketThuc],
        );
      }
      let gan = 0;
      for (const row of [...plan.them, ...plan.capNhat]) {
        if (row.loai !== "tieng_rieng") continue;
        gan += await ganNhanSu(client, row.meetingUuid, row.zoomFileId);
      }
      await client.query("COMMIT");
      log(`Xong: thêm ${plan.them.length}, chuyển sang copied ${plan.capNhat.length}, gắn người đứng lớp ${gan}.`);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
  } finally {
    await client.end();
  }
}

/** Cùng luật `attachStaffByDisplayName` của worker: khớp đúng MỘT nhân sự của buổi theo họ tên, không thì để trống. */
async function ganNhanSu(client, meetingUuid, zoomFileId) {
  const res = await client.query(
    `WITH target AS (
       SELECT r.id, r.cohort_session_id, normalize(lower(btrim(r.ten_hien_thi)), NFC) AS ten
         FROM lop_hoc.zoom_recording_rieng r
        WHERE r.meeting_uuid = $1 AND r.zoom_file_id = $2 AND r.loai = 'tieng_rieng' AND r.nhan_su_user_id IS NULL
          AND btrim(coalesce(r.ten_hien_thi, '')) <> ''
     ),
     staff AS (
       SELECT ss.user_id FROM target t JOIN lop_hoc.session_staff ss ON ss.cohort_session_id = t.cohort_session_id
       UNION
       SELECT ta.trainer_id FROM target t
         JOIN lop_hoc.cohort_sessions cs ON cs.id = t.cohort_session_id
         JOIN lop_hoc.trainer_assignments ta ON ta.cohort_id = cs.cohort_id
     ),
     matched AS (
       SELECT DISTINCT u.id FROM staff
         JOIN he_thong.nguoi_dung u ON u.id = staff.user_id
         JOIN target t ON normalize(lower(btrim(u.ho_ten)), NFC) = t.ten
     )
     UPDATE lop_hoc.zoom_recording_rieng r
        SET nhan_su_user_id = (SELECT id FROM matched), updated_at = now()
       FROM target t
      WHERE r.id = t.id AND (SELECT count(*) FROM matched) = 1`,
    [meetingUuid, zoomFileId],
  );
  return res.rowCount ?? 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
