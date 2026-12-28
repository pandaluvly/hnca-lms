// redactSensitiveFields() — hàm redact chuẩn dùng chung giữa hnca-api,
// hnca-worker (khi tồn tại), hnca-bot. Hợp nhất 3 danh sách redact rời rạc
// đang tự liệt kê riêng (SPEC-api §11.4 văn xuôi, SPEC-bot §12 văn xuôi,
// SPEC-worker §12.3 pseudo-code) thành một implementation duy nhất theo
// đúng `docs/spec/08. SPEC-security.md` §6.3 (NEW POLICY).
//
// Dùng cho:
//   (a) object sắp ghi vào application log / Sentry
//   (b) before_state/after_state của audit_logs TRƯỚC KHI trả về qua API
//       (KHÔNG áp dụng trước khi lưu — DB giữ bản đầy đủ, xem §7.4)
//   (c) dead_letter_metadata
//
// Quy tắc:
//   - Match theo TÊN KHOÁ (không phân biệt hoa/thường), bất kể độ sâu lồng
//     nhau trong object/array — khác với cú pháp glob 1-cấp của Pino gốc,
//     vì input thực tế (before_state/after_state JSONB, log context) có độ
//     sâu thay đổi tuỳ command, cần bắt được ở mọi cấp.
//   - KHÔNG mutate input — luôn trả về bản sao. audit_logs cần giữ bản gốc
//     đầy đủ trong DB; redact chỉ áp dụng ở tầng serialize response.
//   - Giữ nguyên shape object (không xoá key) — chỉ thay giá trị, để vẫn
//     debug được cấu trúc dữ liệu.
//   - `account_number` là ngoại lệ có quy tắc riêng: giữ 4 ký tự cuối dạng
//     "****1234", không [REDACTED] toàn phần (UI cần hiển thị số cuối để
//     người dùng nhận diện tài khoản — SPEC-web §8b.3/§14b.3).

const REDACTED = "[REDACTED]";

/**
 * Chuẩn hoá tên khoá trước khi so khớp: hạ thường + bỏ mọi ký tự không phải
 * chữ/số. Bắt được cả `snake_case` (quy ước DB/JSONB — `storage_key`,
 * `account_number`) lẫn `camelCase` (quy ước phổ biến trong object JS/TS
 * runtime — `storageKey`, `accountNumber`) cùng một danh sách, không cần
 * liệt kê hai lần. Review độc lập (2026-08-24) phát hiện bản đầu chỉ khớp
 * snake_case, bỏ lọt toàn bộ field camelCase — đây là fix cho phát hiện đó.
 */
export function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Danh sách khoá bắt buộc redact toàn phần — hợp nhất 3 nguồn, xem §6.3. */
export const REDACT_KEYS = new Set(
  [
    "password",
    "token",
    "secret",
    "authorization",
    "presigned_url",
    "storage_key",
    "raw_body",
    "request_headers_json",
    "submission_text",
    "external_url",
    "message_text",
    "push_token",
    "lock_token",
    "lease_token",
    "token_hash",
    "decision_nonce_hash",
    "anonymous_token",
    // Bốn khoá bổ sung theo §6.3 (thiếu ở danh sách worker gốc, bắt buộc
    // theo định nghĩa Restricted PII ở §6.1):
    "email",
    "sdt",
    "phone",
    "ho_ten",
  ].map(normalizeKey),
);

/** Khoá có quy tắc redact riêng (giữ 4 ký tự cuối) thay vì [REDACTED] toàn phần. */
export const PARTIAL_REDACT_KEYS = new Set(["account_number"].map(normalizeKey));

function maskAccountNumber(value: unknown): unknown {
  if (typeof value !== "string") {
    return REDACTED;
  }
  // Chuỗi ngắn hơn/bằng 4 ký tự: "giữ 4 số cuối" sẽ lộ TOÀN BỘ giá trị (vd
  // "123" → "****123" trông như đã che nhưng thật ra hiện nguyên vẹn cả 3
  // số) — review độc lập (2026-08-24) bắt lỗi này. Redact toàn phần thay vì
  // giả vờ che một phần không còn ý nghĩa.
  if (value.length <= 4) {
    return REDACTED;
  }
  const last4 = value.slice(-4);
  return `****${last4}`;
}

function cloneOpaque<T>(input: T): T {
  // Date/Buffer không phải plain object của log context, nhưng vẫn PHẢI
  // trả về bản sao (không alias input gốc) — đúng hợp đồng "không mutate,
  // luôn trả bản sao mới" của redactSensitiveFields(). Review độc lập
  // (2026-08-24) bắt lỗi bản đầu trả thẳng reference gốc cho hai kiểu này.
  if (input instanceof Date) {
    return new Date(input.getTime()) as unknown as T;
  }
  if (Buffer.isBuffer(input)) {
    return Buffer.from(input) as unknown as T;
  }
  return input;
}

function redactDeep(input: unknown): unknown {
  if (Array.isArray(input)) {
    return input.map((item) => redactDeep(item));
  }

  if (input !== null && typeof input === "object") {
    if (input instanceof Date || Buffer.isBuffer(input)) {
      return cloneOpaque(input);
    }

    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
      const normalized = normalizeKey(key);
      if (PARTIAL_REDACT_KEYS.has(normalized)) {
        out[key] = maskAccountNumber(value);
      } else if (REDACT_KEYS.has(normalized)) {
        out[key] = REDACTED;
      } else {
        out[key] = redactDeep(value);
      }
    }
    return out;
  }

  return input;
}

/**
 * Redact một object bất kỳ (log context, before_state/after_state,
 * dead_letter_metadata) theo danh sách khoá chuẩn `SPEC-security §6.3`.
 * Không mutate input — luôn trả về bản sao mới.
 */
export function redactSensitiveFields<T>(input: T): T {
  return redactDeep(input) as T;
}
