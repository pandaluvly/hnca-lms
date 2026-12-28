-- =============================================================================
-- HNCA — Migration 004: Commercial Engine (schema `dang_ky`)
-- =============================================================================
-- Nguồn sự thật : SPEC-web.md v4.8 §3.4
-- Owner service : hnca-api (orders, coupons, refunds, credits)
--                 hnca-worker (payments, allocations, identifiers, cases, cursors)
-- Phụ thuộc     : 001, 002, 003
-- =============================================================================
-- ĐÂY LÀ ĐƯỜNG TIỀN. Đọc kỹ trước khi sửa bất cứ dòng nào.
--
-- Mô hình: Inbox (webhook thô) -> Payments (sự thật tài chính bất biến)
--          -> Allocations (phân bổ tiền cho order) -> Enrollment.
--
-- Tại sao tách payments khỏi allocations: một lần chuyển tiền có thể trả cho
-- nhiều order, hoặc thừa/thiếu so với order. Gộp hai khái niệm lại thì không
-- biểu diễn được các case đó và sẽ phải sửa dữ liệu tay khi có sự cố.
--
-- INV-004: payments là APPEND-ONLY. Không UPDATE amount, không DELETE.
-- INV-005: SUM(allocated_amount) của một payment KHÔNG ĐƯỢC vượt payment.amount.
-- INV-008/009: refund không vượt quá số tiền đã allocate cho order.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 18. Cổng thanh toán & Connections
-- -----------------------------------------------------------------------------
CREATE TABLE dang_ky.payment_providers (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code                TEXT NOT NULL UNIQUE,   -- 'sepay', 'payos', 'stripe', 'momo', 'manual_bank'
  display_name        TEXT NOT NULL,
  provider_type       TEXT NOT NULL
                      CHECK (provider_type IN ('bank_transfer_qr', 'gateway_checkout', 'manual')),
  is_active           BOOLEAN NOT NULL DEFAULT TRUE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE dang_ky.payment_providers IS
  'PROVIDER-01/02: sự tồn tại của một row ở đây KHÔNG có nghĩa provider đã sẵn sàng nhận '
  'traffic production. Chỉ SePay có verifier contract được freeze (SPEC-web §5.1). '
  'payOS/Stripe/MoMo phải giữ is_active = FALSE cho tới khi có provider-specific signing contract.';

CREATE TABLE dang_ky.payment_provider_connections (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  provider_id         BIGINT NOT NULL REFERENCES dang_ky.payment_providers(id),
  code                TEXT NOT NULL UNIQUE,   -- 'sepay_prod_vcb', 'stripe_live'
  environment         TEXT NOT NULL CHECK (environment IN ('sandbox', 'live')),
  secret_ref          TEXT NOT NULL,          -- Reference tới Secret Manager, KHÔNG phải secret
  config_json         JSONB,                  -- Non-secret: {"api_base_url": "..."}
  is_active           BOOLEAN NOT NULL DEFAULT TRUE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON COLUMN dang_ky.payment_provider_connections.secret_ref IS
  'CHỈ là reference (vd: "vault://hnca/sepay/prod"). TUYỆT ĐỐI KHÔNG lưu webhook secret ở đây.';

CREATE TABLE dang_ky.payment_receiving_accounts (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  connection_id       BIGINT NOT NULL REFERENCES dang_ky.payment_provider_connections(id),
  provider_account_id TEXT,
  bank_code           TEXT NOT NULL,
  account_number      TEXT NOT NULL,
  account_holder_name TEXT NOT NULL,
  is_active           BOOLEAN NOT NULL DEFAULT TRUE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(connection_id, account_number)
);

-- -----------------------------------------------------------------------------
-- 19. Coupons & Prices
-- -----------------------------------------------------------------------------
CREATE TABLE dang_ky.coupons (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code                TEXT NOT NULL UNIQUE,
  discount_type       TEXT NOT NULL CHECK (discount_type IN ('fixed_amount', 'percentage')),
  discount_value      NUMERIC(12,2) NOT NULL CHECK (discount_value > 0),
  starts_at           TIMESTAMPTZ NOT NULL,
  expires_at          TIMESTAMPTZ NOT NULL,
  max_redemptions     INT NOT NULL DEFAULT 100 CHECK (max_redemptions > 0),
  is_active           BOOLEAN NOT NULL DEFAULT TRUE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_coupon_window CHECK (expires_at > starts_at),
  CONSTRAINT chk_coupon_percentage_range CHECK (
    discount_type <> 'percentage' OR discount_value <= 100
  )
);

CREATE TABLE dang_ky.coupon_redemptions (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  coupon_id           BIGINT NOT NULL REFERENCES dang_ky.coupons(id),
  order_id            BIGINT NOT NULL,        -- FK gắn sau khi orders tồn tại (cuối file này)
  user_id             BIGINT REFERENCES he_thong.nguoi_dung(id),
  redeemed_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE dang_ky.cohort_prices (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  cohort_id           BIGINT NOT NULL REFERENCES lop_hoc.cohorts(id),
  price_amount        NUMERIC(12,2) NOT NULL CHECK (price_amount >= 0),
  currency            TEXT NOT NULL DEFAULT 'VND',
  is_active           BOOLEAN NOT NULL DEFAULT TRUE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Partial unique: mỗi cohort chỉ có ĐÚNG MỘT giá đang hiệu lực.
-- Đổi giá = set is_active=FALSE bản cũ rồi INSERT bản mới (giữ lịch sử giá).
CREATE UNIQUE INDEX uq_one_active_price_per_cohort
  ON dang_ky.cohort_prices(cohort_id)
  WHERE is_active = TRUE;

-- -----------------------------------------------------------------------------
-- 20. Đơn hàng (Orders) — MULTI-WRITER: hnca-api + hnca-worker
-- -----------------------------------------------------------------------------
CREATE TABLE dang_ky.orders (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_code          TEXT NOT NULL UNIQUE,   -- 'HNCA-2026-000123'
  cohort_id           BIGINT NOT NULL REFERENCES lop_hoc.cohorts(id),
  user_id             BIGINT REFERENCES he_thong.nguoi_dung(id),
  customer_name       TEXT NOT NULL,
  customer_email      TEXT NOT NULL,
  customer_phone      TEXT NOT NULL,
  telegram_username   TEXT,
  list_price          NUMERIC(12,2) NOT NULL CHECK (list_price >= 0),
  discount_amount     NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  final_amount        NUMERIC(12,2) NOT NULL CHECK (final_amount >= 0),
  currency            TEXT NOT NULL DEFAULT 'VND',
  coupon_code         TEXT,
  status              TEXT NOT NULL DEFAULT 'pending_payment'
                      CHECK (status IN (
                        'draft', 'pending_payment', 'partially_paid',
                        'paid', 'expired', 'cancelled', 'refunded'
                      )),
  reserved_until      TIMESTAMPTZ,            -- Soft reservation 30 phút
  paid_at             TIMESTAMPTZ,
  expired_at          TIMESTAMPTZ,
  cancelled_at        TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_order_amount_math CHECK (final_amount = list_price - discount_amount),
  CONSTRAINT chk_order_paid_consistency CHECK (status <> 'paid' OR paid_at IS NOT NULL)
);

CREATE INDEX idx_orders_cohort_id ON dang_ky.orders(cohort_id);
CREATE INDEX idx_orders_user_id   ON dang_ky.orders(user_id);
-- Index cho cron expire order quá hạn giữ chỗ (worker `order_expiry` job).
CREATE INDEX idx_orders_reservation_expiry
  ON dang_ky.orders(reserved_until)
  WHERE status = 'pending_payment';

COMMENT ON TABLE dang_ky.orders IS
  'MULTI-WRITER (cross-core v3.3 §2.2 †). hnca-api: tạo order, cancel, refund. '
  'hnca-worker: CHỈ pending_payment -> paid (khi allocation đủ tiền) và pending_payment -> expired (cron). '
  'Worker TUYỆT ĐỐI không sửa list_price / discount_amount / final_amount / coupon_code.';

-- FK trì hoãn: enrollments (003) và coupon_redemptions cần orders tồn tại trước.
ALTER TABLE lop_hoc.enrollments
  ADD CONSTRAINT fk_enrollments_order
  FOREIGN KEY (order_id) REFERENCES dang_ky.orders(id);

ALTER TABLE dang_ky.coupon_redemptions
  ADD CONSTRAINT fk_coupon_redemptions_order
  FOREIGN KEY (order_id) REFERENCES dang_ky.orders(id);

CREATE UNIQUE INDEX uq_coupon_order ON dang_ky.coupon_redemptions(coupon_id, order_id);

-- Một order chỉ sinh ra một enrollment.
CREATE UNIQUE INDEX uq_enrollments_order
  ON lop_hoc.enrollments(order_id)
  WHERE order_id IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 21. Lần thử thanh toán (Payment Attempts)
-- -----------------------------------------------------------------------------
CREATE TABLE dang_ky.payment_attempts (
  id                   BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id             BIGINT NOT NULL REFERENCES dang_ky.orders(id),
  connection_id        BIGINT NOT NULL REFERENCES dang_ky.payment_provider_connections(id),
  receiving_account_id BIGINT REFERENCES dang_ky.payment_receiving_accounts(id),
  payment_code         TEXT,                  -- vd 'HNCA7F4A92BC' — nội dung chuyển khoản
  provider_reference   TEXT,                  -- Stripe pi_xxx / payOS orderCode
  expected_amount      NUMERIC(12,2) NOT NULL CHECK (expected_amount >= 0),
  currency             TEXT NOT NULL DEFAULT 'VND',
  status               TEXT NOT NULL DEFAULT 'created'
                       CHECK (status IN ('created', 'pending', 'succeeded', 'failed', 'expired', 'cancelled')),
  expires_at           TIMESTAMPTZ,
  instruction_json     JSONB,                 -- VietQR payload, checkout URL...
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_payment_attempts_order ON dang_ky.payment_attempts(order_id);

-- Hai partial unique dưới đây là xương sống của matching: worker dò payment_code
-- trong nội dung chuyển khoản để tìm đúng attempt. Trùng code = match sai đơn = mất tiền.
CREATE UNIQUE INDEX uq_attempt_provider_ref
  ON dang_ky.payment_attempts(connection_id, provider_reference)
  WHERE provider_reference IS NOT NULL;

CREATE UNIQUE INDEX uq_attempt_payment_code
  ON dang_ky.payment_attempts(connection_id, payment_code)
  WHERE payment_code IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 22. Transactional Inbox cho Webhook (Fast-ACK < 100ms)
-- -----------------------------------------------------------------------------
CREATE TABLE dang_ky.payment_provider_events (
  id                    BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  connection_id         BIGINT NOT NULL REFERENCES dang_ky.payment_provider_connections(id),
  provider_event_key    TEXT NOT NULL,        -- SePay payload.id / Stripe evt_xxx
  event_type            TEXT,
  request_headers_json  JSONB,
  verification_meta     JSONB,
  payload_json          JSONB NOT NULL,
  raw_body              TEXT NOT NULL,        -- Byte gốc, dùng để verify lại chữ ký khi cần
  processing_status     TEXT NOT NULL DEFAULT 'received'
                        CHECK (processing_status IN (
                          'received', 'processing', 'processed', 'ignored', 'failed'
                        )),
  attempts              INT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  -- Retry matrix (cross-core v3.3 §7.3): payment inbox kiên nhẫn nhất — 8 attempts / ~24h.
  max_attempts          INT NOT NULL DEFAULT 8 CHECK (max_attempts > 0),
  next_attempt_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Lease columns (cross-core v3.3 §2.4). TTL 300s: xử lý tiền chậm hơn các pipeline khác.
  lease_token           UUID,
  lease_expires_at      TIMESTAMPTZ,
  processing_started_at TIMESTAMPTZ,
  received_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at          TIMESTAMPTZ,
  error_message         TEXT,
  UNIQUE(connection_id, provider_event_key),
  CONSTRAINT chk_inbox_lease_consistency CHECK (
    (processing_status = 'processing' AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)
    OR (processing_status <> 'processing' AND lease_token IS NULL AND lease_expires_at IS NULL)
  )
);

-- Index claim của payment worker.
CREATE INDEX idx_inbox_claim
  ON dang_ky.payment_provider_events(next_attempt_at, id)
  WHERE processing_status = 'received';

-- Index reclaim lease hết hạn.
CREATE INDEX idx_inbox_lease_reclaim
  ON dang_ky.payment_provider_events(lease_expires_at)
  WHERE processing_status = 'processing';

COMMENT ON COLUMN dang_ky.payment_provider_events.provider_event_key IS
  'Dedupe key của webhook. UNIQUE(connection_id, provider_event_key) là lớp phòng thủ '
  'chống double-processing khi provider retry webhook. Đây là exactly-once boundary của đường tiền.';

-- -----------------------------------------------------------------------------
-- 23. Sổ cái thanh toán bất biến (Payments Ledger) — WORKER-ONLY WRITE
-- -----------------------------------------------------------------------------
CREATE TABLE dang_ky.payments (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  connection_id       BIGINT NOT NULL REFERENCES dang_ky.payment_provider_connections(id),
  -- R-03 (đóng): liên kết ngược về inbox event sinh ra payment này.
  -- UNIQUE bên dưới là thứ chặn worker tạo payment thứ hai khi retry sau crash.
  source_event_id     BIGINT REFERENCES dang_ky.payment_provider_events(id),
  amount              NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  currency            TEXT NOT NULL DEFAULT 'VND',
  direction           TEXT NOT NULL DEFAULT 'in' CHECK (direction IN ('in', 'out')),
  raw_description     TEXT,
  bank_reference      TEXT,
  account_number      TEXT,
  provider_metadata   JSONB,
  ingest_source       TEXT NOT NULL CHECK (ingest_source IN ('webhook', 'reconciliation', 'manual')),
  transaction_at      TIMESTAMPTZ NOT NULL,
  received_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- R-03: chống double-insert khi worker crash SAU khi INSERT payments TRƯỚC khi commit allocation.
-- Không có index này, retry sẽ ghi nhận tiền hai lần.
CREATE UNIQUE INDEX uq_payments_source_event
  ON dang_ky.payments(source_event_id)
  WHERE source_event_id IS NOT NULL;

CREATE INDEX idx_payments_transaction_at ON dang_ky.payments(transaction_at DESC);

COMMENT ON TABLE dang_ky.payments IS
  'INV-004: APPEND-ONLY. Không UPDATE amount, không DELETE. Đây là sự thật tài chính. '
  'Sai sót được sửa bằng bút toán ngược (direction=out) hoặc refund, KHÔNG bằng UPDATE. '
  'Physical writer: hnca-worker DUY NHẤT.';

-- -----------------------------------------------------------------------------
-- 24. Sổ cái phân bổ (Payment Allocations) — WORKER-ONLY WRITE
-- -----------------------------------------------------------------------------
CREATE TABLE dang_ky.payment_allocations (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  payment_id          BIGINT NOT NULL REFERENCES dang_ky.payments(id),
  order_id            BIGINT NOT NULL REFERENCES dang_ky.orders(id),
  payment_attempt_id  BIGINT REFERENCES dang_ky.payment_attempts(id),
  allocated_amount    NUMERIC(12,2) NOT NULL CHECK (allocated_amount > 0),
  match_method        TEXT NOT NULL
                      CHECK (match_method IN ('payment_code', 'provider_reference', 'manual', 'reconciliation')),
  status              TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'reversed')),
  matched_by          BIGINT REFERENCES he_thong.nguoi_dung(id),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  reversed_at         TIMESTAMPTZ,
  CONSTRAINT chk_allocation_reversed_consistency CHECK (
    (status = 'reversed' AND reversed_at IS NOT NULL)
    OR (status = 'active' AND reversed_at IS NULL)
  )
);

CREATE INDEX idx_payment_allocations_order   ON dang_ky.payment_allocations(order_id);
CREATE INDEX idx_payment_allocations_payment ON dang_ky.payment_allocations(payment_id);

-- Một payment chỉ allocate cho một order ĐÚNG MỘT LẦN (bản active).
-- Chống double-allocate khi worker retry.
CREATE UNIQUE INDEX uq_allocation_payment_order_active
  ON dang_ky.payment_allocations(payment_id, order_id)
  WHERE status = 'active';

COMMENT ON TABLE dang_ky.payment_allocations IS
  'INV-005: SUM(allocated_amount) WHERE status=active của một payment KHÔNG được vượt payments.amount. '
  'Không enforce được bằng CHECK (cross-row) -> worker BẮT BUỘC kiểm tra trong transaction '
  'sau khi SELECT ... FOR UPDATE payment row. Xem SPEC-worker v2.0 §6.4.';

-- -----------------------------------------------------------------------------
-- 25. Mapping đa định danh provider — WORKER-ONLY WRITE
-- -----------------------------------------------------------------------------
CREATE TABLE dang_ky.payment_provider_identifiers (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  payment_id          BIGINT NOT NULL REFERENCES dang_ky.payments(id) ON DELETE CASCADE,
  connection_id       BIGINT NOT NULL REFERENCES dang_ky.payment_provider_connections(id),
  identifier_type     TEXT NOT NULL,   -- 'webhook_id', 'api_v2_uuid', 'bank_reference'
  identifier_value    TEXT NOT NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(connection_id, identifier_type, identifier_value)
);

COMMENT ON TABLE dang_ky.payment_provider_identifiers IS
  'SePay 2026 trả nhiều ID khác nhau cho cùng một giao dịch giữa webhook và API đối soát. '
  'Bảng này là cầu nối để nhận ra "webhook_id=X" và "api_v2_uuid=Y" là CÙNG một dòng tiền. '
  'Thiếu nó, cron đối soát sẽ tạo payment trùng. Xem SPEC-web §5.2.';

-- -----------------------------------------------------------------------------
-- 26. Hub sự vụ đối soát (Reconciliation Cases) — WORKER-ONLY WRITE
-- -----------------------------------------------------------------------------
CREATE TABLE dang_ky.payment_reconciliation_cases (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  payment_id          BIGINT NOT NULL REFERENCES dang_ky.payments(id),
  order_id            BIGINT REFERENCES dang_ky.orders(id),
  case_type           TEXT NOT NULL CHECK (case_type IN (
                        'late_payment_capacity_full',   -- tiền về sau khi lớp đầy
                        'ambiguous_transaction_match',  -- khớp được nhiều order
                        'unmatched_payment',            -- không khớp order nào
                        'overpayment',                  -- thừa tiền
                        'underpayment',                 -- thiếu tiền
                        'identifier_conflict'           -- xung đột mã định danh provider
                      )),
  status              TEXT NOT NULL DEFAULT 'open'
                      CHECK (status IN ('open', 'assigned', 'resolved', 'refunded', 'ignored')),
  metadata_json       JSONB,
  assigned_to         BIGINT REFERENCES he_thong.nguoi_dung(id),
  resolved_by         BIGINT REFERENCES he_thong.nguoi_dung(id),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at         TIMESTAMPTZ
);

CREATE INDEX idx_reconciliation_cases_payment ON dang_ky.payment_reconciliation_cases(payment_id);
CREATE INDEX idx_reconciliation_cases_open
  ON dang_ky.payment_reconciliation_cases(created_at DESC)
  WHERE status IN ('open', 'assigned');

COMMENT ON TABLE dang_ky.payment_reconciliation_cases IS
  'Nguyên tắc bất di bất dịch: KHÔNG một đồng nào được phép biến mất im lặng. '
  'Mọi payment không allocate được trọn vẹn PHẢI sinh một case ở đây. '
  'Worker không bao giờ được "bỏ qua" một payment. Xem SPEC-worker v2.0 §6.5.';

-- -----------------------------------------------------------------------------
-- 27. Cursor đối soát định kỳ — WORKER-ONLY WRITE
-- -----------------------------------------------------------------------------
CREATE TABLE dang_ky.payment_reconciliation_cursors (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  connection_id       BIGINT NOT NULL REFERENCES dang_ky.payment_provider_connections(id),
  provider_account_id TEXT,
  cursor_value        TEXT,
  last_success_at     TIMESTAMPTZ,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(connection_id, provider_account_id)
);

-- -----------------------------------------------------------------------------
-- 28. Hoàn tiền (Refunds & Items)
-- -----------------------------------------------------------------------------
CREATE TABLE dang_ky.refunds (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id            BIGINT NOT NULL REFERENCES dang_ky.orders(id),
  refund_type         TEXT NOT NULL CHECK (refund_type IN (
                        'full_refund_guarantee', 'overpayment', 'admin_exception', 'payment_reversal'
                      )),
  execution_mode      TEXT NOT NULL DEFAULT 'manual'
                      CHECK (execution_mode IN ('manual', 'provider_api')),
  total_amount        NUMERIC(12,2) NOT NULL CHECK (total_amount > 0),
  reason              TEXT NOT NULL,
  requested_by        BIGINT REFERENCES he_thong.nguoi_dung(id),
  approved_by         BIGINT REFERENCES he_thong.nguoi_dung(id),
  status              TEXT NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending', 'completed', 'rejected')),
  requested_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at        TIMESTAMPTZ
);

CREATE INDEX idx_refunds_order ON dang_ky.refunds(order_id);

-- INV-008: một order chỉ có MỘT refund hoàn tất. Chống hoàn tiền hai lần.
CREATE UNIQUE INDEX uq_refund_one_completed_per_order
  ON dang_ky.refunds(order_id)
  WHERE status = 'completed';

CREATE TABLE dang_ky.refund_items (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  refund_id           BIGINT NOT NULL REFERENCES dang_ky.refunds(id) ON DELETE CASCADE,
  payment_id          BIGINT NOT NULL REFERENCES dang_ky.payments(id),
  amount              NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  provider_refund_id  TEXT,
  status              TEXT NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending', 'completed', 'failed')),
  processed_at        TIMESTAMPTZ
);

CREATE INDEX idx_refund_items_refund ON dang_ky.refund_items(refund_id);

-- -----------------------------------------------------------------------------
-- 29. Tín dụng học phí (Tuition Credits)
-- -----------------------------------------------------------------------------
CREATE TABLE dang_ky.tuition_credit_accounts (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id             BIGINT NOT NULL UNIQUE REFERENCES he_thong.nguoi_dung(id),
  balance_amount      NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (balance_amount >= 0),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE dang_ky.tuition_credit_transactions (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id          BIGINT NOT NULL REFERENCES dang_ky.tuition_credit_accounts(id),
  transaction_type    TEXT NOT NULL CHECK (transaction_type IN (
                        'grant_deferral', 'redeem_order', 'expire', 'admin_adjust', 'revoke'
                      )),
  amount              NUMERIC(12,2) NOT NULL,   -- dương = cộng, âm = trừ
  order_id            BIGINT REFERENCES dang_ky.orders(id),
  reason              TEXT NOT NULL,
  expires_at          TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_credit_transactions_account ON dang_ky.tuition_credit_transactions(account_id, created_at DESC);

COMMENT ON TABLE dang_ky.tuition_credit_transactions IS
  'Append-only ledger. balance_amount ở tuition_credit_accounts là materialized sum — '
  'phải update trong CÙNG transaction với INSERT ở đây, sau khi SELECT ... FOR UPDATE account row.';

COMMIT;
