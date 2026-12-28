/**
 * Chuyển động chỉ đi qua token, không thư viện animation, và BB-4 còn nguyên
 * (`.ai/DC-web-hieu-ung-chuyen.md`, hai dòng nghiệm thu cuối).
 */

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { MOTION_BASE_MS } from "./motion.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const css = readFileSync(join(root, "app", "globals.css"), "utf8");
const cssToken = readFileSync(join(root, "app", "tokens.generated.css"), "utf8");

function sources(): { path: string; text: string }[] {
  return ["app", "components", "lib"].flatMap((dir) =>
    readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name) && !/\.spec\.tsx?$/.test(entry.name))
      .map((entry) => {
        const full = join(entry.parentPath, entry.name);
        return { path: relative(root, full), text: readFileSync(full, "utf8") };
      }),
  );
}

test("MOTION_BASE_MS khớp --motion-duration-base trong app/tokens.generated.css", () => {
  const declared = /--motion-duration-base:\s*(\d+)ms/.exec(cssToken);
  assert.ok(declared, "tokens.generated.css phải khai --motion-duration-base bằng ms");
  assert.equal(MOTION_BASE_MS, Number(declared[1] ?? ""));
});

test("mã nguồn app import file .ts không kèm đuôi .js (Next/Turbopack không đổi .js về .ts; spec thì được)", () => {
  const loi = sources()
    .filter((file) => /^\s*(import|export)[^;]*from\s+"\.{1,2}\/[^"]*\.js"/m.test(file.text))
    .map((file) => file.path);
  assert.deepEqual(loi, []);
});

test("mọi keyframes/animation mới dùng token thời lượng và đường cong, không số ms cứng", () => {
  // vào = ease-out (`enter`), ra = ease-in (`exit`)
  for (const [cls, duong] of [
    ["hn-hien-len", "enter"],
    ["hn-vao-khoi", "enter"],
    ["hn-hien-tre", "enter"],
    ["hn-panel-vao", "enter"],
    ["hn-panel-ra", "exit"],
  ] as const) {
    const rule = new RegExp(`\\.${cls}\\s*\\{([^}]*)\\}`).exec(css);
    assert.ok(rule, `thiếu .${cls}`);
    const body = rule[1] ?? "";
    assert.match(body, new RegExp(`var\\(--motion-duration-base\\)\\s+var\\(--motion-easing-${duong}\\)`), cls);
    assert.doesNotMatch(body, /\d+m?s\b/, cls);
  }
});

test("khối lớn bọc nội dung dùng fill backwards để không giữ ngữ cảnh xếp chồng", () => {
  const rule = /\.hn-vao-khoi\s*\{([^}]*)\}/.exec(css);
  assert.ok(rule);
  const body = rule[1] ?? "";
  assert.match(body, /\bbackwards\b/);
  assert.doesNotMatch(body, /\b(both|forwards)\b/);
});

test("TSX/TS không ghi số ms cứng hay duration-<số> ngoài token (chỉ lib/motion.ts được giữ số ms)", () => {
  const offenders = sources()
    .filter((file) => file.path !== join("lib", "motion.ts"))
    .flatMap((file) =>
      file.text
        .split("\n")
        .map((line, index) => ({ file: file.path, line: index + 1, text: line }))
        .filter(({ text }) => !/^\s*(\/\/|\*|\/\*)/.test(text) && /duration-\d|duration-\[\d|(^|[^A-Za-z0-9])\d+(\.\d+)?ms/.test(text)),
    );
  assert.deepEqual(offenders, []);
});

test("không thư viện animation trong mã nguồn lẫn package.json", () => {
  const banned = /framer-motion|motion\/react|react-spring|gsap|animejs|react-transition-group|auto-animate/;
  const pkg = readFileSync(join(root, "package.json"), "utf8");
  assert.doesNotMatch(pkg, banned);
  assert.deepEqual(
    sources().filter((file) => banned.test(file.text)).map((file) => file.path),
    [],
  );
});

test("BB-4: khối prefers-reduced-motion ép animation và transition về gần 0", () => {
  const block = /@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/.exec(css);
  assert.ok(block, "globals.css phải còn khối prefers-reduced-motion");
  const body = block[1] ?? "";
  assert.match(body, /\*,\s*\*::before,\s*\*::after/);
  assert.match(body, /animation-duration:\s*0\.01ms !important/);
  assert.match(body, /animation-iteration-count:\s*1 !important/);
  assert.match(body, /transition-duration:\s*0\.01ms !important/);
  assert.match(body, /animation-delay:\s*0s !important/);
});

test("giảm chuyển động: bốn lớp vào/ra chỉ mờ dần trong --motion-duration-slow, không dịch chuyển; phần còn lại vẫn 0.01ms", () => {
  const khoi = [...css.matchAll(/@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/g)].map((m) => m[1] ?? "");
  const rieng = khoi.find((k) => /\.hn-hien-len/.test(k));
  assert.ok(rieng, "thiếu khối giảm chuyển động riêng cho lớp vào/ra");
  const vao = /\.hn-hien-len,\s*\.hn-vao-khoi,\s*\.hn-panel-vao\s*\{([^}]*)\}/.exec(rieng)?.[1] ?? "";
  assert.match(vao, /animation-name:\s*hn-mo-dan;/);
  assert.match(vao, /animation-duration:\s*var\(--motion-duration-slow\) !important;/);
  const ra = /\.hn-panel-ra\s*\{([^}]*)\}/.exec(rieng)?.[1] ?? "";
  assert.match(ra, /animation-name:\s*hn-mo-mat;/);
  assert.match(ra, /animation-duration:\s*var\(--motion-duration-slow\) !important;/);
  assert.doesNotMatch(rieng, /transform/, "giảm chuyển động không dịch chuyển");
  assert.match(css, /@keyframes hn-mo-mat\s*\{\s*from\s*\{\s*opacity:\s*1;\s*\}\s*to\s*\{\s*opacity:\s*0;/);
  const giam = readFileSync(join(root, "app", "tokens.generated.css"), "utf8");
  assert.match(/@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*?--motion-duration-slow:\s*120ms/.exec(giam)?.[0] ?? "", /120ms/);
  assert.doesNotMatch(rieng, /hn-hien-tre/, "hn-hien-tre không có ngoại lệ giảm chuyển động");
});
