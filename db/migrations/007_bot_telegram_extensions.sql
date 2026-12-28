-- =============================================================================
-- HNCA — Migration 007: Bot & Telegram Extensions
-- =============================================================================
-- Nguồn sự thật : SPEC-bot.md v4.0 §3 (idempotency store) + §4 (13 CREATE + 1 ALTER block)
-- Thẩm quyền    : SPEC-cross-core-bot.md v3.3 §2.3 (Consumer Registry), §2.4 (Lease Contract)
-- Phụ thuộc     : 001, 002, 003, 004, 005, 006 (ĐẦY ĐỦ — file này phụ thuộc mọi migration trước)
-- =============================================================================
-- THỨ TỰ THỰC THI BẮT BUỘC (đã kiểm chứng, không đảo):
--   Khối A: 13 CREATE TABLE   -- tạo bảng mới trước
--   Khối B: ALTER các bảng core -- sau đó mới gắn FK ngược & mở rộng cột
-- Đảo thứ tự sẽ lỗi "relation does not exist" ở FK telegram_context_id.
-- =============================================================================

BEGIN;

-- #############################################################################
-- KHỐI A — 13 BẢNG MỚI
-- #############################################################################

-- -----------------------------------------------------------------------------
-- A1. Idempotency Store (Isolation-Safe CAS Fencing) — SPEC-bot §3
-- -----------------------------------------------------------------------------
CREATE TABLE he_thong.idempotency_records (
  service_name         TEXT NOT NULL,
  route                TEXT NOT NULL,
  idempotency_key      TEXT NOT NULL,
  request_hash         TEXT NOT NULL,
  status               TEXT NOT NULL DEFAULT 'processing'
                       CHECK (status IN ('processing', 'completed')),
  -- lock_token + lock_generation = cặp CAS fencing. Generation tăng mỗi lần reclaim,
  -- nên một worker "zombie" (đã mất lease nhưng chưa biết) không thể ghi đè kết quả.
  lock_token           UUID NOT NULL DEFAULT gen_random_uuid(),
  lock_generation      BIGINT NOT NULL DEFAULT 1,
  locked_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  lease_expires_at     TIMESTAMPTZ NOT NULL,   -- 30s: thời hạn xử lý
  retention_expires_at TIMESTAMPTZ NOT NULL,   -- 72h: thời hạn lưu kết quả để replay
  response_status      INT,
  response_body        JSONB,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (service_name, route, idempotency_key),
  -- Đã completed thì bắt buộc có response để replay nguyên bản.
  CONSTRAINT chk_idempotency_completed_has_response CHECK (
    status <> 'completed' OR response_status IS NOT NULL
  )
);

CREATE INDEX idx_idempotency_lease
  ON he_thong.idempotency_records(lease_expires_at)
  WHERE status = 'processing';

CREATE INDEX idx_idempotency_retention
  ON he_thong.idempotency_records(retention_expires_at);

COMMENT ON TABLE he_thong.idempotency_records IS
  'Canonical hash formula: SHA-256(Method:CanonicalRoute:CanonicalPathParams:SortedQueryParams:'
  'ActorScope:CanonicalJSON(Body)) — xem SPEC-api v2.4 §9.1 cho ActorScope của Bot và Web. '
  'Replay khi status=completed phải trả NGUYÊN BẢN response_status + response_body.';

-- -----------------------------------------------------------------------------
-- A2. Telegram Link Tokens
-- -----------------------------------------------------------------------------
CREATE TABLE he_thong.telegram_link_tokens (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- Lưu HASH, không lưu token gốc. Lộ database không đồng nghĩa lộ deep-link.
  token_hash          TEXT NOT NULL UNIQUE,
  user_id             BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id) ON DELETE CASCADE,
  expires_at          TIMESTAMPTZ NOT NULL,
  used_at             TIMESTAMPTZ,
  used_by_telegram_id BIGINT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_telegram_link_tokens_lookup
  ON he_thong.telegram_link_tokens(token_hash)
  WHERE used_at IS NULL;

