// Prometheus registry — §12.1. Registry + `collectDefaultMetrics()` ngay
// Phase 0 (KHÔNG hoãn — §2.2 liệt file này là normative, §3.1 bước 4 bắt
// buộc mở `/metrics` lúc bootstrap). Khai báo sẵn mọi metric §12.1 làm
// instance dùng chung — Phase 1+ gọi `.inc()`/`.observe()`/`.set()` trực
// tiếp với label thật, không tự tạo registry riêng (Forbidden #12 tinh thần).

import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from "prom-client";

export const registry = new Registry();
collectDefaultMetrics({ register: registry });

export const jobsClaimedTotal = new Counter({
  name: "hnca_worker_jobs_claimed_total",
  help: "Tổng số job đã claim, theo poller.",
  labelNames: ["poller"],
  registers: [registry],
});

export const jobsCompletedTotal = new Counter({
  name: "hnca_worker_jobs_completed_total",
  help: "Tổng số job hoàn tất thành công, theo poller và consumer.",
  labelNames: ["poller", "consumer"],
  registers: [registry],
});

export const jobsFailedTotal = new Counter({
  name: "hnca_worker_jobs_failed_total",
  help: "Tổng số job thất bại (kể cả sẽ retry), theo poller/consumer/error_class.",
  labelNames: ["poller", "consumer", "error_class"],
  registers: [registry],
});

export const jobsDeadLetterTotal = new Counter({
  name: "hnca_worker_jobs_dead_letter_total",
  help: "Tổng số job chuyển dead-letter, theo poller và consumer.",
  labelNames: ["poller", "consumer"],
  registers: [registry],
});

export const jobDurationSeconds = new Histogram({
  name: "hnca_worker_job_duration_seconds",
  help: "Thời gian xử lý 1 job, theo poller và consumer.",
  labelNames: ["poller", "consumer"],
  registers: [registry],
});

export const queueDepth = new Gauge({
  name: "hnca_worker_queue_depth",
  help: "Số lượng job đang chờ (pending), theo poller.",
  labelNames: ["poller"],
  registers: [registry],
});

export const oldestPendingAgeSeconds = new Gauge({
  name: "hnca_worker_oldest_pending_age_seconds",
  help: "Tuổi (giây) của job pending lâu nhất, theo poller — dùng cho alert §12.2.",
  labelNames: ["poller"],
  registers: [registry],
});

export const leaseReclaimedTotal = new Counter({
  name: "hnca_worker_lease_reclaimed_total",
  help: "Tổng số lease bị reclaim (worker crash/OOM), theo bảng.",
  labelNames: ["table"],
  registers: [registry],
});

export const externalCallDurationSeconds = new Histogram({
  name: "hnca_worker_external_call_duration_seconds",
  help: "Thời gian gọi external service (telegram/n8n/r2), theo target.",
  labelNames: ["target"],
  registers: [registry],
});

export const paymentCaseCreatedTotal = new Counter({
  name: "hnca_worker_payment_case_created_total",
  help: "Tổng số payment_reconciliation_cases được tạo, theo case_type.",
  labelNames: ["case_type"],
  registers: [registry],
});

// --- session_release (SPEC-worker-release-session.md) ---

export const sessionsReleasedTotal = new Counter({
  name: "hnca_worker_sessions_released_total",
  help: "Tổng số buổi học đã được cron tự mở (bật cohort_sessions.released_at).",
  registers: [registry],
});

// Gauge, KHÔNG Counter: đây là "đang có bao nhiêu buổi quá hạn grace mà chưa
// mở" — một trạng thái tồn tại rồi hết, không phải một sự kiện tích luỹ. Counter
// sẽ tăng mãi mỗi tick trong khi cùng một buổi vẫn đang treo, làm alert vô nghĩa.
export const sessionsReleaseMissedTotal = new Gauge({
  name: "hnca_worker_sessions_release_missed",
  help: "Số buổi học đã quá cửa sổ grace mà vẫn chưa mở — cần người xử lý tay.",
  registers: [registry],
});
