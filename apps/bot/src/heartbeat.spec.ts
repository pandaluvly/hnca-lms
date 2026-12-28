import { test } from "node:test";
import assert from "node:assert/strict";
import { pushKuma } from "./heartbeat.js";

/**
 * Test cho `pushKuma()` — apps/bot trước đây 0 test tự động (xem
 * `KNOWN_ISSUES.md` "apps/bot — 0 test tự động", phát hiện lúc audit
 * `08. SPEC-security.md` §4.6 trước freeze, 2026-08-24). File này là bước
 * đầu (không phải toàn bộ apps/bot — scope đầy đủ thuộc `10. SPEC-testing.md`).
 *
 * Bối cảnh: `09. SPEC-deployment.md` §7.2/§9.2 — thêm Cloudflare Access
 * Service Token cho push tới Kuma, đồng thời đóng bug "200 giả" đã ghi ở
 * KNOWN_ISSUES.md (Cloudflare Access trả HTML login page với HTTP 200,
 * `res.ok` cũ coi nhầm là thành công).
 */

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function htmlResponse(status = 200): Response {
  return new Response("<html><body>Cloudflare Access Login</body></html>", {
    status,
    headers: { "content-type": "text/html" },
  });
}

test("pushKuma — thành công khi Kuma trả {ok:true}, không gắn header CF nếu không truyền credential", async (t) => {
  let capturedHeaders: Record<string, string> | undefined;
  t.mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) => {
    capturedHeaders = init?.headers as Record<string, string>;
    return jsonResponse({ ok: true, msg: "Sent Successfully." });
  });

  await assert.doesNotReject(() => pushKuma("https://kuma.example/api/push/token"));
  assert.deepEqual(capturedHeaders, {});
});

test("pushKuma — gắn header CF-Access-Client-Id/Secret khi có đủ 2 biến", async (t) => {
  let capturedHeaders: Record<string, string> | undefined;
  t.mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) => {
    capturedHeaders = init?.headers as Record<string, string>;
    return jsonResponse({ ok: true });
  });

  await pushKuma("https://kuma.example/api/push/token", "client-id-123", "client-secret-456");

  assert.equal(capturedHeaders?.["CF-Access-Client-Id"], "client-id-123");
  assert.equal(capturedHeaders?.["CF-Access-Client-Secret"], "client-secret-456");
});

test("pushKuma — KHÔNG gắn header nếu chỉ có 1 trong 2 biến (tránh gửi nửa credential)", async (t) => {
  let capturedHeaders: Record<string, string> | undefined;
  t.mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) => {
    capturedHeaders = init?.headers as Record<string, string>;
    return jsonResponse({ ok: true });
  });

  await pushKuma("https://kuma.example/api/push/token", "only-id", undefined);
  assert.deepEqual(capturedHeaders, {});

  await pushKuma("https://kuma.example/api/push/token", undefined, "only-secret");
  assert.deepEqual(capturedHeaders, {});
});

test("pushKuma — ném lỗi khi HTTP status không phải 2xx", async (t) => {
  t.mock.method(globalThis, "fetch", async () => jsonResponse({ ok: false }, 500));

  await assert.rejects(() => pushKuma("https://kuma.example/api/push/token"), /trả 500/);
});

test('pushKuma — ném lỗi khi 200 nhưng body là HTML (bẫy Cloudflare Access "200 giả", KNOWN_ISSUES.md 2026-08-22)', async (t) => {
  t.mock.method(globalThis, "fetch", async () => htmlResponse(200));

  await assert.rejects(() => pushKuma("https://kuma.example/api/push/token"), /không phải JSON hợp lệ/);
});

test('pushKuma — ném lỗi khi JSON hợp lệ nhưng "ok" không phải true', async (t) => {
  t.mock.method(globalThis, "fetch", async () => jsonResponse({ ok: false, msg: "invalid token" }));

  await assert.rejects(
    () => pushKuma("https://kuma.example/api/push/token"),
    /"ok" không phải true/,
  );
});

test('pushKuma — ném lỗi khi JSON hợp lệ nhưng thiếu field "ok"', async (t) => {
  t.mock.method(globalThis, "fetch", async () => jsonResponse({ msg: "unexpected shape" }));

  await assert.rejects(
    () => pushKuma("https://kuma.example/api/push/token"),
    /"ok" không phải true/,
  );
});
