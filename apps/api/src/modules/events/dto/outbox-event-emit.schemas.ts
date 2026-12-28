import { z } from "zod";

/**
 * `CONTRACT-EVENT-*` (`docs/spec/10. SPEC-testing.md §6`) — Zod schema cho tham số
 * TRUYỀN VÀO `OutboxWriterService.emit()` (KHÔNG PHẢI row `outbox_events`
 * cuối cùng — `eventId`/`aggregateType`/`status` do chính `emit()` tự sinh,
 * đã có test mechanic riêng ở `outbox-writer.service.spec.ts`, không lặp
 * lại ở đây).
 *
 * NGUỒN SỰ THẬT của từng schema: **literal thật đọc trực tiếp từ call site
 * trong code** (không phải suy diễn từ `SPEC-cross-core-bot.md §4.2` — bảng
 * đó chỉ có mô tả nghiệp vụ dạng văn xuôi, KHÔNG có payload schema hình
 * thức). Với 18/22 event `hnca-api` thật sự emit (đếm từ
 * `API_EMITTABLE_EVENT_TYPES` — 22 phần tử — và số schema định nghĩa trong
 * chính file này), đối
 * chiếu call site cụ thể:
 *   - `submission.created` → `submissions.service.ts`
 *   - `submission.reviewed` → `submissions.service.ts`
 *   - `form.submitted` → `forms.service.ts` (payload CÓ NHÁNH: `user_id`
 *     vắng mặt hoàn toàn khi `responseMode === "anonymous_to_staff"` —
 *     INV-016, migration 005 dòng 245-248 — leak `user_id` vào outbox phá
 *     lời hứa ẩn danh vì event này có consumer ngoài `hnca-api`, n8n)
 *   - `enrollment.refunded` / `enrollment.deferred` / `enrollment.created` →
 *     `enrollment.service.ts`
 *   - `escalation.created` / `.assigned` / `.answered` / `.reopened` / `.closed` →
 *     `escalations.service.ts`
 *   - `cohort.enrollment_opened` / `session.rescheduled` / `session.location_changed` →
 *     `cohorts.service.ts`
 *   - `curriculum.published` / `curriculum.cloned` → `curriculum.service.ts`
 *
 * `correlationId` để `.optional()` ở MỌI schema — đối chiếu thật với chữ ký
 * từng method service (`grep "correlationId?: string"` trên toàn bộ
 * `apps/api/src/modules/**\/*.service.ts` xác nhận 100% khai báo optional,
 * không có method nào bắt buộc), và `OutboxWriterService`'s
 * `EmitOutboxEventInput.correlationId` cũng optional. Test thật (CAS reopen/
 * close ở `escalations.service.spec.ts`) chứng minh giá trị runtime CÓ THỂ
 * là `undefined` khi caller không truyền — required sẽ reject payload hợp lệ.
 *
 * **CƠ CHẾ PHÁT HIỆN DRIFT (cập nhật 2026-08-25 sau review độc lập FAIL)**:
 * schema ở đây được đối chiếu 2 lớp, không chỉ 1 — xem docstring đầy đủ ở
 * `outbox-event.contract.spec.ts`. Tóm tắt: lớp 1 (literal tự soạn trong
 * chính file `outbox-event.contract.spec.ts`) đóng băng shape TẠI THỜI ĐIỂM
 * VIẾT, không tự phát hiện drift một mình. Lớp 2 (real-capture — thêm vào
 * test happy-path CÓ SẴN trong `submissions/forms/enrollment/escalations/
 * cohorts/curriculum.service.spec.ts`, gọi `xEmitSchema.parse((outbox.emit
 * as jest.Mock).mock.calls[n][1])`) validate payload **emit thật** từ service
 * thật (chỉ mock DI Prisma/OutboxWriterService) — đây là lớp thật sự phát
 * hiện nếu call site đổi payload mà quên cập nhật schema, và đã bắt được 1
 * bug thật khi thêm (`correlationId` sai required, xem đoạn trên). Giới hạn
 * còn lại: lớp 2 chỉ chạm nhánh happy-path ĐANG CÓ test, nhánh khác của
 * cùng service (nếu có, chưa có test riêng) không được lớp 2 phủ.
 *
 * **Ngoại lệ lớp 2 cho `session.location_changed` (2026-09-11)**: `setSessionLocation` KHÔNG
 * có test happy-path mock-DI trong `cohorts.service.spec.ts` (cùng tiền lệ `setSessionRecording`
 * — D4 — vốn cũng chỉ có integration test thật, không có unit mock). Lớp 2 real-capture ở đây
 * chạy trên MỘT dòng `outbox_events` THẬT (đọc lại từ Postgres, không phải `jest.Mock.mock.calls`)
 * trong `cohort-session-location.integration.spec.ts` — mạnh hơn bản mock-DI vì đi qua toàn bộ
 * `OutboxWriterService.emit()` thật, không chỉ tham số truyền vào nó.
 *

 * **GAP THẬT phát hiện 2026-08-24 (ghi ở `KNOWN_ISSUES.md`, KHÔNG che
 * giấu)**: 4/22 event trong `API_EMITTABLE_EVENT_TYPES` (`order.created`,
 * `order.refunded`, `enrollment.status_changed`,
 * `notification.created`) KHÔNG có bất kỳ call site `.outbox.emit(` nào
 * trong toàn bộ `apps/api/src` (đã grep xác nhận — chỉ xuất hiện trong
 * literal ví dụ của `outbox-writer.service.spec.ts`, không phải nghiệp vụ
 * thật). KHÔNG viết schema cho 4 event này — không có call site thật để
 * đối chiếu, viết schema suy diễn từ văn xuôi §4.2 sẽ tạo cảm giác an toàn
 * giả (schema PASS nhưng không bảo vệ gì vì code thật chưa tồn tại).
 */

