-- =============================================================================
-- HNCA — Migration 006: Transactional Outbox, Consumer Tracking & Notifications
-- =============================================================================
-- Nguồn sự thật : SPEC-web.md v4.8 §3.7 (đã đóng CONTRA-01, D-02, D-03)
-- Thẩm quyền    : SPEC-cross-core-bot.md v3.3 §2.4 (Lease & Reclaim Contract), §7.3 (Retry Matrix)
-- Owner service : hnca-api (outbox, notifications, preferences, devices)
--                 hnca-worker (consumer_processed_events, notification_deliveries)
-- Phụ thuộc     : 001
-- =============================================================================
-- ĐÂY LÀ TRÁI TIM CỦA RELIABILITY. Toàn bộ Operational Semantics của hệ thống
-- (At-Least-Once Transport + Exactly-Once Effect) đứng trên hai bảng đầu tiên.
--
-- Trước v4.8 các cột vận hành (status, lease_token, max_attempts, dead_letter_metadata)
-- KHÔNG tồn tại — đó là CONTRA-01, blocker chặn toàn bộ worker runtime.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 42. Transactional Outbox — MULTI-WRITER: hnca-api (emit) + hnca-worker (dispatch)
-- -----------------------------------------------------------------------------
CREATE TABLE he_thong.outbox_events (
  id                   BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- event_id là DEDUPE PRIMITIVE TỐI CAO của toàn hệ thống.
  -- Mọi consumer dedupe theo (consumer_name, event_id). Mọi external action
  -- sinh action_key từ event_id. Không có gì thay thế được cột này.
  event_id             UUID NOT NULL UNIQUE,
  event_type           TEXT NOT NULL,
  aggregate_type       TEXT NOT NULL,
  aggregate_id         BIGINT NOT NULL,
  payload_json         JSONB NOT NULL,
  correlation_id       TEXT,
  schema_version       INT NOT NULL DEFAULT 1,
  occurred_at          TIMESTAMPTZ NOT NULL DEFAULT now(),

  -- === Operational columns (CONTRA-01, đóng ở v4.8) ===
  status               TEXT NOT NULL DEFAULT 'pending'
                       CHECK (status IN ('pending', 'processing', 'published', 'failed', 'dead_letter')),
  published_at         TIMESTAMPTZ,
  next_attempt_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  attempts             INT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  -- Retry matrix (cross-core §7.3): outbox dispatch = base 5s, max 15m, 5 attempts.
  max_attempts         INT NOT NULL DEFAULT 5 CHECK (max_attempts > 0),
  lease_token          UUID,
  lease_expires_at     TIMESTAMPTZ,
  last_error           TEXT,
  dead_letter_metadata JSONB,

  -- INV-OUTBOX-01: status='published' <=> published_at IS NOT NULL.
  -- Khoá ở tầng DB vì hai service khác nhau cùng ghi bảng này.
  CONSTRAINT chk_outbox_published_consistency CHECK (
    (status = 'published' AND published_at IS NOT NULL)
    OR (status <> 'published' AND published_at IS NULL)
  ),
  -- INV-OUTBOX-02: đang processing thì phải giữ lease; không processing thì phải nhả lease.
  -- Ràng buộc này khiến việc "quên nhả lease" trở thành lỗi ngay lập tức thay vì
  -- một event bị treo vĩnh viễn mà không ai phát hiện.
  CONSTRAINT chk_outbox_lease_consistency CHECK (
    (status = 'processing' AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)
    OR (status <> 'processing' AND lease_token IS NULL AND lease_expires_at IS NULL)
  )
);

-- Index claim chính. Partial -> chỉ chứa row đang chờ, luôn nhỏ dù bảng có triệu row published.
CREATE INDEX idx_outbox_claim
  ON he_thong.outbox_events (next_attempt_at, id)
  WHERE status = 'pending';

-- Index reclaim lease hết hạn (cross-core §2.4).
CREATE INDEX idx_outbox_lease_reclaim
  ON he_thong.outbox_events (lease_expires_at)
  WHERE status = 'processing';

-- Index alert dead letter (cron 5m quét row mới để báo Topic Staff Triage).
CREATE INDEX idx_outbox_dead_letter
  ON he_thong.outbox_events (occurred_at DESC)
  WHERE status = 'dead_letter';

CREATE INDEX idx_outbox_aggregate
  ON he_thong.outbox_events (aggregate_type, aggregate_id);

