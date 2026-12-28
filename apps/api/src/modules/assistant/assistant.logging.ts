import { APICallError } from "ai";
import type { AssistantChannel } from "@hnca/assistant";
import type { AssistantProvider, AssistantProviderReason } from "./assistant.types";

/**
 * One JSON line records assistant request counters and outcome. Upstream
 * `APICallError` details are limited to an allowlisted error type, the error
 * class, and HTTP status. Provider messages and request content are never
 * included.
 */
export interface AssistantLogEntry {
  userId: bigint;
  channel: AssistantChannel;
  steps: number;
  inputTokens: number;
  outputTokens: number;
  costUsdMicros: bigint;
  outcome: string;
  ms: number;
  errorName?: string;
  httpStatus?: number;
  errorType?: string;
  provider?: AssistantProvider;
  providerReason?: AssistantProviderReason;
}

export function formatAssistantLogLine(entry: AssistantLogEntry): string {
  return JSON.stringify({
    user_id: entry.userId.toString(),
    channel: entry.channel,
    steps: entry.steps,
    input_tokens: entry.inputTokens,
    output_tokens: entry.outputTokens,
    cost_usd: Number(entry.costUsdMicros) / 1_000_000,
    outcome: entry.outcome,
    ms: entry.ms,
    error_name: entry.errorName ?? null,
    http_status: entry.httpStatus ?? null,
    error_type: entry.errorType ?? null,
    provider: entry.provider ?? null,
    reason: entry.providerReason ?? null,
  });
}

export interface AssistantErrorDetails {
  errorName?: string;
  httpStatus?: number;
  errorType?: string;
}

const ANTHROPIC_ERROR_TYPES = new Set([
  "invalid_request_error",
  "authentication_error",
  "permission_error",
  "not_found_error",
  "request_too_large",
  "rate_limit_error",
  "api_error",
  "overloaded_error",
  "billing_error",
  "timeout_error",
]);

/** Extract only allowlisted metadata from an upstream error. */
export function describeErrorSafely(err: unknown): AssistantErrorDetails {
  if (!(err instanceof Error)) return {};
  const rawStatus = (err as { statusCode?: unknown }).statusCode;
  const details: AssistantErrorDetails = {
    errorName: err.name,
    httpStatus: typeof rawStatus === "number" ? rawStatus : undefined,
  };

  if (!APICallError.isInstance(err) || typeof err.responseBody !== "string") return details;

  try {
    const parsed: unknown = JSON.parse(err.responseBody);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      (parsed as { type?: unknown }).type !== "error" ||
      typeof (parsed as { error?: unknown }).error !== "object" ||
      (parsed as { error?: unknown }).error === null
    ) {
      return details;
    }

    const error = (parsed as { error: { type?: unknown } }).error;
    if (typeof error.type !== "string") return details;

    return {
      ...details,
      errorType: ANTHROPIC_ERROR_TYPES.has(error.type) ? error.type : "other",
    };
  } catch {
    return details;
  }
}