export const submissionCreatedEmitSchema = z
  .object({
    eventType: z.literal("submission.created"),
    aggregateId: z.bigint(),
    payload: z
      .object({
        submission_id: z.string(),
        enrollment_id: z.string(),
        assignment_id: z.string(),
        attempt_no: z.number().int().nonnegative(),
        is_late: z.boolean(),
      })
      .strict(),
    correlationId: z.string().optional(),
  })
  .strict();

export const submissionReviewedEmitSchema = z
  .object({
    eventType: z.literal("submission.reviewed"),
    aggregateId: z.bigint(),
    payload: z
      .object({
        submission_id: z.string(),
        review_id: z.string(),
        status: z.string(),
        score: z.string().nullable(),
        reviewer_id: z.string(),
      })
      .strict(),
    correlationId: z.string().optional(),
  })
  .strict();

/** `payload.user_id` vắng mặt hoàn toàn khi anonymous (không phải `undefined` tường minh — INV-016). */
export const formSubmittedEmitSchema = z
  .object({
    eventType: z.literal("form.submitted"),
    aggregateId: z.bigint(),
    payload: z
      .object({
        form_response_id: z.string(),
        form_assignment_id: z.string(),
        user_id: z.string().optional(),
      })
      .strict(),
    correlationId: z.string().optional(),
  })
  .strict();

export const enrollmentRefundedEmitSchema = z
  .object({
    eventType: z.literal("enrollment.refunded"),
    aggregateId: z.bigint(),
    payload: z
      .object({
        enrollment_id: z.string(),
        order_id: z.string(),
        refund_id: z.string(),
        total_amount: z.string(),
        reason: z.string(),
      })
      .strict(),
    correlationId: z.string().optional(),
  })
  .strict();

/**
 * 2026-09-05 — lệnh 7 `POST /v1/enrollments` (SPEC-web §8 v4.11), call site
 * `enrollment.service.ts`. `hnca-api` là producer THỨ HAI của event này
 * (§4.2 ghi `hnca-worker`; §8a mục 2: hai đường cùng tồn tại).
 *
 * 2026-09-06 (v4.12) — Panda ĐÃ DUYỆT đưa `email` + `sdt` vào payload, đảo
 * ngược lựa chọn trước đó của agent. §4.2 vốn đã phân loại event này
 * "Restricted PII ... kèm email, sđt học viên", nên đây là làm cho code khớp
 * phân loại, không phải mở rộng mới. Đánh đổi (outbox không TTL/purge ⇒ PII
 * tồn vĩnh viễn trong bảng và mọi backup) + điều kiện xem lại ghi ở
 * `08. SPEC-security.md` §6.7.
 */