COMMENT ON TABLE he_thong.outbox_events IS
  'MULTI-WRITER. hnca-api: INSERT event trong CÙNG transaction với business write (không bao giờ tách). '
  'hnca-worker: claim (pending->processing), publish (->published), fail (->failed/dead_letter). '
  'CẢNH BÁO: KHÔNG viết query claim dạng "WHERE published_at IS NULL" — nó sẽ nhặt cả row '
  'dead_letter và retry vĩnh viễn event đã chết. Luôn dùng "WHERE status = ''pending''".';

COMMENT ON COLUMN he_thong.outbox_events.dead_letter_metadata IS
  'Zero Sensitive Data Invariant áp dụng: không lưu presigned URL, raw BTVN, token, credential. '
  'Schema tối thiểu: {failed_at, attempts, last_error_class, last_error_message, consumer_name, correlation_id}.';

-- -----------------------------------------------------------------------------
-- 43. Consumer dedupe ledger — WORKER-ONLY WRITE
-- -----------------------------------------------------------------------------
CREATE TABLE he_thong.consumer_processed_events (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- Danh sách consumer_name hợp lệ được FREEZE ở cross-core v3.3 §2.3.
  -- Coding agent KHÔNG được tự đặt tên consumer mới.
  consumer_name       TEXT NOT NULL,
  event_id            UUID NOT NULL REFERENCES he_thong.outbox_events(event_id) ON DELETE CASCADE,
  processed_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Đây LÀ cơ chế exactly-once effect. INSERT thất bại vì trùng = event đã xử lý rồi = bỏ qua.
  UNIQUE(consumer_name, event_id)
);

CREATE INDEX idx_consumer_processed_event ON he_thong.consumer_processed_events(event_id);

COMMENT ON TABLE he_thong.consumer_processed_events IS
  'EXACTLY-ONCE EFFECT BOUNDARY. Handler pattern bắt buộc: '
  'INSERT ... ON CONFLICT DO NOTHING; nếu rowCount = 0 -> đã xử lý, return ngay. '
  'INSERT này phải nằm CÙNG transaction với side-effect write. Tách ra = mất tính exactly-once.';

-- -----------------------------------------------------------------------------
-- 44. Sổ cái thông báo — MULTI-WRITER
-- -----------------------------------------------------------------------------
CREATE TABLE he_thong.notifications (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- D-03 (đóng ở v4.8): NULLABLE để hỗ trợ thông báo gửi tới Group/Staff Topic
  -- (cross-core §12.1 đã chốt theo SPEC-bot). FK telegram_context_id thêm ở 007.
  user_id             BIGINT REFERENCES he_thong.nguoi_dung(id),
  target_type         TEXT NOT NULL DEFAULT 'user'
                      CHECK (target_type IN ('user', 'telegram_context')),
  telegram_context_id BIGINT,   -- FK -> he_thong.telegram_contexts, thêm ở migration 007
  source_event_id     UUID,
  type                TEXT NOT NULL,
  title               TEXT NOT NULL,
  body                TEXT NOT NULL,
  data_json           JSONB,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  read_at             TIMESTAMPTZ,
  -- Đúng một target, không bao giờ cả hai hoặc không cái nào.
  CONSTRAINT chk_notification_target CHECK (
    (target_type = 'user' AND user_id IS NOT NULL AND telegram_context_id IS NULL)
    OR (target_type = 'telegram_context' AND telegram_context_id IS NOT NULL AND user_id IS NULL)
  ),
  -- "Đã đọc" chỉ có nghĩa với thông báo cá nhân, không có nghĩa với thông báo nhóm.
  CONSTRAINT chk_notification_read_scope CHECK (
    read_at IS NULL OR target_type = 'user'
  )
);

-- Dedupe fan-out: một event chỉ sinh MỘT notification cho mỗi user.
-- Đây là thứ chặn học viên nhận thông báo trùng khi worker retry.
CREATE UNIQUE INDEX uq_notifications_event_user
  ON he_thong.notifications(source_event_id, user_id)
  WHERE source_event_id IS NOT NULL AND user_id IS NOT NULL;

CREATE UNIQUE INDEX uq_notifications_event_context
  ON he_thong.notifications(source_event_id, telegram_context_id)
  WHERE source_event_id IS NOT NULL AND telegram_context_id IS NOT NULL;

CREATE INDEX idx_notifications_user_id ON he_thong.notifications(user_id, created_at DESC);
CREATE INDEX idx_notifications_unread
  ON he_thong.notifications(user_id, created_at DESC)
  WHERE read_at IS NULL AND target_type = 'user';

