import type { ExecutionContext } from "@nestjs/common";
import type { ConfigService } from "@nestjs/config";
import type { EnvConfig } from "../config/env.schema";
import { HncaException } from "../exceptions/hnca.exception";
import { BotServiceKeyGuard } from "./bot-service-key.guard";

function makeContext(headers: Record<string, string>): ExecutionContext {
  const req = {
    header: (name: string) => headers[name.toLowerCase()],
  };
  return {
    switchToHttp: () => ({
      getRequest: () => req,
    }),
  } as unknown as ExecutionContext;
}

describe("BotServiceKeyGuard", () => {
  const SECRET = "correct-secret-value-1234567890";
  // Mock theo-key, KHÔNG phải `get: () => SECRET` cho mọi key — nếu trả SECRET
  // vô điều kiện thì BOT_SERVICE_SECRET_PREVIOUS cũng "có giá trị" (= SECRET),
  // làm sai lệch test "PREVIOUS không set" bên dưới (review c7767c93d16e,
  // FAIL 🔴 lần 1: false coverage trên đường auth).
  const configService = {
    get: (key: string) => (key === "BOT_SERVICE_SECRET" ? SECRET : undefined),
  } as unknown as ConfigService<EnvConfig, true>;

  it("cho qua khi X-Service-Key khớp", () => {
    const guard = new BotServiceKeyGuard(configService);
    const ctx = makeContext({ "x-service-key": SECRET });
    expect(guard.canActivate(ctx)).toBe(true);
  });

  it("throw INVALID_SERVICE_KEY khi thiếu header", () => {
    const guard = new BotServiceKeyGuard(configService);
    const ctx = makeContext({});
    expect(() => guard.canActivate(ctx)).toThrow(HncaException);
    try {
      guard.canActivate(ctx);
    } catch (e) {
      expect((e as HncaException).code).toBe("INVALID_SERVICE_KEY");
    }
  });

  it("throw INVALID_SERVICE_KEY khi header sai", () => {
    const guard = new BotServiceKeyGuard(configService);
    const ctx = makeContext({ "x-service-key": "wrong-value" });
    expect(() => guard.canActivate(ctx)).toThrow(HncaException);
  });

  // SPEC-security.md §5.3 — dual-secret rotation overlap window (đóng S-03)
  describe("dual-secret rotation overlap (BOT_SERVICE_SECRET_PREVIOUS)", () => {
    const PREVIOUS_SECRET = "old-secret-value-before-rotation-99";

    function makeRotatingConfigService(): ConfigService<EnvConfig, true> {
      return {
        get: (key: string) => {
          if (key === "BOT_SERVICE_SECRET") return SECRET;
          if (key === "BOT_SERVICE_SECRET_PREVIOUS") return PREVIOUS_SECRET;
          return undefined;
        },
      } as unknown as ConfigService<EnvConfig, true>;
    }

    it("cho qua khi header khớp secret HIỆN TẠI, dù PREVIOUS đang set", () => {
      const guard = new BotServiceKeyGuard(makeRotatingConfigService());
      const ctx = makeContext({ "x-service-key": SECRET });
      expect(guard.canActivate(ctx)).toBe(true);
    });

    it("cho qua khi header khớp secret CŨ trong lúc overlap window", () => {
      const guard = new BotServiceKeyGuard(makeRotatingConfigService());
      const ctx = makeContext({ "x-service-key": PREVIOUS_SECRET });
      expect(guard.canActivate(ctx)).toBe(true);
    });

    it("throw INVALID_SERVICE_KEY khi header không khớp cả hai", () => {
      const guard = new BotServiceKeyGuard(makeRotatingConfigService());
      const ctx = makeContext({ "x-service-key": "neither-current-nor-previous" });
      expect(() => guard.canActivate(ctx)).toThrow(HncaException);
    });

    it("khi PREVIOUS không set (undefined), secret cũ không còn được chấp nhận", () => {
      // configService gốc (đầu file) trả undefined cho BOT_SERVICE_SECRET_PREVIOUS
      // — mô phỏng đúng trạng thái sau khi Panda gỡ biến này (kết thúc overlap).
      const guard = new BotServiceKeyGuard(configService);
      const ctx = makeContext({ "x-service-key": PREVIOUS_SECRET });
      expect(() => guard.canActivate(ctx)).toThrow(HncaException);
    });
  });
});
