// Hằng số vận hành — nguồn DUY NHẤT cho retry/poll interval/batch/lease TTL.
// Forbidden Pattern #12 (`05. SPEC-worker-v2.0.md` §14): "Hard-code retry
// constant trong handler" — mọi module Phase 1+ PHẢI import từ đây, không tự
// định nghĩa số riêng.

export interface RetryPolicy {
  readonly baseMs: number;
  readonly maxMs: number;
  readonly maxAttempts: number;
}

// Verbatim §11 — cross-core v3.3 §7.3 là nguồn thẩm quyền, worker không tự
// định nghĩa lại giá trị, chỉ hiện thực hoá.
export const RETRY_MATRIX = {
  outbox_dispatch: { baseMs: 5_000, maxMs: 900_000, maxAttempts: 5 },
  notification_delivery: { baseMs: 30_000, maxMs: 3_600_000, maxAttempts: 5 },
  telegram_action: { baseMs: 60_000, maxMs: 3_600_000, maxAttempts: 5 },
  payment_inbox: { baseMs: 60_000, maxMs: 21_600_000, maxAttempts: 8 },
} as const satisfies Record<string, RetryPolicy>;

export type RetryLane = keyof typeof RETRY_MATRIX;

export interface PollerDefaults {
  readonly pollIntervalMs: number;
  readonly batchSize: number;
  readonly leaseTtlSec: number;
}

// Verbatim §2.3 — bảng poller đăng ký lúc bootstrap. Phase 0 chưa có poller
// nào chạy thật; hằng số khai báo sẵn để Phase 1+ import thẳng.
export const POLLER_DEFAULTS = {
  outbox: { pollIntervalMs: 2_000, batchSize: 50, leaseTtlSec: 60 },
  payment_inbox: { pollIntervalMs: 5_000, batchSize: 10, leaseTtlSec: 300 },
  telegram_action: { pollIntervalMs: 3_000, batchSize: 20, leaseTtlSec: 120 },
  notification_delivery: { pollIntervalMs: 3_000, batchSize: 50, leaseTtlSec: 60 },
} as const satisfies Record<string, PollerDefaults>;

// Adaptive backoff (§2.3): batch rỗng -> tăng dần tới trần này; có việc -> reset ngay.
export const MAX_ADAPTIVE_BACKOFF_MS = 15_000;

// Verbatim cross-core §2.3 (Consumer Registry, Freeze) — xem §0.6
// PLAN-worker-phase1a.md v2. Hard rule cross-core: "Thêm consumer_name mới =
// sửa file này (higher SSoT). Coding agent không được tự đặt tên consumer."
export const CONSUMER_NAME = {
  N8N_DISPATCHER: "n8n_dispatcher",
  TELEGRAM_NOTIFIER: "telegram_notifier",
  TELEGRAM_ENTITLEMENT: "telegram_entitlement",
  NOTIFICATION_FANOUT: "notification_fanout",
  ESCALATION_BRIDGE: "escalation_bridge",
  PAYMENT_PROCESSOR: "payment_processor",
} as const;

export type ConsumerName = (typeof CONSUMER_NAME)[keyof typeof CONSUMER_NAME];

