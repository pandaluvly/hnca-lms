/**
 * Lề ngang của nội dung trong shell chỉ do `AppShell` đặt (khung `data-page-content`). Khung trang ở mọi trang
 * trong shell lấy bề rộng từ `lib/page-width.ts` và không được mang thêm đệm ngang — thêm lại thì thẻ cách mép
 * gấp đôi mẫu (32px thay vì 16px ở 390). `max-w-*` của khung là bề rộng thẻ thật, nên không còn số trần cũ
 * (640/768/1100/1200) trong màn.
 */

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP_SHELL = join("components", "shell", "AppShell.tsx");
const MAN_TRONG_SHELL = [join("app", "(shell)"), join("components", "staff"), join("components", "shell", "MeFailed.tsx")];

const KHUNG_TRANG = /(^|\s)mx-auto(\s|$)/;
const MAX_W = /(^|\s)(?:[a-z0-9]+:)*max-w-\[/;
const BE_RONG_TRAN_CU = /(^|\s)(?:sm:max-w-\[640px\]|lg:max-w-\[(?:768|1100)px\]|xl:max-w-\[var\(--hnca-khung-trang\)\]|max-w-\[(?:768|1100|1200)px\])(\s|$)/;
const DEM_NGANG = /(^|\s)(?:[a-z0-9]+:)*-?(?:p|px|pl|pr|ps|pe)-(?:\d|\[)/;

function fileGiaoDien(duong: string, ket: string[] = []): string[] {
  if (/\.tsx?$/.test(duong)) {
    if (!/\.spec\.tsx?$/.test(duong) && !duong.endsWith(".d.ts")) ket.push(duong);
    return ket;
  }
  for (const e of readdirSync(duong, { withFileTypes: true })) {
    const p = join(duong, e.name);
    if (e.isDirectory()) fileGiaoDien(p, ket);
    else if (/\.tsx?$/.test(e.name) && !/\.spec\.tsx?$/.test(e.name) && !e.name.endsWith(".d.ts")) ket.push(p);
  }
  return ket;
}

function chuoiLop(file: string): { dong: number; lop: string }[] {
  const nguon = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const ra: { dong: number; lop: string }[] = [];
  const duyet = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      ra.push({ dong: nguon.getLineAndCharacterOfPosition(node.getStart(nguon)).line + 1, lop: node.text });
    }
    ts.forEachChild(node, duyet);
  };
  duyet(nguon);
  return ra;
}

/** `mx-auto` + `max-w-*` viết tay trong màn không phải khung trang, ngoại lệ có tên. */
const MX_AUTO_NGOAI_KHUNG = [{ file: join("components", "staff", "SessionCheckin.tsx"), lop: "mx-auto flex w-full max-w-[640px] flex-1 flex-col" }];

/** Mọi chuỗi lớp dựng từ một hằng `KHUNG_*` của `lib/page-width.ts` (template literal), kèm phần chữ viết tay quanh nó. */
function khungTuHang(file: string): { dong: number; lop: string; hang: string[] }[] {
  const nguon = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const ra: { dong: number; lop: string; hang: string[] }[] = [];
  const duyet = (node: ts.Node) => {
    if (ts.isTemplateExpression(node)) {
      const hang = node.templateSpans.flatMap((sp) => (ts.isIdentifier(sp.expression) && /^KHUNG_/.test(sp.expression.text) && !/_XL$/.test(sp.expression.text) ? [sp.expression.text] : []));
      if (hang.length > 0) {
        const lop = [node.head.text, ...node.templateSpans.map((sp) => sp.literal.text)].join(" ");
        ra.push({ dong: nguon.getLineAndCharacterOfPosition(node.getStart(nguon)).line + 1, lop, hang });
      }
    }
    ts.forEachChild(node, duyet);
  };
  duyet(nguon);
  return ra;
}

test("khung trang của màn trong shell dựng từ lib/page-width và không mang đệm ngang", () => {
  const files = MAN_TRONG_SHELL.flatMap((d) => fileGiaoDien(join(pkgRoot, d)));
  assert.ok(files.length > 30, `quét quá ít file (${files.length}) — đường dẫn gốc sai?`);
  const khung = files.flatMap((f) => khungTuHang(f).map((x) => ({ ...x, f })));
  assert.ok(khung.length > 30, `thấy quá ít khung trang (${khung.length}) — mẫu nhận khung hỏng?`);
  const loi = khung.filter(({ lop }) => DEM_NGANG.test(lop)).map(({ f, dong, lop }) => `${relative(pkgRoot, f)}:${dong}: ${lop}`);
  assert.deepEqual(loi, []);
});

