import assert from "node:assert/strict";
import test from "node:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const VERIFY_SH = join(ROOT, "scripts", "verify.sh");

const source = readFileSync(VERIFY_SH, "utf8");
const pnpmFunction = /^pnpm\(\) \{\n[\s\S]*?^\}/m.exec(source)?.[0];

function chayPnpm(...args) {
  const dir = mkdtempSync(join(tmpdir(), "hnca-verify-pnpm-"));
  const argvFile = join(dir, "argv");
  const fakePnpm = join(dir, "pnpm");
  writeFileSync(fakePnpm, '#!/usr/bin/env bash\nprintf "%s\\n" "$@" > "$FAKE_PNPM_ARGV"\n');
  chmodSync(fakePnpm, 0o755);
  try {
    const result = spawnSync(
      "bash",
      ["-c", `${pnpmFunction}\npnpm "$@"`, "verify-pnpm", ...args],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${dir}${delimiter}${process.env.PATH ?? ""}`,
          FAKE_PNPM_ARGV: argvFile,
        },
      },
    );
    return { ...result, fakeCalled: existsSync(argvFile), argv: existsSync(argvFile) ? readFileSync(argvFile, "utf8").split("\n").filter(Boolean) : [] };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("verify chặn cờ lọc workspace trước khi gọi pnpm thật", () => {
  assert.ok(pnpmFunction, "không trích được hàm pnpm() từ scripts/verify.sh");
  for (const args of [
    ["--filter", "@hnca/web", "test"],
    ["--silent", "--filter", "x", "y"],
    ["--filter=x", "y"],
    ["-F", "x", "y"],
    ["-rF", "x", "y"],
  ]) {
    const result = chayPnpm(...args);
    assert.notEqual(result.status, 0, `phải chặn pnpm ${args.join(" ")}`);
    assert.equal(result.fakeCalled, false, `pnpm giả không được nhận ${args.join(" ")}`);
  }
});

test("verify chuyển nguyên argv hợp lệ tới pnpm thật", () => {
  const result = chayPnpm("-C", "apps/web", "run", "test:clock-shift");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.fakeCalled, true);
  assert.deepEqual(result.argv, ["-C", "apps/web", "run", "test:clock-shift"]);
});

function chayVerifyVoiNode(version) {
  const dir = mkdtempSync(join(tmpdir(), "hnca-verify-node-"));
  const fakeNode = join(dir, "node");
  writeFileSync(fakeNode, `#!/usr/bin/env bash\nif [[ "$1" == "-v" ]]; then echo ${version}; exit 0; fi\nexit 0\n`);
  chmodSync(fakeNode, 0o755);
  try {
    return spawnSync("bash", [VERIFY_SH], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH ?? ""}` },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("verify dừng ngay với thông báo rõ khi Node thấp hơn .nvmrc, trước mọi bước", () => {
  const yeuCau = readFileSync(join(ROOT, ".nvmrc"), "utf8").trim().replace(/^v/, "").split(".")[0];
  const thap = `v${Number(yeuCau) - 1}.0.0`;
  const result = chayVerifyVoiNode(thap);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, new RegExp(`verify cần Node >= ${yeuCau} \\(đang là ${thap.replace(/\./g, "\\.")}\\)`));
  assert.doesNotMatch(result.stdout, /▶ /, "không được chạy bước nào khi Node quá thấp");
});
