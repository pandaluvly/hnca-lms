import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { pushKuma } from "./heartbeat.js";

/**
 * Bẫy "200 giả" của Cloudflare Access — KNOWN_ISSUES.md 2026-08-22.
 * Đây là test QUAN TRỌNG NHẤT của file: nếu nó xanh sai, monitor sẽ báo xanh
 * vĩnh viễn dù chưa từng chạm tới Kuma thật, và ta lại mất lưu lượng trong im lặng.
 */
describe("pushKuma — không được tin `res.ok` một mình", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  function stubFetch(impl: (url: URL | RequestInfo, init?: RequestInit) => Response) {
    const calls: URL[] = [];
    globalThis.fetch = (async (url: URL | RequestInfo, init?: RequestInit) => {
      calls.push(new URL(String(url)));
      return impl(url, init);
    }) as typeof fetch;
    return calls;
  }

  it("HTTP 200 + body HTML (trang login Access) => NÉM LỖI, không coi là push thành công", async () => {
    stubFetch(() => new Response("<html>Cloudflare Access login</html>", { status: 200 }));
    await assert.rejects(
      () => pushKuma("https://status.example.invalid/api/push/abc", { status: "up", msg: "OK" }),
      /khong phai JSON hop le/,
    );
  });

  it("HTTP 200 + JSON `{ok:false}` => NÉM LỖI", async () => {
    stubFetch(() => Response.json({ ok: false, msg: "bad token" }, { status: 200 }));
    await assert.rejects(
      () => pushKuma("https://status.example.invalid/api/push/abc", { status: "up", msg: "OK" }),
      /"ok" khong phai true/,
    );
  });

  it("HTTP 200 + JSON `{ok:true}` => thành công", async () => {
    stubFetch(() => Response.json({ ok: true }, { status: 200 }));
    await pushKuma("https://status.example.invalid/api/push/abc", { status: "up", msg: "OK" });
  });

  it("HTTP 500 => ném lỗi", async () => {
    stubFetch(() => new Response("boom", { status: 500 }));
    await assert.rejects(
      () => pushKuma("https://status.example.invalid/api/push/abc", { status: "up", msg: "OK" }),
      /tra 500/,
    );
  });

  it("status/msg GHI ĐÈ tham số có sẵn trong URL copy từ UI Kuma", async () => {
    const calls = stubFetch(() => Response.json({ ok: true }, { status: 200 }));
    await pushKuma("https://status.example.invalid/api/push/abc?status=up&msg=OK&ping=", {
      status: "down",
      msg: "PARSE FAIL: 3 lan lien tiep",
    });
    const sent = calls[0];
    assert.deepEqual(sent.searchParams.getAll("status"), ["down"], "không được có 2 tham số status");
    assert.equal(sent.searchParams.get("msg"), "PARSE FAIL: 3 lan lien tiep");
  });

  it("thiếu 1 trong 2 biến CF Access => KHÔNG gắn header nào (không gửi nửa credential)", async () => {
    let seen: Record<string, string> | undefined;
    globalThis.fetch = (async (_url: URL | RequestInfo, init?: RequestInit) => {
      seen = init?.headers as Record<string, string>;
      return Response.json({ ok: true }, { status: 200 });
    }) as typeof fetch;
    await pushKuma("https://status.example.invalid/api/push/abc", {
      status: "up",
      msg: "OK",
      cfAccessClientId: "chi-co-id",
    });
    assert.deepEqual(seen, {});
  });

  it("đủ 2 biến CF Access => gắn đúng 2 header", async () => {
    let seen: Record<string, string> | undefined;
    globalThis.fetch = (async (_url: URL | RequestInfo, init?: RequestInit) => {
      seen = init?.headers as Record<string, string>;
      return Response.json({ ok: true }, { status: 200 });
    }) as typeof fetch;
    await pushKuma("https://status.example.invalid/api/push/abc", {
      status: "up",
      msg: "OK",
      cfAccessClientId: "id",
      cfAccessClientSecret: "secret",
    });
    assert.equal(seen?.["CF-Access-Client-Id"], "id");
    assert.equal(seen?.["CF-Access-Client-Secret"], "secret");
  });
});
