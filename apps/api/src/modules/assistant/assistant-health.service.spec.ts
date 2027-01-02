import { ServiceUnavailableException } from "@nestjs/common";
import { APICallError } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { AssistantHealthController } from "./assistant-health.controller";
import {
  AssistantHealthService,
  LOI_MAX_CHARS,
  MODEL_PROBE_EVERY_MS,
  MODEL_PROBE_RETRY_AFTER_FAILURE_MS,
  UPSTREAM_ERROR_WINDOW_MS,
} from "./assistant-health.service";
import type { AssistantUsageRepository } from "./assistant-usage.repository";

/**
 * Model là `MockLanguageModelV4` của chính SDK, nên lời gọi thử đi qua `generateText` thật; chỉ phần
 * trả lời của Gemini là giả. Repository giả chỉ trả số đếm; câu đếm thật được kiểm ở
 * `assistant-usage.integration.spec.ts`.
 */

function okResult() {
  return {
    content: [{ type: "text" as const, text: "ok" }],
    finishReason: { unified: "stop" as const, raw: undefined },
    usage: {
      inputTokens: { total: 5, noCache: 5, cacheRead: undefined, cacheWrite: undefined },
      outputTokens: { total: 1, text: 1, reasoning: undefined },
    },
    warnings: [],
  };
}

function httpError(statusCode: number): APICallError {
  return new APICallError({ message: "upstream", url: "https://gemini.test", requestBodyValues: {}, statusCode });
}

function setup(options: { answers?: Array<"ok" | number>; errors?: number; configured?: boolean } = {}) {
  const answers = [...(options.answers ?? [])];
  let nowMs = Date.parse("2026-12-02T10:00:00.000Z");
  const model = new MockLanguageModelV4({
    doGenerate: async () => {
      const next = answers.shift() ?? "ok";
      if (next !== "ok") throw httpError(next);
      return okResult();
    },
  });
  const since: Date[] = [];
  let errors = options.errors ?? 0;
  const usage = {
    countUpstreamErrorsSince: jest.fn(async (date: Date) => {
      since.push(date);
      return errors;
    }),
  } as unknown as AssistantUsageRepository;
  const service = new AssistantHealthService(options.configured === false ? undefined : model, usage, () => nowMs);
  return {
    service,
    model,
    since,
    advance: (ms: number) => {
      nowMs += ms;
    },
    setErrors: (n: number) => {
      errors = n;
    },
    nowMs: () => nowMs,
  };
}

