/**
 * Các "actor shape" gắn vào `Request` xuyên suốt pipeline auth boundary
 * (SPEC-api §8). Tách riêng file này để guards/decorators/services dùng
 * chung một định nghĩa, không lệch type giữa các nơi augment `Request`.
 */

/** Web actor — resolved từ Better Auth session qua AuthGuard (§8.1). */
export interface ResolvedWebUser {
  userId: string; // he_thong.nguoi_dung.id (BigInt serialized as string)
  authUserId: string;
  email: string;
  roles: string[];
}

/**
 * Bot actor — CHỈ resolve cho Class C routes (API-BOT-09..24), qua
 * BotActorContextResolver (§8.2 Class C). Class A/B KHÔNG resolve actor này.
 */
export interface ResolvedBotActor {
  userId: string; // he_thong.nguoi_dung.id
  telegramUserId: string;
  roles: string[];
}

/**
 * Kết quả tra actor Bot Class C — PHÂN BIỆT ba ca, không phải `actor | null` (đổi 07/09/2026).
 *
 * Vì sao không ném lỗi thẳng trong resolver, và vì sao không gộp "bị vô hiệu hoá" vào `null`:
 * `resolveBotActorByTelegramUserId` có BA call site với BA hợp đồng đã freeze KHÁC NHAU —
 *   - `BotIngressClassGuard`   → từ chối bằng lỗi HTTP;
 *   - API-BOT-06 authorize join → **200 `decision: decline`** (§13.2 cấm biến một lần từ chối
 *     hợp lệ thành lỗi HTTP);
 *   - sync membership          → **200 no-op** (CONTRA-11: "no lower-spec invented 404").
 * Ném từ resolver sẽ phá hai hợp đồng sau; trả `null` thì cả ba đều mất khả năng phân biệt
 * "chưa liên kết" với "đã bị dừng" — mà đó đúng là thứ quyết định câu bot nói với học viên.
 * Nên resolver NÓI RA SỰ THẬT, mỗi call site tự dịch sang hợp đồng của nó.
 */
export type BotActorResolution =
  | { status: "ok"; actor: ResolvedBotActor }
  | { status: "not_linked" }
  | { status: "deactivated"; userId: string };

/**
 * Header envelope thô của mọi Bot Gateway request — SPEC-cross-core-bot.md
 * §"Header Envelope" (line ~251). Parse xong TRƯỚC khi biết ingress class
 * (bước 2, trước bước 3 dispatch) — xem TelegramActorHeadersGuard.
 */
export interface RawBotActorHeaders {
  telegramUserId: string;
  telegramChatId: string;
  /** "0" nếu không có thread (root group / DM / non-topic). */
  messageThreadId: string;
  telegramUpdateId: string;
}

/** `telegram_contexts.context_type` — CHECK constraint migration 007 §A3. */
export type TelegramContextType =
  | "dm"
  | "cohort_group"
  | "forum_general"
  | "forum_session"
  | "staff_operations";

/** Ngữ cảnh chat (dm/cohort_group/forum_.../staff_operations) — Class C context check. */
export interface ResolvedTelegramContext {
  id: string;
  contextType: TelegramContextType;
  cohortId: string | null;
  cohortSessionId: string | null;
}

/** Context gắn bởi IdempotencyPreReservationInterceptor Phase 1 (§9.2/§9.3). */
export interface IdempotencyLockContext {
  serviceName: string;
  route: string;
  idempotencyKey: string;
  requestHash: string;
  lockToken: string;
  lockGeneration: bigint;
}

// Augment global `Express.Request` (KHÔNG augment "express-serve-static-core"
// trực tiếp — dưới pnpm strict node_modules, module đó không phải lúc nào
// cũng resolve được cho `declare module`, gây lỗi TS2664 "cannot be found").
// `express-serve-static-core`'s `Request` interface tự merge với
// `Express.Request` qua `interface Request extends Express.Request` — đây
// là cách chính @types/express dùng, an toàn hơn với mọi package manager.
// Bắt buộc dùng `namespace Express` để declaration-merge đúng chuẩn
// @types/express — không có cú pháp ES2015 module nào thay thế được.
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      correlationId?: string;
      user?: ResolvedWebUser;
      actor?: ResolvedBotActor;
      botActorHeaders?: RawBotActorHeaders;
      telegramContext?: ResolvedTelegramContext;
      idempotencyLock?: IdempotencyLockContext;
    }
  }
}