-- -----------------------------------------------------------------------------
-- A3. Telegram Contexts (DM / nhóm lớp / forum topic / staff topic)
-- -----------------------------------------------------------------------------
CREATE TABLE he_thong.telegram_contexts (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  telegram_chat_id    BIGINT NOT NULL,
  message_thread_id   BIGINT NOT NULL DEFAULT 0,  -- 0 = root group / non-topic / DM
  context_type        TEXT NOT NULL CHECK (context_type IN (
                        'dm', 'cohort_group', 'forum_general', 'forum_session', 'staff_operations'
                      )),
  cohort_id           BIGINT REFERENCES lop_hoc.cohorts(id),
  cohort_session_id   BIGINT REFERENCES lop_hoc.cohort_sessions(id),
  title               TEXT,
  is_active           BOOLEAN NOT NULL DEFAULT TRUE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(telegram_chat_id, message_thread_id)
);

CREATE INDEX idx_telegram_contexts_cohort ON he_thong.telegram_contexts(cohort_id);

COMMENT ON TABLE he_thong.telegram_contexts IS
  'Bảng này là nền của Context Policy: BTVN chỉ được phép trong context_type=''dm'' (privacy), '
  'staff tools chỉ trong ''staff_operations''. Guard fail-closed nếu context không chứng minh được quyền.';

-- -----------------------------------------------------------------------------
-- A4. Telegram Chat Memberships — MULTI-WRITER (api + worker reconciliation)
-- -----------------------------------------------------------------------------
CREATE TABLE he_thong.telegram_chat_memberships (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id             BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id) ON DELETE CASCADE,
  telegram_chat_id    BIGINT NOT NULL,
  membership_status   TEXT NOT NULL CHECK (membership_status IN (
                        'pending_join', 'member', 'left', 'kicked', 'restricted'
                      )),
  is_admin            BOOLEAN NOT NULL DEFAULT FALSE,
  joined_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(user_id, telegram_chat_id)
);

CREATE INDEX idx_memberships_chat_user ON he_thong.telegram_chat_memberships(telegram_chat_id, user_id);
-- Index cho reconciliation cron 15m (so trạng thái DB với getChatMember thật).
CREATE INDEX idx_memberships_recon
  ON he_thong.telegram_chat_memberships(updated_at)
  WHERE membership_status IN ('member', 'pending_join', 'restricted');

