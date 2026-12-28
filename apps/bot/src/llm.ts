import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import { createGoogleGenerativeAI } from "@ai-sdk/google";

// Đổi "não" của agent chỉ bằng biến môi trường LLM_PROVIDER/LLM_MODEL —
// logic tool-calling ở agent.ts và tools/ không cần sửa gì khi đổi.
export function getModel() {
  const provider = process.env.LLM_PROVIDER ?? "anthropic";

  if (provider === "anthropic") {
    const anthropic = createAnthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
    return anthropic(process.env.LLM_MODEL ?? "claude-sonnet-4-5");
  }
  if (provider === "openai") {
    const openai = createOpenAI({ apiKey: process.env.OPENAI_API_KEY });
    return openai(process.env.LLM_MODEL ?? "gpt-4o");
  }
  if (provider === "google") {
    const google = createGoogleGenerativeAI({ apiKey: process.env.GOOGLE_API_KEY });
    return google(process.env.LLM_MODEL ?? "gemini-2.0-flash");
  }
  throw new Error(`LLM_PROVIDER không hỗ trợ: ${provider} (chỉ 'anthropic' | 'openai' | 'google')`);
}
