import { CanActivate, ExecutionContext, Injectable, Logger, type RawBodyRequest } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { createHmac } from "node:crypto";
import type { Request } from "express";
import type { EnvConfig } from "../../common/config/env.schema";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { timingSafeStringEqual } from "../../common/utils/timing-safe.util";

export const ZOOM_TIMESTAMP_HEADER = "x-zm-request-timestamp";
export const ZOOM_SIGNATURE_HEADER = "x-zm-signature";
export const ZOOM_SIGNATURE_MAX_SKEW_SECONDS = 300;

/** `v0=` + hex HMAC-SHA256 over `"v0:<timestamp>:<raw body>"`, the signature Zoom puts in `x-zm-signature`. */
export function signZoomEvent(secret: string, timestamp: string, rawBody: Buffer): string {
  const digest = createHmac("sha256", secret).update(`v0:${timestamp}:`, "utf8").update(rawBody).digest("hex");
  return `v0=${digest}`;
}

/** Hex HMAC-SHA256 of `plainToken`, the `encryptedToken` of an `endpoint.url_validation` answer. */
export function encryptZoomPlainToken(secret: string, plainToken: string): string {
  return createHmac("sha256", secret).update(plainToken, "utf8").digest("hex");
}

/**
 * Authenticates `POST /v1/zoom/webhook` on the raw body bytes, before any pipe or handler: a rejected
 * request writes nothing.
 *
 * - Secret unset or blank ⇒ 503 (feature off). `ConfigService.get` falls back to the raw `process.env`
 *   string when the validated value is `undefined`, so a blank value is checked here too.
 * - Timestamp missing, not whole seconds, or more than 300 whole seconds from the server clock in either
 *   direction ⇒ 401. The server clock is floored to whole seconds first, so an offset of exactly 300 s passes.
 * - Missing raw body or a signature that differs from the expected one (timing-safe, any length) ⇒ 401.
 *
 * Logs carry only the reason enum (`disabled`, `rejected_timestamp`, `rejected_signature`), never a header or
 * body value.
 */
@Injectable()
export class ZoomWebhookSignatureGuard implements CanActivate {
  private readonly logger = new Logger(ZoomWebhookSignatureGuard.name);

  constructor(private readonly configService: ConfigService<EnvConfig, true>) {}

  canActivate(context: ExecutionContext): boolean {
    const secret = this.configService.get("ZOOM_WEBHOOK_SECRET_TOKEN", { infer: true });
    if (typeof secret !== "string" || secret.trim() === "") {
      this.logger.warn("disabled");
      throw new HncaException({ code: "SERVICE_UNAVAILABLE", message: "Zoom webhook intake is disabled." });
    }

    const req = context.switchToHttp().getRequest<RawBodyRequest<Request>>();
    const timestamp = req.header(ZOOM_TIMESTAMP_HEADER);
    if (!timestamp || !/^[0-9]{1,12}$/.test(timestamp)) return this.reject("rejected_timestamp");
    if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > ZOOM_SIGNATURE_MAX_SKEW_SECONDS) {
      return this.reject("rejected_timestamp");
    }

    const signature = req.header(ZOOM_SIGNATURE_HEADER);
    if (!signature || !Buffer.isBuffer(req.rawBody)) return this.reject("rejected_signature");
    if (!timingSafeStringEqual(signature, signZoomEvent(secret, timestamp, req.rawBody))) {
      return this.reject("rejected_signature");
    }
    return true;
  }

  private reject(reason: "rejected_timestamp" | "rejected_signature"): never {
    this.logger.warn(reason);
    throw new HncaException({ code: "INVALID_SIGNATURE", message: "Invalid Zoom webhook signature." });
  }
}