-- -----------------------------------------------------------------------------
-- A5. Telegram Update Receipts (Ingress Lease Fencing)
-- -----------------------------------------------------------------------------
CREATE TABLE he_thong.telegram_update_receipts (
  update_id             BIGINT PRIMARY KEY,   -- chính là Telegram update_id, dedupe tự nhiên
  status                TEXT NOT NULL DEFAULT 'processing'
                        CHECK (status IN ('processing', 'completed', 'ignored', 'dead_letter')),
  lease_token           UUID NOT NULL DEFAULT gen_random_uuid(),
  lease_generation      BIGINT NOT NULL DEFAULT 1,
  processing_started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_heartbeat_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  lease_expires_at      TIMESTAMPTZ NOT NULL,
  processed_at          TIMESTAMPTZ,
  handler_name          TEXT NOT NULL,
  error_code            TEXT,
  error_details         TEXT,   -- Sanitized metadata only — KHÔNG chứa nội dung tin nhắn
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_update_receipts_lease
  ON he_thong.telegram_update_receipts(lease_expires_at)
  WHERE status = 'processing';

-- -----------------------------------------------------------------------------
-- A6. Bot Interactions (audit & observability)
-- -----------------------------------------------------------------------------
CREATE TABLE he_thong.bot_interactions (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id             BIGINT REFERENCES he_thong.nguoi_dung(id),
  telegram_user_id    BIGINT NOT NULL,
  telegram_chat_id    BIGINT NOT NULL,
  message_thread_id   BIGINT NOT NULL DEFAULT 0,
  interaction_type    TEXT NOT NULL CHECK (interaction_type IN (
                        'command', 'question_qa', 'tool_call',
                        'btvn_ack', 'escalation_trigger', 'system_event'
                      )),
  intent_classified   TEXT,
  summary_content     TEXT NOT NULL,
  prompt_tokens       INT NOT NULL DEFAULT 0 CHECK (prompt_tokens >= 0),
  completion_tokens   INT NOT NULL DEFAULT 0 CHECK (completion_tokens >= 0),
  model_provider      TEXT,
  latency_ms          INT CHECK (latency_ms IS NULL OR latency_ms >= 0),
  correlation_id      TEXT NOT NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_bot_interactions_user ON he_thong.bot_interactions(user_id, created_at DESC);
CREATE INDEX idx_bot_interactions_corr ON he_thong.bot_interactions(correlation_id);

COMMENT ON COLUMN he_thong.bot_interactions.summary_content IS
  'ZERO RAW BTVN INVARIANT (luật project, không thương lượng). Chỉ lưu tóm tắt/metadata. '
  'TUYỆT ĐỐI KHÔNG lưu nội dung bài tập của học viên, presigned URL, hay Telegram file path. '
  'Nội dung BTVN chỉ sống ở lop_hoc.assignment_submissions và Cloudflare R2.';

-- -----------------------------------------------------------------------------
-- A7. Telegram Escalation Threads — MULTI-WRITER (CONTRA-05 đã đóng ở v3.3)
-- -----------------------------------------------------------------------------
CREATE TABLE ho_tro.telegram_escalation_threads (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ticket_id           BIGINT NOT NULL UNIQUE REFERENCES ho_tro.escalation_tickets(id) ON DELETE CASCADE,
  staff_chat_id       BIGINT NOT NULL,
  staff_thread_id     BIGINT NOT NULL DEFAULT 0,
  -- CONTRA-05 (đóng): NULLABLE. API tạo row ở trạng thái `pending` khi ticket sinh ra
  -- (API bị cấm gọi Telegram nên không thể biết message_id). Worker điền vào SAU khi
  -- gọi Telegram thành công. Trước v3.3 cột này NOT NULL -> không service nào tạo được row.
  staff_message_id    BIGINT,
  student_dm_msg_id   BIGINT,
  relay_status        TEXT NOT NULL DEFAULT 'pending'
                      CHECK (relay_status IN (
                        'pending', 'relayed_to_staff', 'answered_relayed_to_student', 'failed'
                      )),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_thread_relayed_has_message CHECK (
    relay_status = 'pending' OR relay_status = 'failed' OR staff_message_id IS NOT NULL
  )
);

-- Partial unique: chỉ áp dụng khi đã có message_id thật.
CREATE UNIQUE INDEX uq_staff_thread_msg
  ON ho_tro.telegram_escalation_threads(staff_chat_id, staff_message_id)
  WHERE staff_message_id IS NOT NULL;

COMMENT ON TABLE ho_tro.telegram_escalation_threads IS
  'MULTI-WRITER (cross-core v3.3 §2.2 †). hnca-api: INSERT row pending khi tạo ticket. '
  'hnca-worker: UPDATE staff_message_id + relay_status sau khi gọi Telegram API thành công. '
  'API KHÔNG BAO GIỜ ghi staff_message_id (API bị cấm gọi Telegram).';

-- -----------------------------------------------------------------------------
-- A8. Escalation Messages (multi-turn — mô hình DUY NHẤT sau CONTRA-03)
-- -----------------------------------------------------------------------------
CREATE TABLE ho_tro.escalation_messages (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ticket_id           BIGINT NOT NULL REFERENCES ho_tro.escalation_tickets(id) ON DELETE CASCADE,
  sender_type         TEXT NOT NULL CHECK (sender_type IN ('student', 'mentor', 'bot', 'system')),
  sender_user_id      BIGINT REFERENCES he_thong.nguoi_dung(id),
  message_text        TEXT NOT NULL,
  attachment_keys     TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  telegram_chat_id    BIGINT,
  telegram_thread_id  BIGINT DEFAULT 0,
  telegram_message_id BIGINT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_escalation_messages_ticket ON ho_tro.escalation_messages(ticket_id, created_at);

-- Dedupe tin nhắn relay từ Telegram (chống ghi hai lần khi update được replay).
CREATE UNIQUE INDEX uq_escalation_telegram_msg
  ON ho_tro.escalation_messages(telegram_chat_id, telegram_message_id)
  WHERE telegram_chat_id IS NOT NULL AND telegram_message_id IS NOT NULL;

COMMENT ON TABLE ho_tro.escalation_messages IS
  'CONTRA-03 (đóng): đây là NGUỒN SỰ THẬT DUY NHẤT cho mọi câu trả lời của ticket. '
  'Cột escalation_tickets.answer_text đã bị xoá. Web hiển thị câu trả lời mới nhất bằng: '
  'SELECT message_text FROM ho_tro.escalation_messages WHERE ticket_id = $1 '
  'AND sender_type <> ''student'' ORDER BY created_at DESC LIMIT 1.';

-- -----------------------------------------------------------------------------
-- A9. Telegram Session Reminders — WORKER-ONLY WRITE
-- -----------------------------------------------------------------------------
CREATE TABLE lop_hoc.telegram_session_reminders (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  cohort_session_id   BIGINT NOT NULL REFERENCES lop_hoc.cohort_sessions(id) ON DELETE CASCADE,
  reminder_type       TEXT NOT NULL CHECK (reminder_type IN (
                        't_minus_24h', 't_minus_2h', 't_minus_15m', 'btvn_deadline_24h'
                      )),
  scheduled_at        TIMESTAMPTZ NOT NULL,
  dispatched_at       TIMESTAMPTZ,
  outbox_event_id     UUID REFERENCES he_thong.outbox_events(event_id),
  status              TEXT NOT NULL DEFAULT 'scheduled'
                      CHECK (status IN ('scheduled', 'dispatched', 'cancelled', 'failed_to_dispatch')),
  -- Chống gửi trùng lời nhắc: một buổi học chỉ có MỘT lời nhắc mỗi loại.
  UNIQUE(cohort_session_id, reminder_type)
);

CREATE INDEX idx_session_reminders_due
  ON lop_hoc.telegram_session_reminders(scheduled_at)
  WHERE status = 'scheduled';

-- -----------------------------------------------------------------------------
-- A10. Telegram Join Requests (Two-Phase với Decision Nonce)
-- -----------------------------------------------------------------------------
CREATE TABLE lop_hoc.telegram_join_requests (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  telegram_update_id  BIGINT NOT NULL UNIQUE,
  telegram_user_id    BIGINT NOT NULL,
  telegram_chat_id    BIGINT NOT NULL,
  user_id             BIGINT REFERENCES he_thong.nguoi_dung(id),   -- NULL nếu người lạ
  cohort_id           BIGINT REFERENCES lop_hoc.cohorts(id),
  decision            TEXT NOT NULL CHECK (decision IN ('approve', 'decline')),
  -- Nonce chống bot tự ý "approve" một request mà Core đã quyết định "decline":
  -- Phase 2 phải trình lại đúng nonce mà Phase 1 đã cấp.
  decision_nonce_hash TEXT NOT NULL,
  decision_reason     TEXT NOT NULL,
  decision_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  execution_status    TEXT NOT NULL DEFAULT 'pending'
                      CHECK (execution_status IN ('pending', 'executed_success', 'executed_failed'))
);

CREATE INDEX idx_join_requests_user
  ON lop_hoc.telegram_join_requests(telegram_user_id, telegram_chat_id);

COMMENT ON TABLE lop_hoc.telegram_join_requests IS
  'Physical writer: hnca-api DUY NHẤT (cross-core v3.3 §2 — đã gỡ hnca-bot khỏi write access ở v3.3). '
  'Bot cập nhật GIÁN TIẾP qua API-BOT-07. Bot không có connection string.';

-- -----------------------------------------------------------------------------
-- A11. Upload Intents (Double-Attach Defense) — MULTI-WRITER (api + worker cleanup)
-- -----------------------------------------------------------------------------
CREATE TABLE lop_hoc.upload_intents (
  id                     BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  upload_id              UUID NOT NULL UNIQUE,
  user_id                BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id) ON DELETE CASCADE,
  assignment_id          BIGINT NOT NULL REFERENCES lop_hoc.assignments(id) ON DELETE CASCADE,
  cohort_id              BIGINT NOT NULL REFERENCES lop_hoc.cohorts(id) ON DELETE CASCADE,
  file_name              TEXT NOT NULL,        -- Display name, KHÔNG tin cậy
  expected_mime          TEXT NOT NULL,
  expected_size_bytes    BIGINT NOT NULL CHECK (expected_size_bytes > 0),
  storage_key            TEXT NOT NULL,        -- Server-generated: uploads/c{cohort}/u{user}/...
  status                 TEXT NOT NULL DEFAULT 'pending'
                         CHECK (status IN ('pending', 'uploaded', 'verified', 'attached', 'expired', 'rejected')),
  attached_submission_id BIGINT REFERENCES lop_hoc.assignment_submissions(id),
  attached_at            TIMESTAMPTZ,
  expires_at             TIMESTAMPTZ NOT NULL,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_upload_attached_consistency CHECK (
    (status = 'attached' AND attached_submission_id IS NOT NULL AND attached_at IS NOT NULL)
    OR (status <> 'attached' AND attached_submission_id IS NULL AND attached_at IS NULL)
  )
);

CREATE INDEX idx_upload_intents_lookup ON lop_hoc.upload_intents(upload_id, user_id);

-- Index cho orphan cleanup cron (1h) — xoá file lên R2 nhưng không bấm nộp trong 2h.
CREATE INDEX idx_upload_intents_cleanup
  ON lop_hoc.upload_intents(expires_at)
  WHERE status IN ('pending', 'uploaded', 'verified');

COMMENT ON COLUMN lop_hoc.upload_intents.storage_key IS
  'SERVER-GENERATED. Không bao giờ nhận từ client và không bao giờ trả về client. '
  'Client chỉ thấy upload_id (UUID) và presigned URL.';

COMMENT ON TABLE lop_hoc.upload_intents IS
  'Double-Attach Defense: gắn file vào bài nộp bằng conditional UPDATE '
  '(WHERE status=''verified'' AND attached_submission_id IS NULL) rồi kiểm affected_rows = 1. '
  'affected_rows = 0 -> rollback + 409 ATTEMPT_ALREADY_ATTACHED. '
  'KHÔNG dùng SELECT-then-UPDATE (race window).';

-- -----------------------------------------------------------------------------
-- A12. Telegram Action Receipts — WORKER-ONLY WRITE
-- -----------------------------------------------------------------------------
CREATE TABLE he_thong.telegram_action_receipts (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- Công thức action_key (freeze ở cross-core §4):
  --   consumer_name:event_id:action_type:target_chat_id:user_id
  -- Deterministic -> retry sinh ra đúng key cũ -> UNIQUE chặn gửi lệnh Telegram hai lần.
  action_key          TEXT NOT NULL UNIQUE,
  consumer_name       TEXT NOT NULL,   -- phải thuộc Consumer Registry, cross-core §2.3
  event_id            UUID NOT NULL REFERENCES he_thong.outbox_events(event_id) ON DELETE CASCADE,
  action_type         TEXT NOT NULL,
  target_chat_id      BIGINT NOT NULL,
  user_id             BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id) ON DELETE CASCADE,
  status              TEXT NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'dead_letter')),
  lease_token         UUID,
  -- Bổ sung ở v3.3 (§2.4 Lease Contract): thiếu cột này thì không reclaim được job treo.
  lease_expires_at    TIMESTAMPTZ,
  attempts            INT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  -- Retry matrix: telegram action = base 1m, max 1h, 5 attempts.
  max_attempts        INT NOT NULL DEFAULT 5 CHECK (max_attempts > 0),
  next_retry_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  external_result     JSONB,   -- vd { "invite_link": "https://t.me/+..." }
  claimed_at          TIMESTAMPTZ,
  completed_at        TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_action_lease_consistency CHECK (
    (status = 'processing' AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)
    OR (status <> 'processing' AND lease_token IS NULL AND lease_expires_at IS NULL)
  ),
  CONSTRAINT chk_action_completed_consistency CHECK (
    status <> 'completed' OR completed_at IS NOT NULL
  )
);

