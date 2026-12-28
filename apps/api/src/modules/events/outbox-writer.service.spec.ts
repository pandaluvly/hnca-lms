import type { PrismaTransactionClient } from "../../common/database/base.repository";
import { API_EMITTABLE_EVENT_TYPES } from "./outbox-event.types";
import { OutboxWriterService } from "./outbox-writer.service";

const UUID_V4_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function makeTx() {
  return {
    outboxEvent: { create: jest.fn().mockResolvedValue({}) },
  } as unknown as PrismaTransactionClient & {
    outboxEvent: { create: jest.Mock };
  };
}

/**
 * Cross-core §4.2: 7/19 event trong phạm vi hnca-api có Retry Policy "3 lần"
 * — `SHORT_RETRY_EVENT_TYPES` (outbox-event.types.ts). Test này khoá lại
 * TOÀN BỘ 7 giá trị (không chỉ 1 mẫu) — quên 1 event trong tương lai (như
 * `escalation.assigned`/`escalation.reopened` từng bị bỏ sót ở bản đầu, phát
 * hiện qua review độc lập) sẽ làm test này đỏ ngay.
 */
const EVENT_TYPE_MAX_ATTEMPTS_CASES = [
  ["escalation.assigned", 3],
  ["escalation.closed", 3],
  ["escalation.reopened", 3],
  ["curriculum.published", 3],
  ["curriculum.cloned", 3],
  ["cohort.enrollment_opened", 3],
  ["form.submitted", 3],
  ["order.created", 5],
  ["order.refunded", 5],
  ["enrollment.status_changed", 5],
  // 2026-09-05 — lệnh 7 `POST /v1/enrollments` (SPEC-web §8 v4.11). §4.2 ghi
  // "5 lần" cho `enrollment.created` ⇒ KHÔNG thuộc SHORT_RETRY_EVENT_TYPES.
  ["enrollment.created", 5],
  ["enrollment.deferred", 5],
  ["enrollment.refunded", 5],
  ["submission.created", 5],
  ["submission.reviewed", 5],
  ["escalation.created", 5],
  ["escalation.answered", 5],
  ["notification.created", 5],
  ["session.rescheduled", 5],
  // 2026-09-11 — DR-web-hoc-vien-v1 §7 D16. §4.2 không liệt event này (mới hoàn toàn) — không
  // thuộc SHORT_RETRY_EVENT_TYPES ⇒ dùng DEFAULT_MAX_ATTEMPTS như session.rescheduled.
  ["session.location_changed", 5],
  // DC-zalo-T1b Task 1 — email báo chính chủ là lớp bảo vệ duy nhất của đường tự ghép, không
  // thuộc SHORT_RETRY_EVENT_TYPES ⇒ DEFAULT_MAX_ATTEMPTS (5 lần, không ít hơn các event khác).
  ["zalo.link.created", 5],
  ["enrollment.link_reminder_requested", 5],
  ["chung_nhan.issued", 5],
  ["hoc_bu.scheduled", 5],
  ["hoc_bu.cancelled", 5],
  ["enrollment.withdrawn", 5],
  ["thu_vien.bai.duyet", 5],
  ["thu_vien.bai.tu_choi", 5],
  ["thu_vien.bai.go", 5],
  ["thu_vien.bai.moi", 5],
  ["thu_vien.binh_luan.moi", 5],
] as const;

/** Gate: SPEC-api §19.2 IDEMP-02 (invariant "cùng transaction"), §10.2. */
describe("OutboxWriterService.emit", () => {
  it("ghi outbox_events với aggregateType tự suy ra từ eventType, dùng ĐÚNG tx được truyền vào", async () => {
    const tx = makeTx();
    const service = new OutboxWriterService();

    const { eventId } = await service.emit(tx, {
      eventType: "order.created",
      aggregateId: 42n,
      payload: { orderId: "42" },
      correlationId: "corr-1",
    });

    expect(UUID_V4_RE.test(eventId)).toBe(true);
    expect(tx.outboxEvent.create).toHaveBeenCalledWith({
      data: {
        eventId,
        eventType: "order.created",
        aggregateType: "order",
        aggregateId: 42n,
        payloadJson: { orderId: "42" },
        correlationId: "corr-1",
        maxAttempts: 5,
      },
    });
  });

  it("mỗi lần emit sinh event_id khác nhau (không trùng dedupe primitive)", async () => {
    const tx = makeTx();
    const service = new OutboxWriterService();

    const first = await service.emit(tx, {
      eventType: "escalation.created",
      aggregateId: 1n,
      payload: {},
    });
    const second = await service.emit(tx, {
      eventType: "escalation.created",
      aggregateId: 1n,
      payload: {},
    });

    expect(first.eventId).not.toBe(second.eventId);
  });

  /**
   * Bảo vệ thêm (nit review round 2): `EVENT_TYPE_MAX_ATTEMPTS_CASES` ở trên
   * hard-code danh sách 19 event — nếu ai đó thêm event mới vào
   * `API_EMITTABLE_EVENT_TYPES` mà quên thêm dòng tương ứng, `it.each` KHÔNG
   * tự phát hiện thiếu (chỉ chạy đúng số case được liệt). Test độ dài dưới
   * đây khoá việc đó.
   */
  it("EVENT_TYPE_MAX_ATTEMPTS_CASES phải liệt ĐỦ, KHÔNG THIẾU/THỪA so với API_EMITTABLE_EVENT_TYPES", () => {
    expect(EVENT_TYPE_MAX_ATTEMPTS_CASES.length).toBe(API_EMITTABLE_EVENT_TYPES.length);
    expect(new Set(EVENT_TYPE_MAX_ATTEMPTS_CASES.map(([eventType]) => eventType))).toEqual(
      new Set(API_EMITTABLE_EVENT_TYPES),
    );
  });

  it.each(EVENT_TYPE_MAX_ATTEMPTS_CASES)("emit(%s) -> maxAttempts=%i (§4.2)", async (eventType, expectedMaxAttempts) => {
    const tx = makeTx();
    const service = new OutboxWriterService();

    await service.emit(tx, { eventType, aggregateId: 1n, payload: {} });

    expect(tx.outboxEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ maxAttempts: expectedMaxAttempts }) }),
    );
  });
});
