// Danh sách quyền cột ĐÃ DUYỆT của ba role ứng dụng trên các bảng chứa dữ liệu học viên
// (DR `.ai/DR-rao-tien-du-lieu-hoc-vien.md` mục 4). `tests/invariants/db-pii-column-grants.test.mjs` so
// quyền THẬT trên cụm Postgres giống prod (`db/prodlike/setup.sh`) với file này, theo từng cột thật của bảng.
//
// Viết tay, KHÔNG sinh lúc chạy: danh sách sinh từ DB sẽ luôn khớp chính DB đó. Mỗi ô là mảng tên cột role được
// phép có quyền đó; `[]` = không được có. Chuỗi `"*"` thay cho mảng = mọi cột, kể cả cột thêm sau (hiện không ô nào dùng).
// Role có quyền mức bảng vẫn phải liệt kê từng cột: cột mới thêm vào bảng làm test đỏ cho tới khi file này
// thêm tên cột đó, nên PR thêm cột/quyền trên bảng học viên luôn lộ ra trong diff này.
//
// Giá trị = số đo `node db/prodlike/measure-grants.mjs <DSN>` trên cụm giống prod (mọi giả định về prod: comment đầu
// `db/prodlike/setup.sh`). Ô của `hnca_worker_user` khớp truy vấn trong `apps/worker/src`; bảng đối chiếu đủ cột:
// `docs/spec/09. SPEC-deployment.md` §8.1b.

/**
 * Mọi bảng/view trong bốn schema nghiệp vụ mà `hnca_worker_user` được phép có SELECT (mức bảng hoặc mức cột). Bảng ngoài
 * danh sách này mà worker đọc được ⇒ `db-pii-column-grants.test.mjs` đỏ. Mỗi dòng là một bảng mà `apps/worker/src` đọc thật.
 */
export const WORKER_READABLE_TABLES = [
  "dang_ky.payment_provider_events",
  "he_thong.consumer_processed_events",
  "he_thong.nguoi_dung",
  "he_thong.notification_deliveries",
  "he_thong.notification_preferences",
  "he_thong.notifications",
  "he_thong.outbox_events",
  "he_thong.telegram_accounts",
  "he_thong.telegram_action_receipts",
  "he_thong.user_roles",
  "he_thong.zalo_links",
  "ho_tro.escalation_tickets",
  "lop_hoc.assignment_submissions",
  "lop_hoc.assignments",
  "lop_hoc.attendance_records",
  "lop_hoc.bai_viet_video",
  "lop_hoc.chung_nhan",
  "lop_hoc.cohort_sessions",
  "lop_hoc.cohorts",
  "lop_hoc.courses",
  "lop_hoc.enrollments",
  "lop_hoc.form_assignments",
  "lop_hoc.form_participations",
  "lop_hoc.form_versions",
  "lop_hoc.forms",
  "lop_hoc.hoc_bu",
  "lop_hoc.lesson_progress",
  "lop_hoc.lessons",
  "lop_hoc.session_staff",
  "lop_hoc.submission_upload_links",
  "lop_hoc.trainer_assignments",
  "lop_hoc.zoom_participant_intervals",
  "lop_hoc.zoom_recording_files",
  "lop_hoc.zoom_recording_quet",
  "lop_hoc.zoom_recording_rieng",
  "lop_hoc.zoom_registrants",
  "lop_hoc.zoom_video_cat",
  "lop_hoc.zoom_video_cat_file",
  "lop_hoc.zoom_webhook_events",
];

/** Bảy bảng học viên/nội bộ mà worker không có truy vấn nào: không cột nào được đọc. */
export const WORKER_UNREAD_PII_TABLES = [
  "he_thong.zalo_link_requests",
  "he_thong.user_birthday_profiles",
  "he_thong.audit_logs",
  "lop_hoc.submission_reviews",
  "lop_hoc.form_answers",
  "ho_tro.escalation_messages",
  "dang_ky.website_order_inbox",
];

