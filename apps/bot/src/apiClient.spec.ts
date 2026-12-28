import { test } from "node:test";
import assert from "node:assert/strict";
import { apiCall, ApiError, type BotActorContext } from "./apiClient.js";

/**
 * Test cho `apiClient.ts` (`apiCall`) — VIẾT LẠI HOÀN TOÀN sau PLAN-bot-gateway-reconnect.md
 * §3.1: chữ ký đổi từ `apiCall<T>(path, opts?)` sang `apiCall<T>(path, actorCtx, opts?)`,
 * header envelope đổi hẳn (§0.2), lỗi giờ là `ApiError` có `.code`/`.status` tách riêng
 * thay vì `Error` nhét chuỗi thô.
 *
 * `BASE`/`KEY` vẫn là `const` cấp module, đọc `process.env` MỘT LẦN lúc import — mọi
 * assertion đối chiếu với `process.env.HNCA_API_URL ?? "http://localhost:3001"` đọc TẠI
 * THỜI ĐIỂM TEST CHẠY, cùng convention các spec khác trong file này.
 */

const BASE_URL = process.env.HNCA_API_URL ?? "http://localhost:3001";
const API_KEY = process.env.HNCA_API_KEY ?? "";
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function makeActorCtx(overrides: Partial<BotActorContext> = {}): BotActorContext {
  return {
    telegramUserId: 111,
    telegramChatId: 222,
    telegramUpdateId: 333,
    messageThreadId: 0,
    correlationId: "11111111-1111-4111-8111-111111111111",
    ...overrides,
  };
}

test("APICLIENT-01: gọi đúng URL = BASE + path, header envelope đầy đủ (X-Service-Key, 4 X-Bot-Actor-*, Idempotency-Key UUIDv4, X-Correlation-ID)", async (t) => {
  let capturedUrl: string | undefined;
  let capturedInit: RequestInit | undefined;
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    capturedUrl = url;
    capturedInit = init;
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });

  const actorCtx = makeActorCtx();
  await apiCall("/v1/bot/students/upcoming-sessions", actorCtx, { method: "GET" });

  assert.equal(capturedUrl, `${BASE_URL}/v1/bot/students/upcoming-sessions`);
  const headers = capturedInit?.headers as Record<string, string>;
  assert.equal(headers["Content-Type"], "application/json");
  assert.equal(headers["X-Service-Key"], API_KEY);
  assert.equal(headers["X-Bot-Actor-Telegram-User-Id"], "111");
  assert.equal(headers["X-Bot-Actor-Telegram-Chat-Id"], "222");
  assert.equal(headers["X-Bot-Actor-Telegram-Update-Id"], "333");
  assert.equal(headers["X-Bot-Actor-Message-Thread-Id"], "0");
  assert.equal(headers["X-Correlation-ID"], actorCtx.correlationId);
  assert.match(headers["Idempotency-Key"], UUID_V4);
});

test("APICLIENT-02: opts.query build đúng URLSearchParams, bỏ qua field undefined", async (t) => {
  let capturedUrl: string | undefined;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    capturedUrl = url;
    return new Response(JSON.stringify({}), { status: 200 });
  });

  await apiCall("/v1/bot/assignments/open", makeActorCtx(), {
    query: { cohort_id: 42, limit: undefined },
  });

  assert.equal(capturedUrl, `${BASE_URL}/v1/bot/assignments/open?cohort_id=42`);
});

test("APICLIENT-03: opts.headers tuỳ chỉnh GHI ĐÈ header mặc định cùng tên", async (t) => {
  let capturedInit: RequestInit | undefined;
  t.mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) => {
    capturedInit = init;
    return new Response(JSON.stringify({}), { status: 200 });
  });

  await apiCall("/v1/bot/x", makeActorCtx(), { headers: { "X-Service-Key": "override-key" } });

  const headers = capturedInit?.headers as Record<string, string>;
  assert.equal(headers["X-Service-Key"], "override-key");
});

test("APICLIENT-04: Idempotency-Key ỔN ĐỊNH cho CÙNG idempotencyKey logic trong TTL — không random mới mỗi lần gọi", async (t) => {
  const captured: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) => {
    captured.push((init?.headers as Record<string, string>)["Idempotency-Key"]);
    return new Response(JSON.stringify({}), { status: 200 });
  });

  const actorCtx = makeActorCtx();
  await apiCall("/v1/bot/escalations", actorCtx, { method: "POST", idempotencyKey: "logical-key-A" });
  await apiCall("/v1/bot/escalations", actorCtx, { method: "POST", idempotencyKey: "logical-key-A" });
  await apiCall("/v1/bot/escalations", actorCtx, { method: "POST", idempotencyKey: "logical-key-B" });

  assert.equal(captured[0], captured[1], "cùng logical key -> cùng UUID");
  assert.notEqual(captured[0], captured[2], "khoá khác -> UUID khác");
});

test("APICLIENT-05: response không ok, body JSON hợp lệ -> ném ApiError với .code/.status/.details/.correlationId đúng từ error.*", async (t) => {
  t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(
        JSON.stringify({
          success: false,
          error: {
            code: "CONTEXT_FORBIDDEN",
            message: "Telegram context không được phép cho route này.",
            details: { foo: "bar" },
            correlation_id: "cid-123",
          },
        }),
        { status: 403, headers: { "content-type": "application/json" } },
      ),
  );

  await assert.rejects(
    async () => apiCall("/v1/bot/assignments/open", makeActorCtx()),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.code, "CONTEXT_FORBIDDEN");
      assert.equal(err.status, 403);
      assert.deepEqual(err.details, { foo: "bar" });
      assert.equal(err.correlationId, "cid-123");
      return true;
    },
  );
});

test("APICLIENT-06: response không ok, body KHÔNG phải JSON -> ném ApiError với code UNKNOWN_ERROR, không crash lúc parse", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response("plain text lỗi", { status: 500 }));

  await assert.rejects(
    async () => apiCall("/v1/bot/x", makeActorCtx()),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.code, "UNKNOWN_ERROR");
      assert.equal(err.status, 500);
      return true;
    },
  );
});

test("APICLIENT-07: response ok -> trả về đúng JSON đã parse, không bọc/biến dạng thêm", async (t) => {
  const payload = { sessions: [{ cohort_session_id: 1, title: "Buổi 3" }] };
  t.mock.method(globalThis, "fetch", async () =>
    new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );

  const result = await apiCall("/v1/bot/students/upcoming-sessions", makeActorCtx());

  assert.deepEqual(result, payload);
});