// PLAN-worker-phase2.md §0.1/§0.5 — THAY `N8N_ELIGIBLE_EVENT_TYPES` (Phase 1a)
// hoàn toàn. Registry đa-handler: mỗi event_type map tới DANH SÁCH consumer
// (có thể >1 — vd `session.rescheduled` cần CẢ n8n_dispatcher LẪN
// notification_fanout chạy trên CÙNG 1 row `outbox_events`). Outbox poller
// (`outbox.poller.ts`) tra registry này trong `performExternalEffect`, dispatch
// tuần tự cho từng consumer, mỗi consumer tự transaction/tự dedupe riêng
// (§0.1 — KHÔNG còn 1 transaction dedupe chung cho cả row).
//
// 17 event chỉ n8n_dispatcher (khớp đúng 18 event `N8N_ELIGIBLE_EVENT_TYPES`
// cũ trừ `submission.created` nay đa-handler, `order.paid` PHẢI giữ nguyên —
// Phase 4/Payment Pipeline sẽ thêm NOTIFICATION_FANOUT vào entry này khi
// payload thật được định nghĩa, KHÔNG đoán trước ở Phase 2, §0.3) + 4 event
// notification_fanout (2 multi-handler `session.rescheduled`/
// `submission.created`, 2 event chỉ-fanout `submission.reviewed`/
// `escalation.answered`) — Freeze theo cross-core §2.3 (thẩm quyền cao hơn
// SPEC-worker §5.2 cho danh sách notification_fanout, xem Contradiction
// Register §0.2 PLAN-worker-phase2.md). `submission.created` thêm
// 2026-08-27 (quyết định Panda, đóng `KNOWN_ISSUES.md` — mở rộng scope
// notification_fanout theo §5.2, target = mentor được gán qua
// `trainer_assignments`, KHÔNG cần schema/DDL mới).
export const OUTBOX_HANDLER_REGISTRY = {
  "order.created": [CONSUMER_NAME.N8N_DISPATCHER],
  "order.paid": [CONSUMER_NAME.N8N_DISPATCHER],
  "order.expired": [CONSUMER_NAME.N8N_DISPATCHER],
  "order.refunded": [CONSUMER_NAME.N8N_DISPATCHER],
  "enrollment.created": [CONSUMER_NAME.N8N_DISPATCHER, CONSUMER_NAME.NOTIFICATION_FANOUT],
  "enrollment.status_changed": [CONSUMER_NAME.N8N_DISPATCHER],
  "enrollment.deferred": [CONSUMER_NAME.N8N_DISPATCHER],
  "enrollment.refunded": [CONSUMER_NAME.N8N_DISPATCHER],
  "submission.created": [CONSUMER_NAME.N8N_DISPATCHER, CONSUMER_NAME.NOTIFICATION_FANOUT],
  "escalation.closed": [CONSUMER_NAME.N8N_DISPATCHER],
  "notification.delivered": [CONSUMER_NAME.N8N_DISPATCHER],
  "notification.failed": [CONSUMER_NAME.N8N_DISPATCHER],
  "membership.action_dispatched": [CONSUMER_NAME.N8N_DISPATCHER],
  "curriculum.published": [CONSUMER_NAME.N8N_DISPATCHER],
  "curriculum.cloned": [CONSUMER_NAME.N8N_DISPATCHER],
  "cohort.enrollment_opened": [CONSUMER_NAME.N8N_DISPATCHER],
  "form.submitted": [CONSUMER_NAME.N8N_DISPATCHER],
  "session.rescheduled": [CONSUMER_NAME.N8N_DISPATCHER, CONSUMER_NAME.NOTIFICATION_FANOUT],
  "submission.reviewed": [CONSUMER_NAME.NOTIFICATION_FANOUT],
  "escalation.answered": [CONSUMER_NAME.NOTIFICATION_FANOUT],
  "escalation.assigned": [CONSUMER_NAME.NOTIFICATION_FANOUT],
  // D16 (PLAN-web-hoc-vien-F-offline.md task 2) — CHỈ notification_fanout,
  // không có n8n_dispatcher (plan không yêu cầu tích hợp n8n cho event này).
  "session.location_changed": [CONSUMER_NAME.NOTIFICATION_FANOUT],
  // DC-zalo-T1b Task 2 — CHỈ notification_fanout (thư báo chính chủ). DC không yêu cầu n8n cho
  // event này.
  "zalo.link.created": [CONSUMER_NAME.NOTIFICATION_FANOUT],
  // Email nhắc học viên chưa nhắn Bé Thông (`.ai/DC-email-vao-hoc-va-lien-ket-zalo.md` §4) — CHỈ
  // notification_fanout.
  "enrollment.link_reminder_requested": [CONSUMER_NAME.NOTIFICATION_FANOUT],
  "session.reminder_due": [CONSUMER_NAME.NOTIFICATION_FANOUT],
  // Nhắc người đứng lớp (`session_staff`) cùng mốc 2 giờ với nhắc học viên — CHỈ notification_fanout.
  "session.staff_reminder_due": [CONSUMER_NAME.NOTIFICATION_FANOUT],
  "cohort.thank_you_due": [CONSUMER_NAME.NOTIFICATION_FANOUT],
  // Email chứng nhận hoàn thành kèm PDF (`.ai/DR-chung-nhan.md` §E) — CHỈ notification_fanout.
  "chung_nhan.issued": [CONSUMER_NAME.NOTIFICATION_FANOUT],
  // Email xếp / huỷ lịch học bù (`.ai/DR-hoc-bu-bat-buoc.md` §C1–C2) — CHỈ notification_fanout.
  "hoc_bu.scheduled": [CONSUMER_NAME.NOTIFICATION_FANOUT],
  "hoc_bu.cancelled": [CONSUMER_NAME.NOTIFICATION_FANOUT],
  // Email báo học viên đã được rút khỏi lớp (`docs/spec/SPEC-rut-ghi-danh.md`) — CHỈ notification_fanout.
  "enrollment.withdrawn": [CONSUMER_NAME.NOTIFICATION_FANOUT],
  // Thông báo trong app của mục Tài liệu (`.ai/DC-thu-vien-pr3-tuong-tac.md` N1) — CHỈ notification_fanout, CHỈ kênh web.
  "thu_vien.bai.duyet": [CONSUMER_NAME.NOTIFICATION_FANOUT],
  "thu_vien.bai.tu_choi": [CONSUMER_NAME.NOTIFICATION_FANOUT],
  "thu_vien.bai.go": [CONSUMER_NAME.NOTIFICATION_FANOUT],
  "thu_vien.bai.moi": [CONSUMER_NAME.NOTIFICATION_FANOUT],
  "thu_vien.binh_luan.moi": [CONSUMER_NAME.NOTIFICATION_FANOUT],
} as const satisfies Record<string, readonly ConsumerName[]>;