CREATE INDEX idx_action_receipts_claim
  ON he_thong.telegram_action_receipts(next_retry_at, id)
  WHERE status IN ('pending', 'failed');

CREATE INDEX idx_action_receipts_lease_reclaim
  ON he_thong.telegram_action_receipts(lease_expires_at)
  WHERE status = 'processing';

COMMENT ON TABLE he_thong.telegram_action_receipts IS
  'Mọi side-effect Telegram (kick/mute/invite/gửi tin) PHẢI đi qua bảng này trước. '
  'Không có receipt = không được gọi Telegram API. Đây là exactly-once boundary cho external effect.';

-- -----------------------------------------------------------------------------
-- A13. User Birthday Profiles
-- -----------------------------------------------------------------------------
CREATE TABLE he_thong.user_birthday_profiles (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id             BIGINT NOT NULL UNIQUE REFERENCES he_thong.nguoi_dung(id) ON DELETE CASCADE,
  birthday_day        INT CHECK (birthday_day BETWEEN 1 AND 31),
  birthday_month      INT CHECK (birthday_month BETWEEN 1 AND 12),
  -- Mặc định FALSE: opt-in, không phải opt-out. Không chúc mừng ai chưa đồng ý.
  opt_in_greetings    BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_birthday_both_or_neither CHECK (
    (birthday_day IS NULL AND birthday_month IS NULL)
    OR (birthday_day IS NOT NULL AND birthday_month IS NOT NULL)
  )
);

