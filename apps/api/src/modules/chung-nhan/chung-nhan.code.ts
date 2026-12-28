import { randomBytes } from "node:crypto";

/** Crockford base32: không có I, L, O, U. */
export const CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH = 12;
const CODE_SHAPE = /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;

export function formatMa(raw12: string): string {
  return `${raw12.slice(0, 4)}-${raw12.slice(4, 8)}-${raw12.slice(8, 12)}`;
}

/** 12 ký tự từ `crypto.randomBytes` (60 bit); 256 chia hết cho 32 nên `& 31` không lệch phân phối. */
export function generateMa(): string {
  const bytes = randomBytes(CODE_LENGTH);
  let raw = "";
  for (const byte of bytes) raw += CROCKFORD_ALPHABET[byte & 31];
  return formatMa(raw);
}

/**
 * Đưa mã người dùng gõ về dạng lưu trữ `XXXX-XXXX-XXXX`: bỏ khoảng trắng và gạch, viết hoa,
 * `O→0`, `I/L→1`. Trả `null` khi không thành đúng 12 ký tự trong bảng chữ.
 */
export function normalizeMa(input: string): string | null {
  const compact = input.trim().toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  if (compact.length !== CODE_LENGTH) return null;
  const formatted = formatMa(compact);
  return CODE_SHAPE.test(formatted) ? formatted : null;
}
