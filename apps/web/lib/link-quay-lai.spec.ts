/**
 * Link quay lại chỉ có một dạng: `Breadcrumb` (`← <trang cha>`). Test quét chuỗi và chữ JSX của
 * mã giao diện; mũi tên quay lại viết tay ("←", "‹") chỉ được nằm trong chính `Breadcrumb`.
 */

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MUI_TEN = /[←‹]/;
const BREADCRUMB = join("components", "ui", "breadcrumb.tsx");

function fileGiaoDien(dir: string, ket: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) fileGiaoDien(p, ket);
    else if (/\.tsx?$/.test(e.name) && !/\.spec\.tsx?$/.test(e.name) && !e.name.endsWith(".d.ts")) ket.push(p);
  }
  return ket;
}

function muiTenVietTay(file: string): string[] {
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
    if (laChu && MUI_TEN.test(node.text)) {
      const dong = nguon.getLineAndCharacterOfPosition(node.getStart(nguon)).line + 1;
      loi.push(`${relative(pkgRoot, file)}:${dong}: ${node.text.trim().slice(0, 80)}`);
    }
    ts.forEachChild(node, duyet);
  };
  duyet(nguon);
  return loi;
}

test("mũi tên quay lại ('←', '‹') chỉ nằm trong Breadcrumb — chỗ khác dùng <Breadcrumb>", () => {
  const files = ["app", "components", "lib"]
    .flatMap((d) => fileGiaoDien(join(pkgRoot, d)))
    .filter((f) => relative(pkgRoot, f) !== BREADCRUMB);
  assert.ok(files.length > 50, `quét quá ít file (${files.length}) — đường dẫn gốc sai?`);
  assert.deepEqual(files.flatMap(muiTenVietTay), []);
});

test("Breadcrumb vẫn là nơi giữ mũi tên '←' (test trên không lọc nhầm hết)", () => {
  assert.equal(muiTenVietTay(join(pkgRoot, BREADCRUMB)).length > 0, true);
});
