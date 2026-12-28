// Test phân loại lỗi Telegram (SPEC-cross-core-bot §7.5, SPEC-worker-v2.0 §7.5)

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { classifyTelegramError } from "./error-classifier.js";

describe("Error Classifier Tests (SPEC-worker-v2.0 §7.5)", () => {
  it("Rate limit (429): trích xuất đúng retry_after", () => {
    const error = {
      statusCode: 429,
      description: "Too Many Requests: retry after 42",
      parameters: { retry_after: 42 },
    };
    const res = classifyTelegramError(error);
    assert.equal(res.type, "rate_limited");
    assert.equal(res.retryAfterSeconds, 42);
    assert.equal(res.statusCode, 429);
  });

  it("Fatal: bot was blocked by the user (403)", () => {
    const error = {
      statusCode: 403,
      description: "Forbidden: bot was blocked by the user",
    };
    const res = classifyTelegramError(error);
    assert.equal(res.type, "fatal");
  });

  it("Fatal: chat not found (400)", () => {
    const error = {
      statusCode: 400,
      description: "Bad Request: chat not found",
    };
    const res = classifyTelegramError(error);
    assert.equal(res.type, "fatal");
  });

  it("Fatal: user not found (400)", () => {
    const error = {
      statusCode: 400,
      description: "Bad Request: user not found",
    };
    const res = classifyTelegramError(error);
    assert.equal(res.type, "fatal");
  });

  it("Fatal: bot is not a member (403)", () => {
    const error = {
      statusCode: 403,
      description: "Forbidden: bot is not a member of the supergroup",
    };
    const res = classifyTelegramError(error);
    assert.equal(res.type, "fatal");
  });

  it("Fatal (M-2): Programming bugs (TypeError, ReferenceError) được phân loại là fatal thay vì retryable", () => {
    const error = new TypeError("Cannot read properties of undefined (reading 'foo')");
    const res = classifyTelegramError(error);
    assert.equal(res.type, "fatal");
    assert.ok(res.reason.includes("Cannot read properties"));
  });

  it("Retryable: 502 Bad Gateway / 500 Internal Server Error", () => {
    const error = {
      statusCode: 502,
      description: "Bad Gateway",
    };
    const res = classifyTelegramError(error);
    assert.equal(res.type, "retryable");
  });

  it("Retryable: Network transient errors (ECONNRESET, ETIMEDOUT)", () => {
    const error = {
      code: "ECONNRESET",
      message: "read ECONNRESET",
    };
    const res = classifyTelegramError(error);
    assert.equal(res.type, "retryable");
  });
});
