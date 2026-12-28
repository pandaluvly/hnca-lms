import { Injectable } from "@nestjs/common";
import { PrismaService } from "../../common/database/prisma.service";

export interface StoreZoomWebhookEventInput {
  dedupeKey: string;
  eventType: string;
  /** Zoom's `event_ts`, milliseconds since the epoch. */
  eventTsMs: number | null;
  /** The signed request body exactly as received. */
  rawPayload: string;
}

/** Persistence for the raw Zoom webhook inbox (`lop_hoc.zoom_webhook_events`, migration 058). */
@Injectable()
export class ZoomWebhookRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** `true` when a new row was written, `false` when `dedupe_key` already existed. */
  async insertIfAbsent(input: StoreZoomWebhookEventInput): Promise<boolean> {
    const inserted = await this.prisma.$executeRaw`
      INSERT INTO lop_hoc.zoom_webhook_events (dedupe_key, event_type, event_ts, payload)
      VALUES (
        ${input.dedupeKey},
        ${input.eventType},
        to_timestamp(${input.eventTsMs}::double precision / 1000),
        ${input.rawPayload}::jsonb
      )
      ON CONFLICT (dedupe_key) DO NOTHING
    `;
    return inserted === 1;
  }
}
