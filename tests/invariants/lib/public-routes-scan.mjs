// =============================================================================
// Bộ soát `@Public()` DÙNG CHUNG giữa L2 (`scripts/check-public-routes.mjs`, chạy trong
// `scripts/check-patterns.sh`) và L3 (`tests/invariants/auth-guard.test.mjs`) — MỘT cỗ máy
// soát duy nhất, không có bản sao lệch dần giữa hai cổng (đúng bài học §E23: hai bản canh
// cùng một thứ theo hai cách khác nhau sẽ lệch nhau lúc nào không hay).
//
// Chỉ soát MÃ NGUỒN (tìm `@Public()` ở đâu, route nào) — allowlist (route nào ĐƯỢC PHÉP) nằm
// riêng ở `public-routes-allowlist.mjs`, không import ngược lại đây.
// =============================================================================
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative, sep } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
export const API_SRC = join(ROOT, "apps", "api", "src");

/**
 * Bỏ comment trước khi soi decorator — cùng lý do `auth-guard.test.mjs::boComment`: đọc thô sẽ
 * coi một dòng `@Public()` nằm TRONG comment (vd ví dụ trong JSDoc) là route thật.
 */
export function boComment(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

export function timFileDuoi(dir, duoi, ra = []) {
  for (const ten of readdirSync(dir)) {
    const p = join(dir, ten);
    if (statSync(p).isDirectory()) {
      if (ten === "node_modules" || ten === "dist" || ten === "generated") continue;
      timFileDuoi(p, duoi, ra);
    } else if (ten.endsWith(duoi)) ra.push(p);
  }
  return ra;
}

export function danhSachController() {
  return timFileDuoi(API_SRC, ".controller.ts").filter((p) => !p.endsWith(".spec.ts"));
}

function duongDanTuongDoi(absPath) {
  return relative(API_SRC, absPath).split(sep).join("/");
}

/**
 * Soát MỘT file, trả về mọi `@Public()` THẬT (không phải trong comment) tìm thấy, kèm route
 * suy ra được từ decorator HTTP (`@Get/@Post/@Put/@Patch/@Delete`) và tên method ngay dưới nó.
 *
 * `key` = `<đường dẫn tương đối API_SRC>::<tên method>` — định danh MỘT route, không phải một
 * file: một controller có thể có nhiều `@Public()` trên nhiều method khác nhau, mỗi cái phải
 * tự đứng trong allowlist, không "ăn theo" route khác cùng file.
 */
export function quetPublicTrongFile(absPath) {
  const rel = duongDanTuongDoi(absPath);
  const raw = readFileSync(absPath, "utf8");
  const lines = raw.split("\n");
  const sach = boComment(raw).split("\n");
  const ketQua = [];

  lines.forEach((l, i) => {
    if (!/^\s*@Public\(\)/.test(l)) return;
    if (!/@Public\(\)/.test(sach[i] || "")) return; // dòng đã bị boComment xoá ⇒ nằm trong comment

    let method = null;
    let verbPath = null;
    for (let j = i + 1; j < Math.min(lines.length, i + 15); j += 1) {
      const t = lines[j];
      const mDecorator = /^\s*@(Get|Post|Put|Patch|Delete)\(([^)]*)\)/.exec(t);
      if (mDecorator && verbPath === null) {
        verbPath = `${mDecorator[1].toUpperCase()} ${mDecorator[2].trim()}`;
        continue;
      }
      if (/^\s*@/.test(t)) continue; // decorator khác (Header, HttpCode, ...) — đọc tiếp
      const mMethod = /^\s*(?:public\s+|private\s+|protected\s+)?(?:async\s+)?([A-Za-z_$][\w$]*)\s*\(/.exec(t);
      if (mMethod) {
        method = mMethod[1];
        break;
      }
      if (t.trim() === "") continue;
      break; // gặp nội dung không nhận ra — dừng, method giữ null (báo lỗi rõ hơn im lặng)
    }

    const key = `${rel}::${method ?? `dòng-${i + 1}`}`;
    ketQua.push({ relFile: rel, line: i + 1, method, verbPath, key });
  });

  return ketQua;
}
