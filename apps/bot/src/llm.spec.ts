import { test } from "node:test";
import assert from "node:assert/strict";
import { getModel } from "./llm.js";

/**
 * Test cho `llm.ts` (`getModel`) — file gap-closure ưu tiên 🟡 trung bình
 * trong `10. SPEC-testing.md §7` (không có ID acceptance riêng — đây là nơi
 * chọn provider Claude/OpenAI/Gemini theo `LLM_PROVIDER`, cần test
 * fallback/lỗi provider vì đổi "não" agent chỉ qua env, không đổi code).
 *
 * Xác nhận qua đọc trực tiếp `.d.ts`/`.mjs` đã cài trong
 * `node_modules/.pnpm/@ai-sdk+*` (KHÔNG chạy được thật trong sandbox này —
 * disk sandbox 100% đầy, xem `KNOWN_ISSUES.md`): `LanguageModelV4.modelId`
 * (`@ai-sdk/provider`) LUÔN là chính giá trị `modelId` truyền vào lúc gọi
 * `anthropic(modelId)`/`openai(modelId)`/`google(modelId)` — dùng field này
 * để assert thay vì `.provider` (string nội bộ đổi theo nhánh
 * chat/messages/responses giữa các version SDK, dễ vỡ hơn).
 *
 * Không mock `createAnthropic`/`createOpenAI`/`createGoogleGenerativeAI` —
 * xác nhận (cùng kết luận `agent.spec.ts` đã ghi) các hàm này KHÔNG
 * đọc/validate API key ngay lúc gọi (lazy qua closure `getHeaders`, chỉ
 * chạm lúc có request mạng thật) nên an toàn chạy không cần key thật/mock.
 *
 * Mỗi test tự lưu/khôi phục 3 biến env liên quan (`LLM_PROVIDER`/
 * `LLM_MODEL`/`*_API_KEY` không cần đụng vì không được đọc eager) qua
 * `t.after` — tránh rò rỉ state giữa các test chạy cùng process
 * (`node --test` chạy mọi file trong 1 process theo mặc định).
 */

function withEnv(t: import("node:test").TestContext, vars: Record<string, string | undefined>) {
  const prev: Record<string, string | undefined> = {};
  for (const key of Object.keys(vars)) {
    prev[key] = process.env[key];
    if (vars[key] === undefined) delete process.env[key];
    else process.env[key] = vars[key];
  }
  t.after(() => {
    for (const key of Object.keys(prev)) {
      if (prev[key] === undefined) delete process.env[key];
      else process.env[key] = prev[key];
    }
  });
}

test("LLM-01: không set LLM_PROVIDER -> mặc định anthropic, modelId mặc định claude-sonnet-4-5", (t) => {
  withEnv(t, { LLM_PROVIDER: undefined, LLM_MODEL: undefined });
  const model = getModel() as unknown as { modelId: string };
  assert.equal(model.modelId, "claude-sonnet-4-5");
});

test("LLM-02: LLM_PROVIDER=openai không set LLM_MODEL -> modelId mặc định gpt-4o", (t) => {
  withEnv(t, { LLM_PROVIDER: "openai", LLM_MODEL: undefined });
  const model = getModel() as unknown as { modelId: string };
  assert.equal(model.modelId, "gpt-4o");
});

test("LLM-03: LLM_PROVIDER=google không set LLM_MODEL -> modelId mặc định gemini-2.0-flash", (t) => {
  withEnv(t, { LLM_PROVIDER: "google", LLM_MODEL: undefined });
  const model = getModel() as unknown as { modelId: string };
  assert.equal(model.modelId, "gemini-2.0-flash");
});

test("LLM-04: LLM_MODEL set -> override đúng modelId, bất kể provider nào (test với anthropic)", (t) => {
  withEnv(t, { LLM_PROVIDER: "anthropic", LLM_MODEL: "claude-opus-4-1" });
  const model = getModel() as unknown as { modelId: string };
  assert.equal(model.modelId, "claude-opus-4-1");
});

test("LLM-05: LLM_PROVIDER không thuộc 'anthropic'|'openai'|'google' -> ném lỗi rõ ràng, không fallback âm thầm", (t) => {
  withEnv(t, { LLM_PROVIDER: "mistral" });
  assert.throws(() => getModel(), /LLM_PROVIDER không hỗ trợ: mistral/);
});
