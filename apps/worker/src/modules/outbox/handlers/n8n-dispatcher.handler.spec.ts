import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyError } from "../../../runtime/retry.js";
import type { OutboxClaimedItem } from "../outbox.types.js";
import { N8nHttpError, dispatchToN8n } from "./n8n-dispatcher.handler.js";

function makeItem(over: Partial<OutboxClaimedItem> = {}): OutboxClaimedItem {
  return {
    id: 1,
    attempts: 0,
    correlation_id: "corr-1",
    event_id: "11111111-1111-1111-1111-111111111111",
    event_type: "order.paid",
    aggregate_type: "order",
    aggregate_id: "42",
    payload_json: { foo: "bar" },
    schema_version: 1,
    occurred_at: new Date("2026-01-01T00:00:00.000Z"),
    max_attempts: 5,
    ...over,
  };
}

const deps = { webhookUrl: "https://n8n.example.test/webhook/hnca", sharedSecret: "a".repeat(32), timeoutMs: 3_000 };

function fakeResponse(status: number, ok: boolean, bodyText = ""): Response {
  return {
    ok,
    status,
    text: async () => bodyText,
  } as unknown as Response;
}

test("2xx -> resolve, không throw", async () => {
  let capturedInit: RequestInit | undefined;
  const fetchFn = (async (_url: string, init?: RequestInit) => {
    capturedInit = init;
    return fakeResponse(200, true);
  }) as typeof fetch;

  await dispatchToN8n(makeItem(), { ...deps, fetchFn });

  assert.ok(capturedInit);
  assert.equal(capturedInit!.method, "POST");
  const headers = capturedInit!.headers as Record<string, string>;
  assert.ok(headers["X-HNCA-Signature"]?.startsWith("sha256="));
  assert.ok(headers["X-HNCA-Timestamp"]);
});

test("4xx khác 408/429 -> throw N8nHttpError, classifyError() coi là terminal", async () => {
  const fetchFn = (async () => fakeResponse(400, false, "payload sai định dạng")) as typeof fetch;

  await assert.rejects(dispatchToN8n(makeItem(), { ...deps, fetchFn }), (err: unknown) => {
    assert.ok(err instanceof N8nHttpError);
    assert.equal(err.status, 400);
    assert.equal(classifyError(err), "terminal");
    return true;
  });
});

for (const status of [408, 429, 500, 502, 503]) {
  test(`HTTP ${status} -> throw N8nHttpError, classifyError() coi là retryable`, async () => {
    const fetchFn = (async () => fakeResponse(status, false, "lỗi tạm thời")) as typeof fetch;

    await assert.rejects(dispatchToN8n(makeItem(), { ...deps, fetchFn }), (err: unknown) => {
      assert.ok(err instanceof N8nHttpError);
      assert.equal(err.status, status);
      assert.equal(classifyError(err), "retryable");
      return true;
    });
  });
}

test("timeout (AbortSignal hết hạn) -> throw lỗi mạng, classifyError() coi là retryable", async () => {
  const fetchFn = (async () => {
    const abortErr = new Error("The operation was aborted");
    abortErr.name = "AbortError";
    throw abortErr;
  }) as typeof fetch;

  await assert.rejects(dispatchToN8n(makeItem(), { ...deps, fetchFn }), (err: unknown) => {
    assert.ok(err instanceof Error);
    assert.equal((err as Error).name, "AbortError");
    assert.equal(classifyError(err), "retryable");
    return true;
  });
});

test("lỗi mạng thật (ECONNREFUSED) -> rethrow nguyên vẹn, classifyError() coi là retryable", async () => {
  const fetchFn = (async () => {
    throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
  }) as typeof fetch;

  await assert.rejects(dispatchToN8n(makeItem(), { ...deps, fetchFn }), (err: unknown) => {
    assert.equal((err as { code?: string }).code, "ECONNREFUSED");
    assert.equal(classifyError(err), "retryable");
    return true;
  });
});

test("body ký ĐÚNG 1 lần — chữ ký khớp verify lại thủ công từ chính rawBody đã gửi", async () => {
  let sentBody = "";
  let sentSignature = "";
  let sentTimestamp = "";
  const fetchFn = (async (_url: string, init?: RequestInit) => {
    sentBody = init!.body as string;
    const headers = init!.headers as Record<string, string>;
    sentSignature = headers["X-HNCA-Signature"]!;
    sentTimestamp = headers["X-HNCA-Timestamp"]!;
    return fakeResponse(200, true);
  }) as typeof fetch;

  await dispatchToN8n(makeItem(), { ...deps, fetchFn });

  const { signN8nRequest } = await import("./hmac.js");
  const expectedSignature = signN8nRequest(sentTimestamp, sentBody, deps.sharedSecret);
  assert.equal(sentSignature, expectedSignature);

  // rawBody phải chứa payload_json nguyên văn (§0.4 — worker không lọc field).
  const parsed = JSON.parse(sentBody);
  assert.deepEqual(parsed.data, { foo: "bar" });
  assert.equal(parsed.event_id, "11111111-1111-1111-1111-111111111111");
});

test("envelope KHÔNG lọc/redact payload_json — gửi nguyên văn (§0.4)", async () => {
  let sentBody = "";
  const fetchFn = (async (_url: string, init?: RequestInit) => {
    sentBody = init!.body as string;
    return fakeResponse(200, true);
  }) as typeof fetch;

  const sensitiveLookingPayload = { note: "chứa field bất kỳ, worker không tự parse/lọc" };
  await dispatchToN8n(makeItem({ payload_json: sensitiveLookingPayload }), { ...deps, fetchFn });

  const parsed = JSON.parse(sentBody);
  assert.deepEqual(parsed.data, sensitiveLookingPayload);
});
