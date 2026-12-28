import { createServer, type Server } from "node:http";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { z } from "zod";
import { tool } from "ai";
import { AgyFallbackAssistantModel, classifyAgyFailure } from "./assistant-model.agy";
import { AnthropicAssistantModel } from "./assistant-model.anthropic";
import type { AssistantGenerateInput, AssistantGenerateResult } from "./assistant.types";

const input: AssistantGenerateInput = {
  systemPrompt: "system",
  messages: [{ role: "user", content: "question" }],
  maxSteps: 3,
  tools: {},
};

function result(text: string): AssistantGenerateResult {
  return { text, steps: 1, inputTokens: 1, outputTokens: 1, outcome: "ok" };
}

type FakeAgyResponse = { status: number; body: unknown; delayMs?: number } | { hang: true };

async function startFakeAgy(responder: (requestNumber: number, body: Record<string, unknown>) => FakeAgyResponse) {
  const requests: Array<{ headers: Record<string, string | string[] | undefined>; body: Record<string, unknown> }> = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    request.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      requests.push({ headers: request.headers, body });
      const next = responder(requests.length, body);
      if ("hang" in next) return;
      setTimeout(() => {
        response.writeHead(next.status, { "content-type": "application/json" });
        response.end(JSON.stringify(next.body));
      }, next.delayMs ?? 0);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return { server, requests, baseURL: `http://127.0.0.1:${port}/v1` };
}

function success(text = "agy reply") {
  return {
    id: "chatcmpl-test",
    object: "chat.completion",
    created: 1,
    model: "test-model",
    choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
    usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
  };
}

function makeRouter(baseURL: string, fallback = jest.fn().mockResolvedValue(result("claude reply")), options: { cap?: number; cooldownMs?: number; timeoutMs?: number; claim?: jest.Mock; useAgy?: boolean } = {}) {
  const languageModel = createOpenAICompatible({ baseURL, apiKey: "fake-agy-key", name: "agy" }).chatModel("fake-agy-model");
  const claude = { isAvailable: () => true, generate: fallback } as unknown as AnthropicAssistantModel;
  const agy = options.useAgy === false ? undefined : new AnthropicAssistantModel(languageModel, options.timeoutMs ?? 1000, 0);
  const daily = { claimSlot: options.claim ?? jest.fn().mockResolvedValue(true) };
  return {
    router: new AgyFallbackAssistantModel(
      claude,
      agy,
      daily as never,
      options.cap ?? 1000,
      options.cooldownMs ?? 300_000,
      55_000,
      options.timeoutMs ?? 35_000,
    ),
    fallback,
    daily,
  };
}

function makeDeadlineRouter(options: {
  agy: jest.Mock;
  claude: jest.Mock;
  monotonicNow: () => number;
  questionDeadlineMs?: number;
  agyTimeoutMs?: number;
}) {
  const agy = { isAvailable: () => true, generate: options.agy } as unknown as AnthropicAssistantModel;
  const claude = { isAvailable: () => true, generate: options.claude } as unknown as AnthropicAssistantModel;
  return new AgyFallbackAssistantModel(
    claude,
    agy,
    { claimSlot: jest.fn().mockResolvedValue(true) } as never,
    1000,
    300_000,
    options.questionDeadlineMs ?? 55_000,
    options.agyTimeoutMs ?? 35_000,
    () => new Date("2026-09-26T00:00:00.000Z"),
    options.monotonicNow,
  );
}

