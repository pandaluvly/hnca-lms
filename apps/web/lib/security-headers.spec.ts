/**
 * Bất biến: mọi đường dẫn web (trang, trang Zoom, file tĩnh) đều có đủ header bảo mật, và trang Zoom vẫn giữ bộ
 * COOP/COEP/CORP của nó.
 */
import assert from "node:assert/strict";
import test from "node:test";
import nextConfig from "../next.config.js";
import { SECURITY_HEADERS } from "./security-headers.js";

/** Khớp tối thiểu cho mẫu `/tiền-tố/:tên*` của Next (đủ cho cấu hình này). */
function matches(source: string, path: string): boolean {
  const wildcard = /^(.*)\/:[A-Za-z]+\*$/.exec(source);
  if (!wildcard) return source === path;
  const prefix = wildcard[1]!;
  return path === prefix || path === `${prefix}/` || path.startsWith(`${prefix}/`);
}

async function headersFor(path: string): Promise<Record<string, string>> {
  const rules = await nextConfig.headers!();
  const result: Record<string, string> = {};
  for (const rule of rules) {
    if (!matches(rule.source, path)) continue;
    for (const header of rule.headers) result[header.key] = header.value;
  }
  return result;
}

test("mọi đường dẫn có đủ header bảo mật", async () => {
  for (const path of ["/", "/dang-nhap", "/lop-cua-toi", "/quan-tri/hoc-vien", "/zoom/day.html", "/favicon.ico"]) {
    const headers = await headersFor(path);
    for (const { key, value } of SECURITY_HEADERS) assert.equal(headers[key], value, `${path} ${key}`);
  }
});

test("chặn trang ngoài nhúng app và tắt đoán kiểu nội dung", async () => {
  const headers = await headersFor("/lop-cua-toi");
  assert.equal(headers["Content-Security-Policy"], "frame-ancestors 'self'");
  assert.equal(headers["X-Frame-Options"], "SAMEORIGIN");
  assert.equal(headers["X-Content-Type-Options"], "nosniff");
  assert.match(headers["Strict-Transport-Security"] ?? "", /^max-age=\d{7,}$/);
});

test("trang Zoom vẫn có COOP/COEP/CORP và không mất quyền camera, micro", async () => {
  const headers = await headersFor("/zoom/day.html");
  assert.equal(headers["Cross-Origin-Opener-Policy"], "same-origin");
  assert.equal(headers["Cross-Origin-Embedder-Policy"], "require-corp");
  assert.doesNotMatch(headers["Permissions-Policy"] ?? "", /camera|microphone/);
});