CREATE INDEX idx_birthday_lookup
  ON he_thong.user_birthday_profiles(birthday_month, birthday_day)
  WHERE opt_in_greetings;

-- #############################################################################
-- KHỐI B — ALTER CÁC BẢNG CORE
-- Chạy SAU khối A vì cần he_thong.telegram_contexts đã tồn tại.
-- #############################################################################

-- B1. Gắn FK cho notifications.telegram_context_id (cột đã tạo ở migration 006).
ALTER TABLE he_thong.notifications
  ADD CONSTRAINT fk_notifications_telegram_context
  FOREIGN KEY (telegram_context_id)
  REFERENCES he_thong.telegram_contexts(id) ON DELETE CASCADE;

CREATE INDEX idx_notifications_context
  ON he_thong.notifications(telegram_context_id, created_at DESC)
  WHERE telegram_context_id IS NOT NULL;

-- B2. Quiet hours & timezone cho notification preferences (SPEC-bot §4.14).
ALTER TABLE he_thong.notification_preferences
  ADD COLUMN timezone            TEXT NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  ADD COLUMN quiet_hours_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN quiet_hours_start   TIME NOT NULL DEFAULT '22:00:00',
  ADD COLUMN quiet_hours_end     TIME NOT NULL DEFAULT '07:00:00';

