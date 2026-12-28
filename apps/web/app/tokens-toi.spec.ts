/**
 * Khối `[data-theme="dark"]` của `tokens.generated.css`: alias `{color.*}` phải giải bằng màu TỐI, không rơi về màu sáng
 * cùng tên (lỗi này làm `--color-chart-1/grid/axis` mang giá trị sáng trong khối tối).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const css = readFileSync(join(resolve(dirname(fileURLToPath(import.meta.url))), "tokens.generated.css"), "utf8");

function khoi(mo: string): Map<string, string> {
  const dau = css.indexOf(mo);
  assert.ok(dau >= 0, `thiếu khối ${mo}`);
  const cuoi = css.indexOf("\n}", dau);
  const bang = new Map<string, string>();
  for (const m of css.slice(dau, cuoi).matchAll(/^\s*(--[\w-]+):\s*(.+);$/gm)) bang.set(m[1]!, m[2]!);
  return bang;
}

const toi = khoi('[data-theme="dark"]');
const sang = khoi("@theme static");

test("khối tối có đủ mọi --color-* của khối sáng", () => {
  const mauSang = [...sang.keys()].filter((k) => k.startsWith("--color-"));
  assert.ok(mauSang.length > 50);
  assert.deepEqual(
    mauSang.filter((k) => !toi.has(k)),
    [],
  );
});

test("khối tối: biểu đồ lấy màu TỐI của token nó trỏ tới", () => {
  assert.equal(toi.get("--color-chart-1"), toi.get("--color-primary-ink"));
  assert.equal(toi.get("--color-chart-grid"), toi.get("--color-border-separator"));
  assert.equal(toi.get("--color-chart-axis"), toi.get("--color-text-secondary"));
  assert.notEqual(toi.get("--color-chart-1"), sang.get("--color-primary-ink"), "chart-1 tối không được bằng primary-ink sáng");
});

test("khối tối: mọi --color-* là hex hoặc rgb(), không còn alias {…}", () => {
  for (const [k, v] of toi) {
    if (!k.startsWith("--color-")) continue;
    assert.match(v, /^(#[0-9a-f]{6}|rgb\([\d. ]+(\/ [\d.]+)?\))$/, `${k}: ${v}`);
  }
});
