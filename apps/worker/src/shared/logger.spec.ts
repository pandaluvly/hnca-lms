import assert from "node:assert/strict";
import { Writable } from "node:stream";
import { test } from "node:test";
import type { DestinationStream } from "pino";
import { createLogger } from "./logger.js";

function captureLogger() {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk, _enc, callback) {
      chunks.push(chunk.toString());
      callback();
    },
  });
  // `Writable` của Node THOẢ hợp đồng `DestinationStream` của pino (chỉ cần
  // `write(msg: string)`), nhưng hai kiểu không khai quan hệ với nhau nên TS
  // không tự nối. Nói thẳng nó đóng vai gì thay vì `as any` tắt kiểm tra.
  const logger = createLogger("info", stream as unknown as DestinationStream);
  return { logger, output: () => chunks.join("") };
}

test("WRK-OPS-05: field nhạy cảm top-level bị thay [REDACTED], không lộ giá trị gốc", () => {
  const { logger, output } = captureLogger();
  logger.info({ password: "super-secret-123", event_type: "unrelated" }, "test log");
  const text = output();
  assert.ok(!text.includes("super-secret-123"));
  assert.ok(text.includes("[REDACTED]"));
});

test("WRK-OPS-05: field nhạy cảm lồng 1 cấp cũng bị redact", () => {
  const { logger, output } = captureLogger();
  logger.info({ context: { token: "abc-token-value" } }, "nested log");
  const text = output();
  assert.ok(!text.includes("abc-token-value"));
});

test("WRK-OPS-05: mọi khoá §12.3 đều bị redact (cả 12 field)", () => {
  const keys = [
    "password",
    "token",
    "secret",
    "authorization",
    "presigned_url",
    "storage_key",
    "raw_body",
    "submission_text",
    "external_url",
    "message_text",
    "account_number",
    "push_token",
  ];
  for (const key of keys) {
    const { logger, output } = captureLogger();
    logger.info({ [key]: "SHOULD_NOT_LEAK_" + key }, `case ${key}`);
    assert.ok(!output().includes("SHOULD_NOT_LEAK"), `key=${key} bị lộ giá trị gốc trong log output`);
  }
});

test("field không nhạy cảm không bị đụng vào (không redact quá tay)", () => {
  const { logger, output } = captureLogger();
  logger.info({ event_type: "order.paid", amount: 100_000 }, "safe log");
  const text = output();
  assert.ok(text.includes("order.paid"));
  assert.ok(text.includes("100000"));
});
