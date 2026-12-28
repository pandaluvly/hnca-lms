import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildKumaUpUrl, KumaPushError, pushKumaUp } from "./kuma-push.js";

function fakeFetch(res: Response, seen: { url?: string; headers?: Record<string, string> }): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    seen.url = String(input);
    seen.headers = init?.headers as Record<string, string>;
    return res;
  }) as typeof fetch;
}

describe("buildKumaUpUrl", () => {
  it("thêm status=up&msg=OK", () => {
    assert.equal(buildKumaUpUrl("https://kuma.example/api/push/abc"), "https://kuma.example/api/push/abc?status=up&msg=OK");
  });
  it("ghi đè tham số sẵn có trong URL dán vào", () => {
    assert.equal(
      buildKumaUpUrl("https://kuma.example/api/push/abc?status=down&msg=x&ping="),
      "https://kuma.example/api/push/abc?status=up&msg=OK&ping=",
    );
  });
});

describe("pushKumaUp", () => {
  it("gọi GET URL up, kèm header Cloudflare Access khi có đủ cặp", async () => {
    const seen: { url?: string; headers?: Record<string, string> } = {};
    await pushKumaUp("https://k/api/push/t", "id", "sec", fakeFetch(Response.json({ ok: true }), seen));
    assert.equal(seen.url, "https://k/api/push/t?status=up&msg=OK");
    assert.equal(seen.headers?.["CF-Access-Client-Id"], "id");
  });
  it("200 HTML (trang login Access) ⇒ body_not_json", async () => {
    await assert.rejects(
      pushKumaUp("https://k/p", undefined, undefined, fakeFetch(new Response("<html>", { status: 200 }), {})),
      (e: unknown) => e instanceof KumaPushError && e.reason === "body_not_json",
    );
  });
  it("JSON ok:false ⇒ body_not_ok", async () => {
    await assert.rejects(
      pushKumaUp("https://k/p", undefined, undefined, fakeFetch(Response.json({ ok: false }), {})),
      (e: unknown) => e instanceof KumaPushError && e.reason === "body_not_ok",
    );
  });
  it("HTTP 500 ⇒ http_status", async () => {
    await assert.rejects(
      pushKumaUp("https://k/p", undefined, undefined, fakeFetch(new Response("", { status: 500 }), {})),
      (e: unknown) => e instanceof KumaPushError && e.reason === "http_status",
    );
  });
});
