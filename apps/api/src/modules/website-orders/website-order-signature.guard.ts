import { CanActivate, ExecutionContext, Injectable, Logger, type RawBodyRequest } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { createHmac } from "node:crypto";
import type { Request } from "express";
import type { EnvConfig } from "../../common/config/env.schema";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { timingSafeStringEqual } from "../../common/utils/timing-safe.util";

export const WEBSITE_TIMESTAMP_HEADER = "x-hnca-timestamp";
export const WEBSITE_SIGNATURE_HEADER = "x-hnca-signature";
export const WEBSITE_SIGNATURE_MAX_SKEW_SECONDS = 300;

/**
 * Hex HMAC-SHA256 over `"<timestamp>.<raw body bytes>"` (`.ai/DR-website-paid-orders.md` §4). The raw
 * bytes are the ones the partner sent, captured by the body parser (`rawBody: true` in
 * `HNCA_APP_OPTIONS`); re-serialising the parsed body would only match a partner whose serializer
 * happens to equal `JSON.stringify`.
 */
export function signWebsiteOrder(secret: string, timestamp: string, rawBody: Buffer): string {
  return createHmac("sha256", secret).update(`${timestamp}.`, "utf8").update(rawBody).digest("hex");
}

/**
 * Authenticates `POST /v1/integrations/website/orders`. Runs before any pipe or handler, so a rejected
 * request writes nothing.
 *
 * - Secret unset or blank ⇒ 503: the feature is off. `ConfigService.get` falls back to the raw
 *   `process.env` value when the validated value is `undefined`, so a blank variable is checked here
 *   too and never becomes an empty HMAC key.
 * - Missing/malformed headers, timestamp outside ±300 s, missing raw body, or signature mismatch ⇒
 *   401 `INVALID_SIGNATURE`, compared timing-safe.
 */
@Injectable()
export class WebsiteOrderSignatureGuard implements CanActivate {
  private readonly logger = new Logger(WebsiteOrderSignatureGuard.name);

  constructor(private readonly configService: ConfigService<EnvConfig, true>) {}

  canActivate(context: ExecutionContext): boolean {
    const secret = this.configService.get("WEBSITE_WEBHOOK_SECRET", { infer: true });
    if (typeof secret !== "string" || secret.trim() === "") {
      this.logger.warn("website order rejected reason=feature_disabled");
      throw new HncaException({ code: "SERVICE_UNAVAILABLE", message: "Website order intake is disabled." });
    }

    const req = context.switchToHttp().getRequest<RawBodyRequest<Request>>();
    const timestamp = req.header(WEBSITE_TIMESTAMP_HEADER);
    const signature = req.header(WEBSITE_SIGNATURE_HEADER);

    if (!timestamp || !/^[0-9]{1,12}$/.test(timestamp) || !signature || !/^[0-9a-fA-F]{64}$/.test(signature)) {
      return this.reject("malformed_headers");
    }
    const skew = Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp));
    if (skew > WEBSITE_SIGNATURE_MAX_SKEW_SECONDS) return this.reject("stale_timestamp");
    if (!Buffer.isBuffer(req.rawBody)) return this.reject("missing_raw_body");

    const expected = signWebsiteOrder(secret, timestamp, req.rawBody);
    if (!timingSafeStringEqual(signature.toLowerCase(), expected)) return this.reject("bad_signature");
    return true;
  }

  private reject(reason: "malformed_headers" | "stale_timestamp" | "missing_raw_body" | "bad_signature"): never {
    this.logger.warn(`website order rejected reason=${reason}`);
    throw new HncaException({ code: "INVALID_SIGNATURE", message: "Invalid website order signature." });
  }
}