describe("AssistantHealthService", () => {
  it("model trả lời, không câu lỗi ⇒ khoẻ; trong một giờ không gọi thử lại", async () => {
    const t = setup();
    const first = await t.service.check();
    expect(first).toMatchObject({ assistant_healthy: true, model_ok: true, model_reason: "ok", upstream_errors_30m: 0 });
    expect(first.model_checked_at).toBe("2026-12-02T10:00:00.000Z");
    expect(t.model.doGenerateCalls).toHaveLength(1);

    t.advance(MODEL_PROBE_EVERY_MS - 1);
    await t.service.check();
    expect(t.model.doGenerateCalls).toHaveLength(1);

    t.advance(1);
    await t.service.check();
    expect(t.model.doGenerateCalls).toHaveLength(2);
  });

  it("một lần hỏng lẻ chưa báo; hỏng lần hai sau 5 phút thì báo; trả lời lại thì hồi", async () => {
    const t = setup({ answers: [503, 403, "ok"] });

    const once = await t.service.check();
    expect(once).toMatchObject({ assistant_healthy: true, model_ok: true, model_reason: "error_5xx", model_consecutive_failures: 1 });

    t.advance(MODEL_PROBE_RETRY_AFTER_FAILURE_MS - 1);
    await t.service.check();
    expect(t.model.doGenerateCalls).toHaveLength(1);

    t.advance(1);
    const twice = await t.service.check();
    expect(twice).toMatchObject({ assistant_healthy: false, model_ok: false, model_reason: "error_4xx", model_consecutive_failures: 2 });

    t.advance(MODEL_PROBE_RETRY_AFTER_FAILURE_MS);
    const back = await t.service.check();
    expect(back).toMatchObject({ assistant_healthy: true, model_ok: true, model_reason: "ok", model_consecutive_failures: 0 });
    expect(t.model.doGenerateCalls).toHaveLength(3);
  });

  it("từ 2 câu lỗi trong 30 phút thì báo, đếm từ đúng mốc now − 30 phút", async () => {
    const t = setup({ errors: 1 });
    expect(await t.service.check()).toMatchObject({ assistant_healthy: true, upstream_errors_30m: 1 });
    expect(t.since[0].getTime()).toBe(t.nowMs() - UPSTREAM_ERROR_WINDOW_MS);

    t.setErrors(2);
    expect(await t.service.check()).toMatchObject({ assistant_healthy: false, model_ok: true, upstream_errors_30m: 2 });
  });

  it("chưa cấu hình model chính ⇒ không khoẻ, vẫn đếm câu lỗi", async () => {
    const t = setup({ configured: false });
    const report = await t.service.check();
    expect(report).toMatchObject({ assistant_healthy: false, model_ok: false, model_reason: "not_configured", model_checked_at: null });
    expect(t.since).toHaveLength(1);
  });

  /** Đúng phép cắt của Kuma 2.5 (`server/model/monitor.js`): quá 50 ký tự thì giữ 47 ký tự đầu. */
  const tinKuma = (report: unknown) => {
    const data = JSON.stringify(report);
    return data.length > 50 ? `${data.substring(0, 47)}...` : data;
  };

  it.each([
    [403, "Google chặn: xem thanh toán/khoá Gemini"],
    [401, "Google chặn: xem thanh toán/khoá Gemini"],
    [404, "Gemini từ chối: xem khoá, tên model"],
    [429, "Gemini hết hạn mức"],
    [503, "Gemini sập hoặc quá chậm, chờ Google"],
  ])("Gemini trả %i hai lần ⇒ tin Telegram của Kuma chứa trọn câu nguyên nhân", async (status, loi) => {
    const t = setup({ answers: [status, status] });
    expect((await t.service.check()).loi).toBeNull();
    t.advance(MODEL_PROBE_RETRY_AFTER_FAILURE_MS);
    const report = await t.service.check();
    expect(report.loi).toBe(loi);
    expect(loi.length).toBeLessThanOrEqual(LOI_MAX_CHARS);
    expect(tinKuma(report)).toContain(loi);
  });

  it("chưa cấu hình và nhiều câu hỏi lỗi cũng ra câu đọc được, không bị cắt", async () => {
    const chua = await setup({ configured: false }).service.check();
    expect(tinKuma(chua)).toContain("Chưa cấu hình khoá Gemini");
    const nhieu = await setup({ errors: 99999 }).service.check();
    expect(tinKuma(nhieu)).toContain("99999 câu hỏi lỗi/30 phút, xem log");
  });

  it("model hồi lại thì `loi` về null", async () => {
    const t = setup({ answers: [403, 403, "ok"] });
    await t.service.check();
    t.advance(MODEL_PROBE_RETRY_AFTER_FAILURE_MS);
    await t.service.check();
    t.advance(MODEL_PROBE_RETRY_AFTER_FAILURE_MS);
    expect(await t.service.check()).toMatchObject({ loi: null, assistant_healthy: true });
  });

  it("nhiều request cùng lúc chỉ tạo một lời gọi thử", async () => {
    const t = setup();
    await Promise.all([t.service.check(), t.service.check(), t.service.check()]);
    expect(t.model.doGenerateCalls).toHaveLength(1);
  });
});

describe("AssistantHealthController", () => {
  it("không đọc được DB ⇒ 503, không trả số bịa", async () => {
    const service = { check: jest.fn().mockRejectedValue(new Error("db down")) } as unknown as AssistantHealthService;
    await expect(new AssistantHealthController(service).assistant()).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
