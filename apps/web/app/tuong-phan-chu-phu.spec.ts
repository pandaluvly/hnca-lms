/**
 * Chữ phụ (`--color-text-secondary`, `--color-text-tertiary`) phải đạt WCAG ≥ 4.5:1 trên MỌI nền sáng của token,
 * và giữ đúng bậc: secondary đậm hơn tertiary (tương phản cao hơn trên cùng nền).
 * Giá trị đọc thẳng từ `app/tokens.generated.css`, tỉ lệ tính theo công thức độ chói tương đối của WCAG 2.x.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const css = readFileSync(join(resolve(dirname(fileURLToPath(import.meta.url))), "tokens.generated.css"), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

function hex(token: string): string {
  const found = new RegExp(`${token}\\s*:\\s*(#[0-9a-fA-F]{6})\\s*;`).exec(css);
  assert.ok(found, `thiếu ${token}: #rrggbb trong tokens.generated.css`);
  return found[1]!;
}

function doChoi(mau: string): number {
  const kenh = [1, 3, 5].map((i) => Number.parseInt(mau.slice(i, i + 2), 16) / 255);
  const [r, g, b] = kenh.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function tiLe(a: string, b: string): number {
  const [sang, toi] = [doChoi(a), doChoi(b)].sort((x, y) => y - x) as [number, number];
  return (sang + 0.05) / (toi + 0.05);
}

const NEN = [
  "--color-surface-raised",
  "--color-surface-page",
  "--color-surface-muted",
  "--color-primary-fill",
  "--color-success-fill",
  "--color-warning-fill",
  "--color-danger-fill",
];

test("--color-text-secondary và --color-text-tertiary đạt ≥ 4.5:1 trên mọi nền sáng", () => {
  for (const chu of ["--color-text-secondary", "--color-text-tertiary"]) {
    for (const nen of NEN) {
      const r = tiLe(hex(chu), hex(nen));
      assert.ok(r >= 4.5, `${chu} trên ${nen}: ${r.toFixed(2)}:1 < 4.5:1`);
    }
  }
});

test("--color-text-secondary đậm hơn --color-text-tertiary trên mọi nền sáng", () => {
  for (const nen of NEN) {
    const phu = tiLe(hex("--color-text-secondary"), hex(nen));
    const ba = tiLe(hex("--color-text-tertiary"), hex(nen));
    assert.ok(phu > ba, `${nen}: secondary ${phu.toFixed(2)} phải > tertiary ${ba.toFixed(2)}`);
  }
});
