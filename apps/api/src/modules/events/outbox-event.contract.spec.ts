import type { EmitOutboxEventInput } from "./outbox-writer.service";
import { AGGREGATE_TYPE_BY_EVENT, API_EMITTABLE_EVENT_TYPES } from "./outbox-event.types";
import {
  cohortEnrollmentOpenedEmitSchema,
  curriculumClonedEmitSchema,
  curriculumPublishedEmitSchema,
  enrollmentCreatedEmitSchema,
  enrollmentDeferredEmitSchema,
  enrollmentRefundedEmitSchema,
  enrollmentWithdrawnEmitSchema,
  escalationAnsweredEmitSchema,
  escalationAssignedEmitSchema,
  escalationClosedEmitSchema,
  escalationCreatedEmitSchema,
  escalationReopenedEmitSchema,
  formSubmittedEmitSchema,
  sessionLocationChangedEmitSchema,
  sessionRescheduledEmitSchema,
  submissionCreatedEmitSchema,
  submissionReviewedEmitSchema,
  zaloLinkCreatedEmitSchema,
  enrollmentLinkReminderRequestedEmitSchema,
  chungNhanIssuedEmitSchema,
  hocBuCancelledEmitSchema,
  hocBuScheduledEmitSchema,
  thuVienBaiDuyetEmitSchema,
  thuVienBaiGoEmitSchema,
  thuVienBaiMoiEmitSchema,
  thuVienBaiTuChoiEmitSchema,
  thuVienBinhLuanMoiEmitSchema,
} from "./dto/outbox-event-emit.schemas";

/**
 * Contract Test Suite — `CONTRACT-EVENT-*` (`docs/spec/10. SPEC-testing.md §6`).
 * Đối chiếu **shape** literal (soạn tay theo ĐÚNG call site thật, xem
 * docstring `outbox-event-emit.schemas.ts`) cho 18/22 event
 * `API_EMITTABLE_EVENT_TYPES` đang thật sự có nơi gọi `outbox.emit()` trong
 * `apps/api/src` — cùng cơ chế `bot-gateway.contract.spec.ts`
 * (`CONTRACT-BOT-*`): literal tự soạn, Zod `.parse()`, KHÔNG spin
 * `TestingModule`/Postgres thật, KHÔNG gọi service thật.
 *
 * **KHÔNG cover** `order.created`/`order.refunded`/
 * `enrollment.status_changed`/`notification.created`
 * — GAP THẬT, không phải bỏ sót: 4 event này khai báo hợp lệ trong
 * `API_EMITTABLE_EVENT_TYPES` (type union biên dịch qua) nhưng KHÔNG có bất
 * kỳ call site `.outbox.emit(` nào trong toàn bộ `apps/api/src` tính tới
 * 2026-08-30 (đã grep xác nhận) — nghĩa là tính năng nghiệp vụ tương ứng
 * (tạo đơn hàng phát event riêng, hoàn tiền đơn hàng phát event riêng ngoài
 * `enrollment.refunded`, đổi trạng thái ghi danh dạng suspend/unsuspend,
 * tạo thông báo) CHƯA ĐƯỢC CÀI ĐẶT. Viết schema/test cho các event này sẽ
 * tạo cảm giác an toàn giả (test PASS nhưng không bảo vệ code nào cả) — xem
 * `KNOWN_ISSUES.md` mục "4/19 event chưa có call site thật" cho hướng làm
 * khi Panda quyết định ưu tiên.
 *
 * **2 lớp, không phải 1** (sửa 2026-08-25 sau review độc lập FAIL — lớp literal
 * một mình KHÔNG phát hiện drift với implementation thật):
 *   1. Lớp NÀY (literal tự soạn) — kiểm shape nhanh, cô lập, không phụ thuộc
 *      service/DI; 2 test `CONTRACT-EVENT-DRIFT-*` cuối file chứng minh
 *      không tautological (schema thật sự reject sai shape).
 *   2. Lớp REAL-CAPTURE — `expect(() => xEmitSchema.parse((outbox.emit as
 *      jest.Mock).mock.calls[n][1])).not.toThrow()` chèn thêm vào chính
 *      test happy-path đã gọi service thật (mock DI) trong từng
 *      `*.service.spec.ts`: `submissions.service.spec.ts`,
 *      `forms.service.spec.ts`, `enrollment.service.spec.ts`,
 *      `escalations.service.spec.ts`, `cohorts.service.spec.ts`,
 *      `curriculum.service.spec.ts`. Lớp này validate payload **emit thật**
 *      (không phải literal người viết test tự soạn) — đây mới là lớp thật
 *      sự phát hiện drift nếu call site đổi payload mà quên cập nhật schema.
 *      Quá trình sửa lớp 2 cũng bắt được 1 lỗi thật trong schema: ban đầu
 *      `correlationId: z.string()` (required) — SAI, vì mọi method service
 *      khai báo `correlationId?: string` (optional), test CAS reopen/close ở
 *      `escalations.service.spec.ts` gọi không truyền correlationId nên giá
 *      trị thật là `undefined` → đã sửa thành `.optional()` ở toàn bộ 13
 *      schema có mặt LÚC ĐÓ (2026-08-25) trong `outbox-event-emit.schemas.ts`;
 *      hai schema thêm sau (`escalation.assigned` 30/08, `enrollment.created`
 *      05/09) cũng khai `.optional()`, nay là 15.
 */
