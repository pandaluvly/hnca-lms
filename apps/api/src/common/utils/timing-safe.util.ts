import { timingSafeEqual } from "node:crypto";

/**
 * So sánh hai chuỗi bí mật (service key, HMAC signature, ...) không cho lộ
 * thời gian xử lý khác nhau theo vị trí ký tự sai đầu tiên (chống timing
 * attack). Dùng cho BotServiceKeyGuard (§8.2) và mọi verifier chữ ký sau này.
 *
 * `Buffer.from` với hai chuỗi khác độ dài sẽ làm `timingSafeEqual` throw —
 * ta bắt trường hợp đó và trả `false` thay vì để lộ thông tin qua exception.
 */
export function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");

  if (bufA.length !== bufB.length) {
    // Vẫn chạy một compare "vô nghĩa" cùng độ dài để giữ thời gian ổn định,
    // tránh short-circuit lộ thông tin độ dài qua early return trần trụi.
    timingSafeEqual(bufA, bufA);
    return false;
  }

  return timingSafeEqual(bufA, bufB);
}
