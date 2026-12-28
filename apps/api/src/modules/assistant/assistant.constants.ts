/**
 * Ba trần bổ sung nhau (`.ai/DC-be-thong-web-muc-3-5.md` §3/§8.1, `.ai/DR-be-thong-web-v1.md`) — thiếu cái nào cũng
 * hở một cửa đốt tiền khác nhau: người dùng spam (per-user), thảm hoạ hệ thống (system budget),
 * vòng lặp agent (per-step).
 */
export const ASSISTANT_USER_DAILY_LIMIT = 30;
export const ASSISTANT_MAX_STEPS = 6;
export const ASSISTANT_REQUEST_TIMEOUT_MS = 30_000;

/** $10/ngày, tính bằng micro-USD (1 micro-USD = 0.000001 USD) để tránh float — contract §3. */
export const ASSISTANT_SYSTEM_DAILY_BUDGET_USD_MICROS = 10_000_000n;

/**
 * Giá `claude-sonnet-5` (DR §8.1, Panda chốt 16/09): $2/1M token vào, $10/1M token ra.
 * $2/1,000,000 = 2 micro-USD/token — số nguyên tròn, không cần làm tròn. MỘT constant duy nhất,
 * `computeCostUsdMicros` là nơi DUY NHẤT đọc nó — test khoá cứng chống hoán đổi input/output
 * (acceptance row 7: "swap input/output price" phải làm test đỏ).
 */
export const SONNET_5_PRICE_USD_MICROS_PER_TOKEN = {
  input: 2,
  output: 10,
} as const;

export function computeCostUsdMicros(inputTokens: number, outputTokens: number): bigint {
  return (
    BigInt(inputTokens) * BigInt(SONNET_5_PRICE_USD_MICROS_PER_TOKEN.input) +
    BigInt(outputTokens) * BigInt(SONNET_5_PRICE_USD_MICROS_PER_TOKEN.output)
  );
}

/**
 * Ngữ cảnh hội thoại đưa vào model (`.ai/DR-assistant-lich-su-hoi-thoai.md` §2b/§2c): chỉ các lượt của
 * phiên hiện tại trong 24 giờ gần nhất, tối đa 20 lượt và 8.000 ký tự, cắt từ lượt cũ nhất. MỘT chỗ
 * khai — `assistant-context.ts` và repository cùng đọc từ đây.
 */
export const ASSISTANT_CONTEXT_WINDOW_MS = 24 * 60 * 60 * 1000;
export const ASSISTANT_CONTEXT_MAX_TURNS = 20;
export const ASSISTANT_CONTEXT_MAX_CHARS = 8000;
/** Màn xem lại phiên cũ: tối đa 100 phiên mới nhất, mỗi phiên kèm câu hỏi đầu rút gọn còn 80 ký tự. */
export const ASSISTANT_SESSION_LIST_LIMIT = 100;
export const ASSISTANT_SESSION_PREVIEW_CHARS = 80;
/** Cận của cột `assistant_turns.noi_dung` (CHECK 1..8000 ở migration 025). */
export const ASSISTANT_TURN_MAX_CHARS = 8000;

const VN_UTC_OFFSET_MS = 7 * 60 * 60 * 1000;

/**
 * Ngày Asia/Ho_Chi_Minh dạng `YYYY-MM-DD`, tính bằng OFFSET CỐ ĐỊNH +7h — KHÔNG dùng
 * `Intl.DateTimeFormat(..., { timeZone: "Asia/Ho_Chi_Minh" })`: VN không có DST nên offset cố
 * định luôn đúng, tất định trên mọi máy/container bất kể ICU/tz database có cài hay không
 * (đo lường thật: `db/migrations` cả repo đều tránh phụ thuộc ICU cho đúng lý do này).
 * Mutation cần chặn: tính ngày bằng `now.toISOString().slice(0, 10)` (UTC trần) — sai ở đúng
 * khung 17:00–23:59:59.999 UTC mỗi ngày (00:00–06:59:59.999 giờ VN hôm sau).
 */
export function vnDateString(now: Date): string {
  return new Date(now.getTime() + VN_UTC_OFFSET_MS).toISOString().slice(0, 10);
}

/** `usage_day` là cột `DATE` (Prisma `@db.Date`) — luôn dựng từ `vnDateString()`, không phải giờ. */
export function usageDayColumnValue(now: Date): Date {
  return new Date(`${vnDateString(now)}T00:00:00.000Z`);
}