export const enrollmentCreatedEmitSchema = z
  .object({
    eventType: z.literal("enrollment.created"),
    aggregateId: z.bigint(),
    payload: z
      .object({
        enrollment_id: z.string(),
        user_id: z.string(),
        cohort_id: z.string(),
        status: z.string(),
        // v4.12 — Restricted PII trong payload, Panda chốt 06/09/2026. Lý do
        // và đánh đổi (outbox không có TTL/purge) ở `08. SPEC-security.md`
        // §6.7 + call site `enrollment.service.ts`. `sdt` nullable vì cột DB
        // nullable và §8 không bắt buộc số điện thoại.
        email: z.string(),
        sdt: z.string().nullable(),
        // Gán học viên có sẵn vào lớp (`assignExistingUser`) thêm hai field; `POST /v1/enrollments`
        // không có chúng, nên phía đọc coi là tuỳ chọn. `reopened` = ghi danh cũ được mở lại
        // (worker đổi khoá dedupe email), `activated_at` = ISO của lần kích hoạt đó.
        reopened: z.boolean().optional(),
        activated_at: z.string().optional(),
      })
      .strict(),
    correlationId: z.string().optional(),
  })
  .strict();

export const enrollmentDeferredEmitSchema = z
  .object({
    eventType: z.literal("enrollment.deferred"),
    aggregateId: z.bigint(),
    payload: z
      .object({
        enrollment_id: z.string(),
        credit_account_id: z.string(),
        credit_amount: z.string(),
        credit_new_balance: z.string(),
        reason: z.string(),
        expires_at: z.string(),
      })
      .strict(),
    correlationId: z.string().optional(),
  })
  .strict();

/** `enrollment.withdrawn` — `EnrollmentService.withdrawEnrollment`. Không mang `reason` (lý do nội bộ). */
export const enrollmentWithdrawnEmitSchema = z
  .object({
    eventType: z.literal("enrollment.withdrawn"),
    aggregateId: z.bigint(),
    payload: z
      .object({
        enrollment_id: z.string(),
        cohort_id: z.string(),
        user_id: z.string(),
      })
      .strict(),
    correlationId: z.string().optional(),
  })
  .strict();

/**
 * Năm sự kiện thông báo của mục Tài liệu (`.ai/DC-thu-vien-pr3-tuong-tac.md` N1, N2). Người nhận nằm sẵn trong payload
 * (`nguoi_nhan_ids`, id người dùng dạng chuỗi) vì worker không đọc được bảng thư viện. Payload KHÔNG mang nội dung bình luận:
 * chỉ id bài, slug, tiêu đề bài, tên người bình luận và lý do (với từ chối và gỡ).
 */
const thuVienNguoiNhanSchema = z.array(z.string().regex(/^[1-9][0-9]*$/)).min(1);

const thuVienBaiPayloadSchema = {
  bai_id: z.string(),
  slug: z.string(),
  tieu_de: z.string(),
  nguoi_nhan_ids: thuVienNguoiNhanSchema,
};

export const thuVienBaiDuyetEmitSchema = z
  .object({
    eventType: z.literal("thu_vien.bai.duyet"),
    aggregateId: z.bigint(),
    payload: z.object({ ...thuVienBaiPayloadSchema, la_ban_sua: z.boolean() }).strict(),
    correlationId: z.string().optional(),
  })
  .strict();

export const thuVienBaiTuChoiEmitSchema = z
  .object({
    eventType: z.literal("thu_vien.bai.tu_choi"),
    aggregateId: z.bigint(),
    payload: z.object({ ...thuVienBaiPayloadSchema, ly_do: z.string() }).strict(),
    correlationId: z.string().optional(),
  })
  .strict();

export const thuVienBaiGoEmitSchema = z
  .object({
    eventType: z.literal("thu_vien.bai.go"),
    aggregateId: z.bigint(),
    payload: z.object({ ...thuVienBaiPayloadSchema, ly_do: z.string() }).strict(),
    correlationId: z.string().optional(),
  })
  .strict();

export const thuVienBaiMoiEmitSchema = z
  .object({
    eventType: z.literal("thu_vien.bai.moi"),
    aggregateId: z.bigint(),
    payload: z.object({ ...thuVienBaiPayloadSchema, ten_tac_gia: z.string() }).strict(),
    correlationId: z.string().optional(),
  })
  .strict();

