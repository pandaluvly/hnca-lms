import { redactSensitiveFields } from "@hnca/shared";

// Test SEC-REDACT-01/02 (`docs/spec/08. SPEC-security.md` §8.1) cho hàm dùng
// chung `redactSensitiveFields()` (§6.3) — chạy trong apps/api vì đây là
// nơi duy nhất đã có jest wiring sẵn cho @hnca/shared (packages/shared
// không build, tiêu thụ trực tiếp từ src qua workspace symlink).
describe("redactSensitiveFields (SPEC-security §6.3)", () => {
  it("SEC-REDACT-01: redact toàn phần email/sdt/ho_ten (bổ sung mới so với danh sách worker gốc)", () => {
    const input = {
      email: "hocvien@example.com",
      sdt: "0912345678",
      ho_ten: "Nguyễn Văn A",
      phone: "0912345678",
    };

    const out = redactSensitiveFields(input);

    expect(out.email).toBe("[REDACTED]");
    expect(out.sdt).toBe("[REDACTED]");
    expect(out.ho_ten).toBe("[REDACTED]");
    expect(out.phone).toBe("[REDACTED]");
  });

  it("SEC-REDACT-02: account_number giữ 4 ký tự cuối dạng ****1234, không [REDACTED] toàn phần", () => {
    const out = redactSensitiveFields({ account_number: "1900000012341234" });
    expect(out.account_number).toBe("****1234");
  });

  it("account_number ngắn hơn/bằng 4 ký tự → redact toàn phần, không giả vờ che (phát hiện review 2026-08-24)", () => {
    expect(redactSensitiveFields({ account_number: "123" }).account_number).toBe("[REDACTED]");
    expect(redactSensitiveFields({ account_number: "1234" }).account_number).toBe("[REDACTED]");
    expect(redactSensitiveFields({ account_number: 123456 as unknown as string }).account_number).toBe(
      "[REDACTED]",
    );
  });

  it("khớp cả camelCase lẫn snake_case cho cùng một khoá (phát hiện review 2026-08-24)", () => {
    const out = redactSensitiveFields({
      storageKey: "r2://bucket/file.pdf",
      leaseToken: "lease-abc",
      accountNumber: "1900000012341234",
      hoTen: "Trần Thị B",
    });

    expect(out.storageKey).toBe("[REDACTED]");
    expect(out.leaseToken).toBe("[REDACTED]");
    expect(out.accountNumber).toBe("****1234");
    expect(out.hoTen).toBe("[REDACTED]");
  });

  it("redact theo tên khoá bất kể độ sâu lồng nhau (before_state/after_state thực tế)", () => {
    const before = {
      resource_type: "payment",
      payload: {
        storage_key: "r2://bucket/lesson-1.pdf",
        nested: [{ token: "abc123" }, { authorization: "Bearer xyz" }],
      },
    };

    const out = redactSensitiveFields(before);

    expect(out.resource_type).toBe("payment");
    expect(out.payload.storage_key).toBe("[REDACTED]");
    expect(out.payload.nested[0].token).toBe("[REDACTED]");
    expect(out.payload.nested[1].authorization).toBe("[REDACTED]");
  });

  it("không mutate input gốc — trả về bản sao mới (kể cả object lồng nhau)", () => {
    const input = { token: "secret-value", nested: { secret: "s3cr3t" } };
    const out = redactSensitiveFields(input);

    expect(input.token).toBe("secret-value");
    expect(input.nested.secret).toBe("s3cr3t");
    expect(out).not.toBe(input);
    expect(out.nested).not.toBe(input.nested);
    expect(out.token).toBe("[REDACTED]");
    expect(out.nested.secret).toBe("[REDACTED]");
  });

  it("Date/Buffer: trả bản sao mới, không alias input gốc (phát hiện review 2026-08-24)", () => {
    const date = new Date("2026-08-24T00:00:00Z");
    const buf = Buffer.from("binary-data");
    const out = redactSensitiveFields({ date, buf });

    expect(out.date).not.toBe(date);
    expect(out.date.getTime()).toBe(date.getTime());
    expect(out.buf).not.toBe(buf);
    expect(Buffer.isBuffer(out.buf)).toBe(true);
    expect((out.buf as Buffer).equals(buf)).toBe(true);
  });

  it("phủ toàn bộ danh sách khoá bắt buộc redact ở §6.3 (trừ account_number đã test riêng)", () => {
    const keys = [
      "password",
      "token",
      "secret",
      "authorization",
      "presigned_url",
      "storage_key",
      "raw_body",
      "request_headers_json",
      "submission_text",
      "external_url",
      "message_text",
      "push_token",
      "lock_token",
      "lease_token",
      "token_hash",
      "decision_nonce_hash",
      "anonymous_token",
      "email",
      "sdt",
      "phone",
      "ho_ten",
    ];
    const input = Object.fromEntries(keys.map((k) => [k, `value-of-${k}`]));

    const out = redactSensitiveFields(input) as Record<string, string>;

    for (const k of keys) {
      expect(out[k]).toBe("[REDACTED]");
    }
  });

  it("giữ nguyên field không thuộc danh sách redact", () => {
    const input = { resource_type: "curriculum_version", action: "publish" };
    const out = redactSensitiveFields(input);
    expect(out).toEqual(input);
  });
});
