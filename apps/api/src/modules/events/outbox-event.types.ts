/**
 * Event Producer Matrix — SPEC-api §10.2, CHỈ các event mà cột "API Role" =
 * "Emits in Same Tx", tức `hnca-api` ĐƯỢC PHÉP ghi outbox cho chúng.
 *
 * ⚠️ "Được phép" KHÁC "đang làm": 22 loại ở đây là số KHAI BÁO (gồm
 * `session.location_changed` — DR-web-hoc-vien-v1 §7 D16, sự kiện MỚI không có mặt trong
 * `SPEC-cross-core-bot.md §4.2` Canonical Event Catalog gốc, xem comment tại chính dòng đó bên
 * dưới), chỉ **18** loại có call site `.outbox.emit(` thật trong `apps/api/src`. Bốn loại còn lại
 * (`order.created`, `order.refunded`, `enrollment.status_changed`,
 * `notification.created`) là tính năng nghiệp vụ chưa cài đặt — xem
 * `KNOWN_ISSUES.md` mục "4/19 event ... KHÔNG có call site thật" (con số đó chưa cập nhật theo
 * lần thêm này — vẫn đúng: 4 event thiếu call site không đổi). Các event Worker-only
 * (order.paid, order.expired, notification.delivered/failed,
 * membership.reconciliation_needed, membership.action_dispatched) — KHÔNG
 * được liệt vào đây, vì OutboxWriterService này chỉ dùng bởi hnca-api.
 *
 * `enrollment.created` TỪNG nằm trong danh sách Worker-only ở đoạn trên; từ
 * v4.11 nó có HAI producer (§8a mục 2) nên đã được chuyển ra — xem comment
 * tại chính dòng của nó bên dưới.
 *
 * TS union ép compile-time — cùng pattern với HNCA_ERROR_CODES
 * (common/exceptions/error-codes.ts): không tự thêm event type mới mà
 * không có dòng tương ứng trong §10.2.
 */
export const API_EMITTABLE_EVENT_TYPES = [
  "order.created",
  "order.refunded",
  "enrollment.status_changed",
  // 2026-09-05 — lệnh 7 `POST /v1/enrollments` (SPEC-web §8 v4.11) là
  // producer ĐẦU TIÊN của event này trong `hnca-api`.
  //
  // LỆCH SPEC ĐÃ ĐÓNG 2026-09-06 (Panda chốt) ở CẢ HAI chỗ — phải sửa cả hai
  // mới hết nói ngược, và vòng review thứ ba mới bắt ra chỗ thứ hai:
  //   * `SPEC-cross-core-bot.md` §4.2 — cột Producer;
  //   * `04. SPEC-api-v2.5.md` §10.2 hàng 5 — Canonical Producer + API Role
  //     (trước đó ghi `hnca-worker` / ❌, tức phủ nhận chính dòng này).
  // Bối cảnh: lúc hai bảng đó được viết, đường duy nhất sinh enrollment là
  // worker sau khi payment allocated. v4.11 §8 thêm đường admin tạo tay và
  // freeze event cho `hnca-api`; hai producer cùng tồn tại là ĐÚNG THIẾT KẾ
  // theo §8a mục 2 — nay §10.2 ghi `hnca-api` / `worker` đúng mẫu hàng 6
  // (`enrollment.status_changed`), sự thật duy nhất cho cả spec lẫn code.
  //
  // Payload mang `email` + `sdt` từ v4.12 (Panda chốt 06/09) — đánh đổi PII
  // ghi ở `08. SPEC-security.md` §6.7.
  //
  // Retry: §4.2 ghi "5 lần" ⇒ KHÔNG thêm vào `SHORT_RETRY_EVENT_TYPES`.
  "enrollment.created",
  "enrollment.deferred",
  "enrollment.refunded",
  "submission.created",
  "submission.reviewed",
  "escalation.created",
  "escalation.assigned",
  "escalation.answered",
  "escalation.closed",
  "escalation.reopened",
  "notification.created",
  "curriculum.published",
  "curriculum.cloned",
  "cohort.enrollment_opened",
  "session.rescheduled",
  // 2026-09-11 — DR-web-hoc-vien-v1 §7 D16, PLAN-web-hoc-vien-F-offline Task 1: staff sửa địa
  // điểm buổi (`PUT /v1/cohort-sessions/:id/location`), call site `cohorts.service.ts`. Sự kiện
  // MỚI — không có mặt trong `SPEC-cross-core-bot.md §4.2` Canonical Event Catalog gốc (khác
  // `session.rescheduled` vốn đã có sẵn ở đó); worker fan-out (plan F task 2) dùng lại bộ tìm
  // người nhận của `session.rescheduled`, `data_json {cohort_id, cohort_session_id}`.
  "session.location_changed",
  "form.submitted",
  // T1b (`.ai/DC-zalo-T1b.md` Task 1) — `ZaloLinkService.resolveByPhone` ghép một zalo_user_id
  // với một học viên. Consumer: `notification_fanout` (worker) — email báo chính chủ, bắt buộc
  // bất kể `notification_preferences.email_enabled`.
  "zalo.link.created",
  // Nút "gửi lại email nhắc liên kết" (`.ai/DC-email-vao-hoc-va-lien-ket-zalo.md` §4): một event cho
  // mỗi học viên chưa nhắn Bé Thông, worker gửi email theo mẫu email vào học.
  "enrollment.link_reminder_requested",
  // Admin cấp chứng nhận hoàn thành (`.ai/DR-chung-nhan.md` §C): một event cho mỗi chứng nhận vừa được
  // INSERT; worker gửi email kèm PDF. aggregate = `chung_nhan`.
  "chung_nhan.issued",
  // Admin xếp / huỷ học bù (`.ai/DR-hoc-bu-bat-buoc.md` §C): worker gửi email bắt buộc cho học viên.
  // aggregate = `hoc_bu`; payload chỉ mang khoá, worker đọc buổi và giờ lúc gửi.
  "hoc_bu.scheduled",
  "hoc_bu.cancelled",
  // Admin rút học viên khỏi lớp (`POST /v1/enrollments/:id/withdraw`): worker gửi email báo chính học
  // viên đó. aggregate = `enrollment`; payload chỉ mang khoá, lý do rút là nội bộ nên không có mặt.
  "enrollment.withdrawn",
  // Mục Tài liệu (`.ai/DC-thu-vien-pr3-tuong-tac.md` N1): duyệt, từ chối ("cần sửa"), gỡ, đăng lần đầu và bình luận mới. Phát trong
  // transaction của thao tác; người nhận nằm sẵn trong payload (`nguoi_nhan_ids`) vì worker không đọc được bảng thư viện.
  // aggregate = `thu_vien_bai` (id bài), riêng bình luận = `thu_vien_binh_luan` (id bình luận).
  "thu_vien.bai.duyet",
  "thu_vien.bai.tu_choi",
  "thu_vien.bai.go",
  "thu_vien.bai.moi",
  "thu_vien.binh_luan.moi",
] as const;

