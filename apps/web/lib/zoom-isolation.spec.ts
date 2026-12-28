/**
 * COOP/COEP chỉ cho `/zoom/*` (`.ai/DC-zoom-buoc-1.md` QĐ9). Header này làm hỏng popup và nhúng của mọi trang khác,
 * nên bất biến ở đây là HAI chiều: trang Zoom có đủ header, mọi trang còn lại không có header nào trong số đó.
 */
import assert from "node:assert/strict";
import test from "node:test";
import nextConfig from "../next.config.js";
import { ZOOM_ISOLATION_HEADERS, ZOOM_ISOLATION_SOURCE } from "./zoom-isolation.js";

/** Khớp tối thiểu cho mẫu `/tiền-tố/:tên*` của Next (đủ cho cấu hình này). */
function matches(source: string, path: string): boolean {
  const wildcard = /^(.*)\/:[A-Za-z]+\*$/.exec(source);
  if (!wildcard) return source === path;
  const prefix = wildcard[1]!;
  return path === prefix || path.startsWith(`${prefix}/`);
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

const ISOLATION_KEYS = ["Cross-Origin-Opener-Policy", "Cross-Origin-Embedder-Policy", "Cross-Origin-Resource-Policy"];

test("trang dạy, file SDK và trang học sau này (/zoom/*) có COOP same-origin + COEP require-corp + CORP same-origin", async () => {
  for (const path of ["/zoom/day.html", "/zoom/day.js", "/zoom/sdk/zoom-meeting-6.5.0.min.js", "/zoom/sdk/lib/av/audio.simd.wasm", "/zoom/hoc.html"]) {
    const headers = await headersFor(path);
    assert.equal(headers["Cross-Origin-Opener-Policy"], "same-origin", path);
    assert.equal(headers["Cross-Origin-Embedder-Policy"], "require-corp", path);
    assert.equal(headers["Cross-Origin-Resource-Policy"], "same-origin", path);
  }
});

test("mọi trang khác KHÔNG có COOP/COEP/CORP: trang giảng viên, học viên, đăng nhập, API, tài nguyên tĩnh", async () => {
  for (const path of [
    "/", "/giang-vien", "/giang-vien/lop", "/giang-vien/12", "/lop-cua-toi", "/lop-cua-toi/3/buoi/9", "/dang-nhap",
    "/check-in", "/chung-nhan/abc", "/v1/me", "/web-health", "/zoomx/day.html", "/favicon.ico", "/brand/logo.svg",
  ]) {
    const headers = await headersFor(path);
    for (const key of ISOLATION_KEYS) assert.equal(headers[key], undefined, `${path} không được có ${key}`);
  }
});

test("COOP/COEP/CORP nằm trong đúng MỘT luật header và luật đó trỏ /zoom/:path*", async () => {
  const rules = (await nextConfig.headers!()).filter((rule) =>
    rule.headers.some((header) => ISOLATION_KEYS.includes(header.key)),
  );
  assert.equal(rules.length, 1);
  assert.equal(rules[0]!.source, ZOOM_ISOLATION_SOURCE);
  assert.equal(ZOOM_ISOLATION_SOURCE, "/zoom/:path*");
  assert.deepEqual(
    rules[0]!.headers.map((header) => header.key).sort(),
    ISOLATION_KEYS.slice().sort(),
  );
  assert.deepEqual(rules[0]!.headers, ZOOM_ISOLATION_HEADERS.map((header) => ({ ...header })));
});
