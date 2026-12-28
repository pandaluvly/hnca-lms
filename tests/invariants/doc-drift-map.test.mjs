import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// L3 cho bản đồ của `scripts/doc-drift.sh` (L2b): dựng một repo git tạm, commit giả, chạy script
// và đọc cảnh báo. Chỉ đọc mã nguồn thì không thấy được việc MAP khớp/loại trừ sai đường dẫn.
// `DOC_DRIFT_SCRIPT` trỏ test sang một bản script khác (mặc định `scripts/doc-drift.sh`).

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCRIPT = process.env.DOC_DRIFT_SCRIPT ?? join(ROOT, "scripts", "doc-drift.sh");
const scriptSource = readFileSync(SCRIPT, "utf8");

// Mọi spec MAP nhắc tới (có thể có khoảng trắng), lấy thẳng từ script để thêm dòng MAP không phải sửa test.
const SPEC_DEPLOYMENT = "docs/spec/09. SPEC-deployment.md";
const SPEC_WEB = "docs/spec/SPEC-web.md";
const SPEC_WEB_UI = "docs/spec/SPEC-web-ui.md";
const SPEC_PACKAGES = "docs/spec/SPEC-packages.md";
const khoiMap = /declare -a MAP=\(\n([\s\S]*?)\n\)/.exec(scriptSource)?.[1] ?? "";
const SPECS_TRONG_MAP = [...new Set(khoiMap.match(/docs\/spec\/[^";:\n]+?\.md/g) ?? [])];
const SPECS = [...new Set([...SPECS_TRONG_MAP, SPEC_WEB_UI])];
const CODE_FILES = [
  "apps/api/src/main.ts",
  "apps/web/src/app/page.tsx",
  "apps/web/scripts/verify-design.sh",
  "db/migrations/001_init.sql",
  "db/prodlike/setup.sh",
  "packages/shared/src/index.ts",
];

// Hook git (pre-push, pre-commit) đặt GIT_DIR, GIT_INDEX_FILE… trong môi trường; kế thừa chúng thì mọi
// lệnh git dưới đây chạy trên repo THẬT thay vì repo tạm. Bỏ hết biến GIT_* cho cả git lẫn script.
const ENV_SACH = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));

let dir;
let baseSha;

const git = (...args) => {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: ENV_SACH });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};
const ghi = (rel, noiDung) => {
  const p = join(dir, rel);
  mkdirSync(dirname(p), { recursive: true });
  if (existsSync(p)) appendFileSync(p, noiDung);
  else writeFileSync(p, noiDung);
};

before(() => {
  dir = mkdtempSync(join(tmpdir(), "hnca-doc-drift-"));
  git("init", "-q", "-b", "main");
  assert.equal(realpathSync(git("rev-parse", "--show-toplevel")), realpathSync(dir), "git phải chạy trong repo tạm, không phải repo thật");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "test");
  git("config", "commit.gpgsign", "false");
  mkdirSync(join(dir, "scripts"));
  copyFileSync(SCRIPT, join(dir, "scripts", "doc-drift.sh"));
  for (const spec of SPECS) ghi(spec, "spec\n");
  for (const f of CODE_FILES) ghi(f, "v0\n");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  baseSha = git("rev-parse", "HEAD");
});
after(() => rmSync(dir, { recursive: true, force: true }));

// Dựng một PR giả: đổi các file trong `doiFiles` rồi chạy script với base cố định.
function chay(doiFiles, { warnOnly = "0", xoaSpec = [] } = {}) {
  git("checkout", "-q", "-B", "ca", baseSha);
  for (const f of doiFiles) ghi(f, "v1\n");
  git("add", "-A");
  git("commit", "-q", "-m", "pr");
  for (const spec of xoaSpec) rmSync(join(dir, spec));
  const r = spawnSync("bash", ["scripts/doc-drift.sh", baseSha], {
    cwd: dir,
    encoding: "utf8",
    env: { ...ENV_SACH, WARN_ONLY: warnOnly },
  });
  return { ...r, out: `${r.stdout}${r.stderr}`, canhBao: /⚠️\s+Diff chạm code/.test(r.stdout) };
}
const sach = (r) => r.status === 0 && !r.canhBao && r.stdout.includes("✅ L2b");

test("MAP trỏ đúng 10 spec, test không chạy trên danh sách rỗng", () => {
  assert.deepEqual([...SPECS_TRONG_MAP].sort(), [
    "docs/spec/04. SPEC-api-v2.5.md",
    "docs/spec/05. SPEC-worker-v2.0.md",
    "docs/spec/07. SPEC-rag.md",
    "docs/spec/08. SPEC-security.md",
    "docs/spec/09. SPEC-deployment.md",
    "docs/spec/SPEC-bot.md",
    "docs/spec/SPEC-packages.md",
    "docs/spec/SPEC-web-ui.md",
    "docs/spec/SPEC-web.md",
    "docs/spec/SPEC-zalo-bot.md",
  ]);
});

test("(a) apps/web/scripts/** là công cụ ⇒ không đòi spec web", () => {
  const r = chay(["apps/web/scripts/verify-design.sh"]);
  assert.ok(sach(r), r.out);
});

