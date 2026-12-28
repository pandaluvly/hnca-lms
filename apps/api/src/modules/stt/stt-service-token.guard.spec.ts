import type { ExecutionContext } from "@nestjs/common";
import type { ConfigService } from "@nestjs/config";
import type { EnvConfig } from "../../common/config/env.schema";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { SttServiceTokenGuard } from "./stt-service-token.guard";

const TOKEN = "stt-guard-unit-token-0123456789-abcdefghij";

function guardWith(token: string | undefined): SttServiceTokenGuard {
  const config = { get: jest.fn(() => token) } as unknown as ConfigService<EnvConfig, true>;
  return new SttServiceTokenGuard(config);
}
function contextWith(authorization: string | undefined): ExecutionContext {
  const req = { header: (name: string) => (name.toLowerCase() === "authorization" ? authorization : undefined) };
  return { switchToHttp: () => ({ getRequest: () => req }) } as unknown as ExecutionContext;
}
function codeOf(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof HncaException ? error.code : "NOT_HNCA";
  }
  return undefined;
}

describe("SttServiceTokenGuard", () => {
  it("accepts exactly the configured Bearer token", () => {
    expect(guardWith(TOKEN).canActivate(contextWith(`Bearer ${TOKEN}`))).toBe(true);
  });

  it.each([
    ["no header", undefined],
    ["no scheme", TOKEN],
    ["Basic scheme", `Basic ${TOKEN}`],
    ["lower-case scheme", `bearer ${TOKEN}`],
    ["empty token", "Bearer "],
    ["wrong token of the same length", `Bearer ${"x".repeat(TOKEN.length)}`],
    ["longer token", `Bearer ${TOKEN}0`],
    ["shorter token", `Bearer ${TOKEN.slice(0, -1)}`],
    ["token with trailing space", `Bearer ${TOKEN} `],
  ])("%s ⇒ 401 INVALID_SERVICE_KEY", (_label, header) => {
    expect(codeOf(() => guardWith(TOKEN).canActivate(contextWith(header)))).toBe("INVALID_SERVICE_KEY");
  });

  it.each([undefined, "", "   "])("token configured as %j ⇒ 503 SERVICE_UNAVAILABLE even for a matching-looking header", (configured) => {
    expect(codeOf(() => guardWith(configured).canActivate(contextWith(`Bearer ${configured ?? ""}`)))).toBe("SERVICE_UNAVAILABLE");
  });
});