/** `aggregateId` là id bình luận. `chu_binh_luan_goc_id` là người viết bình luận gốc khi đây là lượt trả lời, `null` khi là bình luận gốc. */
export const thuVienBinhLuanMoiEmitSchema = z
  .object({
    eventType: z.literal("thu_vien.binh_luan.moi"),
    aggregateId: z.bigint(),
    payload: z
      .object({
        ...thuVienBaiPayloadSchema,
        binh_luan_id: z.string(),
        ten_nguoi_viet: z.string(),
        chu_binh_luan_goc_id: z.string().regex(/^[1-9][0-9]*$/).nullable(),
      })
      .strict(),
    correlationId: z.string().optional(),
  })
  .strict();

export const escalationCreatedEmitSchema = z
  .object({
    eventType: z.literal("escalation.created"),
    aggregateId: z.bigint(),
    payload: z
      .object({
        ticket_id: z.string(),
        user_id: z.string(),
        cohort_id: z.string(),
        reason: z.string(),
      })
      .strict(),
    correlationId: z.string().optional(),
  })
  .strict();

export const escalationAssignedEmitSchema = z
  .object({
    eventType: z.literal("escalation.assigned"),
    aggregateId: z.bigint(),
    payload: z
      .object({
        ticket_id: z.string(),
        assigned_to_user_id: z.string(),
        assigned_by_user_id: z.string(),
        cohort_id: z.string(),
      })
      .strict(),
    correlationId: z.string().optional(),
  })
  .strict();

export const escalationAnsweredEmitSchema = z
  .object({
    eventType: z.literal("escalation.answered"),
    aggregateId: z.bigint(),
    payload: z
      .object({
        ticket_id: z.string(),
        answered_by_user_id: z.string(),
      })
      .strict(),
    correlationId: z.string().optional(),
  })
  .strict();

export const escalationReopenedEmitSchema = z
  .object({
    eventType: z.literal("escalation.reopened"),
    aggregateId: z.bigint(),
    payload: z
      .object({
        ticket_id: z.string(),
        user_id: z.string(),
      })
      .strict(),
    correlationId: z.string().optional(),
  })
  .strict();

export const escalationClosedEmitSchema = z
  .object({
    eventType: z.literal("escalation.closed"),
    aggregateId: z.bigint(),
    payload: z
      .object({
        ticket_id: z.string(),
        close_reason: z.string(),
      })
      .strict(),
    correlationId: z.string().optional(),
  })
  .strict();

export const cohortEnrollmentOpenedEmitSchema = z
  .object({
    eventType: z.literal("cohort.enrollment_opened"),
    aggregateId: z.bigint(),
    payload: z
      .object({
        cohort_id: z.string(),
        cohort_code: z.string(),
        course_id: z.string(),
        curriculum_version_id: z.string(),
      })
      .strict(),
    correlationId: z.string().optional(),
  })
  .strict();

export const sessionRescheduledEmitSchema = z
  .object({
    eventType: z.literal("session.rescheduled"),
    aggregateId: z.bigint(),
    payload: z
      .object({
        cohort_session_id: z.string(),
        cohort_id: z.string(),
        old_session_date: z.string(),
        new_session_date: z.string(),
        calendar_sequence: z.number().int().nonnegative(),
      })
      .strict(),
    correlationId: z.string().optional(),
  })
  .strict();

/**
 * 2026-09-11 — DR-web-hoc-vien-v1 §7 D16, PLAN-web-hoc-vien-F-offline Task 1, call site
 * `cohorts.service.ts` (`setSessionLocation`). Payload ĐÚNG hai field, KHÔNG có `old_*`/`new_*`
 * như `sessionRescheduledEmitSchema` phía trên — Control notes plan F: shape EXACT
 * `{ cohort_id, cohort_session_id }`, đủ cho worker fan-out (plan F task 2) tra cứu lại session
 * hiện tại thay vì mang trước giá trị cũ/mới của địa điểm.
 */
export const sessionLocationChangedEmitSchema = z
  .object({
    eventType: z.literal("session.location_changed"),
    aggregateId: z.bigint(),
    payload: z
      .object({
        cohort_id: z.string(),
        cohort_session_id: z.string(),
      })
      .strict(),
    correlationId: z.string().optional(),
  })
  .strict();

export const curriculumPublishedEmitSchema = z
  .object({
    eventType: z.literal("curriculum.published"),
    aggregateId: z.bigint(),
    payload: z
      .object({
        curriculum_version_id: z.string(),
        course_id: z.string(),
        version_code: z.string(),
      })
      .strict(),
    correlationId: z.string().optional(),
  })
  .strict();