COMMENT ON COLUMN he_thong.notification_preferences.quiet_hours_start IS
  'PREF-TIME-01/02: external API contract nhận định dạng HH:MM (vd "22:00"), '
  'KHÔNG nhận HH:MM:SS. Chuyển đổi ở tầng DTO, cột DB vẫn là TIME.';

-- B3. Ràng buộc quiet hours hợp lệ (cho phép qua đêm: start > end là hợp lệ).
ALTER TABLE he_thong.notification_preferences
  ADD CONSTRAINT chk_quiet_hours_differ
  CHECK (NOT quiet_hours_enabled OR quiet_hours_start <> quiet_hours_end);

COMMIT;

-- =============================================================================
-- KẾT THÚC CHUỖI MIGRATION CANONICAL (001 -> 007)
-- =============================================================================
-- KHÔNG có migration 008. KHÔNG có "007b". KHÔNG có DDL delta chạy tay.
--
-- Nếu implementation cần một cột/constraint không tồn tại ở 7 file này:
--   STOP -> đăng ký vào Cross-SPEC Contradiction Register (SPEC-api §1)
--        -> chờ higher SSoT (cross-core / web / bot) được patch chính thức
--        -> rồi mới sửa migration tương ứng.
-- Tự ALTER TABLE là ownership violation, fail acceptance test SSOT-03.
-- =============================================================================
