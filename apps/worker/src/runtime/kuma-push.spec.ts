import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { pushKumaStatus } from "./kuma-push.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

interface Seen {
  url: URL;
  headers: Record<string, string>;
}

function stubFetch(respond: () => Response): Seen[] {
  const seen: Seen[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({ url: new URL(String(input)), headers: (init?.headers ?? {}) as Record<string, string> });
    return respond();
  }) as typeof fetch;
  return seen;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

test("ghi đè status và msg thay vì thêm tham số trùng vào URL Kuma cấp sẵn", async () => {
  const seen = stubFetch(() => json({ ok: true }));
  await pushKumaStatus("https://status.example.test/api/push/TOKEN?status=up&msg=OK&ping=", {
    status: "down",
    msg: "purge_failed",
  });
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0]?.url.searchParams.getAll("status"), ["down"]);
  assert.deepEqual(seen[0]?.url.searchParams.getAll("msg"), ["purge_failed"]);
  assert.equal(seen[0]?.url.pathname, "/api/push/TOKEN");
});

test("gửi cặp CF Access khi có đủ cả hai, không gửi khi thiếu một", async () => {
  const seen = stubFetch(() => json({ ok: true }));
  await pushKumaStatus("https://s.test/api/push/T", { status: "up", msg: "x", cfAccessClientId: "id", cfAccessClientSecret: "sec" });
  await pushKumaStatus("https://s.test/api/push/T", { status: "up", msg: "x", cfAccessClientId: "id" });
  assert.deepEqual(seen[0]?.headers, { "CF-Access-Client-Id": "id", "CF-Access-Client-Secret": "sec" });
  assert.deepEqual(seen[1]?.headers, {});
});

test("HTTP lỗi, 200 không phải JSON (trang login Access) và ok khác true đều ném", async () => {
  stubFetch(() => json({ ok: true }, 502));
  await assert.rejects(pushKumaStatus("https://s.test/api/push/T", { status: "up", msg: "x" }), /502/);

  stubFetch(() => new Response("<html>login</html>", { status: 200, headers: { "Content-Type": "text/html" } }));
  await assert.rejects(pushKumaStatus("https://s.test/api/push/T", { status: "up", msg: "x" }), /không phải JSON/);

  stubFetch(() => json({ ok: false, msg: "Monitor not found" }));
  await assert.rejects(pushKumaStatus("https://s.test/api/push/T", { status: "up", msg: "x" }), /"ok" không phải true/);
});