export type OutboxHandledEventType = keyof typeof OUTBOX_HANDLER_REGISTRY;

/**
 * Lookup an toàn kiểu — `item.event_type` (SQL trả về) là `string` thường,
 * không phải literal union, nên cần hàm này thay vì index trực tiếp bằng
 * `as keyof typeof OUTBOX_HANDLER_REGISTRY` rải rác ở call site. Trả mảng
 * rỗng nếu event_type lạ (không nên xảy ra — `claim()` đã lọc theo đúng
 * `Object.keys(OUTBOX_HANDLER_REGISTRY)`, đây là hàng rào phòng thủ).
 */
export function outboxHandlersFor(eventType: string): readonly ConsumerName[] {
  return (OUTBOX_HANDLER_REGISTRY as Record<string, readonly ConsumerName[] | undefined>)[eventType] ?? [];
}

// Verbatim SPEC-worker §10.2 (bảng đăng ký job) + §10.3 (mẫu SQL reclaim) — chỉ
// 4 job lease-reclaim (9001-9004) trong scope Phase 1b (§16 "4 lease reclaim
// cron"). 8 job còn lại của §10.2 (9101-9108) là Phase 2-6, KHÔNG khai báo ở
// đây (cần business logic ngoài phạm vi "reclaim lease hết hạn thuần
// crash-recovery" — Telegram API, R2, emit event nghiệp vụ...).
export interface LeaseReclaimJobConfig {
  readonly name: string;
  readonly lockId: number;
  readonly intervalMs: number;
  readonly schema: "he_thong" | "dang_ky"; // allowlist — khớp LeaseSchema (runtime/lease.ts)
  readonly table: "outbox_events" | "notification_deliveries" | "payment_provider_events" | "telegram_action_receipts"; // allowlist
  readonly statusColumn: "status" | "processing_status"; // allowlist — payment_provider_events lệch chuẩn (§10.3 dùng "status" chung, bảng này KHÔNG có cột đó)
  readonly processingValue: string;
  readonly targetValue: string;
}

// Bỏ annotation kiểu tường minh — giữ đúng convention RETRY_MATRIX/POLLER_DEFAULTS
// (`as const satisfies` giữ literal type hẹp nhất thay vì rộng ra readonly[]).
export const LEASE_RECLAIM_JOBS = [
  {
    name: "outbox_lease_reclaim",
    lockId: 9001,
    intervalMs: 5 * 60_000,
    schema: "he_thong",
    table: "outbox_events",
    statusColumn: "status",
    processingValue: "processing",
    targetValue: "pending",
  },
  {
    name: "delivery_lease_reclaim",
    lockId: 9002,
    intervalMs: 5 * 60_000,
    schema: "he_thong",
    table: "notification_deliveries",
    statusColumn: "status",
    processingValue: "processing",
    targetValue: "pending",
  },
  {
    name: "payment_lease_reclaim",
    lockId: 9003,
    intervalMs: 10 * 60_000, // §10.2 — payment chậm hơn các pipeline khác
    schema: "dang_ky",
    table: "payment_provider_events",
    statusColumn: "processing_status", // KHÔNG phải "status" — bảng này không có cột đó
    processingValue: "processing",
    targetValue: "received", // KHÔNG phải "pending" — enum bảng này là received/processing/processed/ignored/failed
  },
  {
    name: "action_lease_reclaim",
    lockId: 9004,
    intervalMs: 5 * 60_000,
    schema: "he_thong",
    table: "telegram_action_receipts",
    statusColumn: "status",
    processingValue: "processing",
    targetValue: "pending",
  },
] as const satisfies readonly LeaseReclaimJobConfig[];