export const PII_ROLES = ["hnca_api_user", "hnca_worker_user", "hnca_zalobot_user"];
export const PII_PRIVS = ["SELECT", "INSERT", "UPDATE"];
export const PII_TABLES = [
  "he_thong.nguoi_dung",
  "he_thong.zalo_links",
  "he_thong.zalo_link_requests",
  "he_thong.zalo_link_phone_attempts",
  "he_thong.telegram_accounts",
  "he_thong.user_birthday_profiles",
  "he_thong.zalo_inbox_events",
  "he_thong.assistant_turns",
  "he_thong.audit_logs",
  "lop_hoc.chung_nhan",
  "lop_hoc.assignment_submissions",
  "lop_hoc.submission_reviews",
  "lop_hoc.form_answers",
  "lop_hoc.zoom_participant_intervals",
  "lop_hoc.zoom_webhook_events",
  "ho_tro.escalation_tickets",
  "ho_tro.escalation_messages",
  "dang_ky.website_order_inbox",
  "dang_ky.payment_provider_events",
];

/** role → bảng → quyền → cột được phép. */
export const PII_COLUMN_GRANTS = {
  hnca_api_user: {
    "he_thong.nguoi_dung": {
      SELECT: [
        "id", "auth_user_id", "email", "ho_ten", "avatar_url", "sdt", "is_active", "created_at",
        "updated_at", "sdt_chuan", "danh_xung", "gioi_thieu_ngan",
      ],
      INSERT: [
        "id", "auth_user_id", "email", "ho_ten", "avatar_url", "sdt", "is_active", "created_at",
        "updated_at", "sdt_chuan", "danh_xung", "gioi_thieu_ngan",
      ],
      UPDATE: [
        "id", "auth_user_id", "email", "ho_ten", "avatar_url", "sdt", "is_active", "created_at",
        "updated_at", "sdt_chuan", "danh_xung", "gioi_thieu_ngan",
      ],
    },
    "he_thong.zalo_links": {
      SELECT: ["id", "user_id", "zalo_user_id", "linked_at", "linked_via", "unlinked_at"],
      INSERT: ["id", "user_id", "zalo_user_id", "linked_at", "linked_via", "unlinked_at"],
      UPDATE: ["id", "user_id", "zalo_user_id", "linked_at", "linked_via", "unlinked_at"],
    },
    "he_thong.zalo_link_requests": {
      SELECT: ["id", "zalo_user_id", "sdt_khai", "status", "created_at", "resolved_at", "resolved_by"],
      INSERT: ["id", "zalo_user_id", "sdt_khai", "status", "created_at", "resolved_at", "resolved_by"],
      UPDATE: ["id", "zalo_user_id", "sdt_khai", "status", "created_at", "resolved_at", "resolved_by"],
    },
    "he_thong.zalo_link_phone_attempts": {
      SELECT: ["id", "zalo_user_id", "attempted_at"],
      INSERT: ["id", "zalo_user_id", "attempted_at"],
      UPDATE: [],
    },
    "he_thong.telegram_accounts": {
      SELECT: ["id", "user_id", "telegram_user_id", "telegram_username", "linked_at"],
      INSERT: ["id", "user_id", "telegram_user_id", "telegram_username", "linked_at"],
      UPDATE: ["id", "user_id", "telegram_user_id", "telegram_username", "linked_at"],
    },
    "he_thong.user_birthday_profiles": {
      SELECT: ["id", "user_id", "birthday_day", "birthday_month", "opt_in_greetings", "updated_at"],
      INSERT: ["id", "user_id", "birthday_day", "birthday_month", "opt_in_greetings", "updated_at"],
      UPDATE: ["id", "user_id", "birthday_day", "birthday_month", "opt_in_greetings", "updated_at"],
    },
    "he_thong.zalo_inbox_events": {
      SELECT: [],
      INSERT: [],
      UPDATE: [],
    },
    "he_thong.assistant_turns": {
      SELECT: [
        "id", "user_id", "pham_vi", "cohort_id", "phien_id", "vai", "kenh", "noi_dung", "created_at",
        "zalo_chat_id", "nguoi_hoi_id", "tep_key", "tep_mime", "tep_ten",
      ],
      INSERT: [
        "id", "user_id", "pham_vi", "cohort_id", "phien_id", "vai", "kenh", "noi_dung", "created_at",
        "zalo_chat_id", "nguoi_hoi_id", "tep_key", "tep_mime", "tep_ten",
      ],
      UPDATE: [],
    },
    "he_thong.audit_logs": {
      SELECT: [
        "id", "actor_id", "action", "resource_type", "resource_id", "before_state", "after_state", "reason",
        "ip_address", "user_agent", "created_at", "kenh",
      ],
      INSERT: [
        "id", "actor_id", "action", "resource_type", "resource_id", "before_state", "after_state", "reason",
        "ip_address", "user_agent", "created_at", "kenh",
      ],
      UPDATE: [],
    },
    "lop_hoc.chung_nhan": {
      SELECT: [
        "id", "enrollment_id", "ma", "ho_ten", "ten_khoa", "ten_lop", "so_buoi", "ngay_bat_dau",
        "ngay_ket_thuc", "ngay_cap", "nguoi_ky", "pdf", "trang_thai", "thu_hoi_at", "thu_hoi_by",
        "ly_do_thu_hoi", "cap_by", "created_at",
      ],
      INSERT: [
        "id", "enrollment_id", "ma", "ho_ten", "ten_khoa", "ten_lop", "so_buoi", "ngay_bat_dau",
        "ngay_ket_thuc", "ngay_cap", "nguoi_ky", "pdf", "trang_thai", "thu_hoi_at", "thu_hoi_by",
        "ly_do_thu_hoi", "cap_by", "created_at",
      ],
      UPDATE: [
        "id", "enrollment_id", "ma", "ho_ten", "ten_khoa", "ten_lop", "so_buoi", "ngay_bat_dau",
        "ngay_ket_thuc", "ngay_cap", "nguoi_ky", "pdf", "trang_thai", "thu_hoi_at", "thu_hoi_by",
        "ly_do_thu_hoi", "cap_by", "created_at",
      ],
    },
    "lop_hoc.assignment_submissions": {
      SELECT: [
        "id", "enrollment_id", "assignment_id", "attempt_no", "submission_text", "external_url",
        "files_meta", "is_late", "status", "submitted_at", "link_access_unverified", "superseded_at",
      ],
      INSERT: [
        "id", "enrollment_id", "assignment_id", "attempt_no", "submission_text", "external_url",
        "files_meta", "is_late", "status", "submitted_at", "link_access_unverified", "superseded_at",
      ],
      UPDATE: [
        "id", "enrollment_id", "assignment_id", "attempt_no", "submission_text", "external_url",
        "files_meta", "is_late", "status", "submitted_at", "link_access_unverified", "superseded_at",
      ],
    },
    "lop_hoc.submission_reviews": {
      SELECT: ["id", "submission_id", "reviewer_id", "status", "score", "feedback_text", "reviewed_at"],
      INSERT: ["id", "submission_id", "reviewer_id", "status", "score", "feedback_text", "reviewed_at"],
      UPDATE: ["id", "submission_id", "reviewer_id", "status", "score", "feedback_text", "reviewed_at"],
    },
    "lop_hoc.form_answers": {
      SELECT: ["id", "response_id", "question_id", "number_value", "text_value", "json_value"],
      INSERT: ["id", "response_id", "question_id", "number_value", "text_value", "json_value"],
      UPDATE: ["id", "response_id", "question_id", "number_value", "text_value", "json_value"],
    },
    "lop_hoc.zoom_participant_intervals": {
      SELECT: [
        "id", "cohort_session_id", "meeting_uuid", "enrollment_id", "registrant_id", "participant_key",
        "display_name", "join_at", "leave_at", "source", "assigned_by", "created_at",
      ],
      INSERT: [
        "id", "cohort_session_id", "meeting_uuid", "enrollment_id", "registrant_id", "participant_key",
        "display_name", "join_at", "leave_at", "source", "assigned_by", "created_at",
      ],
      UPDATE: [
        "id", "cohort_session_id", "meeting_uuid", "enrollment_id", "registrant_id", "participant_key",
        "display_name", "join_at", "leave_at", "source", "assigned_by", "created_at",
      ],
    },
    "lop_hoc.zoom_webhook_events": {
      SELECT: [
        "id", "dedupe_key", "event_type", "event_ts", "received_at", "payload", "processed_at",
        "process_attempts", "last_error_code", "next_attempt_at",
      ],
      INSERT: [
        "id", "dedupe_key", "event_type", "event_ts", "received_at", "payload", "processed_at",
        "process_attempts", "last_error_code", "next_attempt_at",
      ],
      UPDATE: [
        "id", "dedupe_key", "event_type", "event_ts", "received_at", "payload", "processed_at",
        "process_attempts", "last_error_code", "next_attempt_at",
      ],
    },
    "ho_tro.escalation_tickets": {
      SELECT: [
        "id", "user_id", "cohort_id", "cohort_session_id", "telegram_chat_id", "telegram_message_id",
        "question", "reason", "context_summary", "status", "assigned_to", "answered_at", "closed_at",
        "close_reason", "reopen_count", "created_at", "updated_at",
      ],
      INSERT: [
        "id", "user_id", "cohort_id", "cohort_session_id", "telegram_chat_id", "telegram_message_id",
        "question", "reason", "context_summary", "status", "assigned_to", "answered_at", "closed_at",
        "close_reason", "reopen_count", "created_at", "updated_at",
      ],
      UPDATE: [
        "id", "user_id", "cohort_id", "cohort_session_id", "telegram_chat_id", "telegram_message_id",
        "question", "reason", "context_summary", "status", "assigned_to", "answered_at", "closed_at",
        "close_reason", "reopen_count", "created_at", "updated_at",
      ],
    },
    "ho_tro.escalation_messages": {
      SELECT: [
        "id", "ticket_id", "sender_type", "sender_user_id", "message_text", "attachment_keys",
        "telegram_chat_id", "telegram_thread_id", "telegram_message_id", "created_at",
      ],
      INSERT: [
        "id", "ticket_id", "sender_type", "sender_user_id", "message_text", "attachment_keys",
        "telegram_chat_id", "telegram_thread_id", "telegram_message_id", "created_at",
      ],
      UPDATE: [
        "id", "ticket_id", "sender_type", "sender_user_id", "message_text", "attachment_keys",
        "telegram_chat_id", "telegram_thread_id", "telegram_message_id", "created_at",
      ],
    },
    "dang_ky.payment_provider_events": {
      SELECT: [
        "id", "connection_id", "provider_event_key", "event_type", "request_headers_json", "verification_meta",
        "payload_json", "raw_body", "processing_status", "attempts", "max_attempts", "next_attempt_at",
        "lease_token", "lease_expires_at", "processing_started_at", "received_at", "processed_at", "error_message",
      ],
      INSERT: [
        "id", "connection_id", "provider_event_key", "event_type", "request_headers_json", "verification_meta",
        "payload_json", "raw_body", "processing_status", "attempts", "max_attempts", "next_attempt_at",
        "lease_token", "lease_expires_at", "processing_started_at", "received_at", "processed_at", "error_message",
      ],
      UPDATE: [
        "id", "connection_id", "provider_event_key", "event_type", "request_headers_json", "verification_meta",
        "payload_json", "raw_body", "processing_status", "attempts", "max_attempts", "next_attempt_at",
        "lease_token", "lease_expires_at", "processing_started_at", "received_at", "processed_at", "error_message",
      ],
    },
    "dang_ky.website_order_inbox": {
      SELECT: [
        "id", "ma_don_hang", "payload", "payload_hash", "trang_thai", "ly_do_review", "order_id",
        "received_at", "processed_at", "ma_lop", "staff_notified_at", "resolved_at", "resolved_by",
        "ghi_chu_xu_ly", "staff_alert_attempted_at",
      ],
      INSERT: [
        "id", "ma_don_hang", "payload", "payload_hash", "trang_thai", "ly_do_review", "order_id",
        "received_at", "processed_at", "ma_lop", "staff_notified_at", "resolved_at", "resolved_by",
        "ghi_chu_xu_ly", "staff_alert_attempted_at",
      ],
      UPDATE: [
        "id", "ma_don_hang", "payload", "payload_hash", "trang_thai", "ly_do_review", "order_id",
        "received_at", "processed_at", "ma_lop", "staff_notified_at", "resolved_at", "resolved_by",
        "ghi_chu_xu_ly", "staff_alert_attempted_at",
      ],
    },
  },
  hnca_worker_user: {
    "he_thong.nguoi_dung": {
      SELECT: ["id", "email", "ho_ten", "danh_xung"],
      INSERT: [],
      UPDATE: [],
    },
    "he_thong.zalo_links": {
      SELECT: ["user_id", "unlinked_at"],
      INSERT: [],
      UPDATE: [],
    },
    "he_thong.zalo_link_requests": {
      SELECT: [],
      INSERT: [],
      UPDATE: [],
    },
    "he_thong.zalo_link_phone_attempts": {
      SELECT: [],
      INSERT: [],
      UPDATE: [],
    },
    "he_thong.telegram_accounts": {
      SELECT: ["user_id", "telegram_user_id"],
      INSERT: [],
      UPDATE: [],
    },
    "he_thong.user_birthday_profiles": {
      SELECT: [],
      INSERT: [],
      UPDATE: [],
    },
    "he_thong.zalo_inbox_events": {
      SELECT: [],
      INSERT: [],
      UPDATE: [],
    },
    "he_thong.assistant_turns": {
      SELECT: [],
      INSERT: [],
      UPDATE: [],
    },
    "he_thong.audit_logs": {
      SELECT: [],
      INSERT: [],
      UPDATE: [],
    },
    "lop_hoc.chung_nhan": {
      SELECT: [
        "id", "enrollment_id", "ma", "ho_ten", "ten_khoa", "ten_lop", "so_buoi", "ngay_bat_dau",
        "ngay_ket_thuc", "pdf", "trang_thai",
      ],
      INSERT: [],
      UPDATE: [],
    },
    "lop_hoc.assignment_submissions": {
      SELECT: ["id", "enrollment_id", "assignment_id", "status"],
      INSERT: [],
      UPDATE: [],
    },
    "lop_hoc.submission_reviews": {
      SELECT: [],
      INSERT: [],
      UPDATE: [],
    },
    "lop_hoc.form_answers": {
      SELECT: [],
      INSERT: [],
      UPDATE: [],
    },
    "lop_hoc.zoom_participant_intervals": {
      SELECT: ["id", "cohort_session_id", "meeting_uuid", "participant_key", "join_at", "leave_at", "source", "enrollment_id", "assigned_by"],
      INSERT: [
        "cohort_session_id", "meeting_uuid", "enrollment_id", "registrant_id", "participant_key", "display_name",
        "join_at", "leave_at", "source",
      ],
      UPDATE: ["leave_at"],
    },
    "lop_hoc.zoom_webhook_events": {
      SELECT: [
        "id", "event_type", "event_ts", "received_at", "payload", "processed_at", "process_attempts", "next_attempt_at",
      ],
      INSERT: [],
      UPDATE: ["processed_at", "process_attempts", "last_error_code", "next_attempt_at"],
    },
    "ho_tro.escalation_tickets": {
      SELECT: ["id", "user_id"],
      INSERT: [],
      UPDATE: [],
    },
    "ho_tro.escalation_messages": {
      SELECT: [],
      INSERT: [],
      UPDATE: [],
    },
    "dang_ky.payment_provider_events": {
      SELECT: ["id", "processing_status", "lease_expires_at"],
      INSERT: [],
      UPDATE: ["processing_status", "lease_token", "lease_expires_at"],
    },
    "dang_ky.website_order_inbox": {
      SELECT: [],
      INSERT: [],
      UPDATE: [],
    },
  },
  hnca_zalobot_user: {
    "he_thong.nguoi_dung": {
      // ho_ten + danh_xung: session-reminder.ts mở tin nhắc riêng bằng "Chào <danh xưng> <tên gọi>," — tên gọi là chữ cuối của ho_ten.
      SELECT: ["id", "ho_ten", "danh_xung"],
      INSERT: [],
      UPDATE: [],
    },
    "he_thong.zalo_links": {
      SELECT: ["user_id", "zalo_user_id", "unlinked_at"],
      INSERT: [],
      UPDATE: [],
    },
    "he_thong.zalo_link_requests": {
      SELECT: [],
      INSERT: [],
      UPDATE: [],
    },
    "he_thong.zalo_link_phone_attempts": {
      SELECT: [],
      INSERT: [],
      UPDATE: [],
    },
    "he_thong.telegram_accounts": {
      SELECT: [],
      INSERT: [],
      UPDATE: [],
    },
    "he_thong.user_birthday_profiles": {
      SELECT: [],
      INSERT: [],
      UPDATE: [],
    },
    "he_thong.zalo_inbox_events": {
      SELECT: ["id", "chat_id", "message_id", "received_at"],
      INSERT: [
        "id", "chat_id", "message_id", "chat_type", "event_name", "from_id", "from_display_name", "text",
        "is_bot", "zalo_date_ms", "raw_payload", "received_at", "processed_at",
      ],
      UPDATE: [],
    },
    "he_thong.assistant_turns": {
      SELECT: [],
      INSERT: [],
      UPDATE: [],
    },
    "he_thong.audit_logs": {
      SELECT: [],
      INSERT: [],
      UPDATE: [],
    },
    "lop_hoc.chung_nhan": {
      SELECT: [],
      INSERT: [],
      UPDATE: [],
    },
    "lop_hoc.assignment_submissions": {
      // submission-alert.ts: nhận ra bản nộp đầu tiên và dựng link chấm; không cột nội dung nào (migration 079).
      SELECT: ["id", "enrollment_id", "assignment_id", "attempt_no", "status", "is_late", "submitted_at"],
      INSERT: [],
      UPDATE: [],
    },
    "lop_hoc.submission_reviews": {
      SELECT: [],
      INSERT: [],
      UPDATE: [],
    },
    "lop_hoc.form_answers": {
      SELECT: [],
      INSERT: [],
      UPDATE: [],
    },
    "lop_hoc.zoom_participant_intervals": {
      SELECT: [],
      INSERT: [],
      UPDATE: [],
    },
    "lop_hoc.zoom_webhook_events": {
      SELECT: [],
      INSERT: [],
      UPDATE: [],
    },
    "ho_tro.escalation_tickets": {
      SELECT: [],
      INSERT: [],
      UPDATE: [],
    },
    "ho_tro.escalation_messages": {
      SELECT: [],
      INSERT: [],
      UPDATE: [],
    },
    "dang_ky.payment_provider_events": {
      SELECT: [],
      INSERT: [],
      UPDATE: [],
    },
    "dang_ky.website_order_inbox": {
      SELECT: [
        "id", "ma_don_hang", "trang_thai", "ly_do_review", "ma_lop", "staff_notified_at",
        "staff_alert_attempted_at",
      ],
      INSERT: [],
      UPDATE: ["staff_notified_at", "staff_alert_attempted_at"],
    },
  },
};

