import { test } from "node:test";
import assert from "node:assert/strict";
import { pushKuma, startHeartbeat } from "./heartbeat.js";

/**
 * `pushKuma()` — copy y hệt hợp đồng test của `apps/bot/src/heartbeat.ts`
 * (cùng logic, cùng bẫy "200 giả" Cloudflare Access, KNOWN_ISSUES.md
 * 2026-08-22). `startHeartbeat()` — hành vi đặc thù worker: check DB
 * (`assertConnected`) + cờ poller healthy TRƯỚC khi push, không phải chỉ
 * Telegram/hnca-api như bot.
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

function noopLogger() {
  return {
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
    // Pino Logger có nhiều field khác — chỉ cần đủ method heartbeat.ts thật sự gọi.
  } as unknown as import("pino").Logger;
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

  await assert.rejects(() => pushKuma("https://kuma.example/api/push/token"), /"ok" không phải true/);
});

// --- startHeartbeat() ------------------------------------------------------

test("startHeartbeat — KUMA_PUSH_URL vắng mặt -> trả undefined, không dựng interval", () => {
  const warnCalls: unknown[] = [];
  const logger = { ...noopLogger(), warn: (...args: unknown[]) => warnCalls.push(args) } as unknown as import("pino").Logger;

  const stop = startHeartbeat({} as never, () => true, {}, logger);

  assert.equal(stop, undefined);
  assert.equal(warnCalls.length, 1);
});

test("startHeartbeat — poller unhealthy -> KHÔNG gọi fetch (không push)", async (t) => {
  let fetchCalled = false;
  t.mock.method(globalThis, "fetch", async () => {
    fetchCalled = true;
    return jsonResponse({ ok: true });
  });

  const fakePool = { query: async () => ({ rows: [] }) } as unknown as import("pg").Pool;
  const stop = startHeartbeat(
    fakePool,
    () => false, // poller unhealthy
    { kumaPushUrl: "https://kuma.example/api/push/token", intervalMs: 999_999 },
    noopLogger(),
  );

  // tick() đầu chạy async ngay trong startHeartbeat() (void tick()) — đợi 1 microtask/macrotask.
  await new Promise((resolve) => setTimeout(resolve, 10));

  assert.equal(fetchCalled, false);
  stop?.();
});

// --- vế cron (thêm 2026-08-31) ---------------------------------------------
// Trước đợt này heartbeat CHỈ soi 2 poller, nên 4 cron ngưng tick vẫn cho ra
// Kuma xanh. Hai test dưới chấm đúng lằn ranh đó.

test("startHeartbeat — cron đứng hình -> KHÔNG push, dù DB ok và poller ok", async (t) => {
  let fetchCalled = false;
  t.mock.method(globalThis, "fetch", async () => {
    fetchCalled = true;
    return jsonResponse({ ok: true });
  });
  const errorCalls: unknown[] = [];
  const logger = {
    ...noopLogger(),
    error: (...args: unknown[]) => errorCalls.push(args),
  } as unknown as import("pino").Logger;

  const fakePool = { query: async () => ({ rows: [] }) } as unknown as import("pg").Pool;
  const stop = startHeartbeat(
    fakePool,
    () => true, // poller HEALTHY — đây là điểm mấu chốt: trước đợt này là đủ để push
    { kumaPushUrl: "https://kuma.example/api/push/token", intervalMs: 999_999 },
    logger,
    () => ({ ok: false, stale: [{ name: "outbox_lease_reclaim", staleMs: 900_001, thresholdMs: 900_000 }], failing: [] }),
  );
  // `t.after` chứ không phải `stop?.()` ở cuối test: assertion bên dưới ném
  // thì dòng cuối không bao giờ chạy, `setInterval` không được dọn, và
  // node:test TREO thay vì báo fail. Đã gặp thật lúc chạy mutation test cho
  // chính bộ test này — một test fail phải fail cho NHÌN THẤY, không phải treo.
  t.after(() => stop?.());

  await new Promise((resolve) => setTimeout(resolve, 10));

  assert.equal(fetchCalled, false, "cron đứng hình phải chặn push — nếu không, Kuma xanh giả");
  assert.equal(errorCalls.length, 1);
  assert.match(JSON.stringify(errorCalls[0]), /outbox_lease_reclaim/, "log phải gọi đích danh job đứng hình");
});

test("startHeartbeat — cron ok -> vẫn push bình thường", async (t) => {
  let fetchCalled = false;
  t.mock.method(globalThis, "fetch", async () => {
    fetchCalled = true;
    return jsonResponse({ ok: true });
  });

  const fakePool = { query: async () => ({ rows: [] }) } as unknown as import("pg").Pool;
  const stop = startHeartbeat(
    fakePool,
    () => true,
    { kumaPushUrl: "https://kuma.example/api/push/token", intervalMs: 999_999 },
    noopLogger(),
    () => ({ ok: true, stale: [], failing: [] }),
  );

  await new Promise((resolve) => setTimeout(resolve, 10));

  assert.equal(fetchCalled, true);
  stop?.();
});

/**
 * Thêm 2026-09-09. Vế `failing` phải chặn push GIỐNG HỆT vế `stale` — nếu chỉ
 * thêm vào kiểu dữ liệu mà quên nối vào heartbeat thì `cron-liveness.spec.ts`
 * vẫn xanh hết trong khi Kuma vẫn xanh giả y như trước. Test này canh đúng
 * đoạn dây đó.
 */
test("startHeartbeat — cron LỖI LIÊN TIẾP (không đứng hình) cũng phải chặn push", async (t) => {
  let fetchCalled = false;
  t.mock.method(globalThis, "fetch", async () => {
    fetchCalled = true;
    return jsonResponse({ ok: true });
  });
  const errorCalls: unknown[][] = [];
  const logger = {
    info: () => {},
    warn: () => {},
    debug: () => {},
    error: (...args: unknown[]) => errorCalls.push(args),
  } as unknown as import("pino").Logger;

  const fakePool = { query: async () => ({ rows: [] }) } as unknown as import("pg").Pool;
  const stop = startHeartbeat(
    fakePool,
    () => true,
    { kumaPushUrl: "https://kuma.example/api/push/token", intervalMs: 999_999 },
    logger,
    // `stale` RỖNG — job vẫn tick đều. Đây đúng hình dạng sự cố 2026-09-09.
    () => ({ ok: false, stale: [], failing: [{ name: "session_release", failures: 3, limit: 3 }] }),
  );
  t.after(() => stop?.());

  await new Promise((resolve) => setTimeout(resolve, 10));

  assert.equal(fetchCalled, false, "job lỗi mọi nhịp phải chặn push — nếu không, Kuma xanh giả");
  assert.equal(errorCalls.length, 1);
  const logged = JSON.stringify(errorCalls[0]);
  assert.match(logged, /session_release/, "log phải gọi đích danh job đang lỗi");
  assert.match(logged, /restart không chữa được/, "log phải nói rõ restart vô ích — đó là việc người trực cần biết ngay");
});