// --- session_release (SPEC-worker-release-session.md §3) ---
//
// KHÔNG nhét vào LEASE_RECLAIM_JOBS: job này không reclaim lease, nó bật một
// cột nghiệp vụ. Dùng chung khuôn cron (advisory lock + CronHandle + liveness)
// nhưng khác hẳn về ý nghĩa — gộp vào sẽ làm metric `lease_reclaimed_total` và
// log "đưa job treo về hàng đợi" nói sai về việc đang xảy ra.
//
// lockId 9005: 9001-9004 đã dùng cho 4 lease-reclaim. §10.2 của SPEC-worker
// dành 9101-9108 cho 8 job Phase 2-6, nên 9005 còn trống và nằm đúng nhóm
// "cron hạ tầng" chứ không lấn dải đã quy hoạch.
//
// intervalMs 5 phút vs lead 60 phút ⇒ sai số mở cửa tối đa 5 phút (sớm nhất 60,
// muộn nhất 55 phút trước giờ học). KHÔNG hạ xuống 1 phút để "chính xác hơn":
// đổi lại là 5× lượt đánh DB cho một việc mỗi tuần xảy ra một lần.
export interface SessionReleaseJobConfig {
  readonly name: string;
  readonly lockId: number;
  readonly intervalMs: number;
}

export const SESSION_RELEASE_JOB = {
  name: "session_release",
  lockId: 9005,
  intervalMs: 5 * 60_000,
} as const satisfies SessionReleaseJobConfig;

// --- assistant_history_purge (`.ai/DR-assistant-lich-su-hoi-thoai.md` §2b) ---
//
// Mỗi ngày một lần gọi hàm `he_thong.xoa_lich_su_tro_ly_qua_han()` (migration 025) để xoá luồng
// hội thoại có lượt cuối cũ hơn 12 tháng. Worker KHÔNG có quyền đọc/xoá bảng, chỉ EXECUTE hàm đó.
//
// lockId 9006: sau 9005 (`session_release`), cùng nhóm cron hạ tầng, ngoài dải 9101-9108.
//
// Kuma: push monitor riêng (`KUMA_ASSISTANT_PURGE_PUSH_URL`). Job đẩy một nhịp mỗi ngày nên
// Heartbeat Interval của monitor phải ≥ 2 × 24 giờ (RULES §V9) — xem `09. SPEC-deployment.md` §4.2b.
export interface AssistantPurgeJobConfig {
  readonly name: string;
  readonly lockId: number;
  readonly intervalMs: number;
}

export const ASSISTANT_PURGE_JOB = {
  name: "assistant_history_purge",
  lockId: 9006,
  intervalMs: 24 * 60 * 60_000,
} as const satisfies AssistantPurgeJobConfig;

export const ASSISTANT_ATTACHMENT_PURGE_JOB = {
  name: "assistant_attachment_purge",
  lockId: 9007,
  intervalMs: 24 * 60 * 60_000,
} as const satisfies AssistantPurgeJobConfig;

// --- submission_upload_link_cleanup (dọn `lop_hoc.submission_upload_links`, migration 043/046) ---
//
// Mỗi giờ xoá tối đa `batchSize` link đã hết hạn hoặc đã dùng quá `graceHours`. Bảng chỉ giữ băm
// token; job không đụng bài nộp, upload_intents hay object R2.
//
// graceHours 24: link sống 30 phút (`UPLOAD_LINK_TTL_SECONDS` ở apps/api), nên 24 giờ giữ đủ dấu
// vết để tra "link của em không dùng được" trong ngày hôm sau, và cách xa mọi lượt `markUsed` đang
// chạy (câu đó chỉ đụng link chưa hết hạn).
//
// batchSize 1000 mỗi nhịp: một câu DELETE ngắn, không khoá bảng lâu khi tồn đọng; 24 000 dòng/ngày
// vượt xa số link thật sinh ra.
//
// lockId 9008: sau 9007 (`assistant_attachment_purge`), ngoài dải 9101-9108.
//
// Kuma: push monitor riêng (`KUMA_SUBMISSION_UPLOAD_LINK_CLEANUP_PUSH_URL`), một nhịp mỗi giờ ⇒
// Heartbeat Interval của monitor ≥ 2 giờ (RULES §V9) — xem `09. SPEC-deployment.md` §4.2c.
export interface SubmissionUploadLinkCleanupJobConfig {
  readonly name: string;
  readonly lockId: number;
  readonly intervalMs: number;
  readonly graceHours: number;
  readonly batchSize: number;
}