/**
 * Quyền `hnca_worker_user` trên MỌI bảng khác của bốn schema nghiệp vụ (bảng PII lấy từ `PII_COLUMN_GRANTS.hnca_worker_user`),
 * bảng → quyền → `"*"` (mọi cột, kể cả cột thêm sau) hoặc mảng cột. Bảng không có mặt ở đây lẫn ở `PII_COLUMN_GRANTS` thì
 * worker không được có quyền nào. Mỗi ô khớp truy vấn trong `apps/worker/src`; bảng đối chiếu đủ cột: `docs/spec/09. SPEC-deployment.md` §8.1b.
 *
 * Bảng kỹ thuật thuần (hàng đợi, lease, biên nhận) mà worker đọc/ghi gần hết cột giữ `"*"`: thu theo cột không bớt khả
 * năng nào đáng kể mà thêm bề mặt lệch cột (xem §8.1b, cột "Lý do giữ").
 */
export const WORKER_TABLE_PRIVILEGES = {
  "he_thong.consumer_processed_events": { SELECT: "*", INSERT: "*" },
  "he_thong.notification_deliveries": { SELECT: "*", INSERT: "*", UPDATE: "*" },
  "he_thong.notification_preferences": { SELECT: "*" },
  "he_thong.notifications": { SELECT: "*", INSERT: "*", UPDATE: ["body", "data_json", "created_at"] },
  "he_thong.outbox_events": { SELECT: "*", INSERT: "*", UPDATE: "*" },
  "he_thong.telegram_action_receipts": { SELECT: "*", UPDATE: "*" },
  "he_thong.user_roles": { SELECT: "*" },
  "lop_hoc.assignments": { SELECT: "*" },
  // Video của Tài liệu (073): job chép đọc cả dòng, chỉ ghi kết quả chép vào `xu_ly`, `loi_ma`.
  "lop_hoc.bai_viet_video": { SELECT: "*", UPDATE: ["xu_ly", "loi_ma"] },
  "lop_hoc.cohort_sessions": {
    SELECT: [
      "id", "cohort_id", "lesson_id", "session_date", "duration_minutes", "status", "release_policy", "released_at",
      "assignment_deadline", "calendar_sequence", "meeting_id", "meeting_provider", "meeting_passcode", "meeting_uuid", "actual_started_at",
      "actual_ended_at", "attendance_status", "zoom_synced_sequence", "zoom_sync_attempts", "zoom_sync_next_at",
      "attendance_sync_attempts", "attendance_sync_next_at", "attendance_sync_first_failed_at", "attendance_alerted_at",
      "location_name", "location_address",
    ],
    UPDATE: [
      "released_at", "updated_at", "meeting_id", "meeting_provider", "meeting_url", "meeting_passcode", "meeting_uuid", "zoom_synced_sequence",
      "zoom_sync_attempts", "zoom_sync_next_at", "zoom_sync_last_error_code", "actual_started_at", "actual_ended_at",
      "attendance_status", "recording_r2_key", "attendance_finalized_at", "attendance_sync_attempts", "attendance_sync_next_at",
      "attendance_sync_first_failed_at", "attendance_sync_last_error_code", "attendance_alerted_at",
    ],
  },
  "lop_hoc.attendance_records": {
    SELECT: ["enrollment_id", "cohort_session_id", "status", "attendance_minutes", "source"],
    INSERT: ["enrollment_id", "cohort_session_id", "status", "attendance_minutes", "source"],
    UPDATE: ["status", "attendance_minutes", "updated_at"],
  },
  "lop_hoc.lesson_progress": {
    SELECT: ["id", "enrollment_id", "lesson_id", "status", "video_percent", "completed_at"],
    INSERT: ["enrollment_id", "lesson_id"],
    UPDATE: ["status", "completed_at", "last_accessed_at"],
  },
  "lop_hoc.cohorts": { SELECT: "*" },
  "lop_hoc.courses": { SELECT: "*" },
  "lop_hoc.enrollments": { SELECT: "*" },
  "lop_hoc.form_assignments": { SELECT: "*" },
  "lop_hoc.form_participations": { SELECT: "*" },
  "lop_hoc.form_versions": { SELECT: "*" },
  "lop_hoc.forms": { SELECT: "*" },
  "lop_hoc.hoc_bu": { SELECT: "*" },
  "lop_hoc.lessons": { SELECT: "*" },
  "lop_hoc.session_staff": { SELECT: "*" },
  "lop_hoc.submission_upload_links": { SELECT: ["id", "expires_at", "used_at"] },
  "lop_hoc.trainer_assignments": { SELECT: "*" },
  "lop_hoc.zoom_recording_files": {
    SELECT: "*",
    INSERT: "*",
    UPDATE: [
      "status", "r2_key", "copied_at", "attempts", "last_error_code", "first_failed_at", "next_attempt_at", "file_size",
      "recording_type", "recording_start", "staff_alerted_at", "updated_at",
    ],
  },
  // Nhịp quét lại danh sách file Zoom (083): job chép mở dòng mỗi lượt họp, ghi kết quả quét; không sửa lượt họp, chủ, mốc ghi.
  "lop_hoc.zoom_recording_quet": {
    SELECT: "*",
    INSERT: "*",
    UPDATE: ["lan_quet", "quet_luc", "quet_tiep_luc", "xong_luc", "ket_thuc", "loi_lien_tiep", "last_error_code", "updated_at"],
  },
  // File riêng của bản ghi Zoom (080, 083): job webhook và lượt quét INSERT dòng `pending`, job chép ghi kết quả chép và
  // `nhan_su_user_id`.
  "lop_hoc.zoom_recording_rieng": {
    SELECT: "*",
    INSERT: "*",
    UPDATE: [
      "status", "r2_key", "copied_at", "attempts", "last_error_code", "first_failed_at", "next_attempt_at", "file_size",
      "recording_type", "recording_start", "recording_end", "ten_hien_thi", "file_extension", "nhan_su_user_id",
      "staff_alerted_at", "updated_at",
    ],
  },
  "lop_hoc.zoom_registrants": { SELECT: "*", INSERT: "*", UPDATE: "*" },
  // Cắt đầu/cuối video (081): job `zoom_video_cat` mở hồ sơ, ghi mốc và trạng thái; không ghi cột người duyệt.
  "lop_hoc.zoom_video_cat": {
    SELECT: "*",
    INSERT: ["cohort_session_id"],
    UPDATE: [
      "trang_thai", "so_doan_ghi", "thoi_luong_dau_giay", "thoi_luong_cuoi_giay", "de_xuat_dau_giay", "de_xuat_cuoi_giay",
      "chac_chan_dau", "chac_chan_cuoi", "cau_dau", "cau_cuoi", "ly_do_khong_ro", "duyet_dau_giay", "duyet_cuoi_giay", "tu_dong",
      "mo_luc", "attempts", "next_attempt_at", "last_error_code", "staff_alerted_at", "updated_at",
    ],
  },
  "lop_hoc.zoom_video_cat_file": { SELECT: "*", INSERT: "*", UPDATE: ["r2_key", "tu_giay", "den_giay", "updated_at"] },
};

/** Bảng worker được DELETE (mức bảng): hai job dọn dữ liệu quá hạn và job điểm danh Zoom thay khoảng có mặt bằng bản Report. TRUNCATE/REFERENCES/TRIGGER: không bảng nào. */
export const WORKER_DELETE_TABLES = ["lop_hoc.submission_upload_links", "lop_hoc.zoom_participant_intervals", "lop_hoc.zoom_webhook_events"];