/**
 * T1b (`.ai/DC-zalo-T1b.md` Task 1/2), call site `zalo-link.service.ts` (`ZaloLinkService
 * .resolveByPhone`). `linked_via` mirrors `zalo_links.linked_via` (`'auto_phone' | 'staff'`).
 * `unlink_url` (Task 2) — link ký sẵn trong thư báo chính chủ, rõ văn (DC §"Quyết định thiết
 * kế" mục 4: "ai đọc được DB đã có quyền cao hơn" — chấp nhận, không mã hoá thêm ở payload).
 * `linked_at` — ISO string, giờ ghép THẬT (`zalo_links.linked_at` từ `RETURNING`), KHÔNG phải
 * giờ fanout worker ghi `notifications` — email hiển thị đúng giờ khách hàng đã liên kết.
 */
export const zaloLinkCreatedEmitSchema = z
  .object({
    eventType: z.literal("zalo.link.created"),
    aggregateId: z.bigint(),
    payload: z
      .object({
        link_id: z.string(),
        user_id: z.string(),
        zalo_display_name: z.string(),
        linked_via: z.string(),
        unlink_url: z.string(),
        linked_at: z.string(),
      })
      .strict(),
    correlationId: z.string().optional(),
  })
  .strict();

/**
 * `enrollment.link_reminder_requested` — `CohortsService.sendZaloLinkReminders`. `reminder_date` là
 * ngày lịch giờ VN (`YYYY-MM-DD`) lúc staff bấm; worker dùng nó trong dedupe key
 * `enrollment:{id}:link-reminder:{reminder_date}` để mỗi học viên nhận tối đa một email/ngày.
 */
export const enrollmentLinkReminderRequestedEmitSchema = z
  .object({
    eventType: z.literal("enrollment.link_reminder_requested"),
    aggregateId: z.bigint(),
    payload: z
      .object({
        enrollment_id: z.string(),
        user_id: z.string(),
        cohort_id: z.string(),
        reminder_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      })
      .strict(),
    correlationId: z.string().optional(),
  })
  .strict();

/**
 * `chung_nhan.issued` — `ChungNhanService.issue`, một event cho mỗi chứng nhận vừa INSERT. Worker đọc
 * snapshot và PDF từ `lop_hoc.chung_nhan` lúc gửi, nên payload chỉ mang khoá.
 */
export const chungNhanIssuedEmitSchema = z
  .object({
    eventType: z.literal("chung_nhan.issued"),
    aggregateId: z.bigint(),
    payload: z
      .object({
        chung_nhan_id: z.string(),
        cohort_id: z.string(),
        user_id: z.string(),
      })
      .strict(),
    correlationId: z.string().optional(),
  })
  .strict();

/**
 * `hoc_bu.scheduled` / `hoc_bu.cancelled` — `HocBuService.assign` / `cancel`, một event cho mỗi lần xếp / huỷ.
 * Worker đọc buổi, giờ và học viên từ `lop_hoc.hoc_bu` lúc gửi nên payload chỉ mang khoá.
 */
const hocBuPayloadSchema = z
  .object({
    hoc_bu_id: z.string(),
    cohort_id: z.string(),
    user_id: z.string(),
  })
  .strict();

export const hocBuScheduledEmitSchema = z
  .object({
    eventType: z.literal("hoc_bu.scheduled"),
    aggregateId: z.bigint(),
    payload: hocBuPayloadSchema,
    correlationId: z.string().optional(),
  })
  .strict();

export const hocBuCancelledEmitSchema = z
  .object({
    eventType: z.literal("hoc_bu.cancelled"),
    aggregateId: z.bigint(),
    payload: hocBuPayloadSchema,
    correlationId: z.string().optional(),
  })
  .strict();

export const curriculumClonedEmitSchema = z
  .object({
    eventType: z.literal("curriculum.cloned"),
    aggregateId: z.bigint(),
    payload: z
      .object({
        source_curriculum_version_id: z.string(),
        new_curriculum_version_id: z.string(),
        course_id: z.string(),
        version_code: z.string(),
        cloned_lesson_count: z.number().int().nonnegative(),
      })
      .strict(),
    correlationId: z.string().optional(),
  })
  .strict();
