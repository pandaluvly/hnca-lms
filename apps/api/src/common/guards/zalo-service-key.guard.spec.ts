import type { ExecutionContext } from "@nestjs/common";
import type { ConfigService } from "@nestjs/config";
import type { EnvConfig } from "../config/env.schema";
import { HncaException } from "../exceptions/hnca.exception";
import { ZaloServiceKeyGuard } from "./zalo-service-key.guard";

const CURRENT = "zalo-current-secret-value-with-at-least-32";
const PREVIOUS = "zalo-previous-secret-value-with-at-least32";

function context(value?: string): ExecutionContext {
  return { switchToHttp: () => ({ getRequest: () => ({ header: () => value }) }) } as unknown as ExecutionContext;
}

function config(previous?: string): ConfigService<EnvConfig, true> {
  return { get: (key: string) => key === "ZALO_BOT_SERVICE_SECRET" ? CURRENT : key === "ZALO_BOT_SERVICE_SECRET_PREVIOUS" ? previous : undefined } as unknown as ConfigService<EnvConfig, true>;
}

describe("ZaloServiceKeyGuard", () => {
  it.each([undefined, "wrong", "ci-only-fake-bot-service-secret-min16"])("rejects only-Zalo key boundary (%s)", (key) => {
    const guard = new ZaloServiceKeyGuard(config());
    expect(() => guard.canActivate(context(key))).toThrow(HncaException);
    try {
      guard.canActivate(context(key));
    } catch (error) {
      expect(error).toMatchObject({ code: "INVALID_SERVICE_KEY" } as Partial<HncaException>);
    }
  });

  it("accepts current and previous Zalo keys during rotation", () => {
    const guard = new ZaloServiceKeyGuard(config(PREVIOUS));
    expect(guard.canActivate(context(CURRENT))).toBe(true);
    expect(guard.canActivate(context(PREVIOUS))).toBe(true);
  });
});
