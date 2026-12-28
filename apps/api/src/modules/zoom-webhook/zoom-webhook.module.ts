import { Module } from "@nestjs/common";
import { ZoomWebhookSignatureGuard } from "./zoom-webhook-signature.guard";
import { ZoomWebhookController } from "./zoom-webhook.controller";
import { ZoomWebhookRepository } from "./zoom-webhook.repository";
import { ZoomWebhookService } from "./zoom-webhook.service";

/** `POST /v1/zoom/webhook` (`.ai/DC-zoom-buoc-1.md` QĐ2): verify the signature, store the raw event, answer 200. */
@Module({
  controllers: [ZoomWebhookController],
  providers: [ZoomWebhookSignatureGuard, ZoomWebhookRepository, ZoomWebhookService],
})
export class ZoomWebhookModule {}
