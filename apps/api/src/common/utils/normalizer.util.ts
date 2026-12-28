/**
 * Canonicalization helpers cho Canonical Request Hash Formula — SPEC-api §9.1 / §9.1b.
 * Dùng chung bởi cả Bot ActorScope (`tg:...`) và Web ActorScope (`web:...` / `anon:...`),
 * vì công thức hash gốc là MỘT, chỉ khác nhau ở ActorScope resolution (xem hash.util.ts).
 */

/**
 * CanonicalJSON(Body): JSON chuẩn hoá, sắp xếp key đệ quy, không whitespace
 * ngoài string values, số giữ nguyên biểu diễn chuẩn (JSON.stringify mặc định).
 *
 * `undefined` values trong object bị JSON.stringify bỏ qua tự nhiên — giữ
 * hành vi đó vì client cũng không gửi được field `undefined` qua JSON thật.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortRecursively(value));
}

function sortRecursively(value: unknown): unknown {
  if (Array.isArray(value)) {
    // Thứ tự phần tử trong array LÀ dữ liệu — không sắp xếp array, chỉ đệ quy
    // vào từng phần tử để sort key bên trong object con.
    return value.map((item) => sortRecursively(item));
  }

  if (value !== null && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = sortRecursively((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }

  return value;
}

/**
 * CanonicalPathParams: chuỗi JSON các path params đã sắp xếp theo alphabetic
 * key, ví dụ `{"id":"123"}`. Giá trị path param luôn là string (Express route
 * params là string).
 */
export function canonicalPathParams(
  params: Record<string, string>,
): string {
  return canonicalJson(params);
}

/**
 * SortedQueryParams: `k1=v1&k2=v2` sắp xếp theo alphabetic key, bỏ qua
 * khoảng trắng dư thừa ở value. Key trùng (multi-value query) được giữ lại
 * dưới dạng nhiều cặp k=v, tự sắp xếp ổn định theo (key, value).
 */
export function canonicalQueryParams(
  query: Record<string, string | string[] | undefined>,
): string {
  const pairs: Array<[string, string]> = [];

  for (const [key, rawValue] of Object.entries(query)) {
    if (rawValue === undefined) continue;
    const values = Array.isArray(rawValue) ? rawValue : [rawValue];
    for (const v of values) {
      pairs.push([key, v.trim()]);
    }
  }

  pairs.sort(([ka, va], [kb, vb]) => {
    if (ka !== kb) return ka < kb ? -1 : 1;
    return va < vb ? -1 : va > vb ? 1 : 0;
  });

  return pairs.map(([k, v]) => `${k}=${v}`).join("&");
}
