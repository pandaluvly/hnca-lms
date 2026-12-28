import assert from "node:assert/strict";
import { test } from "node:test";
import { RETRY_MATRIX } from "../config/constants.js";
import { buildDeadLetterMetadata, classifyError, computeNextAttempt, redactErrorMessage } from "./retry.js";

// --- computeNextAttempt -----------------------------------------------------

test("computeNextAttempt: exponential đúng base/cap từng lane, jitter trong [0.8, 1.2] lần raw", () => {
  for (const [laneName, policy] of Object.entries(RETRY_MATRIX)) {
    for (const attempt of [1, 2, 3, policy.maxAttempts]) {
      const raw = Math.min(policy.maxMs, policy.baseMs * 2 ** (attempt - 1));
      const before = Date.now();
      const next = computeNextAttempt(policy, attempt);
      const deltaMs = next.getTime() - before;

      const lowerBound = raw * 0.8 - 5; // -5ms dung sai đo thời gian thực thi
      const upperBound = raw * 1.2 + 5;
      assert.ok(
        deltaMs >= lowerBound && deltaMs <= upperBound,
        `lane=${laneName} attempt=${attempt}: delta=${deltaMs} không nằm trong [${lowerBound}, ${upperBound}]`,
      );
    }
  }
});

test("computeNextAttempt: raw không bao giờ vượt maxMs của lane dù attempt rất lớn", () => {
  const policy = RETRY_MATRIX.payment_inbox;
  const before = Date.now();
  const next = computeNextAttempt(policy, 50); // 2^49 sẽ tràn maxMs rất xa nếu không cap
  const deltaMs = next.getTime() - before;
  assert.ok(deltaMs <= policy.maxMs * 1.2 + 5);
});

// --- classifyError -----------------------------------------------------------

test("classifyError: timeout -> retryable", () => {
  const err = new Error("request timeout after 3000ms");
  assert.equal(classifyError(err), "retryable");
});

test("classifyError: network error code -> retryable", () => {
  const err = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
  assert.equal(classifyError(err), "retryable");
});

test("classifyError: HTTP 408/429/5xx -> retryable", () => {
  assert.equal(classifyError({ status: 408 }), "retryable");
  assert.equal(classifyError({ status: 429 }), "retryable");
  assert.equal(classifyError({ status: 500 }), "retryable");
  assert.equal(classifyError({ statusCode: 503 }), "retryable");
});

test("classifyError: HTTP 4xx khác -> terminal", () => {
  assert.equal(classifyError({ status: 400 }), "terminal");
  assert.equal(classifyError({ status: 404 }), "terminal");
});

test("classifyError: Postgres deadlock (40P01) / serialization (40001) -> retryable", () => {
  assert.equal(classifyError({ code: "40P01" }), "retryable");
  assert.equal(classifyError({ code: "40001" }), "retryable");
});

test("classifyError: Postgres FK violation (23503) -> terminal", () => {
  assert.equal(classifyError({ code: "23503" }), "terminal");
});

test("classifyError: lỗi không xác định -> retryable (an toàn theo hướng thử lại)", () => {
  assert.equal(classifyError(new Error("something unexpected")), "retryable");
  assert.equal(classifyError("plain string throw"), "retryable");
});

// --- redactErrorMessage -------------------------------------------------------

test("redactErrorMessage: message dài hơn 500 ký tự -> cắt đúng còn 500", () => {
  const long = "x".repeat(600);
  const result = redactErrorMessage(long);
  assert.equal(result.length, 500);
});

test("redactErrorMessage: Bearer token bị thay [REDACTED]", () => {
  const result = redactErrorMessage("call failed: Authorization: Bearer abc123.def456-XYZ");
  assert.ok(!result.includes("abc123"));
  assert.ok(result.includes("[REDACTED]"));
});

test("redactErrorMessage: connection string che phần user:pass@", () => {
  const result = redactErrorMessage("connect failed to postgresql://myuser:mysecretpass@db.internal:5432/hnca");
  assert.ok(!result.includes("mysecretpass"));
  assert.ok(result.includes("[REDACTED]"));
  assert.ok(result.includes("db.internal:5432/hnca")); // phần host/db không nhạy cảm vẫn giữ để debug
});

test("redactErrorMessage: JWT-shaped string bị thay [REDACTED]", () => {
  const jwtLike = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
  const result = redactErrorMessage(`bad token: ${jwtLike}`);
  assert.ok(!result.includes(jwtLike));
  assert.ok(result.includes("[REDACTED]"));
});

test("redactErrorMessage: message thường không chứa gì nhạy cảm -> giữ nguyên", () => {
  const plain = "cohort capacity full, cannot enroll";
  assert.equal(redactErrorMessage(plain), plain);
});

test("redactErrorMessage: redact chạy TRƯỚC truncate (không cắt đôi secret rồi bỏ sót)", () => {
  // Secret nằm ngay trước mốc 500 ký tự — nếu truncate chạy trước, secret bị
  // cắt đôi và regex JWT-shaped sẽ không khớp trọn, lọt 1 phần bí mật ra ngoài.
  const jwtLike = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5cAAAAAAAAAAA";
  const padding = "a".repeat(480);
  const message = `${padding} ${jwtLike}`;
  const result = redactErrorMessage(message);
  // Không được sót bất kỳ đoạn nào của jwtLike trong output.
  const leaked = jwtLike
    .split(".")
    .some((segment) => segment.length > 8 && result.includes(segment.slice(0, Math.min(segment.length, 12))));
  assert.equal(leaked, false);
});

// --- buildDeadLetterMetadata --------------------------------------------------

test("buildDeadLetterMetadata: đúng shape §11.2, lấy correlation_id từ item, không chứa err.stack", () => {
  const err = new Error("insert failed: token=Bearer secret-abc");
  const item = { attempts: 3, correlation_id: "corr-123" };

  const metadata = buildDeadLetterMetadata(err, item, "n8n_dispatcher");

  assert.equal(metadata.attempts, 3);
  assert.equal(metadata.correlation_id, "corr-123");
  assert.equal(metadata.consumer_name, "n8n_dispatcher");
  assert.equal(metadata.last_error_class, "Error");
  assert.ok(!metadata.last_error_message.includes("secret-abc"));
  assert.ok(typeof metadata.failed_at === "string");
  assert.equal(Object.keys(metadata).includes("stack" as never), false);
  assert.ok(!JSON.stringify(metadata).includes("at Object.<anonymous>")); // dấu hiệu điển hình của stack trace
});

test("buildDeadLetterMetadata: correlation_id null (item chưa có) vẫn hợp lệ, không throw", () => {
  const metadata = buildDeadLetterMetadata(new Error("boom"), { attempts: 1, correlation_id: null }, "telegram_entitlement");
  assert.equal(metadata.correlation_id, null);
});

test("buildDeadLetterMetadata: throw non-Error value vẫn build được metadata", () => {
  const metadata = buildDeadLetterMetadata("plain string error", { attempts: 1, correlation_id: null }, "outbox");
  assert.equal(metadata.last_error_message, "plain string error");
});
