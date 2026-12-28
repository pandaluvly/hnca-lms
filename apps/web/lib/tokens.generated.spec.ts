/**
 * Hằng thời lượng trong `lib/tokens.generated.ts` phải khớp biến CSS cùng tên trong `app/tokens.generated.css`
 * (hai file sinh từ cùng một nguồn; spec này bắt trường hợp một file bị sửa tay).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  MOTION_DURATION_BASE_MS,
  MOTION_DURATION_FAST_MS,
  MOTION_DURATION_SCENE_MAX_MS,
  MOTION_DURATION_SLOW_MS,
} from "./tokens.generated.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const css = readFileSync(join(root, "app", "tokens.generated.css"), "utf8");

test("hằng ms khớp biến --motion-duration-* ở khối :root mặc định", () => {
  const goc = /:root\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";
  const ms = (ten: string): number => {
    const found = new RegExp(`--motion-duration-${ten}:\\s*(\\d+)ms`).exec(goc);
    assert.ok(found, `thiếu --motion-duration-${ten} bằng ms`);
    return Number(found[1]);
  };
  assert.equal(MOTION_DURATION_FAST_MS, ms("fast"));
  assert.equal(MOTION_DURATION_BASE_MS, ms("base"));
  assert.equal(MOTION_DURATION_SLOW_MS, ms("slow"));
  assert.equal(MOTION_DURATION_SCENE_MAX_MS, ms("scene-max"));
});
