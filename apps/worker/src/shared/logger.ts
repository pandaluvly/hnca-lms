// Pino thuần — KHÔNG dùng `@hnca/shared` (`redactSensitiveFields`) ở Phase 0,
// xem `.ai/PLAN-worker-phase0.md` §1.1: package đó chưa build được cho Node
// runtime ESM, và worker Phase 0 chỉ log bootstrap/shutdown (chưa xử lý event
// nào có PII). Dùng thẳng option `redact` gốc của pino — đúng công dụng
// built-in cho việc này, không cần thư viện ngoài.
//
// `createLogger(logLevel, destination?)` nhận `logLevel` qua tham số (DI,
// cùng lý do `db/pool.ts` — xem `config/env.ts`) thay vì tự import singleton
// `env`. `logger.spec.ts` tạo logger ghi vào 1 stream bắt được (thay vì
// stdout thật) mà không cần `process.env` thật tồn tại.

import pino, { type DestinationStream, type Logger } from "pino";

// Danh sách khoá verbatim §12.3.
const SENSITIVE_KEYS = [
  "password",
  "token",
  "secret",
  "authorization",
  "presigned_url",
  "storage_key",
  "raw_body",
  "submission_text",
  "external_url",
  "message_text",
  "account_number",
  "push_token",
];

export function createLogger(logLevel: "debug" | "info" | "warn" | "error", destination?: DestinationStream): Logger {
  const options = {
    level: logLevel,
    redact: {
      // Cả 2 dạng: top-level (`logger.info({ password })`) và 1-cấp lồng
      // (`logger.info({ err: { password } })`). pino glob `*.key` KHÔNG bắt
      // field top-level, và KHÔNG bắt lồng sâu hơn 1 cấp — giới hạn đã biết,
      // chấp nhận ở Phase 0 vì log call sites hiện tại (bootstrap/shutdown)
      // không có cấu trúc lồng sâu. Khác `redactSensitiveFields` (key-based,
      // đệ quy mọi độ sâu) mà Phase 0 cố tình không dùng — xem §1.1.
      paths: [...SENSITIVE_KEYS, ...SENSITIVE_KEYS.map((key) => `*.${key}`)],
      censor: "[REDACTED]",
    },
  };
  return destination ? pino(options, destination) : pino(options);
}
