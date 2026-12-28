import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { signN8nRequest } from "./hmac.js";

test("hmac.spec: chữ ký khớp verbatim chuỗi `timestamp + \".\" + rawBody`, tính tay bằng createHmac trực tiếp", () => {
  const timestampSec = "1735689600";
  const rawBody = '{"event_id":"abc-123","event_type":"order.paid"}';
  const secret = "test-shared-secret-tối-thiểu-32-ký-tự-ok";

  const expected = "sha256=" + createHmac("sha256", secret).update(`${timestampSec}.${rawBody}`).digest("hex");

  assert.equal(signN8nRequest(timestampSec, rawBody, secret), expected);
});

test("hmac.spec: đổi 1 ký tự trong body -> chữ ký khác hẳn (không phải trùng hợp/hash yếu)", () => {
  const timestampSec = "1735689600";
  const secret = "test-shared-secret-tối-thiểu-32-ký-tự-ok";

  const sigA = signN8nRequest(timestampSec, '{"a":1}', secret);
  const sigB = signN8nRequest(timestampSec, '{"a":2}', secret);

  assert.notEqual(sigA, sigB);
});

test("hmac.spec: chữ ký luôn có tiền tố `sha256=`", () => {
  const sig = signN8nRequest("1", "{}", "any-secret-string-long-enough-for-test");
  assert.ok(sig.startsWith("sha256="));
});
