import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const runner = join(webRoot, "scripts", "run-tests.ts");
const naming = join(webRoot, "scripts", "spec-naming.ts");
const fixture = join(webRoot, "test", "fixtures", "[cohortId]", "runner-bracket.fixture.spec.ts");
const fixtureTuongDoi = "test/fixtures/[cohortId]/runner-bracket.fixture.spec.ts";
const dongFiles = "files: duongDanTuyetDoi,";

type CachSai = "bo-fixture" | "khong-file";

function chayRunner(cachSai?: CachSai) {
  const thuMuc = mkdtempSync(join(webRoot, ".run-tests-"));
  const marker = join(thuMuc, "bracket-ran.txt");
  const { NODE_TEST_CONTEXT: _boNguCanhTest, ...moiTruongCha } = process.env;
  try {
    const maNguon = readFileSync(runner, "utf8");
    const dongThay =
      cachSai === "bo-fixture"
        ? 'files: duongDanTuyetDoi.filter((duongDan) => !duongDan.includes("runner-bracket.fixture")).map((duongDan) => duongDan),'
        : cachSai === "khong-file"
          ? "files: [],"
          : dongFiles;
    assert.ok(maNguon.includes(dongFiles), "mutation must target the real node:test input");

    mkdirSync(join(thuMuc, "scripts"));
    mkdirSync(dirname(join(thuMuc, fixtureTuongDoi)), { recursive: true });
    cpSync(naming, join(thuMuc, "scripts", "spec-naming.ts"));
    cpSync(fixture, join(thuMuc, fixtureTuongDoi));
    writeFileSync(join(thuMuc, "test", "setup.ts"), "export {};\n");
    writeFileSync(join(thuMuc, "scripts", "run-tests.ts"), maNguon.replace(dongFiles, dongThay));

    try {
      execFileSync(resolve(webRoot, "node_modules", ".bin", "tsx"), ["scripts/run-tests.ts"], {
        cwd: thuMuc,
        encoding: "utf8",
        env: { ...moiTruongCha, HNCA_RUN_TESTS_BRACKET_MARKER: marker },
      });
      return { status: 0, marker: existsSync(marker) ? readFileSync(marker, "utf8") : "", output: "" };
    } catch (loi) {
      const ketQua = loi as { status?: number; stdout?: string; stderr?: string };
      return {
        status: ketQua.status ?? 1,
        marker: existsSync(marker) ? readFileSync(marker, "utf8") : "",
        output: `${ketQua.stdout ?? ""}${ketQua.stderr ?? ""}`,
      };
    }
  } finally {
    // Return a snapshot before cleanup; no transient package can pollute scanner input.
    rmSync(thuMuc, { force: true, recursive: true });
  }
}

test("run-tests executes a literal bracket fixture through node:test run({ files })", () => {
  const ketQua = chayRunner();
  assert.equal(ketQua.status, 0);
  assert.equal(ketQua.marker, "executed\n");
});

test("run-tests rejects a selected bracket fixture dropped after discovery", () => {
  const ketQua = chayRunner("bo-fixture");
  assert.notEqual(ketQua.status, 0);
  assert.match(ketQua.output, new RegExp(fixtureTuongDoi.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});

test("run-tests rejects an explicit zero-test input", () => {
  const ketQua = chayRunner("khong-file");
  assert.notEqual(ketQua.status, 0);
  assert.match(ketQua.output, /node:test không nạp được test thật/);
});
