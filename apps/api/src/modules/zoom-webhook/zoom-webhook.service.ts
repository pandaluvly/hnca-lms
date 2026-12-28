import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { createHash } from "node:crypto";
import type { EnvConfig } from "../../common/config/env.schema";
import { encryptZoomPlainToken } from "./zoom-webhook-signature.guard";
import { ZoomWebhookRepository } from "./zoom-webhook.repository";

export interface ZoomUrlValidationAnswer {
  plainToken: string;
  encryptedToken: string;
}

export type ZoomWebhookDisposition = "stored" | "duplicate";

/** `event + ":" + event_ts + ":" + sha256(raw body)` — the same delivery sent twice maps to one key. */
export function zoomDedupeKey(event: string, eventTsMs: number | null, rawBody: string): string {
  const bodyHash = createHash("sha256").update(rawBody, "utf8").digest("hex");
  return `${event}:${eventTsMs ?? ""}:${bodyHash}`;
}

/**
 * Stores signed Zoom events without interpreting them (the worker does that). Logs only the outcome enum.
 */
@Injectable()
export class ZoomWebhookService {
  private readonly logger = new Logger(ZoomWebhookService.name);

  constructor(
    private readonly repository: ZoomWebhookRepository,
    private readonly configService: ConfigService<EnvConfig, true>,
  ) {}

  /** Answer to `endpoint.url_validation`; writes nothing. The guard has already required the secret. */
  answerUrlValidation(plainToken: string): ZoomUrlValidationAnswer {
    const secret = this.configService.get("ZOOM_WEBHOOK_SECRET_TOKEN", { infer: true }) as string;
    return { plainToken, encryptedToken: encryptZoomPlainToken(secret, plainToken) };
  }

  async store(event: string, eventTsMs: number | null, rawBody: string): Promise<ZoomWebhookDisposition> {
    const inserted = await this.repository.insertIfAbsent({
      dedupeKey: zoomDedupeKey(event, eventTsMs, rawBody),
      eventType: event,
      eventTsMs,
      rawPayload: rawBody,
    });
    const disposition: ZoomWebhookDisposition = inserted ? "stored" : "duplicate";
    this.logger.log(disposition);
    return disposition;
  }
}