test("màn trong shell không tự viết khung trang (mx-auto) và không còn bề rộng trần cũ 640/768/1100/1200", () => {
  const files = MAN_TRONG_SHELL.flatMap((d) => fileGiaoDien(join(pkgRoot, d)));
  const mxAuto = files.flatMap((f) => chuoiLop(f).filter(({ lop }) => KHUNG_TRANG.test(lop)).map((x) => ({ ...x, f })));
  const la = (f: string, lop: string) => MX_AUTO_NGOAI_KHUNG.some((n) => join(pkgRoot, n.file) === f && n.lop === lop);
  assert.deepEqual(
    mxAuto.filter(({ f, lop }) => !la(f, lop)).map(({ f, dong, lop }) => `${relative(pkgRoot, f)}:${dong}: ${lop}`),
    [],
    "khung trang phải dùng KHUNG_* của lib/page-width",
  );
  const tran = files.flatMap((f) => chuoiLop(f).filter(({ lop }) => BE_RONG_TRAN_CU.test(lop)).map((x) => `${relative(pkgRoot, f)}:${x.dong}: ${x.lop}`));
  assert.deepEqual(tran, []);
});

test("lib/page-width: bề rộng thẻ bằng bề rộng trước khi bỏ đệm ngang của khung, không mang đệm", () => {
  const hang = chuoiLop(join(pkgRoot, "lib", "page-width.ts")).map(({ lop }) => lop).filter((lop) => MAX_W.test(lop));
  // Bề rộng khung viết qua biến (`--hnca-khung-*` ở globals.css, `--size-content-text` ở token thư viện): quy ra px để so.
  const PX: Record<string, string> = {
    "--hnca-khung-dt": "430",
    "--hnca-khung-tablet": "592",
    "--hnca-khung-rong": "1052",
    "--hnca-khung-trang": "1200",
    "--size-content-text": "720",
  };
  const maxW = (lop: string) =>
    [...lop.matchAll(/(?:^|\s)(?:([a-z0-9]+):)?max-w-\[(?:(\d+)px|var\((--[a-z-]+)\))\]/g)]
      .map((m) => `${m[1] ?? "base"}:${m[2] ?? PX[m[3] ?? ""] ?? m[3]}`)
      .join(" ");
  assert.deepEqual(hang.map(maxW), ["base:430 sm:592 lg:720", "base:430 sm:592 lg:1052", "base:720", "base:672", "xl:1152", "base:720 lg:1052", "base:1052"]);
  assert.deepEqual(hang.filter((lop) => DEM_NGANG.test(lop)), []);
});

test("AppShell là nguồn lề ngang duy nhất: khung data-page-content mang px-4 (16px ở mobile)", () => {
  const dong = chuoiLop(join(pkgRoot, APP_SHELL)).filter(({ lop }) => MAX_W.test(lop) && KHUNG_TRANG.test(lop));
  assert.equal(dong.length, 1);
  assert.match(dong[0]!.lop, /(^|\s)px-4(\s|$)/);
});

test("bộ nhận đệm ngang bắt đúng các dạng hay gặp (test trên không lọc hụt)", () => {
  for (const lop of ["mx-auto max-w-[var(--hnca-khung-dt)] p-4", "mx-auto max-w-[768px] py-4 sm:px-6", "mx-auto max-w-[var(--hnca-khung-dt)] px-4", "mx-auto max-w-[var(--hnca-khung-dt)] pl-4"]) {
    assert.ok(DEM_NGANG.test(lop), lop);
  }
  for (const lop of ["mx-auto max-w-[var(--hnca-khung-dt)] py-4 pb-10 sm:max-w-[640px]", "mx-auto flex max-w-[var(--hnca-khung-dt)] flex-col gap-5 py-4"]) {
    assert.ok(!DEM_NGANG.test(lop), lop);
  }
});
