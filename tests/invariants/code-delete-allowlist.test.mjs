// =============================================================================
// L3 — TEST BẤT BIẾN: code KHÔNG xoá bảng nào ngoài allowlist DELETE của role sở hữu nó.
//
// `db-least-privilege.test.mjs` canh QUYỀN (Postgres có cho phép không); test này canh CODE
// (có lời gọi xoá bảng đó không) — hai chiều khác nhau, cùng đọc MỘT allowlist
// (`tests/invariants/lib/db-delete-allowlists.mjs`) để không lệch nhau. Prod đã siết quyền
// theo đúng allowlist đó — một `deleteMany()`/`DELETE FROM` mới trên bảng ngoài allowlist qua
// hết mọi cổng CI rồi vỡ "permission denied" (500) khi chạm prod, vì lúc đó không còn gì canh
// nữa ngoài chính test này.
//
// Bắt hai dạng, chỉ trên mã nguồn CHẠY THẬT (loại `.spec.ts`/`.test.ts`/thư mục test):
//  - Prisma `<accessor>.delete(`/`<accessor>.deleteMany(` — map accessor -> bảng qua
//    `apps/api/prisma/schema.prisma` (`@@map`/`@@schema`), CHỈ tính khi accessor khớp ĐÚNG tên
//    một model thật (lọc `Map`/`Set`.delete và các identifier khác không phải Prisma).
//  - Raw SQL `DELETE FROM schema.table` / `TRUNCATE [TABLE] schema.table` — TRUNCATE luôn là vi
//    phạm, không role nào trong allowlist có TRUNCATE.
//
// Đọc file bằng fs+regex, không cần DB/Prisma client — chạy được ở mọi máy/job.
// =============================================================================
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { DELETE_ALLOWLIST, APP_SOURCE_TO_ROLE } from "./lib/db-delete-allowlists.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCHEMA_PRISMA = join(ROOT, "apps/api/prisma/schema.prisma");

function laFileTest(duongDan) {
  return /\.spec\.ts$|\.test\.ts$|[/\\]__tests__[/\\]|[/\\]test[/\\]/.test(duongDan);
}

function timFile(dir, duoi, ra = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return ra; // thư mục không tồn tại — không làm vỡ cả lượt chạy
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "node_modules" || e.name === "dist" || e.name === "generated") continue;
      timFile(p, duoi, ra);
    } else if (duoi.some((d) => e.name.endsWith(d))) {
      ra.push(p);
    }
  }
  return ra;
}

/** model PascalCase -> "schema.table", đọc từ `@@map`/`@@schema` trong thân model. */
function docModelToTable() {
  const src = readFileSync(SCHEMA_PRISMA, "utf8");
  const map = new Map();
  for (const m of src.matchAll(/model\s+(\w+)\s*\{([^}]*)\}/gs)) {
    const [, modelName, body] = m;
    const mapMatch = /@@map\("([^"]+)"\)/.exec(body);
    const schemaMatch = /@@schema\("([^"]+)"\)/.exec(body);
    if (!mapMatch || !schemaMatch) continue; // model không tự khai bảng riêng — bỏ qua an toàn
    const accessor = modelName.charAt(0).toLowerCase() + modelName.slice(1);
    map.set(accessor, `${schemaMatch[1]}.${mapMatch[1]}`);
  }
  return map;
}

const MODEL_TO_TABLE = docModelToTable();

test("schema.prisma quét được model — nếu quá ít thì chính test này hỏng, không phải repo sạch", () => {
  assert.ok(
    MODEL_TO_TABLE.size >= 50,
    `chỉ map được ${MODEL_TO_TABLE.size} model -> bảng — đường dẫn schema.prisma hoặc regex @@map/@@schema sai?`,
  );
});

for (const [srcDir, role] of Object.entries(APP_SOURCE_TO_ROLE)) {
  test(`${srcDir}: code chỉ xoá bảng nằm trong DELETE_ALLOWLIST của ${role}`, () => {
    const allow = DELETE_ALLOWLIST[role] ?? new Set();
    const viPham = [];
    const files = timFile(join(ROOT, srcDir), [".ts", ".mts", ".js", ".mjs"]).filter(
      (p) => !laFileTest(relative(ROOT, p)),
    );

    for (const p of files) {
      const raw = readFileSync(p, "utf8");
      const rel = relative(ROOT, p);

      // Prisma: <identifier>.delete( / <identifier>.deleteMany( — CHỈ tính khi identifier khớp
      // đúng accessor một model thật, để không tính nhầm Map/Set.delete(...) hay identifier khác.
      for (const m of raw.matchAll(/\b([a-zA-Z_$][\w$]*)\.(delete|deleteMany)\s*\(/g)) {
        const accessor = m[1];
        const bang = MODEL_TO_TABLE.get(accessor);
        if (!bang) continue;
        if (!allow.has(bang)) viPham.push(`${rel}: ${accessor}.${m[2]}() -> ${bang}`);
      }

      // Raw SQL DELETE FROM schema.table
      for (const m of raw.matchAll(/DELETE\s+FROM\s+([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)/gi)) {
        const bang = `${m[1].toLowerCase()}.${m[2].toLowerCase()}`;
        if (!allow.has(bang)) viPham.push(`${rel}: raw DELETE FROM ${bang}`);
      }

      // Raw SQL TRUNCATE schema.table — allowlist DELETE không áp dụng, TRUNCATE luôn cấm.
      for (const m of raw.matchAll(/TRUNCATE\s+(?:TABLE\s+)?([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)/gi)) {
        const bang = `${m[1].toLowerCase()}.${m[2].toLowerCase()}`;
        viPham.push(`${rel}: raw TRUNCATE ${bang} (không role nào được TRUNCATE)`);
      }
    }

    assert.deepEqual(
      viPham,
      [],
      `Code trong ${srcDir} xoá bảng KHÔNG nằm trong DELETE_ALLOWLIST của ${role}: ` +
        `${JSON.stringify(viPham)} — nêu lý do và thêm bảng vào DELETE_ALLOWLIST.${role} trong ` +
        `tests/invariants/lib/db-delete-allowlists.mjs, RỒI mới GRANT DELETE cho bảng đó trên prod ` +
        `(không làm ngược: GRANT trước, cập nhật allowlist sau để "cho xanh").`,
    );
  });
}