export const SUBMISSION_UPLOAD_LINK_CLEANUP_JOB = {
  name: "submission_upload_link_cleanup",
  lockId: 9008,
  intervalMs: 60 * 60_000,
  graceHours: 24,
  batchSize: 1000,
} as const satisfies SubmissionUploadLinkCleanupJobConfig;

// --- zoom_webhook (áp event Zoom thô vào buổi học, dọn event quá 90 ngày; migration 058/062) ---
//
// Mỗi 20 giây lấy tối đa `batchSize` event chưa xử lý theo `received_at`, mỗi event một transaction.
// Event lỗi được thử lại theo `retry` (backoff có jitter, `next_attempt_at`); quá `maxAttempts` thì dừng
// ở đó và nhịp Kuma báo `down` cho tới khi có người xem. Cứ `purgeEveryMs` một lần xoá tối đa
// `purgeBatchSize` event có `received_at` quá `retentionDays` ngày (payload có tên, IP người tham gia).
//
// lockId 9021: ngoài dải 9101-9108 và cách xa 9001-9008 để các job Zoom song song (T2/T3/T5) tự chọn
// số riêng của chúng mà không đụng nhau.
//
// Kuma: push monitor riêng (`KUMA_ZOOM_WEBHOOK_PUSH_URL`), một nhịp mỗi 20 giây ⇒ Heartbeat Interval của
// monitor ≥ 60 giây (RULES §V9, gấp đôi chu kỳ đẩy là tối thiểu).
export interface ZoomWebhookJobConfig {
  readonly name: string;
  readonly lockId: number;
  readonly intervalMs: number;
  readonly batchSize: number;
  readonly retry: RetryPolicy;
  readonly retentionDays: number;
  readonly purgeEveryMs: number;
  readonly purgeBatchSize: number;
}

export const ZOOM_WEBHOOK_JOB = {
  name: "zoom_webhook",
  lockId: 9021,
  intervalMs: 20_000,
  batchSize: 50,
  retry: { baseMs: 30_000, maxMs: 3_600_000, maxAttempts: 8 },
  retentionDays: 90,
  purgeEveryMs: 60 * 60_000,
  purgeBatchSize: 1000,
} as const satisfies ZoomWebhookJobConfig;

// --- zoom_meeting_sync (tạo/cập nhật meeting Zoom theo lịch buổi, `.ai/DC-zoom-buoc-1.md` T2) ---
//
// Mỗi phút quét tối đa `batchSize` buổi cần tạo hoặc cập nhật meeting. 60 giây vì giảng viên/staff dời
// buổi rồi chờ meeting khớp giờ; batch 20 giữ một nhịp xong trong vài giây ở mức rate limit của Zoom.
//
// lockId 9009: sau 9008 (`submission_upload_link_cleanup`), ngoài dải 9101-9108.
//
// Kuma: push monitor riêng (`KUMA_ZOOM_MEETINGS_PUSH_URL`), một nhịp mỗi phút ⇒ Heartbeat Interval của
// monitor ≥ 120 giây (RULES §V9).
export interface ZoomMeetingSyncJobConfig {
  readonly name: string;
  readonly lockId: number;
  readonly intervalMs: number;
  readonly batchSize: number;
}

export const ZOOM_MEETING_SYNC_JOB = {
  name: "zoom_meeting_sync",
  lockId: 9009,
  intervalMs: 60_000,
  batchSize: 20,
} as const satisfies ZoomMeetingSyncJobConfig;

