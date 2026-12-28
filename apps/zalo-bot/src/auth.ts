import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";

/**
 * So sánh an toàn thời gian (timing-safe) giữa secret token nhận được và secret mong đợi.
 * Sử dụng SHA-256 hash trước để đảm bảo hai Buffer luôn cùng độ dài 32 bytes,
 * ngăn chặn cả timing attacks lẫn RangeError khi chuỗi khác độ dài.
 */
export function verifySecretToken(provided: string | undefined, expected: string): boolean {
  if (!provided || !expected) {
    return false;
  }
  const hashProvided = createHash("sha256").update(provided).digest();
  const hashExpected = createHash("sha256").update(expected).digest();
  return timingSafeEqual(hashProvided, hashExpected);
}

/**
 * Trích xuất token từ headers của HTTP request.
 * Hỗ trợ các header Zalo thường gửi:
 * - x-bot-api-secret-token
 * - x-secret-token
 * - secret-token
 */
export function extractSecretToken(headers: IncomingHttpHeaders): string | undefined {
  const token =
    headers["x-bot-api-secret-token"] ||
    headers["x-secret-token"] ||
    headers["secret-token"] ||
    headers["x-zalo-secret-token"];

  if (Array.isArray(token)) {
    return token[0];
  }
  return token;
}