describe("Outbox Event Contract Suite (CONTRACT-EVENT-*)", () => {
  it("CONTRACT-EVENT-01: submission.created khớp submissionCreatedEmitSchema", () => {
    const input: EmitOutboxEventInput = {
      eventType: "submission.created",
      aggregateId: 501n,
      payload: {
        submission_id: "501",
        enrollment_id: "77",
        assignment_id: "3",
        attempt_no: 1,
        is_late: false,
      },
      correlationId: "cid-sub-created-1",
    };
    expect(() => submissionCreatedEmitSchema.parse(input)).not.toThrow();
  });

  it("CONTRACT-EVENT-02: submission.reviewed khớp submissionReviewedEmitSchema (score có giá trị)", () => {
    const input: EmitOutboxEventInput = {
      eventType: "submission.reviewed",
      aggregateId: 501n,
      payload: {
        submission_id: "501",
        review_id: "9",
        status: "approved",
        score: "9.50",
        reviewer_id: "12",
      },
      correlationId: "cid-sub-reviewed-1",
    };
    expect(() => submissionReviewedEmitSchema.parse(input)).not.toThrow();
  });

  it("CONTRACT-EVENT-03: submission.reviewed khớp schema khi score=null (input.score falsy)", () => {
    const input: EmitOutboxEventInput = {
      eventType: "submission.reviewed",
      aggregateId: 501n,
      payload: {
        submission_id: "501",
        review_id: "10",
        status: "needs_revision",
        score: null,
        reviewer_id: "12",
      },
      correlationId: "cid-sub-reviewed-2",
    };
    expect(() => submissionReviewedEmitSchema.parse(input)).not.toThrow();
  });

  it("CONTRACT-EVENT-04: form.submitted khớp schema — có user_id (không anonymous)", () => {
    const input: EmitOutboxEventInput = {
      eventType: "form.submitted",
      aggregateId: 88n,
      payload: {
        form_response_id: "88",
        form_assignment_id: "4",
        user_id: "42",
      },
      correlationId: "cid-form-1",
    };
    expect(() => formSubmittedEmitSchema.parse(input)).not.toThrow();
  });

  it("CONTRACT-EVENT-05: form.submitted khớp schema — user_id VẮNG MẶT khi anonymous (INV-016)", () => {
    const input: EmitOutboxEventInput = {
      eventType: "form.submitted",
      aggregateId: 89n,
      payload: {
        form_response_id: "89",
        form_assignment_id: "4",
        // KHÔNG có key `user_id` — đúng hành vi thật (spread rỗng khi anonymous).
      },
      correlationId: "cid-form-2",
    };
    expect(() => formSubmittedEmitSchema.parse(input)).not.toThrow();
    expect("user_id" in input.payload).toBe(false);
  });

  it("CONTRACT-EVENT-06: enrollment.refunded khớp enrollmentRefundedEmitSchema", () => {
    const input: EmitOutboxEventInput = {
      eventType: "enrollment.refunded",
      aggregateId: 77n,
      payload: {
        enrollment_id: "77",
        order_id: "55",
        refund_id: "3",
        total_amount: "1500000.00",
        reason: "student_request",
      },
      correlationId: "cid-enr-refunded-1",
    };
    expect(() => enrollmentRefundedEmitSchema.parse(input)).not.toThrow();
  });

  it("CONTRACT-EVENT-07: enrollment.deferred khớp enrollmentDeferredEmitSchema", () => {
    const input: EmitOutboxEventInput = {
      eventType: "enrollment.deferred",
      aggregateId: 77n,
      payload: {
        enrollment_id: "77",
        credit_account_id: "6",
        credit_amount: "1500000.00",
        credit_new_balance: "1500000.00",
        reason: "medical",
        expires_at: "2027-08-24T00:00:00.000Z",
      },
      correlationId: "cid-enr-deferred-1",
    };
    expect(() => enrollmentDeferredEmitSchema.parse(input)).not.toThrow();
  });

  it("CONTRACT-EVENT-08: escalation.created khớp escalationCreatedEmitSchema", () => {
    const input: EmitOutboxEventInput = {
      eventType: "escalation.created",
      aggregateId: 9n,
      payload: {
        ticket_id: "9",
        user_id: "42",
        cohort_id: "7",
        reason: "billing_question",
      },
      correlationId: "cid-esc-created-1",
    };
    expect(() => escalationCreatedEmitSchema.parse(input)).not.toThrow();
  });

  it("CONTRACT-EVENT-09: escalation.answered khớp escalationAnsweredEmitSchema", () => {
    const input: EmitOutboxEventInput = {
      eventType: "escalation.answered",
      aggregateId: 9n,
      payload: {
        ticket_id: "9",
        answered_by_user_id: "12",
      },
      correlationId: "cid-esc-answered-1",
    };
    expect(() => escalationAnsweredEmitSchema.parse(input)).not.toThrow();
  });

  it("CONTRACT-EVENT-10: escalation.reopened khớp escalationReopenedEmitSchema", () => {
    const input: EmitOutboxEventInput = {
      eventType: "escalation.reopened",
      aggregateId: 9n,
      payload: {
        ticket_id: "9",
        user_id: "42",
      },
      correlationId: "cid-esc-reopened-1",
    };
    expect(() => escalationReopenedEmitSchema.parse(input)).not.toThrow();
  });

  it("CONTRACT-EVENT-11: escalation.closed khớp escalationClosedEmitSchema", () => {
    const input: EmitOutboxEventInput = {
      eventType: "escalation.closed",
      aggregateId: 9n,
      payload: {
        ticket_id: "9",
        close_reason: "student_confirmed",
      },
      correlationId: "cid-esc-closed-1",
    };
    expect(() => escalationClosedEmitSchema.parse(input)).not.toThrow();
  });

  it("CONTRACT-EVENT-12: cohort.enrollment_opened khớp cohortEnrollmentOpenedEmitSchema", () => {
    const input: EmitOutboxEventInput = {
      eventType: "cohort.enrollment_opened",
      aggregateId: 7n,
      payload: {
        cohort_id: "7",
        cohort_code: "K01",
        course_id: "1",
        curriculum_version_id: "2",
      },
      correlationId: "cid-cohort-opened-1",
    };
    expect(() => cohortEnrollmentOpenedEmitSchema.parse(input)).not.toThrow();
  });

  it("CONTRACT-EVENT-13: session.rescheduled khớp sessionRescheduledEmitSchema", () => {
    const input: EmitOutboxEventInput = {
      eventType: "session.rescheduled",
      aggregateId: 21n,
      payload: {
        cohort_session_id: "21",
        cohort_id: "7",
        old_session_date: "2026-09-01T00:00:00.000Z",
        new_session_date: "2026-09-03T00:00:00.000Z",
        calendar_sequence: 2,
      },
      correlationId: "cid-session-rescheduled-1",
    };
    expect(() => sessionRescheduledEmitSchema.parse(input)).not.toThrow();
  });

  it("CONTRACT-EVENT-14: curriculum.published khớp curriculumPublishedEmitSchema", () => {
    const input: EmitOutboxEventInput = {
      eventType: "curriculum.published",
      aggregateId: 2n,
      payload: {
        curriculum_version_id: "2",
        course_id: "1",
        version_code: "V1",
      },
      correlationId: "cid-curriculum-published-1",
    };
    expect(() => curriculumPublishedEmitSchema.parse(input)).not.toThrow();
  });

  it("CONTRACT-EVENT-15: curriculum.cloned khớp curriculumClonedEmitSchema", () => {
    const input: EmitOutboxEventInput = {
      eventType: "curriculum.cloned",
      aggregateId: 3n,
      payload: {
        source_curriculum_version_id: "2",
        new_curriculum_version_id: "3",
        course_id: "1",
        version_code: "V2-draft",
        cloned_lesson_count: 9,
      },
      correlationId: "cid-curriculum-cloned-1",
    };
    expect(() => curriculumClonedEmitSchema.parse(input)).not.toThrow();
  });

  it("CONTRACT-EVENT-16: aggregateType của cả 19 event trong API_EMITTABLE_EVENT_TYPES khớp §4.2 Canonical Event Catalog", () => {
    // Copy TAY từ cột "Aggregate Type" của bảng §4.2 (SPEC-cross-core-bot.md
    // dòng 637-662) cho đúng các dòng có "hnca-api" trong cột Producer —
    // đóng băng để phát hiện lệch nếu `AGGREGATE_TYPE_BY_EVENT` bị sửa nhầm
    // sau này (vd copy-paste sai khi thêm event mới).
    const expectedAggregateTypeByEvent: Record<string, string> = {
      "order.created": "order",
      "order.refunded": "order",
      "enrollment.status_changed": "enrollment",
      // 2026-09-05 — thêm cho lệnh 7 `POST /v1/enrollments` (SPEC-web §8
      // v4.11). §4.2 ghi Aggregate Type = `enrollment`. Cột Producer của §4.2
      // đã được cập nhật 2026-09-06 (Panda chốt) thành `hnca-api` **và**
      // `hnca-worker` — hai đường cùng tồn tại, §8a mục 2.
      "enrollment.created": "enrollment",
      "enrollment.deferred": "enrollment",
      "enrollment.refunded": "enrollment",
      "submission.created": "submission",
      "submission.reviewed": "submission",
      "escalation.created": "escalation",
      "escalation.assigned": "escalation",
      "escalation.answered": "escalation",
      "escalation.closed": "escalation",
      "escalation.reopened": "escalation",
      "notification.created": "notification",
      "curriculum.published": "curriculum",
      "curriculum.cloned": "curriculum",
      "cohort.enrollment_opened": "cohort",
      "session.rescheduled": "session",
      // 2026-09-11 — DR-web-hoc-vien-v1 §7 D16: sự kiện MỚI, không có trong §4.2 Canonical Event
      // Catalog gốc (khác mọi dòng khác của bảng này) — Aggregate Type suy từ CÙNG aggregate
      // `session` như `session.rescheduled` (docstring `outbox-event.types.ts`).
      "session.location_changed": "session",
      "form.submitted": "form",
      // T1b (`.ai/DC-zalo-T1b.md` Task 1) — sự kiện MỚI, không có mặt trong §4.2 Canonical Event
      // Catalog gốc (khác mọi dòng khác của bảng này, cùng tiền lệ `session.location_changed`).
      "zalo.link.created": "zalo_link",
      "enrollment.link_reminder_requested": "enrollment",
      "chung_nhan.issued": "chung_nhan",
      "hoc_bu.scheduled": "hoc_bu",
      "hoc_bu.cancelled": "hoc_bu",
      "enrollment.withdrawn": "enrollment",
      "thu_vien.bai.duyet": "thu_vien_bai",
      "thu_vien.bai.tu_choi": "thu_vien_bai",
      "thu_vien.bai.go": "thu_vien_bai",
      "thu_vien.bai.moi": "thu_vien_bai",
      "thu_vien.binh_luan.moi": "thu_vien_binh_luan",
    };

    expect(API_EMITTABLE_EVENT_TYPES.length).toBe(31);
    for (const eventType of API_EMITTABLE_EVENT_TYPES) {
      expect(AGGREGATE_TYPE_BY_EVENT[eventType]).toBe(expectedAggregateTypeByEvent[eventType]);
    }
  });

  it("CONTRACT-EVENT-17: escalation.assigned khớp escalationAssignedEmitSchema", () => {
    const input: EmitOutboxEventInput = {
      eventType: "escalation.assigned",
      aggregateId: 9n,
      payload: {
        ticket_id: "9",
        assigned_to_user_id: "77",
        assigned_by_user_id: "12",
        cohort_id: "7",
      },
      correlationId: "cid-esc-assigned-1",
    };
    expect(() => escalationAssignedEmitSchema.parse(input)).not.toThrow();
  });

  /**
   * CONTRACT-EVENT-18 — thêm 2026-09-06.
   *
   * Vì sao tới giờ mới có: `enrollment.created` được thêm vào
   * `API_EMITTABLE_EVENT_TYPES` ngày 05/09 (lệnh 7) và lúc đó CHỈ được phủ ở
   * lớp 2 real-capture (`enrollment.service.spec.ts`), không có test literal ở
   * lớp 1. Review độc lập vòng 5 (06/09) bắt đúng: docstring đầu file khai
   * "15/19 event" trong khi lớp 1 mới test 14 — con số nói ngược chính file.
   *
   * Đóng bằng cách THÊM COVERAGE chứ không hạ con số cho khớp: hai lớp phủ hai
   * thứ khác nhau (lớp 1 đóng băng shape lúc viết, lớp 2 bắt drift của call
   * site thật), nên thiếu lớp 1 là thiếu thật, không phải thừa chữ.
   *
   * Payload gồm `email` + `sdt` theo v4.12 (Panda chốt 06/09) — đánh đổi PII
   * ghi ở `08. SPEC-security.md` §6.7.
   */
  it("CONTRACT-EVENT-18: enrollment.created khớp enrollmentCreatedEmitSchema", () => {
    const input: EmitOutboxEventInput = {
      eventType: "enrollment.created",
      aggregateId: 900n,
      payload: {
        enrollment_id: "900",
        user_id: "50",
        cohort_id: "7",
        status: "active",
        email: "hocvien@example.com",
        sdt: "0900000000",
      },
      correlationId: "cid-enr-created-1",
    };
    expect(() => enrollmentCreatedEmitSchema.parse(input)).not.toThrow();
  });

  /** `sdt` nullable — học viên không có số điện thoại vẫn hợp lệ. */
  it("CONTRACT-EVENT-18b: enrollment.created với sdt = null vẫn khớp schema", () => {
    const input: EmitOutboxEventInput = {
      eventType: "enrollment.created",
      aggregateId: 901n,
      payload: {
        enrollment_id: "901",
        user_id: "51",
        cohort_id: "7",
        status: "active",
        email: "khongcosdt@example.com",
        sdt: null,
      },
      correlationId: "cid-enr-created-2",
    };
    expect(() => enrollmentCreatedEmitSchema.parse(input)).not.toThrow();
  });

  /**
   * CONTRACT-EVENT-19 — thêm 2026-09-11 (DR-web-hoc-vien-v1 §7 D16, PLAN-web-hoc-vien-F-offline
   * Task 1). Payload CHỈ HAI field, khác `session.rescheduled` (CONTRACT-EVENT-13) có thêm
   * `old_session_date`/`new_session_date`/`calendar_sequence` — Control notes plan F: shape EXACT
   * `{ cohort_id, cohort_session_id }`.
   */
  it("CONTRACT-EVENT-19: session.location_changed khớp sessionLocationChangedEmitSchema", () => {
    const input: EmitOutboxEventInput = {
      eventType: "session.location_changed",
      aggregateId: 21n,
      payload: {
        cohort_id: "7",
        cohort_session_id: "21",
      },
      correlationId: "cid-session-location-changed-1",
    };
    expect(() => sessionLocationChangedEmitSchema.parse(input)).not.toThrow();
  });

  /** CONTRACT-EVENT-20 — T1b Task 2, `unlink_url` thêm cùng `ZaloUnlinkTokenService`. */
  it("CONTRACT-EVENT-20: zalo.link.created khớp zaloLinkCreatedEmitSchema", () => {
    const input: EmitOutboxEventInput = {
      eventType: "zalo.link.created",
      aggregateId: 1n,
      payload: {
        link_id: "1",
        user_id: "42",
        zalo_display_name: "Nguyễn Văn A",
        linked_via: "auto_phone",
        unlink_url: "https://app.hungnghiepcungai.com/huy-lien-ket-zalo?t=abc.def",
        linked_at: "2026-09-23T10:00:00.000Z",
      },
      correlationId: "cid-zalo-link-created-1",
    };
    expect(() => zaloLinkCreatedEmitSchema.parse(input)).not.toThrow();
  });

  it("CONTRACT-EVENT-21: enrollment.link_reminder_requested khớp schema, ngày sai dạng bị reject", () => {
    const input: EmitOutboxEventInput = {
      eventType: "enrollment.link_reminder_requested",
      aggregateId: 7n,
      payload: { enrollment_id: "7", user_id: "42", cohort_id: "3", reminder_date: "2026-10-08" },
      correlationId: "cid-link-reminder-1",
    };
    expect(() => enrollmentLinkReminderRequestedEmitSchema.parse(input)).not.toThrow();
    expect(() => enrollmentLinkReminderRequestedEmitSchema.parse({ ...input, payload: { ...input.payload, reminder_date: "08/10/2026" } })).toThrow();
  });

  it("CONTRACT-EVENT-22: chung_nhan.issued khớp schema, payload thiếu khoá hoặc thừa trường bị reject", () => {
    const input: EmitOutboxEventInput = {
      eventType: "chung_nhan.issued",
      aggregateId: 11n,
      payload: { chung_nhan_id: "11", cohort_id: "3", user_id: "42" },
      correlationId: "cid-chung-nhan-1",
    };
    expect(() => chungNhanIssuedEmitSchema.parse(input)).not.toThrow();
    expect(() => chungNhanIssuedEmitSchema.parse({ ...input, payload: { chung_nhan_id: "11", cohort_id: "3" } })).toThrow();
    expect(() => chungNhanIssuedEmitSchema.parse({ ...input, payload: { ...input.payload, email: "a@b.c" } })).toThrow();
  });

  it("CONTRACT-EVENT-23: hoc_bu.scheduled và hoc_bu.cancelled khớp schema, payload thiếu khoá hoặc thừa trường bị reject", () => {
    for (const [eventType, schema] of [
      ["hoc_bu.scheduled", hocBuScheduledEmitSchema],
      ["hoc_bu.cancelled", hocBuCancelledEmitSchema],
    ] as const) {
      const input = { eventType, aggregateId: 7n, payload: { hoc_bu_id: "7", cohort_id: "3", user_id: "42" }, correlationId: "cid-hoc-bu-1" };
      expect(() => schema.parse(input)).not.toThrow();
      expect(() => schema.parse({ ...input, payload: { hoc_bu_id: "7", cohort_id: "3" } })).toThrow();
      expect(() => schema.parse({ ...input, payload: { ...input.payload, email: "a@b.c" } })).toThrow();
    }
  });

  it("CONTRACT-EVENT-24: enrollment.withdrawn khớp schema, payload thiếu khoá hoặc thừa trường (kể cả reason) bị reject", () => {
    const input: EmitOutboxEventInput = {
      eventType: "enrollment.withdrawn",
      aggregateId: 12n,
      payload: { enrollment_id: "12", cohort_id: "3", user_id: "42" },
      correlationId: "cid-withdrawn-1",
    };
    expect(() => enrollmentWithdrawnEmitSchema.parse(input)).not.toThrow();
    expect(() => enrollmentWithdrawnEmitSchema.parse({ ...input, payload: { enrollment_id: "12", cohort_id: "3" } })).toThrow();
    expect(() => enrollmentWithdrawnEmitSchema.parse({ ...input, payload: { ...input.payload, reason: "nội bộ" } })).toThrow();
  });

  it("CONTRACT-EVENT-25: năm sự kiện thông báo của mục Tài liệu khớp schema; thiếu người nhận, người nhận sai dạng hoặc trường thừa (nội dung bình luận) bị reject", () => {
    const bai = { bai_id: "7", slug: "bai-viet-mau", tieu_de: "Bài viết mẫu", nguoi_nhan_ids: ["42"] };
    const truong = [
      ["thu_vien.bai.duyet", thuVienBaiDuyetEmitSchema, { ...bai, la_ban_sua: false }],
      ["thu_vien.bai.tu_choi", thuVienBaiTuChoiEmitSchema, { ...bai, ly_do: "Cần thêm ví dụ" }],
      ["thu_vien.bai.go", thuVienBaiGoEmitSchema, { ...bai, ly_do: "Trùng bài" }],
      ["thu_vien.bai.moi", thuVienBaiMoiEmitSchema, { ...bai, ten_tac_gia: "Nguyễn Văn A" }],
      ["thu_vien.binh_luan.moi", thuVienBinhLuanMoiEmitSchema, { ...bai, binh_luan_id: "9", ten_nguoi_viet: "Trần B", chu_binh_luan_goc_id: null }],
    ] as const;
    for (const [eventType, schema, payload] of truong) {
      const input = { eventType, aggregateId: 7n, payload, correlationId: "cid-thu-vien-1" };
      expect(() => schema.parse(input)).not.toThrow();
      expect(() => schema.parse({ ...input, payload: { ...payload, nguoi_nhan_ids: [] } })).toThrow();
      expect(() => schema.parse({ ...input, payload: { ...payload, nguoi_nhan_ids: ["abc"] } })).toThrow();
      expect(() => schema.parse({ ...input, payload: { ...payload, noi_dung: "nội dung bình luận" } })).toThrow();
      const { slug: _slug, ...thieuSlug } = payload;
      expect(() => schema.parse({ ...input, payload: thieuSlug })).toThrow();
    }
  });

  it("CONTRACT-EVENT-DRIFT-01: thiếu field bắt buộc bị Zod reject (suite không tautological)", () => {
    const brokenInput = {
      eventType: "submission.created",
      aggregateId: 501n,
      payload: {
        submission_id: "501",
        // thiếu enrollment_id/assignment_id/attempt_no/is_late — phải reject.
      },
      correlationId: "cid-broken-1",
    };
    expect(() => submissionCreatedEmitSchema.parse(brokenInput)).toThrow();
  });

  it("CONTRACT-EVENT-DRIFT-02: field thừa ngoài shape đã freeze bị Zod reject (.strict())", () => {
    const brokenInput = {
      eventType: "escalation.closed",
      aggregateId: 9n,
      payload: {
        ticket_id: "9",
        close_reason: "student_confirmed",
        unexpected_extra_field: "should not be here",
      },
      correlationId: "cid-broken-2",
    };
    expect(() => escalationClosedEmitSchema.parse(brokenInput)).toThrow();
  });
});