test("(a) apps/web/src/** đổi mà không chạm spec nào ⇒ vẫn cảnh báo", () => {
  const r = chay(["apps/web/src/app/page.tsx"]);
  assert.equal(r.status, 1, r.out);
  assert.ok(r.canhBao, r.out);
  assert.ok(r.out.includes(SPEC_WEB) && r.out.includes(SPEC_WEB_UI), r.out);
});

test("(a) apps/web/scripts/** lẫn apps/web/src/** ⇒ vẫn cảnh báo vì phần src", () => {
  const r = chay(["apps/web/scripts/verify-design.sh", "apps/web/src/app/page.tsx"]);
  assert.equal(r.status, 1, r.out);
});

test("(b) sửa apps/web/src + chỉ docs/spec/SPEC-web-ui.md ⇒ không cảnh báo", () => {
  const r = chay(["apps/web/src/app/page.tsx", SPEC_WEB_UI]);
  assert.ok(sach(r), r.out);
});

test("(b) sửa apps/web/src + docs/spec/SPEC-web.md ⇒ vẫn được nhận", () => {
  const r = chay(["apps/web/src/app/page.tsx", SPEC_WEB]);
  assert.ok(sach(r), r.out);
});

test("(b) sửa SPEC-web-ui.md không che được vùng khác (apps/api)", () => {
  const r = chay(["apps/api/src/main.ts", SPEC_WEB_UI]);
  assert.equal(r.status, 1, r.out);
  assert.ok(r.out.includes("docs/spec/04. SPEC-api-v2.5.md"), r.out);
});

test("(c) db/prodlike/** là bộ dựng test ⇒ không đòi SPEC-deployment", () => {
  const r = chay(["db/prodlike/setup.sh"]);
  assert.ok(sach(r), r.out);
});

test("(c) db/migrations/** đổi ⇒ vẫn đòi 09. SPEC-deployment.md", () => {
  const r = chay(["db/migrations/001_init.sql"]);
  assert.equal(r.status, 1, r.out);
  assert.ok(r.out.includes(SPEC_DEPLOYMENT), r.out);
});

test("(c) db/prodlike/** lẫn db/migrations/** ⇒ vẫn cảnh báo; thêm spec deployment ⇒ sạch", () => {
  const doi = ["db/prodlike/setup.sh", "db/migrations/001_init.sql"];
  assert.equal(chay(doi).status, 1);
  assert.ok(sach(chay([...doi, SPEC_DEPLOYMENT])));
});

test("(d) packages/** đổi mà không chạm spec ⇒ cảnh báo trỏ SPEC-packages", () => {
  const r = chay(["packages/shared/src/index.ts"]);
  assert.equal(r.status, 1, r.out);
  assert.ok(r.canhBao, r.out);
  assert.ok(r.out.includes(SPEC_PACKAGES), r.out);
});

test("(d) packages/** + docs/spec/SPEC-packages.md ⇒ không cảnh báo", () => {
  const r = chay(["packages/shared/src/index.ts", SPEC_PACKAGES]);
  assert.ok(sach(r), r.out);
});

test("(d) sửa SPEC-packages.md không che được vùng khác (apps/api)", () => {
  const r = chay(["apps/api/src/main.ts", SPEC_PACKAGES]);
  assert.equal(r.status, 1, r.out);
  assert.ok(r.out.includes("docs/spec/04. SPEC-api-v2.5.md"), r.out);
});

test("WARN_ONLY=1 vẫn in cảnh báo nhưng exit 0", () => {
  const r = chay(["db/migrations/001_init.sql"], { warnOnly: "1" });
  assert.equal(r.status, 0, r.out);
  assert.ok(r.canhBao, r.out);
});

test("fail-closed: MỘT trong hai spec của apps/web biến mất ⇒ exit 1 kể cả WARN_ONLY=1", () => {
  for (const spec of [SPEC_WEB, SPEC_WEB_UI]) {
    const r = chay(["apps/web/src/app/page.tsx", SPEC_WEB_UI, SPEC_WEB].filter((f) => f !== spec), {
      warnOnly: "1",
      xoaSpec: [spec],
    });
    assert.equal(r.status, 1, r.out);
    assert.ok(r.out.includes(`KHÔNG tồn tại: '${spec}'`), r.out);
  }
});

test("fail-closed: spec deployment biến mất ⇒ exit 1 kể cả khi diff không chạm db/", () => {
  const r = chay(["apps/api/src/main.ts", "docs/spec/04. SPEC-api-v2.5.md"], { warnOnly: "1", xoaSpec: [SPEC_DEPLOYMENT] });
  assert.equal(r.status, 1, r.out);
});

test("fail-closed: spec packages biến mất ⇒ exit 1 kể cả WARN_ONLY=1", () => {
  const r = chay(["packages/shared/src/index.ts"], { warnOnly: "1", xoaSpec: [SPEC_PACKAGES] });
  assert.equal(r.status, 1, r.out);
  assert.ok(r.out.includes(`KHÔNG tồn tại: '${SPEC_PACKAGES}'`), r.out);
});
