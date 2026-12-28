import { randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import type { PrismaTransactionClient } from "../../common/database/base.repository";
import {
  AGGREGATE_TYPE_BY_EVENT,
  DEFAULT_MAX_ATTEMPTS,
  SHORT_RETRY_EVENT_TYPES,
  SHORT_RETRY_MAX_ATTEMPTS,
  type ApiEmittableEventType,
} from "./outbox-event.types";

export interface EmitOutboxEventInput {
  eventType: ApiEmittableEventType;
  aggregateId: bigint;
  /** Prisma's JSON input type — object JSON-serializable thuần, không chứa `unknown`/class instance. */
  payload: Prisma.InputJsonObject;
  correlationId?: string;
  /** UUID xác định từ khoá nghiệp vụ; vắng ⇒ UUID ngẫu nhiên. UNIQUE `event_id` chặn phát hai lần cùng khoá. */
  eventId?: string;
}

/**
 * Transactional Outbox Pattern — SPEC-api §10. `tx` là tham số BẮT BUỘC
 * (không optional) — có ý đồ: KHÔNG THỂ gọi emit() ngoài transaction nghiệp
 * vụ dù vô tình. Business write + outbox write PHẢI cùng một
 * `prisma.$transaction(async (tx) => ...)` (IDEMP-02, §9.3 bước 3-4).
 *
 * `status` mặc định 'pending' do Prisma schema default đảm nhiệm — KHÔNG
 * set publish-related columns ở đây (đó là việc của hnca-worker, và runtime
 * Worker publish chỉ enable sau CONTRA-01 — nay đã đóng ở migration 006,
 * nhưng vẫn là code của apps/worker, ngoài phạm vi B6).
 */
@Injectable()
export class OutboxWriterService {
  async emit(
    tx: PrismaTransactionClient,
    input: EmitOutboxEventInput,
  ): Promise<{ eventId: string }> {
    const eventId = input.eventId ?? randomUUID();

    // Cross-core §4.2: 7/13 event "3 lần" toàn catalog nằm trong phạm vi
    // hnca-api set được ở đây (SHORT_RETRY_EVENT_TYPES) — 6 event Worker-only
    // /chưa có producer code còn lại xem chi tiết ở outbox-event.types.ts.
    const maxAttempts = SHORT_RETRY_EVENT_TYPES.has(input.eventType)
      ? SHORT_RETRY_MAX_ATTEMPTS
      : DEFAULT_MAX_ATTEMPTS;

    await tx.outboxEvent.create({
      data: {
        eventId,
        eventType: input.eventType,
        aggregateType: AGGREGATE_TYPE_BY_EVENT[input.eventType],
        aggregateId: input.aggregateId,
        payloadJson: input.payload,
        correlationId: input.correlationId,
        maxAttempts,
      },
    });

    return { eventId };
  }
}
