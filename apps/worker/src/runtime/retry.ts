// Retry/backoff/error-classification/dead-letter-metadata — §11. Mọi hằng số
// LẤY TỪ `RETRY_MATRIX` (config/constants.ts), không hard-code ở đây hay ở bất
// kỳ handler nào (Forbidden #12).

import { redactSecretsInText } from "@hnca/shared";
import type { RetryPolicy } from "../config/constants.js";

// ---------------------------------------------------------------------------
// computeNextAttempt — §11, jitter BẮT BUỘC (Forbidden #6: backoff không
// jitter -> thundering herd làm sập lại downstream vừa hồi phục).
// ---------------------------------------------------------------------------

export function computeNextAttempt(policy: RetryPolicy, attempt: number): Date {
  const raw = Math.min(policy.maxMs, policy.baseMs * 2 ** (attempt - 1));
  const jitter = 0.8 + Math.random() * 0.4; // ±20%, BẮT BUỘC
  return new Date(Date.now() + raw * jitter);
}

// ---------------------------------------------------------------------------
// classifyError — §11.1
// ---------------------------------------------------------------------------

export type ErrorClass = "retryable" | "terminal";

interface ErrnoLike {
  code?: unknown;
}

function isTimeoutError(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  if (e.name === "AbortError") return true;
  const code = (e as ErrnoLike).code;
  if (code === "ETIMEDOUT" || code === "ECONNABORTED" || code === "UND_ERR_CONNECT_TIMEOUT") return true;
  return /timeout/i.test(e.message);
}

const NETWORK_ERROR_CODES = new Set(["ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH", "ENETUNREACH", "EPIPE", "EAI_AGAIN"]);

function isNetworkError(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  const code = (e as ErrnoLike).code;
  return typeof code === "string" && NETWORK_ERROR_CODES.has(code);
}

interface HttpLikeError {
  status?: number;
  statusCode?: number;
}

function isHttpError(e: unknown): e is HttpLikeError {
  if (typeof e !== "object" || e === null) return false;
  const status = (e as HttpLikeError).status ?? (e as HttpLikeError).statusCode;
  return typeof status === "number";
}

interface PgLikeError {
  code: string;
}

// SQLSTATE là chuỗi 5 ký tự chữ-số viết hoa (vd '40P01', '23503') — phân biệt
// được với Node system error code (vd 'ECONNREFUSED', không khớp pattern này).
function isPgError(e: unknown): e is PgLikeError {
  if (typeof e !== "object" || e === null) return false;
  const code = (e as { code?: unknown }).code;
  return typeof code === "string" && /^[0-9A-Z]{5}$/.test(code);
}

export function classifyError(e: unknown): ErrorClass {
  if (isTimeoutError(e) || isNetworkError(e)) return "retryable";

  if (isHttpError(e)) {
    const status = (e.status ?? e.statusCode)!;
    if (status === 408 || status === 429 || status >= 500) return "retryable";
    return "terminal"; // 4xx khác — payload sai thì retry 5 lần cũng sai
  }

  if (isPgError(e)) {
    if (e.code === "40P01" || e.code === "40001") return "retryable"; // deadlock, serialization
    return "terminal"; // FK violation, check violation, ...
  }

  return "retryable";
}

// ---------------------------------------------------------------------------
// redactErrorMessage / buildDeadLetterMetadata — §11.2
// ---------------------------------------------------------------------------

// Best-effort — KHÔNG đảm bảo bắt hết mọi dạng bí mật có thể lọt vào message
// lỗi. Đây là hàng rào phòng thủ bổ sung, không thay thế kỷ luật "không bao
// giờ đưa giá trị nhạy cảm thật vào Error.message" ở tầng gọi.
// Bộ pattern + hàm redact chuỗi tự do đã CHUYỂN HẲN sang `@hnca/shared`
// (`redact-text.util.ts`) ngày 2026-08-31. Trước đó worker giữ bản copy riêng
// vì `.ai/PLAN-worker-phase0.md` §1.1 chốt "worker không phụ thuộc
// @hnca/shared" — quyết định đó sinh ra ở bước bootstrap để không kéo code
// chưa dùng, và **Panda đã đảo lại 2026-08-31** sau khi ranh giới này cắn
// BA LẦN trong cùng một ngày: (1) trùng SECRET_PATTERNS, (2) bản worker
// thiếu pattern `redis://` ⇒ mật khẩu Redis lọt lên GlitchTip, (3) worker
// thiếu redact theo TÊN KHOÁ ⇒ `{password: "abc123"}` lọt.
// Ở đây chỉ còn phần riêng của §11.2: truncate 500 ký tự, SAU khi redact.

/**
 * Cắt CÓ GẮN NHÃN.
 *
 * Bản đầu cắt im lặng, trong khi `@hnca/shared/redact-text.util.ts` tuyên bố
 * nguyên tắc ngược lại: "Nói RÕ là đã cắt — người đọc log phải biết mình
 * đang xem bản thiếu". Tệ hơn: chuỗi vượt 16.384 được `redactSecretsInText`
 * gắn `[CẮT BỚT: N ký tự]` ở CUỐI, rồi truncate(500) cắt mất luôn cái nhãn
 * đó ⇒ `dead_letter_metadata.last_error_message` ghi vào DB một bản thiếu
 * mà KHÔNG dấu hiệu gì. Review Opus tìm ra (mâu thuẫn comment/code lần 5).
 */
const TRUNCATION_MARK = "…[CẮT]";

function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  return s.slice(0, Math.max(0, max - TRUNCATION_MARK.length)) + TRUNCATION_MARK;
}

/**
 * Redact NỘI DUNG chuỗi tự do — khác bản chất key-based của
 * `redactSensitiveFields` (@hnca/shared) — cái kia match theo TÊN KHOÁ của
 * object, cái này match theo HÌNH DẠNG chuỗi. Đúng thứ tự §11.2:
 * `truncate(redact(err.message), 500)` — redact TRƯỚC, truncate SAU (redact
 * trước để không cắt đôi 1 pattern làm regex trượt và lọt phần bí mật còn sót).
 */
export function redactErrorMessage(message: string): string {
  return truncate(redactSecretsInText(message), 500);
}

export interface DeadLetterMetadata {
  failed_at: string;
  attempts: number;
  last_error_class: string;
  last_error_message: string;
  consumer_name: string;
  correlation_id: string | null;
}

export interface DeadLetterSourceItem {
  attempts: number;
  correlation_id: string | null;
}

/**
 * Đúng shape §11.2. Chỉ dùng `err.message`, KHÔNG BAO GIỜ đưa `err.stack` vào
 * — stack trace có thể chứa path/query param nhạy cảm mà regex không bắt hết.
 */
export function buildDeadLetterMetadata(err: unknown, item: DeadLetterSourceItem, consumerName: string): DeadLetterMetadata {
  const error = err instanceof Error ? err : new Error(String(err));
  return {
    failed_at: new Date().toISOString(),
    attempts: item.attempts,
    last_error_class: error.constructor.name,
    last_error_message: redactErrorMessage(error.message),
    consumer_name: consumerName,
    correlation_id: item.correlation_id,
  };
}