// Backoff của MỘT buổi lỗi: 1 phút nhân đôi mỗi lần lỗi liên tiếp, trần 1 giờ. `maxAttempts` không có
// nghĩa ở đây: job không bỏ cuộc với buổi chưa diễn ra (bỏ cuộc im lặng là buổi không có meeting mà không
// ai biết); buổi tự rời hàng đợi khi qua giờ học, và mã lỗi nằm lại trên dòng buổi để tra.
export const ZOOM_MEETING_SYNC_RETRY = {
  baseMs: 60_000,
  maxMs: 3_600_000,
  maxAttempts: Number.MAX_SAFE_INTEGER,
} as const satisfies RetryPolicy;

// --- zoom_registrant_sync (đối soát registrant Zoom theo ghi danh, `.ai/DC-zoom-buoc-1.md` T3) ---
//
// Mỗi phút: chèn dòng `zoom_registrants` còn thiếu cho (buổi Zoom sắp diễn ra × ghi danh `active`), rồi
// gọi Zoom theo lô tối đa 30 người để tạo / huỷ / duyệt lại. Đối soát theo trạng thái ghi danh thay vì theo
// sự kiện vì `suspended` không phát outbox và sự kiện có thể lạc.
//
// `maxCallsPerTick` chặn số lời gọi Zoom của một nhịp (lô 30 ⇒ tối đa 20 × 30 = 600 người/nhịp); phần còn
// lại sang nhịp sau. Các lời gọi nằm cùng nhóm rate limit HEAVY/MEDIUM của Zoom.
//
// lockId 9010: sau 9009 (`zoom_meeting_sync`), ngoài dải 9101-9108.
//
// Kuma: push monitor riêng (`KUMA_ZOOM_REGISTRANTS_PUSH_URL`), một nhịp mỗi phút ⇒ Heartbeat Interval của
// monitor ≥ 120 giây (RULES §V9).
export interface ZoomRegistrantSyncJobConfig {
  readonly name: string;
  readonly lockId: number;
  readonly intervalMs: number;
  readonly maxCallsPerTick: number;
}

export const ZOOM_REGISTRANT_SYNC_JOB = {
  name: "zoom_registrant_sync",
  lockId: 9010,
  intervalMs: 60_000,
  maxCallsPerTick: 20,
} as const satisfies ZoomRegistrantSyncJobConfig;

// Backoff của MỘT dòng registrant lỗi: 1 phút nhân đôi mỗi lần lỗi liên tiếp, trần 1 giờ. Cũng là thời gian
// chờ của dòng bị Zoom từ chối terminal. Job không bỏ cuộc: học viên chưa có registrant là học viên chưa vào
// được buổi học bằng link riêng, và mã lỗi nằm lại trên dòng để tra.
export const ZOOM_REGISTRANT_SYNC_RETRY = {
  baseMs: 60_000,
  maxMs: 3_600_000,
  maxAttempts: Number.MAX_SAFE_INTEGER,
} as const satisfies RetryPolicy;

