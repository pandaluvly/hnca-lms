import { readFileSync } from "node:fs";
import { join } from "node:path";
import { RedactingLogger } from "./redacting.logger";

/**
 * `08. SPEC-security.md` §6.3/§6.7 — thêm 2026-09-06 sau review độc lập vòng 17.
 *
 * Bối cảnh: §6.7 từng khẳng định payload `enrollment.created` "không rò ra log
 * vì `REDACT_KEYS` đã có email/sdt". SAI — `redactSensitiveFields()` lúc đó chỉ
 * được gọi ở `audit-logs.service.ts`, không logger nào dùng. Panda chốt wire
 * thật rồi mới đóng. File này là phép đo cho việc wire đó.
 */
describe("RedactingLogger (§6.3/§6.7)", () => {
  function capture(
    fn: (logger: RedactingLogger) => void,
    method: "log" | "warn" | "error",
  ): unknown[] {
    const logger = new RedactingLogger();
    const captured: unknown[] = [];
    // Chặn ở lớp ConsoleLogger.printMessages để đo thứ THẬT SỰ được đưa xuống
    // dưới, không phải thứ ta truyền vào.
    const consoleLoggerProto = Object.getPrototypeOf(
      Object.getPrototypeOf(logger),
    ) as Record<string, (...args: unknown[]) => void>;
    const original = consoleLoggerProto[method];
    consoleLoggerProto[method] = (...args: unknown[]): void => {
      captured.push(...args);
    };
    try {
      fn(logger);
    } finally {
      consoleLoggerProto[method] = original;
    }
    return captured;
  }

  it("che `email` và `sdt` trong object đi qua log", () => {
    const payload = {
      enrollment_id: "900",
      user_id: "50",
      cohort_id: "7",
      status: "active",
      email: "hocvien@example.com",
      sdt: "0900000000",
    };
    const out = capture((l) => l.log(payload), "log");

    const serialized = JSON.stringify(out);
    expect(serialized).not.toContain("hocvien@example.com");
    expect(serialized).not.toContain("0900000000");
    // Field không nhạy cảm PHẢI còn nguyên — redact mà xoá sạch thì log vô dụng,
    // và người sau sẽ tắt nó đi.
    expect(serialized).toContain("900");
    expect(serialized).toContain("active");
  });

  it("che cả khi PII nằm lồng sâu trong object", () => {
    const out = capture(
      (l) => l.warn({ ctx: { student: { email: "a@b.com", sdt: "0911" } } }),
      "warn",
    );
    expect(JSON.stringify(out)).not.toContain("a@b.com");
    expect(JSON.stringify(out)).not.toContain("0911");
  });

  it("KHÔNG đụng vào Error — stack trace là toàn bộ giá trị chẩn đoán", () => {
    const err = new Error("boom");
    const out = capture((l) => l.error(err), "error");
    expect(out[0]).toBe(err);
    expect((out[0] as Error).stack).toBeDefined();
  });

  it("chuỗi đi qua nguyên vẹn (redact theo khoá không áp dụng được)", () => {
    const out = capture((l) => l.log("hnca-api listening on :3000"), "log");
    expect(out[0]).toBe("hnca-api listening on :3000");
  });

  /**
   * TEST DÂY NỐI — quan trọng hơn cả 4 test trên.
   *
   * Bốn test kia chứng minh CLASS chạy đúng; chúng vẫn xanh y hệt kể cả khi
   * `main.ts` không hề dùng class này. Đó đúng là cái bẫy "test xanh không
   * chứng minh dây nối" mà repo này đã trả giá. Test này đọc `main.ts` thật và
   * đòi thấy logger được truyền NGAY trong `NestFactory.create` — không phải
   * `app.useLogger()` gọi sau, vì log phát ra trong lúc khởi tạo module sẽ đi
   * bằng logger cũ.
   */
  it("main.ts THẬT SỰ cài RedactingLogger ngay tại NestFactory.create", () => {
    const mainSource = readFileSync(
      join(__dirname, "..", "..", "main.ts"),
      "utf8",
    );
    expect(mainSource).toContain("new RedactingLogger()");
    expect(mainSource).toContain(
      "NestFactory.create(AppModule, { ...HNCA_APP_OPTIONS, logger })",
    );
  });
});
