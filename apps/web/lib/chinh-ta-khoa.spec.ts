/**
 * Chữ hiển thị viết "khoá"/"Khoá" (SPEC-giao-dien-phase1 §2.3), kể cả nav "Khoá học". Test quét chuỗi và chữ JSX trong mã
 * giao diện (không quét comment, không quét spec — dữ liệu mẫu trong spec là dữ liệu, không phải chữ của giao diện).
 */

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DANG_CU = /[kK]hóa/u;

function fileGiaoDien(dir: string, ket: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) fileGiaoDien(p, ket);
    else if (/\.tsx?$/.test(e.name) && !/\.spec\.tsx?$/.test(e.name) && !e.name.endsWith(".d.ts")) ket.push(p);
  }
  return ket;
}

function chuoiDangCu(file: string): string[] {
  const nguon = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const loi: string[] = [];
  const duyet = (node: ts.Node) => {
    const laChu =
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node) ||
      ts.isJsxText(node);
    if (laChu && DANG_CU.test(node.text.normalize("NFC"))) {
      const dong = nguon.getLineAndCharacterOfPosition(node.getStart(nguon)).line + 1;
      loi.push(`${relative(pkgRoot, file)}:${dong}: ${node.text.trim().slice(0, 80)}`);
    }
    ts.forEachChild(node, duyet);
  };
  duyet(nguon);
  return loi;
}

test("chữ giao diện không còn dạng 'khóa' — viết 'khoá' như nav 'Khoá học'", () => {
  const files = ["app", "components", "lib"].flatMap((d) => fileGiaoDien(join(pkgRoot, d)));
  assert.ok(files.length > 50, `quét quá ít file (${files.length}) — đường dẫn gốc sai?`);
  assert.deepEqual(files.flatMap(chuoiDangCu), []);
});
