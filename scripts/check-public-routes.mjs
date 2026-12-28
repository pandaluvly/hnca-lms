#!/usr/bin/env node
/**
 * CLI cho L2 (`scripts/check-patterns.sh`) — nhận danh sách file làm đối số, soát MỖI file
 * bằng chính bộ soát `@Public()` dùng chung với L3
 * (`tests/invariants/lib/public-routes-scan.mjs`), đối chiếu với allowlist đóng
 * (`tests/invariants/lib/public-routes-allowlist.mjs`). Route nào KHÔNG có trong allowlist ⇒
 * in một dòng lỗi, exit 1.
 *
 * Dùng: node scripts/check-public-routes.mjs <file1> <file2> ...
 * (check-patterns.sh chỉ truyền vào các file có dòng `@Public()` MỚI THÊM trong diff — quét
 * trên diff, không quét lại toàn repo; L3 mới là phép kiểm toàn repo.)
 */
import { resolve } from "node:path";
import { PUBLIC_ROUTES } from "../tests/invariants/lib/public-routes-allowlist.mjs";
import { quetPublicTrongFile } from "../tests/invariants/lib/public-routes-scan.mjs";

const files = process.argv.slice(2);
let fail = false;

for (const f of files) {
  const abs = resolve(f);
  let occurrences;
  try {
    occurrences = quetPublicTrongFile(abs);
  } catch {
    continue; // file đã bị xoá/không đọc được giữa lúc diff và lúc chạy — không phải việc của cổng này
  }
  for (const occ of occurrences) {
    if (!PUBLIC_ROUTES.has(occ.key)) {
      console.log(
        `${occ.relFile}:${occ.line} @Public() (${occ.verbPath ?? "route không rõ"}) — CHƯA đăng ký ` +
          "trong tests/invariants/lib/public-routes-allowlist.mjs",
      );
      fail = true;
    }
  }
}

process.exit(fail ? 1 : 0);
