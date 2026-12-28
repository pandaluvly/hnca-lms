import type { ExecutionContext } from "@nestjs/common";
import type { Request } from "express";
import { HncaException } from "../../../common/exceptions/hnca.exception";
import { BotHeaderFormatGuard } from "./bot-header-format.guard";

const VALID_UUID_V4 = "550e8400-e29b-41d4-a716-446655440000";

function makeContext(headers: Record<string, string>): ExecutionContext {
  const req: Partial<Request> = {
    header: ((name: string) => headers[name.toLowerCase()]) as Request["header"],
  };
  return {
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

/**
 * Gate: SPEC-cross-core-bot.md §3.1 (dòng 253-255) — Header Envelope
 * "Bot ➔ Core" đóng băng `Idempotency-Key: <UUID_v4>` (bắt buộc) và
 * `X-Correlation-ID: <UUID_v4>`. Bug thật phát hiện qua review_diff B12
 * lượt 6/7 (2 header trước đó chỉ check có mặt hoặc không check gì).
 */
describe("BotHeaderFormatGuard", () => {
  const guard = new BotHeaderFormatGuard();

  it("Idempotency-Key UUIDv4 hợp lệ, không có X-Correlation-ID -> pass", () => {
    const ctx = makeContext({ "idempotency-key": VALID_UUID_V4 });
    expect(guard.canActivate(ctx)).toBe(true);
  });

  it("Idempotency-Key UUIDv4 hợp lệ + X-Correlation-ID UUIDv4 hợp lệ -> pass", () => {
    const ctx = makeContext({
      "idempotency-key": VALID_UUID_V4,
      "x-correlation-id": "6ba7b810-9dad-41d1-80b4-00c04fd430c8",
    });
    expect(guard.canActivate(ctx)).toBe(true);
  });

  it("thiếu Idempotency-Key -> throw BAD_REQUEST", () => {
    const ctx = makeContext({});
    expect(() => guard.canActivate(ctx)).toThrow(HncaException);
  });

  it("Idempotency-Key không phải UUIDv4 (vd chuỗi tuỳ ý) -> throw BAD_REQUEST", () => {
    const ctx = makeContext({ "idempotency-key": "not-a-uuid-just-some-client-string" });
    expect(() => guard.canActivate(ctx)).toThrow(HncaException);
  });

  it("Idempotency-Key là UUID nhưng SAI version (v1, không phải v4) -> throw BAD_REQUEST", () => {
    // version nibble = '1' thay vì '4' — UUIDv1 hợp lệ về hình thức UUID
    // nhưng KHÔNG khớp literal §3.1 "<UUID_v4>".
    const ctx = makeContext({ "idempotency-key": "550e8400-e29b-11d4-a716-446655440000" });
    expect(() => guard.canActivate(ctx)).toThrow(HncaException);
  });

  it("X-Correlation-ID client gửi KHÔNG phải UUIDv4 -> throw BAD_REQUEST (chống nhồi nội dung tuỳ ý nguỵ trang thành ID)", () => {
    const ctx = makeContext({
      "idempotency-key": VALID_UUID_V4,
      "x-correlation-id": "raw content or a leaked token disguised as an id",
    });
    expect(() => guard.canActivate(ctx)).toThrow(HncaException);
  });
});
