import { z } from "zod";

/**
 * Miền của cột Postgres `bigint` (int8). Id ngoài miền này không thể có trong DB; đưa nó xuống
 * Prisma thì query engine ném lỗi chuyển kiểu và route trả 500 thay vì 400.
 */
export const PG_BIGINT_MAX = 9223372036854775807n;
export const PG_BIGINT_MIN = -9223372036854775808n;

const PG_BIGINT_MAX_DIGITS = PG_BIGINT_MAX.toString();
const OUT_OF_RANGE_MESSAGE = `id must not exceed ${PG_BIGINT_MAX_DIGITS}`;

/**
 * Chuỗi chữ số thập phân (có thể có số 0 đứng đầu) không vượt `PG_BIGINT_MAX`. So bằng độ dài
 * rồi thứ tự chuỗi nên không dựng BigInt cho chuỗi dài tuỳ ý.
 */
export function isWithinPgBigint(digits: string): boolean {
  if (!/^[0-9]+$/.test(digits)) return false;
  const trimmed = digits.replace(/^0+(?=.)/, "");
  return (
    trimmed.length < PG_BIGINT_MAX_DIGITS.length ||
    (trimmed.length === PG_BIGINT_MAX_DIGITS.length && trimmed <= PG_BIGINT_MAX_DIGITS)
  );
}

/**
 * Id dạng chuỗi thập phân `^[1-9][0-9]*$` (không nhận số 0 đứng đầu), từ 1 tới `PG_BIGINT_MAX`.
 * Kiểu suy ra vẫn là `string`.
 */
export function positiveIdString(message = "must be a positive integer id") {
  return z
    .string()
    .regex(/^[1-9][0-9]*$/, message)
    .refine((value) => !/^[0-9]+$/.test(value) || isWithinPgBigint(value), OUT_OF_RANGE_MESSAGE);
}

/**
 * Id ép sang `bigint`, từ 1 tới `PG_BIGINT_MAX`. Chỉ nhận chuỗi chữ số thập phân ("007" ⇒ 7n):
 * `BigInt()` tự nó còn nhận " 7", "7\n", "0x7", "0b111", "0o7", "+7" — các dạng đó bị từ chối
 * trước khi chuyển. `allowJsonNumber` cho route mà client gửi id dạng số JSON: nhận số nguyên
 * dương tới `Number.MAX_SAFE_INTEGER`.
 * Không dùng cho `inputSchema` của tool MCP: JSON Schema sinh từ nó chứa BigInt, `tools/list`
 * không serialize được — tool MCP dùng `positiveIdString`.
 */
export function positiveBigintId(
  options: { allowJsonNumber?: boolean } = {},
): z.ZodType<bigint, z.ZodTypeDef, bigint> {
  const digits = z.string().regex(/^[0-9]+$/, "id must be a decimal digit string");
  const input = options.allowJsonNumber
    ? z.union([
        digits,
        z.number().int().positive().max(Number.MAX_SAFE_INTEGER).transform(String),
      ])
    : digits;
  // Khai cùng kiểu `z.coerce.bigint()` khai (input `bigint`) để `ZodValidationPipe<T>`, vốn đòi
  // input trùng output, nhận schema như trước; giá trị thật vào schema là chuỗi hoặc số JSON.
  return input.pipe(
    z.coerce.bigint().positive().max(PG_BIGINT_MAX, OUT_OF_RANGE_MESSAGE),
  ) as unknown as z.ZodType<bigint, z.ZodTypeDef, bigint>;
}