describe("AgyFallbackAssistantModel — OpenAI-compatible boundary", () => {
  let server: Server | undefined;

  afterEach(async () => {
    if (server) {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server?.close((error) => error ? reject(error) : resolve()));
    }
    server = undefined;
  });

  it("uses the real SDK against an OpenAI-compatible HTTP server below cap", async () => {
    const fake = await startFakeAgy(() => ({ status: 200, body: success() }));
    server = fake.server;
    const { router, fallback, daily } = makeRouter(fake.baseURL);

    await expect(router.generate(input)).resolves.toMatchObject({ text: "agy reply", provider: "agy", providerReason: "ok" });
    expect(fallback).not.toHaveBeenCalled();
    expect(daily.claimSlot).toHaveBeenCalledTimes(1);
    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0].headers.authorization).toBe("Bearer fake-agy-key");
    expect(fake.requests[0].body.model).toBe("fake-agy-model");
  });

  it("429 falls back once, opens cooldown, and does not retry agy", async () => {
    const fake = await startFakeAgy(() => ({ status: 429, body: { error: { message: "rate limited", type: "rate_limit_error" } } }));
    server = fake.server;
    const { router, fallback, daily } = makeRouter(fake.baseURL);

    await expect(router.generate(input)).resolves.toMatchObject({ text: "claude reply", provider: "claude", providerReason: "error_429" });
    await expect(router.generate(input)).resolves.toMatchObject({ provider: "claude", providerReason: "cooldown" });
    expect(fake.requests).toHaveLength(1);
    expect(fallback).toHaveBeenCalledTimes(2);
    expect(daily.claimSlot).toHaveBeenCalledTimes(1);
  });

  it("a full atomic daily counter sends the question directly to Claude without calling agy", async () => {
    const fake = await startFakeAgy(() => ({ status: 200, body: success() }));
    server = fake.server;
    const claim = jest.fn().mockResolvedValue(false);
    const { router, fallback } = makeRouter(fake.baseURL, jest.fn().mockResolvedValue(result("cap fallback")), { claim });

    await expect(router.generate(input)).resolves.toMatchObject({ text: "cap fallback", provider: "claude", providerReason: "cap" });
    expect(claim).toHaveBeenCalledTimes(1);
    expect(fake.requests).toHaveLength(0);
    expect(fallback).toHaveBeenCalledWith(input, expect.any(Number));
  });

  it("an unconfigured agy model never claims a daily slot and uses Claude", async () => {
    const fake = await startFakeAgy(() => ({ status: 200, body: success() }));
    server = fake.server;
    const { router, fallback, daily } = makeRouter(fake.baseURL, jest.fn().mockResolvedValue(result("claude only")), { useAgy: false });

    await expect(router.generate(input)).resolves.toMatchObject({ text: "claude only", provider: "claude", providerReason: "ok" });
    expect(daily.claimSlot).not.toHaveBeenCalled();
    expect(fake.requests).toHaveLength(0);
    expect(fallback).toHaveBeenCalledWith(input);
  });

  it("a daily counter error falls back to Claude instead of rejecting the question", async () => {
    const fake = await startFakeAgy(() => ({ status: 200, body: success() }));
    server = fake.server;
    const claim = jest.fn().mockRejectedValue(new Error("database unavailable"));
    const { router, fallback } = makeRouter(fake.baseURL, jest.fn().mockResolvedValue(result("counter fallback")), { claim });

    await expect(router.generate(input)).resolves.toMatchObject({ text: "counter fallback", provider: "claude", providerReason: "cap_error" });
    expect(fallback).toHaveBeenCalledWith(input, expect.any(Number));
    expect(fake.requests).toHaveLength(0);
  });

  it("a 5xx or timeout reruns the original question through Claude", async () => {
    const fake = await startFakeAgy((number) => number === 1
      ? { status: 503, body: { error: { message: "temporary", type: "server_error" } } }
      : { status: 200, body: success(), delayMs: 50 });
    server = fake.server;
    const first = makeRouter(fake.baseURL);
    await expect(first.router.generate(input)).resolves.toMatchObject({ provider: "claude", providerReason: "error_5xx" });

    const second = makeRouter(fake.baseURL, jest.fn().mockResolvedValue(result("timeout fallback")), { timeoutMs: 5 });
    await expect(second.router.generate(input)).resolves.toMatchObject({ text: "timeout fallback", provider: "claude", providerReason: "timeout" });
    expect(second.fallback).toHaveBeenCalledWith(input, expect.any(Number));
  });

  it("an agy 5xx reruns the unchanged image part through the Claude fallback", async () => {
    const fake = await startFakeAgy(() => ({ status: 503, body: { error: { message: "temporary", type: "server_error" } } }));
    server = fake.server;
    const { router, fallback } = makeRouter(fake.baseURL);
    const imageInput: AssistantGenerateInput = {
      ...input,
      messages: [{
        role: "user",
        content: [
          { type: "text", text: "xem ảnh này" },
          { type: "image", image: new Uint8Array([0x89, 0x50, 0x4e, 0x47]), mediaType: "image/png" },
        ],
      }],
    };

    await expect(router.generate(imageInput)).resolves.toMatchObject({ provider: "claude", providerReason: "error_5xx" });
    expect(fallback).toHaveBeenCalledWith(imageInput, expect.any(Number));
    // This is the real OpenAI-compatible HTTP boundary, not merely the Claude fallback input.
    // Mutation removing the image part before `agy.generate()` makes this assertion red.
    const agyBody = JSON.stringify(fake.requests[0]?.body);
    expect(agyBody).toContain("image_url");
    expect(agyBody).toContain("iVBORw==");
  });

  it("an agy failure after a read-only tool call reruns the whole original input through Claude", async () => {
    const fake = await startFakeAgy((number) => number === 1
      ? {
          status: 200,
          body: {
            id: "tool-call",
            object: "chat.completion",
            created: 1,
            model: "test-model",
            choices: [{ index: 0, message: { role: "assistant", content: null, tool_calls: [{ id: "call-1", type: "function", function: { name: "lookup", arguments: "{}" } }] }, finish_reason: "tool_calls" }],
          },
        }
      : { status: 503, body: { error: { message: "temporary", type: "server_error" } } });
    server = fake.server;
    const { router, fallback } = makeRouter(fake.baseURL);
    const tools = { lookup: tool({ inputSchema: z.object({}), execute: jest.fn().mockResolvedValue({ found: true }) }) };

    await expect(router.generate({ ...input, tools })).resolves.toMatchObject({ provider: "claude", providerReason: "error_5xx" });
    expect(fake.requests).toHaveLength(2);
    expect(fallback).toHaveBeenCalledWith({ ...input, tools }, expect.any(Number));
  });

  it("a hanging agy reserves 20 seconds for Claude inside the 55-second question deadline", async () => {
    let elapsedMs = 0;
    const agy = jest.fn().mockImplementation(async (_input: AssistantGenerateInput, timeoutMs: number) => {
      elapsedMs += timeoutMs;
      throw new DOMException("agy timed out", "TimeoutError");
    });
    const claude = jest.fn().mockResolvedValue(result("Claude before deadline"));
    const router = makeDeadlineRouter({ agy, claude, monotonicNow: () => elapsedMs });

    await expect(router.generate(input)).resolves.toMatchObject({ text: "Claude before deadline", provider: "claude", providerReason: "timeout" });
    expect(agy).toHaveBeenCalledWith(input, 35_000);
    expect(claude).toHaveBeenCalledWith(input, 20_000);
    expect(elapsedMs).toBeLessThan(55_000);
  });

  it("a 5xx after 30 seconds gives Claude exactly the remaining question budget", async () => {
    let elapsedMs = 0;
    const agy = jest.fn().mockImplementation(async () => {
      elapsedMs = 30_000;
      throw { statusCode: 503 };
    });
    const claude = jest.fn().mockResolvedValue(result("Claude fallback"));
    const router = makeDeadlineRouter({ agy, claude, monotonicNow: () => elapsedMs });

    await expect(router.generate(input)).resolves.toMatchObject({ text: "Claude fallback", provider: "claude", providerReason: "error_5xx" });
    expect(claude).toHaveBeenCalledWith(input, 25_000);
    expect(elapsedMs).toBeLessThan(55_000);
  });

  it("a real hanging OpenAI-compatible server aborts agy and leaves a short scaled deadline for Claude", async () => {
    const fake = await startFakeAgy(() => ({ hang: true }));
    server = fake.server;
    const deadlineMs = 3_000;
    const claude = jest.fn().mockResolvedValue(result("Claude after real abort"));
    const agyModel = new AnthropicAssistantModel(
      createOpenAICompatible({ baseURL: fake.baseURL, apiKey: "fake-agy-key", name: "agy" }).chatModel("fake-agy-model"),
      10_000,
      0,
    );
    const router = new AgyFallbackAssistantModel(
      { isAvailable: () => true, generate: claude } as unknown as AnthropicAssistantModel,
      agyModel,
      { claimSlot: jest.fn().mockResolvedValue(true) } as never,
      1000,
      300_000,
      deadlineMs,
      10_000,
    );
    const realFetch = globalThis.fetch;
    let sdkAbortEvents = 0;
    globalThis.fetch = ((resource: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      init?.signal?.addEventListener("abort", () => { sdkAbortEvents += 1; }, { once: true });
      return realFetch(resource, init);
    }) as typeof fetch;
    const startedAt = performance.now();

    try {
      await expect(router.generate(input)).resolves.toMatchObject({ text: "Claude after real abort", provider: "claude", providerReason: "timeout" });
    } finally {
      globalThis.fetch = realFetch;
    }

    expect(performance.now() - startedAt).toBeLessThan(deadlineMs);
    expect(fake.requests).toHaveLength(1);
    expect(sdkAbortEvents).toBe(1);
    expect(claude).toHaveBeenCalledWith(input, expect.any(Number));
  });

  it("a delayed real 503 from the OpenAI-compatible server still leaves the scaled deadline for Claude", async () => {
    const fake = await startFakeAgy(() => ({ status: 503, body: { error: { message: "temporary", type: "server_error" } }, delayMs: 300 }));
    server = fake.server;
    const deadlineMs = 3_000;
    const claude = jest.fn().mockResolvedValue(result("Claude after 503"));
    const agyModel = new AnthropicAssistantModel(
      createOpenAICompatible({ baseURL: fake.baseURL, apiKey: "fake-agy-key", name: "agy" }).chatModel("fake-agy-model"),
      10_000,
      0,
    );
    const router = new AgyFallbackAssistantModel(
      { isAvailable: () => true, generate: claude } as unknown as AnthropicAssistantModel,
      agyModel,
      { claimSlot: jest.fn().mockResolvedValue(true) } as never,
      1000,
      300_000,
      deadlineMs,
      10_000,
    );
    const startedAt = performance.now();

    await expect(router.generate(input)).resolves.toMatchObject({ text: "Claude after 503", provider: "claude", providerReason: "error_5xx" });

    expect(performance.now() - startedAt).toBeLessThan(deadlineMs);
    expect(fake.requests).toHaveLength(1);
    expect(claude).toHaveBeenCalledWith(input, expect.any(Number));
  });

  it("does not start Claude after the shared question deadline has elapsed", async () => {
    let elapsedMs = 0;
    const agy = jest.fn().mockImplementation(async () => {
      elapsedMs = 55_000;
      throw { statusCode: 503 };
    });
    const claude = jest.fn().mockResolvedValue(result("must not run"));
    const router = makeDeadlineRouter({ agy, claude, monotonicNow: () => elapsedMs });

    await expect(router.generate(input)).rejects.toMatchObject({ name: "TimeoutError" });
    expect(claude).not.toHaveBeenCalled();
  });

  it("agy stays available without an Anthropic key, but an agy failure then rejects for service-level upstream handling", async () => {
    const agy = jest.fn().mockRejectedValue({ statusCode: 503 });
    const claude = jest.fn().mockRejectedValue(new Error("AnthropicAssistantModel.generate() called while isAvailable() is false."));
    const unavailableClaude = { isAvailable: () => false, generate: claude } as unknown as AnthropicAssistantModel;
    const availableAgy = { isAvailable: () => true, generate: agy } as unknown as AnthropicAssistantModel;
    const router = new AgyFallbackAssistantModel(
      unavailableClaude,
      availableAgy,
      { claimSlot: jest.fn().mockResolvedValue(true) } as never,
      1000,
      300_000,
      55_000,
      35_000,
    );

    expect(router.isAvailable()).toBe(true);
    await expect(router.generate(input)).rejects.toThrow("isAvailable() is false");
  });

  it.each([
    ["429", { statusCode: 429 }, "error_429"],
    ["5xx", { statusCode: 503 }, "error_5xx"],
    ["4xx", { statusCode: 401 }, "error_4xx"],
    ["network", new Error("fetch failed: ECONNREFUSED"), "network"],
    ["timeout", new DOMException("request timed out", "TimeoutError"), "timeout"],
    ["unknown", new Error("unclassified upstream failure"), "unknown"],
  ] as const)("classifies %s failures without relabeling them as timeout", (_label, error, reason) => {
    expect(classifyAgyFailure(error)).toBe(reason);
  });
});