// --- zoom_recording_copy (chép bản ghi cloud Zoom sang R2, `.ai/DC-zoom-buoc-1.md` T8) ---
//
// Mỗi phút nhận từng file đang chờ (`pending|failed` tới hạn thử lại, hoặc `copying` bị bỏ dở quá `reclaimAfterMs`),
// chép tuần tự tối đa `maxFilesPerTick` file mỗi nhịp. Một nhịp có thể kéo dài hàng chục phút vì file nhiều GB; nhịp
// timer tới giữa chừng chỉ đẩy "đang chép" lên Kuma chứ không chạy chồng.
//
// Lỗi: backoff có jitter từ `retry`, trần 1 giờ; job không bỏ cuộc (Zoom giữ bản gốc 30 ngày). File lỗi liên tiếp quá
// `alertAfterMs` kể từ lần lỗi đầu ⇒ báo staff đúng một lần và Kuma `down`.
//
// `copyTimeoutMs` < `reclaimAfterMs`: một lượt chép treo bị huỷ trước khi dòng `copying` của nó bị nhận lại.
// Upload R2 multipart: phần `partSizeBytes`, `queueSize` phần song song ⇒ RAM tối đa ≈ partSizeBytes × queueSize.
//
// lockId 9022: ngoài dải 9101-9108, sát 9021 (`zoom_webhook`).
//
// Kuma: push monitor riêng (`KUMA_ZOOM_RECORDING_COPY_PUSH_URL`), một nhịp mỗi phút ⇒ Heartbeat Interval của
// monitor ≥ 120 giây (RULES §V9).
//
// Quét lại danh sách file Zoom (`.ai/DC-zoom-tu-luu-chat-tom-tat.md`, migration 083): Zoom không gửi file SUMMARY trong webhook
// mà chỉ hiện nó khi gọi API danh sách file lúc sau, nên mỗi nhịp (sau phần chép, nếu chưa gặp 429) gọi Zoom cho tối đa
// `maxQuetPerTick` lượt họp tới hạn. Nhịp của một lượt họp tính từ `recording_start` sớm nhất: +1 giờ (chat, timeline thường đã
// có), +6 giờ và +24 giờ (tóm tắt AI và phụ đề xử lý xong muộn), +72 giờ và +7 ngày (lưới cuối cho file Zoom xử lý trễ). Lượt
// quét bỏ qua các mốc đã trôi qua, nên một lượt họp gọi Zoom tối đa 5 lần; hết mốc thì thôi. Lượt họp mở dòng quét sau khi mọi
// mốc đã qua (bản ghi cũ lúc mới deploy, còn trong `quetWindowDays` ngày Zoom giữ bản ghi) được quét đúng một lần rồi đóng.
// Lượt quét lỗi (không phải 404/429) thử lại theo `retry`, trần là hạn Zoom giữ bản ghi.
export interface ZoomRecordingCopyJobConfig {
  readonly name: string;
  readonly lockId: number;
  readonly intervalMs: number;
  readonly maxFilesPerTick: number;
  readonly retry: RetryPolicy;
  readonly reclaimAfterMs: number;
  readonly alertAfterMs: number;
  readonly copyTimeoutMs: number;
  readonly partSizeBytes: number;
  readonly queueSize: number;
  /** Mốc quét lại danh sách file Zoom, tính từ `recording_start` sớm nhất của lượt họp, tăng dần. */
  readonly quetSauMs: readonly number[];
  readonly maxQuetPerTick: number;
  /** Chỉ mở dòng quét cho lượt họp ghi trong chừng này ngày; cũng là hạn đóng `het_han` của lượt quét lỗi mãi. */
  readonly quetWindowDays: number;
}

export const ZOOM_RECORDING_COPY_JOB = {
  name: "zoom_recording_copy",
  lockId: 9022,
  intervalMs: 60_000,
  maxFilesPerTick: 5,
  retry: { baseMs: 60_000, maxMs: 3_600_000, maxAttempts: Number.MAX_SAFE_INTEGER },
  reclaimAfterMs: 3 * 3_600_000,
  alertAfterMs: 24 * 3_600_000,
  copyTimeoutMs: 150 * 60_000,
  partSizeBytes: 16 * 1024 * 1024,
  queueSize: 3,
  quetSauMs: [3_600_000, 6 * 3_600_000, 24 * 3_600_000, 72 * 3_600_000, 7 * 24 * 3_600_000],
  maxQuetPerTick: 3,
  quetWindowDays: 30,
} as const satisfies ZoomRecordingCopyJobConfig;

// --- zoom_video_cat (cắt đầu/cuối video buổi học, `.ai/DR-cat-dau-cuoi-video-buoi-hoc.md`, migration 081) ---
//
// Mỗi phút: mở hồ sơ cho buổi mới có MP4, chuyển buổi đã đủ file sang tìm mốc, tìm mốc cho tối đa MỘT buổi (gọi AI), cắt
// tối đa MỘT buổi (ffmpeg, có thể vài phút), báo chuông buổi cắt lỗi, đẩy Kuma. lockId 9030: ngoài dải đã dùng.
//
// `choLoiThoaiMs`: MP4 đã chép mà lời thoại Zoom (TRANSCRIPT/CC) chưa về sau chừng này thì tìm mốc không có lời thoại
// (vào hàng chờ duyệt). `catTimeoutMs` < `catReclaimAfterMs`: lượt cắt treo bị huỷ trước khi bị giành lại.
export interface VideoCatJobConfig {
  readonly name: string;
  readonly lockId: number;
  readonly intervalMs: number;
  readonly choLoiThoaiMs: number;
  readonly timReclaimAfterMs: number;
  readonly catReclaimAfterMs: number;
  readonly catTimeoutMs: number;
  readonly aiTimeoutMs: number;
  readonly catMaxAttempts: number;
  readonly catRetryAfterMs: number;
  readonly partSizeBytes: number;
  readonly queueSize: number;
}