export type ApiEmittableEventType = (typeof API_EMITTABLE_EVENT_TYPES)[number];

/**
 * `SPEC-cross-core-bot.md` §4.2 (Event Catalog) ghi Retry Policy khác nhau
 * theo event: 13/26 event trong TOÀN BỘ catalog = "3 lần" (không chỉ nhóm
 * n8n-eligible — cột `max_attempts` áp dụng cho MỌI consumer đọc row đó,
 * không riêng `n8n_dispatcher`), 13 còn lại = "5 lần"/"5 lần, backoff" — mâu
 * thuẫn với §7.3 (Retry Matrix theo Pipeline, tự nhận "bảng chuẩn duy nhất")
 * định nghĩa outbox dispatch = 1 policy `max_attempts=5` chung cho cả
 * pipeline. Xem `.ai/KNOWN_ISSUES.md` mục "he_thong.outbox_events.max_attempts…"
 * cho đối chiếu đầy đủ.
 *
 * Quyết định (2026-08-25): tôn trọng §4.2 (differentiated theo event) —
 * SPEC-worker §5.2 độc lập liệt CÙNG danh sách "3 lần" này, và pattern
 * business (event tiền/critical retry nhiều hơn, event thông báo/log retry
 * ít hơn) khớp triết lý §7.3 tự mô tả ở chỗ khác. `outbox.poller.ts` (Phase
 * 1a, `apps/worker`) đọc `max_attempts` PER-ROW từ cột DB thay vì hard-code
 * — set giá trị đúng lúc emit là trách nhiệm của `hnca-api` (ở đây).
 *
 * CHỈ 7/13 event "3 lần" của §4.2 nằm trong phạm vi `hnca-api`
 * (`API_EMITTABLE_EVENT_TYPES` ở trên — Producer="hnca-api", bất kể Consumer
 * là `n8n` hay `hnca-worker` nội bộ). LƯU Ý: bản đầu (2026-08-25) chỉ liệt
 * 5 event vì lọc nhầm theo nhóm "n8n-eligible" của `apps/worker` — bỏ sót
 * `escalation.assigned`/`escalation.reopened` (Producer=hnca-api, Consumer=
 * hnca-worker nội bộ, KHÔNG qua n8n) — phát hiện ở review độc lập, đã sửa.
 * 6 event "3 lần" còn lại (`order.expired`, `notification.delivered`,
 * `notification.failed`, `membership.reconciliation_needed`,
 * `membership.action_dispatched`, `file.uploaded`) là Worker-only hoặc chưa
 * có producer code — KHÔNG được liệt ở đây; khi producer đó được viết, PHẢI
 * tự set `max_attempts=3` tương ứng, không phụ thuộc default cột DB.
 */
export const SHORT_RETRY_EVENT_TYPES = new Set<ApiEmittableEventType>([
  "escalation.assigned",
  "escalation.closed",
  "escalation.reopened",
  "curriculum.published",
  "curriculum.cloned",
  "cohort.enrollment_opened",
  "form.submitted",
]);

export const SHORT_RETRY_MAX_ATTEMPTS = 3;
export const DEFAULT_MAX_ATTEMPTS = 5;

/** Aggregate Type theo đúng cột tương ứng của §10.2 — 1-1 với event type. */
export const AGGREGATE_TYPE_BY_EVENT: Record<ApiEmittableEventType, string> = {
  "order.created": "order",
  "order.refunded": "order",
  "enrollment.status_changed": "enrollment",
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
  "session.location_changed": "session",
  "form.submitted": "form",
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
