import type { ConfigService } from "@nestjs/config";
import type { EnvConfig } from "../../common/config/env.schema";
import type { HncaException } from "../../common/exceptions/hnca.exception";
import { GeminiEmbeddingClient } from "./gemini-embedding.client";

function makeConfigService(): ConfigService<EnvConfig, true> {
  return {
    get: jest.fn().mockReturnValue("test-gemini-api-key"),
  } as unknown as ConfigService<EnvConfig, true>;
}

function makeFetchResponse(overrides: Partial<Response> & { jsonBody?: unknown } = {}): Response {
  const { jsonBody, ...rest } = overrides;
  return {
    ok: true,
    status: 200,
    json: jest.fn().mockResolvedValue(jsonBody ?? { embedding: { values: [0.1, 0.2, 0.3] } }),
    ...rest,
  } as unknown as Response;
}

describe("GeminiEmbeddingClient.embedQuery (§13 Q1 SPEC-rag — gemini-embedding-2 qua REST)", () => {
  let fetchMock: jest.Mock;

  beforeEach(() => {
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  it("gọi đúng URL model, API key ở header x-goog-api-key (KHÔNG ở query string), taskType RETRIEVAL_QUERY, trả values", async () => {
    fetchMock.mockResolvedValue(makeFetchResponse());
    const client = new GeminiEmbeddingClient(makeConfigService());

    const result = await client.embedQuery("prompt engineering là gì");

    expect(result).toEqual([0.1, 0.2, 0.3]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-2:embedContent",
    );
    expect(url).not.toContain("key=");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["x-goog-api-key"]).toBe(
      "test-gemini-api-key",
    );
    expect(JSON.parse(init.body as string)).toEqual({
      content: { parts: [{ text: "prompt engineering là gì" }] },
      taskType: "RETRIEVAL_QUERY",
    });
  });

  it("network error (fetch reject) -> INTERNAL_SERVER_ERROR", async () => {
    fetchMock.mockRejectedValue(new TypeError("network down"));
    const client = new GeminiEmbeddingClient(makeConfigService());

    await expect(client.embedQuery("q")).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    } as Partial<HncaException>);
  });

  it("HTTP !ok (vd 429/500 từ Gemini) -> INTERNAL_SERVER_ERROR, KHÔNG leak response body", async () => {
    fetchMock.mockResolvedValue(makeFetchResponse({ ok: false, status: 429 }));
    const client = new GeminiEmbeddingClient(makeConfigService());

    await expect(client.embedQuery("q")).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    } as Partial<HncaException>);
  });

  it("response thiếu embedding.values (rỗng hoặc undefined) -> INTERNAL_SERVER_ERROR", async () => {
    fetchMock.mockResolvedValue(makeFetchResponse({ jsonBody: { embedding: { values: [] } } }));
    const client = new GeminiEmbeddingClient(makeConfigService());

    await expect(client.embedQuery("q")).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    } as Partial<HncaException>);
  });
});
