/**
 * Kiểu chữ `kieu-<tên>` (globals.css) ứng đúng text style Figma `text/<tên>` của thư viện Panda DS.
 * Test đọc thẳng hai file CSS: utility phải trỏ đúng biến `--text-<tên>-*`, và biến phải mang đúng giá trị Figma.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const dir = resolve(dirname(fileURLToPath(import.meta.url)));
const css = readFileSync(join(dir, "globals.css"), "utf8");
const token = readFileSync(join(dir, "tokens.generated.css"), "utf8");

function utility(ten: string): string {
  const found = new RegExp(`@utility ${ten}\\s*\\{([^}]*)\\}`).exec(css);
  assert.ok(found, `thiếu @utility ${ten} trong globals.css`);
  return (found[1] ?? "").replace(/\s+/g, " ").trim();
}

function bien(ten: string): string {
  const found = new RegExp(`${ten}:\\s*([^;]+);`).exec(token);
  assert.ok(found, `thiếu ${ten} trong tokens.generated.css`);
  return (found[1] ?? "").trim();
}

// tên · họ chữ · cỡ · dòng · đậm  (Figma `text/<tên>`)
const BANG: ReadonlyArray<readonly [string, string, string, string, string]> = [
  ["display", "heading", "28px", "36px", "700"],
  ["headline", "heading", "22px", "30px", "600"],
  ["title", "heading", "18px", "26px", "600"],
  ["title-sm", "body", "16px", "24px", "600"],
  ["body", "body", "16px", "24px", "400"],
  ["body-strong", "body", "16px", "24px", "600"],
  ["body-admin", "body", "14px", "22px", "400"],
  ["body-admin-strong", "body", "14px", "22px", "600"],
  ["label", "body", "14px", "20px", "500"],
  ["label-sm", "body", "12px", "16px", "500"],
  ["caption", "body", "12px", "18px", "400"],
];

for (const [ten, ho, co, dong, dam] of BANG) {
  test(`kieu-${ten}: ${ho} · ${co}/${dong} · ${dam}, mọi giá trị qua biến --text-${ten}-*`, () => {
    const body = utility(`kieu-${ten}`);
    for (const thuoc of ["font-family", "font-size", "line-height", "font-weight", "letter-spacing"]) {
      assert.match(body, new RegExp(`${thuoc}: var\\(--text-${ten}-${thuoc}\\);`), thuoc);
    }
    assert.doesNotMatch(body, /\d+px|#[0-9a-f]{3,8}\b/i, "không viết số/hex trong utility");
    assert.equal(bien(`--text-${ten}-font-family`), `var(--font-family-${ho})`);
    assert.equal(bien(`--text-${ten}-font-size`), co);
    assert.equal(bien(`--text-${ten}-line-height`), dong);
    assert.equal(bien(`--text-${ten}-font-weight`), dam);
  });
}

test("không còn bậc hn-* cũ trong globals.css", () => {
  assert.doesNotMatch(css, /@utility hn-(tieu-de|so-chinh|noi-dung|nhan-nut|metadata|eyebrow)/);
});

test("thân bài theo khu: mặc định 16/24 (text/body), quản trị và giảng viên 14/22 (text/body-admin)", () => {
  const goc = /:root\s*\{[^}]*--than-font-size:[^}]*\}/.exec(css)?.[0] ?? "";
  assert.match(goc, /--than-font-size: var\(--text-body-font-size\);/);
  assert.match(goc, /--than-line-height: var\(--text-body-line-height\);/);
  const khu = /\[data-khu="quan-tri"\],\s*\[data-khu="giang-vien"\]\s*\{([^}]*)\}/.exec(css);
  assert.ok(khu, 'thiếu khối [data-khu="quan-tri"], [data-khu="giang-vien"]');
  assert.match(khu[1] ?? "", /--than-font-size: var\(--text-body-admin-font-size\);/);
  assert.match(khu[1] ?? "", /--than-line-height: var\(--text-body-admin-line-height\);/);
  assert.doesNotMatch(css, /\[data-khu="hoc-vien"\]/, "khu học viên dùng mặc định, không khai riêng");
  const than = utility("kieu-than");
  assert.match(than, /font-size: var\(--than-font-size\);/);
  assert.match(than, /line-height: var\(--than-line-height\);/);
});
