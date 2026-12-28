import { APICallError } from "ai";
import { describeErrorSafely, formatAssistantLogLine } from "./assistant.logging";

function makeApiCallError(options: {
  message?: string;
  requestBodyValues?: unknown;
  responseBody?: string;
} = {}): APICallError {
  const requestBodyValues = Object.prototype.hasOwnProperty.call(options, "requestBodyValues")
    ? options.requestBodyValues
    : { prompt: "safe test value" };
  return new APICallError({
    message: options.message ?? "provider request failed",
    url: "https://api.anthropic.test/v1/messages",
    requestBodyValues,
    statusCode: 400,
    responseBody: options.responseBody,
  });
}

function formatUpstreamError(error: unknown): string {
  return formatAssistantLogLine({
    userId: 42n,
    channel: "web",
    steps: 0,
    inputTokens: 0,
    outputTokens: 0,
    costUsdMicros: 0n,
    outcome: "upstream_error",
    ms: 1,
    ...describeErrorSafely(error),
  });
}

describe("formatAssistantLogLine", () => {
  it("includes the fixed assistant counters and nullable upstream error details", () => {
    const parsed = JSON.parse(formatAssistantLogLine({
      userId: 42n,
      channel: "web",
      steps: 2,
      inputTokens: 8000,
      outputTokens: 600,
      costUsdMicros: 22_000n,
      outcome: "ok",
      ms: 1234,
    })) as Record<string, unknown>;

    expect(Object.keys(parsed).sort()).toEqual([
      "channel",
      "cost_usd",
      "error_name",
      "error_type",
      "http_status",
      "input_tokens",
      "ms",
      "outcome",
      "output_tokens",
      "provider",
      "reason",
      "steps",
      "user_id",
    ]);
    expect(parsed).toMatchObject({
      user_id: "42",
      channel: "web",
      error_name: null,
      http_status: null,
      error_type: null,
      provider: null,
      reason: null,
    });
  });

  it("records provider and reason as fixed enums without request content", () => {
    const marker = "CAU-HOI-BI-MAT";
    const line = formatAssistantLogLine({
      userId: 42n,
      channel: "web",
      steps: 1,
      inputTokens: 1,
      outputTokens: 1,
      costUsdMicros: 1n,
      outcome: "ok",
      ms: 1,
      provider: "claude",
      providerReason: "error_429",
    });
    expect(line).toContain('"provider":"claude"');
    expect(line).toContain('"reason":"error_429"');
    expect(line).not.toContain(marker);
  });
});

describe("describeErrorSafely", () => {
  it("logs an allowlisted Anthropic error.type without logging its temperature-style message", () => {
    const error = makeApiCallError({
      responseBody: JSON.stringify({
        type: "error",
        error: {
          type: "invalid_request_error",
          message: "`temperature` is deprecated for this model.",
        },
      }),
    });

    const parsed = JSON.parse(formatUpstreamError(error)) as Record<string, unknown>;
    expect(parsed.error_type).toBe("invalid_request_error");
    expect(JSON.stringify(parsed)).not.toContain("temperature");
    expect(parsed).not.toHaveProperty("error_message");
  });

  it("maps an unknown upstream error type to other without logging it", () => {
    const marker = "CAU-HOI-BI-MAT";
    const error = makeApiCallError({
      responseBody: JSON.stringify({
        type: "error",
        error: { type: marker, message: marker },
      }),
    });

    const line = formatUpstreamError(error);
    expect(line).not.toContain(marker);
    expect(JSON.parse(line)).toMatchObject({ error_type: "other" });
  });

  it("never logs requestBodyValues, err.message, or provider error.message", () => {
    const marker = "CAU-HOI-BI-MAT";
    const error = makeApiCallError({
      message: `${marker}\n${marker}`,
      requestBodyValues: { prompt: `${marker}\n${marker}` },
      responseBody: JSON.stringify({
        type: "error",
        error: { type: "invalid_request_error", message: `${marker}\n${marker}` },
      }),
    });

    const line = formatUpstreamError(error);
    expect(line).not.toContain(marker);
    expect(JSON.parse(line)).toMatchObject({ error_type: "invalid_request_error" });
  });

  it.each([
    ["HTML", "<html>provider error</html>"],
    ["garbage", "not JSON"],
    ["wrong JSON shape", JSON.stringify({ type: "error", error: { type: 400 } })],
  ])("uses null fields for a %s response body", (_name, responseBody) => {
    const parsed = JSON.parse(formatUpstreamError(makeApiCallError({ responseBody }))) as Record<string, unknown>;
    expect(parsed).toMatchObject({ error_type: null });
  });
});
