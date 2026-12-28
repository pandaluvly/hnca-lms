import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { GeminiDocumentEmbeddingClient, GeminiEmbeddingError } from "./gemini-embedding.client.js";

const originalFetch = globalThis.fetch;
const client = new GeminiDocumentEmbeddingClient({ GEMINI_API_KEY: "test-key" });

async function embedError(fetchImpl: typeof fetch): Promise<GeminiEmbeddingError> {
  globalThis.fetch = fetchImpl;
  const err = await client.embedDocument("chữ").then(
    () => assert.fail("embedDocument phải ném lỗi"),
    (e: unknown) => e,
  );
  assert.ok(err instanceof GeminiEmbeddingError);
  assert.equal(err.name, "GeminiEmbeddingError");
  return err;
}

describe("GeminiDocumentEmbeddingClient: lỗi mang mã cố định", () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("HTTP không 2xx ⇒ code http_<status>", async () => {
    const err = await embedError(async () => new Response("{}", { status: 429 }));
    assert.equal(err.code, "http_429");
  });

  it("fetch ném lỗi ⇒ code network, lỗi gốc nằm ở cause", async () => {
    const cause = Object.assign(new TypeError("fetch failed"), { code: "ECONNRESET" });
    const err = await embedError(async () => {
      throw cause;
    });
    assert.equal(err.code, "network");
    assert.equal(err.cause, cause);
  });

  it("2xx nhưng thân không phải JSON ⇒ code invalid_json", async () => {
    const err = await embedError(async () => new Response("{\"embedding\":", { status: 200 }));
    assert.equal(err.code, "invalid_json");
    assert.ok(err.cause instanceof SyntaxError);
  });

  it("thiếu embedding.values ⇒ code missing_values", async () => {
    const err = await embedError(async () => new Response(JSON.stringify({ embedding: {} }), { status: 200 }));
    assert.equal(err.code, "missing_values");
  });
});
