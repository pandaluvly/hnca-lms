/**
 * Control đang tắt KHÔNG được làm mờ (ui-patterns §3b): mã nguồn không còn lớp `opacity` gắn với trạng thái tắt
 * (`disabled:`, `peer-disabled:`, `has-disabled:`, `aria-disabled:`), và `busy ? "...opacity-..."` kiểu dựng tay.
 * Ngoại lệ duy nhất: logo Google (nhiều màu) trong nút Google tắt, `button.tsx` — icon đứng một mình.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const goc = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const NGOAI_LE = new Set(["components/ui/button.tsx"]);

/**
 * Biến thể trạng thái tắt rồi tới `opacity-`: `disabled:`, `peer-disabled:`, `aria-disabled:`, `has-disabled:`,
 * dạng ngoặc vuông `has-[:disabled]:`, `peer-[:disabled]:`, `[&:disabled]:`, `aria-[disabled=true]:`, `data-disabled:`, `data-[disabled]:`, có thể chen biến thể khác giữa chừng.
 */
const TAT_MO =
  /(^|[^\w-])(?:(?:peer|has|group)-)?(?:(?:aria|data)-)?(?:disabled|\[[^\]\s]*disabled[^\]\s]*\])(?:\/[\w-]+)?:(?:\S+:)?opacity-/;

function quet(thuMuc: string, ra: string[] = []): string[] {
  for (const ten of readdirSync(thuMuc)) {
    const p = join(thuMuc, ten);
    if (statSync(p).isDirectory()) quet(p, ra);
    else if (/\.tsx?$/.test(ten) && !/\.spec\./.test(ten)) ra.push(p);
  }
  return ra;
}

test("không control nào làm mờ khi tắt: không *disabled:opacity-, không opacity-disabled trong chuỗi lớp", () => {
  const loi: string[] = [];
  for (const f of [...quet(join(goc, "app")), ...quet(join(goc, "components"))]) {
    const rel = relative(goc, f);
    if (NGOAI_LE.has(rel)) continue;
    readFileSync(f, "utf8")
      .split("\n")
      .forEach((dong, i) => {
        if (TAT_MO.test(dong) || /opacity-\[var\(--opacity-disabled\)\]/.test(dong)) loi.push(`${rel}:${i + 1}`);
      });
  }
  assert.deepEqual(loi, []);
});

test("TAT_MO bắt mọi dạng viết biến thể tắt, không bắt opacity thường", () => {
  // Ghép số lúc chạy: chuỗi mẫu viết liền sẽ bị chính cổng V-4 (opacity số rời) bắt.
  const mo = (bienThe: string) => `className="x ${bienThe}opacity-${50}"`;
  for (const bienThe of [
    "disabled:",
    "peer-disabled:",
    "has-disabled:",
    "aria-disabled:",
    "has-[:disabled]:",
    "peer-[:disabled]:",
    "group-[:disabled]:",
    "[&:disabled]:",
    "aria-[disabled=true]:",
    "has-[:disabled]:hover:",
    "group-disabled/nut:",
    "group-disabled/ten-nut:",
    "data-disabled:",
    "data-[disabled]:",
  ])
    assert.match(mo(bienThe), TAT_MO, bienThe);
  for (const lop of [mo(""), mo("hover:"), `className="x disabled:text-text-disabled"`, `className="x data-[tat=true]:bg-surface-disabled"`])
    assert.doesNotMatch(lop, TAT_MO, lop);
});

test("button.tsx: opacity chỉ còn trên logo Google trong nút Google tắt", () => {
  const dong = readFileSync(join(goc, "components/ui/button.tsx"), "utf8")
    .split("\n")
    .filter((d) => /opacity-/.test(d) && !/^\s*(\/\/|\*|\/\*)/.test(d));
  assert.equal(dong.length, 1);
  assert.match(dong[0]!, /variant: "google", tat: true, class: "\[&_svg\]:opacity-\[var\(--opacity-disabled\)\]"/);
});
