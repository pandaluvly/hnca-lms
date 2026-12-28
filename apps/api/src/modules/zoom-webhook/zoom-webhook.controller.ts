import { Controller, Header, HttpCode, Post, Req, UseGuards } from "@nestjs/common";
import type { RawBodyRequest } from "@nestjs/common";
import type { Request } from "express";
import { z } from "zod";
import { Public } from "../../common/decorators/public.decorator";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { ZoomWebhookSignatureGuard } from "./zoom-webhook-signature.guard";
import { ZoomWebhookService, type ZoomUrlValidationAnswer } from "./zoom-webhook.service";

const URL_VALIDATION_EVENT = "endpoint.url_validation";

const envelopeSchema = z.object({
  event: z.string().min(1).max(100),
  event_ts: z.number().int().nonnegative().optional(),
  payload: z.object({ plainToken: z.string().min(1).max(256).optional() }).passthrough().optional(),
});

/**
 * Zoom's event subscription endpoint. The only caller is Zoom's servers; it authenticates with
 * `ZoomWebhookSignatureGuard`, not with a Better Auth session.
 */
@Controller("zoom")
@UseGuards(ZoomWebhookSignatureGuard)
export class ZoomWebhookController {
  constructor(private readonly zoomWebhookService: ZoomWebhookService) {}

  /**
   * `POST /v1/zoom/webhook` — Zoom's servers have no user session; the request is authenticated by an
   * HMAC-SHA256 signature over the raw body with a timestamp (`ZoomWebhookSignatureGuard`), and the
   * route answers 503 while `ZOOM_WEBHOOK_SECRET_TOKEN` is unset. `endpoint.url_validation` is answered
   * with the encrypted token and writes nothing; every other event is stored raw and answered 200 `{}`.
   * The app-wide body limit (Express default, 100 kB) applies; there is no per-route rate limit.
   */
  @Public()
  @Post("webhook")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  async receive(@Req() req: RawBodyRequest<Request>): Promise<ZoomUrlValidationAnswer | Record<string, never>> {
    const parsed = envelopeSchema.safeParse(req.body);
    if (!parsed.success || !Buffer.isBuffer(req.rawBody)) {
      throw new HncaException({ code: "UNPROCESSABLE_ENTITY", message: "Zoom webhook payload is malformed." });
    }
    const { event, event_ts: eventTsMs, payload } = parsed.data;

    if (event === URL_VALIDATION_EVENT) {
      if (!payload?.plainToken) {
        throw new HncaException({ code: "UNPROCESSABLE_ENTITY", message: "Zoom webhook payload is malformed." });
      }
      return this.zoomWebhookService.answerUrlValidation(payload.plainToken);
    }

    await this.zoomWebhookService.store(event, eventTsMs ?? null, req.rawBody.toString("utf8"));
    return {};
  }
}
