// =============================================================================
// L3 — TEST BẤT BIẾN (nghiệm thu 14, `.ai/DC-zoom-buoc-1.md`): không job/đường code nào tự xoá object bản ghi Zoom
// `zoom-recordings/**` trên R2. Bản ghi giữ vĩnh viễn; chỉ Panda xoá tay khi cần.
//
// Hai lớp, vì mỗi lớp một mình đều hở:
//  1. QUÉT: mọi nơi trong mã chạy thật gọi lệnh xoá S3/R2 (`DeleteObject(s)Command`, `PutBucketLifecycle*`) phải nằm trong
//     danh sách dưới đây. Thêm một đường xoá mới ⇒ test đỏ cho tới khi người thêm đọc phần này và đưa nó qua cổng.
//  2. CỔNG: mỗi nơi trong danh sách phải gọi `assertNoProtectedR2Keys` (hoặc có vế chặn tương đương cho script chạy tay)
//     TRƯỚC khi gửi lệnh xoá, nên dù khoá đến từ DB hay từ tham số, `zoom-recordings/` không đi qua được.
// Hành vi của cổng được canh riêng ở `packages/shared/src/protected-r2-keys.spec.ts`, `r2.client.spec.ts` (api) và
// `assistant-attachment-r2.client.spec.ts` (worker).
//
// Đọc file bằng fs+regex, không cần DB — chạy được ở mọi máy/job.
// =============================================================================
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Nơi được phép gửi lệnh xoá object R2, và vế chặn bắt buộc có trong chính file đó. */
const DELETE_SITES = new Map([
  ["apps/api/src/modules/storage/r2.client.ts", /assertNoProtectedR2Keys\(keys\)/],
  ["apps/worker/src/modules/assistant/assistant-attachment-r2.client.ts", /assertNoProtectedR2Keys\(keys\)/],
  // Script chạy tay của Panda (xoá file thử trong bucket): không dùng @hnca/shared nên chặn bằng chuỗi.
  ["apps/ingestion/scripts/delete-test-seed-r2.mjs", /startsWith\("zoom-recordings\/"\)[\s\S]*process\.exit\(1\)/],
]);

const DELETE_OPERATORS = /\b(DeleteObjectCommand|DeleteObjectsCommand|DeleteBucketCommand|PutBucketLifecycle\w*Command|DeleteBucketLifecycleCommand)\b/;
const SCAN_ROOTS = ["apps", "packages", "scripts"];
const SOURCE_EXT = [".ts", ".tsx", ".js", ".mjs", ".cjs", ".sh"];

function isTestFile(path) {
  return /\.spec\.tsx?$|\.test\.(tsx?|mjs)$|[/\\]__tests__[/\\]|[/\\]test[/\\]|[/\\]tests[/\\]/.test(path);
}

function walk(dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (["node_modules", "dist", ".next", "generated", ".turbo", "coverage"].includes(entry.name)) continue;
      walk(path, out);
    } else if (SOURCE_EXT.some((ext) => entry.name.endsWith(ext))) {
      out.push(path);
    }
  }
  return out;
}

const productionFiles = SCAN_ROOTS.flatMap((root) => walk(join(ROOT, root)))
  .map((path) => relative(ROOT, path).split("\\").join("/"))
  .filter((path) => !isTestFile(path));

test("quét được mã nguồn thật — nếu quá ít thì chính test này hỏng, không phải repo sạch", () => {
  assert.ok(productionFiles.length > 200, `chỉ quét được ${productionFiles.length} file`);
  assert.ok(productionFiles.includes("apps/api/src/modules/storage/r2.client.ts"));
  assert.ok(productionFiles.includes("apps/worker/src/modules/zoom-recording-copy/zoom-recording-copy.service.ts"));
});

test("chỉ các nơi trong danh sách mới gửi lệnh xoá object/bucket R2", () => {
  const sites = productionFiles.filter((path) => DELETE_OPERATORS.test(readFileSync(join(ROOT, path), "utf8")));
  assert.deepEqual(
    sites.sort(),
    [...DELETE_SITES.keys()].sort(),
    "đường xoá R2 mới: thêm vế chặn zoom-recordings/ (assertNoProtectedR2Keys) rồi đăng ký nó vào DELETE_SITES",
  );
});

for (const [path, guard] of DELETE_SITES) {
  test(`${path}: chặn zoom-recordings/ trước khi gửi lệnh xoá`, () => {
    const source = readFileSync(join(ROOT, path), "utf8");
    assert.match(source, guard);
    const guardAt = source.search(guard);
    const deleteAt = source.search(/new (DeleteObjectsCommand|DeleteObjectCommand)\(|DeleteObjectCommand\(\{/);
    assert.ok(guardAt >= 0 && deleteAt >= 0 && guardAt < deleteAt, "vế chặn phải đứng TRƯỚC lệnh xoá");
  });
}

test("job chép bản ghi và client Zoom không có lệnh xoá R2 nào", () => {
  const copyFiles = productionFiles.filter((path) => path.startsWith("apps/worker/src/modules/zoom-recording-copy/") || path.startsWith("packages/zoom-client/src/"));
  assert.ok(copyFiles.length >= 5, "không thấy file của job chép");
  for (const path of copyFiles) {
    const source = readFileSync(join(ROOT, path), "utf8").replace(/\/\/.*$/gm, "");
    assert.doesNotMatch(source, DELETE_OPERATORS, path);
    assert.doesNotMatch(source, /\bdeleteObjects?\s*\(/, path);
  }
});

test("danh sách quy ước khoá được bảo vệ vẫn gồm zoom-recordings/ và khớp khuôn khoá của job chép", () => {
  const guard = readFileSync(join(ROOT, "packages/shared/src/protected-r2-keys.ts"), "utf8");
  assert.match(guard, /PROTECTED_R2_KEY_PREFIXES[^=]*=\s*\["zoom-recordings\/"\]/);
  const repository = readFileSync(join(ROOT, "apps/worker/src/modules/zoom-recording-copy/zoom-recording-copy.repository.ts"), "utf8");
  assert.match(repository, /`zoom-recordings\/\$\{file\.cohortId\}\//);
});