COMMENT ON TABLE he_thong.notifications IS
  'MULTI-WRITER (cross-core v3.3 §2.2 †). hnca-api: tạo từ command đồng bộ; sửa read_at. '
  'hnca-worker: tạo khi fan-out từ outbox event. Worker KHÔNG sửa read_at.';

-- -----------------------------------------------------------------------------
-- 45. Sổ cái phát tán thông báo — MULTI-WRITER
-- -----------------------------------------------------------------------------
CREATE TABLE he_thong.notification_deliveries (
  id                   BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  notification_id      BIGINT NOT NULL REFERENCES he_thong.notifications(id) ON DELETE CASCADE,
  channel              TEXT NOT NULL
                       CHECK (channel IN ('telegram', 'web', 'push_ios', 'push_android', 'email')),
  dedupe_key           TEXT UNIQUE,
  -- D-02 (đóng ở v4.8): thêm 'processing' và 'dead_letter'.
  -- Thiếu hai giá trị này thì worker FSM không biểu diễn được và job treo sẽ không có đường thoát.
  status               TEXT NOT NULL DEFAULT 'pending'
                       CHECK (status IN ('pending', 'processing', 'sent', 'failed', 'skipped', 'dead_letter')),
  attempts             INT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  -- Retry matrix (cross-core §7.3): notification delivery = base 30s, max 1h, 5 attempts.
  max_attempts         INT NOT NULL DEFAULT 5 CHECK (max_attempts > 0),
  next_retry_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  lease_token          UUID,
  lease_expires_at     TIMESTAMPTZ,
  sent_at              TIMESTAMPTZ,
  error_message        TEXT,
  dead_letter_metadata JSONB,
  CONSTRAINT chk_delivery_lease_consistency CHECK (
    (status = 'processing' AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)
    OR (status <> 'processing' AND lease_token IS NULL AND lease_expires_at IS NULL)
  ),
  CONSTRAINT chk_delivery_sent_consistency CHECK (
    status <> 'sent' OR sent_at IS NOT NULL
  )
);

CREATE INDEX idx_notification_deliveries_notification_id
  ON he_thong.notification_deliveries(notification_id);

CREATE INDEX idx_deliveries_claim
  ON he_thong.notification_deliveries(next_retry_at, id)
  WHERE status = 'pending';

CREATE INDEX idx_deliveries_lease_reclaim
  ON he_thong.notification_deliveries(lease_expires_at)
  WHERE status = 'processing';

COMMENT ON COLUMN he_thong.notification_deliveries.dedupe_key IS
  'UNIQUE. Deterministic từ (notification_id, channel, target). Chống gửi trùng khi retry. '
  'Trạng thái ''skipped'' dùng cho quiet hours hoặc user tắt kênh — KHÔNG phải lỗi, không retry.';

-- -----------------------------------------------------------------------------
-- 46. Thiết bị nhận push
-- -----------------------------------------------------------------------------
CREATE TABLE he_thong.user_devices (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id             BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id) ON DELETE CASCADE,
  platform            TEXT NOT NULL CHECK (platform IN ('ios', 'android', 'web_pwa')),
  push_token          TEXT NOT NULL,
  is_active           BOOLEAN NOT NULL DEFAULT TRUE,
  last_seen_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(user_id, push_token)
);

CREATE INDEX idx_user_devices_active ON he_thong.user_devices(user_id) WHERE is_active;

-- -----------------------------------------------------------------------------
-- 47. Tuỳ chọn nhận thông báo
-- -----------------------------------------------------------------------------
-- Các cột quiet hours / timezone được thêm ở migration 007 (khối ALTER của SPEC-bot §4.14).
CREATE TABLE he_thong.notification_preferences (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id             BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id) ON DELETE CASCADE,
  notification_type   TEXT NOT NULL,
  telegram_enabled    BOOLEAN NOT NULL DEFAULT TRUE,
  web_enabled         BOOLEAN NOT NULL DEFAULT TRUE,
  push_enabled        BOOLEAN NOT NULL DEFAULT TRUE,
  email_enabled       BOOLEAN NOT NULL DEFAULT FALSE,
  UNIQUE(user_id, notification_type)
);

CREATE INDEX idx_notification_preferences_user ON he_thong.notification_preferences(user_id);

COMMENT ON TABLE he_thong.notification_preferences IS
  'Một row cho mỗi (user, notification_type). CONTRA-12: DTO API-BOT-20 có field '
  '`notify_reminders` nhưng bảng này lưu preference theo từng notification_type — '
  'mapping chính thức được freeze ở SPEC-api v2.4 §12.2.';

COMMIT;
