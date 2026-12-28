import { APICallError } from "ai";
import { usageDayColumnValue } from "./assistant.constants";
import { AssistantAgyDailyRepository } from "./assistant-agy-daily.repository";
import { AnthropicAssistantModel } from "./assistant-model.anthropic";
import type {
  AssistantGenerateInput,
  AssistantGenerateResult,
  AssistantModel,
  AssistantProviderReason,
} from "./assistant.types";

const DEFAULT_QUESTION_DEADLINE_MS = 55_000;
const MIN_CLAUDE_FALLBACK_MS = 20_000;

/**
 * Production configuration never permits a deadline below the Claude reserve. A short direct
 * test seam scales the same split, so it can exercise a real AbortSignal without waiting 55s.
 */
function claudeFallbackReserveMs(questionDeadlineMs: number): number {
  if (questionDeadlineMs >= MIN_CLAUDE_FALLBACK_MS) return MIN_CLAUDE_FALLBACK_MS;
  return Math.ceil(questionDeadlineMs * MIN_CLAUDE_FALLBACK_MS / DEFAULT_QUESTION_DEADLINE_MS);
}

export class AgyFallbackAssistantModel implements AssistantModel {
  private cooldownUntilMs = 0;

  constructor(
    private readonly claude: AnthropicAssistantModel,
    private readonly agy: AnthropicAssistantModel | undefined,
    private readonly daily: AssistantAgyDailyRepository,
    private readonly dailyCap: number,
    private readonly cooldownMs: number,
    private readonly questionDeadlineMs = 55_000,
    private readonly agyTimeoutMs = 35_000,
    private readonly now: () => Date = () => new Date(),
    private readonly monotonicNow: () => number = () => Date.now(),
  ) {}

  isAvailable(): boolean {
    return this.agy?.isAvailable() || this.claude.isAvailable();
  }

  async generate(input: AssistantGenerateInput): Promise<AssistantGenerateResult> {
    if (!this.agy?.isAvailable()) return this.withProvider(this.claude.generate(input), "ok");

    const startedAt = this.monotonicNow();
    const now = this.now();
    if (now.getTime() < this.cooldownUntilMs) return this.withClaudeFallback(input, "cooldown", startedAt);

    let claimed: boolean;
    try {
      claimed = await this.daily.claimSlot(usageDayColumnValue(now), this.dailyCap);
    } catch {
      return this.withClaudeFallback(input, "cap_error", startedAt);
    }

    if (!claimed) {
      return this.withClaudeFallback(input, "cap", startedAt);
    }

    // A configured agy can answer without Claude. If its call fails while ANTHROPIC_API_KEY is
    // missing, this fallback cannot run and AssistantService returns ASSISTANT_UPSTREAM_ERROR.
    try {
      const result = await this.agy.generate(input, this.agyBudgetMs());
      return { ...result, provider: "agy", providerReason: "ok" };
    } catch (error) {
      const reason = classifyAgyFailure(error);
      if (reason === "error_429") this.cooldownUntilMs = now.getTime() + this.cooldownMs;
      return this.withClaudeFallback(input, reason, startedAt);
    }
  }

  private agyBudgetMs(): number {
    return Math.min(this.agyTimeoutMs, this.questionDeadlineMs - claudeFallbackReserveMs(this.questionDeadlineMs));
  }

  private withClaudeFallback(
    input: AssistantGenerateInput,
    reason: AssistantProviderReason,
    startedAt: number,
  ): Promise<AssistantGenerateResult> {
    const remainingMs = this.questionDeadlineMs - (this.monotonicNow() - startedAt);
    if (remainingMs <= 0) return Promise.reject(new DOMException("Assistant question deadline exceeded", "TimeoutError"));
    return this.withProvider(this.claude.generate(input, remainingMs), reason);
  }

  private async withProvider(result: Promise<AssistantGenerateResult>, reason: AssistantProviderReason): Promise<AssistantGenerateResult> {
    return { ...(await result), provider: "claude", providerReason: reason };
  }
}

export function classifyAgyFailure(error: unknown): Exclude<AssistantProviderReason, "cap" | "cap_error" | "cooldown" | "ok"> {
  const status = error instanceof APICallError ? error.statusCode : (error as { statusCode?: unknown })?.statusCode;
  if (status === 429) return "error_429";
  if (typeof status === "number" && status >= 500 && status <= 599) return "error_5xx";
  if (typeof status === "number" && status >= 400 && status <= 499) return "error_4xx";
  if (error instanceof DOMException && error.name === "TimeoutError") return "timeout";
  if (error instanceof Error && /timeout|abort/i.test(error.name)) return "timeout";
  if (error instanceof Error && /ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|network|fetch failed/i.test(`${error.name} ${error.message}`)) {
    return "network";
  }
  return "unknown";
}
