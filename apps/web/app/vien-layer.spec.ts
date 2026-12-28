/**
 * Rule `* { border-color }` của `globals.css` phải nằm trong `@layer base`: Tailwind đặt utility màu viền
 * (`border-primary`, `border-b-border-brand`, `border-input`…) ở layer utilities, và CSS không thuộc layer nào
 * luôn thắng CSS trong layer — rule ngoài layer sẽ nuốt mọi màu viền.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const css = readFileSync(join(resolve(dirname(fileURLToPath(import.meta.url))), "globals.css"), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

/** Tên các at-rule đang mở (từ ngoài vào trong) tại vị trí `viTri` của css. */
function atRuleBaoQuanh(viTri: number): string[] {
  const ngan: string[] = [];
  let dauKhoi = 0;
  for (let i = 0; i < viTri; i++) {
    const c = css[i];
    if (c === "{") {
      ngan.push(css.slice(dauKhoi, i).trim());
      dauKhoi = i + 1;
    } else if (c === "}") {
      ngan.pop();
      dauKhoi = i + 1;
    } else if (c === ";") {
      dauKhoi = i + 1;
    }
  }
  return ngan;
}

test("rule `* { border-color }` có đúng một chỗ và nằm trong @layer base", () => {
  const khop = [...css.matchAll(/(^|[\s}{;])\*\s*\{[^}]*\bborder-color\s*:/g)];
  assert.equal(khop.length, 1, "phải có đúng một rule `* { border-color: … }`");
  const baoQuanh = atRuleBaoQuanh(khop[0]!.index! + khop[0]![1]!.length);
  assert.deepEqual(baoQuanh, ["@layer base"], `rule nằm trong ${JSON.stringify(baoQuanh)}, cần đúng [@layer base]`);
});