export const VIDEO_CAT_JOB = {
  name: "zoom_video_cat",
  lockId: 9030,
  intervalMs: 60_000,
  choLoiThoaiMs: 3 * 3_600_000,
  timReclaimAfterMs: 30 * 60_000,
  catReclaimAfterMs: 3 * 3_600_000,
  catTimeoutMs: 120 * 60_000,
  aiTimeoutMs: 90_000,
  catMaxAttempts: 3,
  catRetryAfterMs: 10 * 60_000,
  partSizeBytes: 16 * 1024 * 1024,
  queueSize: 3,
} as const satisfies VideoCatJobConfig;

// --- zoom_attendance (đối soát điểm danh theo Report Zoom, `.ai/DC-zoom-buoc-1.md` T5, `.ai/DC-zoom-t5-diem-danh.md`) ---
//
// Mỗi phút nhận các buổi `attendance_status = 'pending'` đã kết thúc quá `settleAfterMs` (Report Zoom trễ ~1–2 phút,
// docs ghi tới 30 phút) và tới hạn thử lại, tối đa `batchSize` buổi mỗi nhịp, tuần tự.
//
// Lỗi (Zoom, Report rỗng dù webhook thấy người, thiếu giờ thực): backoff có jitter từ `retry` (5 phút nhân đôi, trần 1 giờ);
// job không bỏ cuộc trước hạn. Quá `giveUpAfterMs` kể từ lần lỗi ĐẦU của chuỗi ⇒ chốt `provisional` từ khoảng webhook và báo
// staff đúng một lần. Kuma `down` khi còn buổi lỗi quá `kumaDownAfterMs`, hoặc buổi chốt provisional chưa quá
// `provisionalDownForMs` (để cảnh báo không tự lặn khi buổi đã rời hàng đợi).
//
// Ngưỡng điểm danh (Panda chốt 08/10): có mặt khi hợp các khoảng ≥ `presentPercent` % thời lượng cửa sổ tính; `late` khi có
// mặt đủ nhưng lần vào đầu cách mốc bắt đầu cửa sổ tính quá `lateAfterMs`. Cửa sổ tính = giao của giờ học trên lịch
// (`session_date` + `duration_minutes`) với phòng thực (`actual_started_at`, `actual_ended_at`); giao rỗng ⇒ phòng thực
// (`zoom-attendance.compute.ts`).
//
// lockId 9023: sát 9022 (`zoom_recording_copy`), ngoài dải 9101-9108.
//
// Kuma: push monitor riêng (`KUMA_ZOOM_ATTENDANCE_PUSH_URL`), một nhịp mỗi phút ⇒ Heartbeat Interval của
// monitor ≥ 120 giây (RULES §V9).
export interface ZoomAttendanceJobConfig {
  readonly name: string;
  readonly lockId: number;
  readonly intervalMs: number;
  readonly batchSize: number;
  readonly settleAfterMs: number;
  readonly retry: RetryPolicy;
  readonly giveUpAfterMs: number;
  readonly kumaDownAfterMs: number;
  readonly provisionalDownForMs: number;
  readonly presentPercent: number;
  readonly lateAfterMs: number;
}

export const ZOOM_ATTENDANCE_JOB = {
  name: "zoom_attendance",
  lockId: 9023,
  intervalMs: 60_000,
  batchSize: 5,
  settleAfterMs: 5 * 60_000,
  retry: { baseMs: 5 * 60_000, maxMs: 3_600_000, maxAttempts: Number.MAX_SAFE_INTEGER },
  giveUpAfterMs: 24 * 3_600_000,
  kumaDownAfterMs: 3_600_000,
  provisionalDownForMs: 24 * 3_600_000,
  presentPercent: 70,
  lateAfterMs: 15 * 60_000,
} as const satisfies ZoomAttendanceJobConfig;

// Trạng thái ghi danh GỐC được nhận nhắc học bù: đúng tập mà API xếp học bù nhận. Chỉ dùng cho nhánh học bù;
// nhánh buổi thường của lớp vẫn đòi ghi danh `active`.
export const HOC_BU_ORIGIN_STATUSES = ["active", "completed"] as const;
export const HOC_BU_ORIGIN_STATUSES_SQL = `(${HOC_BU_ORIGIN_STATUSES.map((status) => `'${status}'`).join(", ")})`;
