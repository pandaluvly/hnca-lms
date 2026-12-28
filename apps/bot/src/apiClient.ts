import { randomUUID } from "node:crypto";

// Bot KHÔNG bao giờ tự nối Postgres — mọi đọc/ghi đi qua hnca-api. Route thật
// sống dưới prefix `/v1/bot/...` (`bot-gateway.controller.ts` `@Controller("bot")`
// + `app.setGlobalPrefix("v1", ...)` ở `apps/api/src/main.ts`) — mọi `path`
// truyền vào `apiCall` PHẢI tự gồm prefix này, apiClient không tự thêm.
const BASE = process.env.HNCA_API_URL ?? "http://localhost:3001";
const SERVICE_KEY = process.env.HNCA_API_KEY ?? "";

/**
 * Actor context của 1 Telegram Update — build 1 LẦN đầu handler (`bot.ts`),
 * truyền xuyên suốt mọi `apiCall`/tool gọi trong cùng lượt xử lý. Đúng
 * PLAN §1 điểm 3/5, §3.1 — KHÔNG còn `hoc_vien_id` client tự khai, server
 * tự resolve actor từ 4 header `X-Bot-Actor-*` (LLM Zero Authority).
 */
export interface BotActorContext {
  telegramUserId: number;
  telegramChatId: number;
  telegramUpdateId: number;
  messageThreadId: number;
  /** Sinh 1 lần cho cả Update (`randomUUID()`), KHÔNG sinh lại mỗi lần gọi apiCall — PLAN §1 điểm 5. */
  correlationId: string;
}

export interface ApiCallOptions extends Omit<RequestInit, "headers"> {
  headers?: Record<string, string>;
  /** Query string cho route GET — apiCall tự build URLSearchParams, bỏ qua field `undefined`. */
  query?: Record<string, string | number | undefined>;
  /**
   * Khoá LOGIC cho Idempotency-Key — KHÔNG PHẢI giá trị UUID cuối cùng gửi
   * đi. Quy ước PLAN §1 điểm 4: `${telegram_update_id}:${route}:${tool_call_index}`.
   * Cùng khoá trong TTL 5 phút → apiCall tái dùng ĐÚNG 1 UUIDv4 đã sinh
   * trước đó (chống bot tự retry/Telegram redeliver tạo bản ghi trùng).
   * Bỏ trống (route ĐỌC không cần dedupe) → apiCall tự sinh 1 UUID dùng
   * MỘT LẦN cho lời gọi đó — header `Idempotency-Key` vẫn luôn có mặt vì
   * `BotHeaderFormatGuard` bắt buộc trên MỌI route, kể cả GET.
   */
  idempotencyKey?: string;
}

/**
 * Lỗi tách riêng `.code`/`.status`/`.details`/`.correlationId` — thay cho
 * `Error` nhét chuỗi thô trước đây. Response lỗi thật của hnca-api LUÔN có
 * dạng `{ success: false, error: { code, message, details, correlation_id } }`
 * (`hnca-exception.filter.ts` §11.1) — call site (tool/`agent.ts`) cần bắt
 * đúng `.code` để phân biệt 5 mã: `INVALID_SERVICE_KEY`/`UNAUTHORIZED`/
 * `FORBIDDEN`/`CONTEXT_FORBIDDEN`/`NOT_ENROLLED` (PLAN §0.2).
 */
export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details: unknown;
  readonly correlationId: string | undefined;

  constructor(params: {
    code: string;
    status: number;
    message: string;
    details?: unknown;
    correlationId?: string;
  }) {
    super(params.message);
    this.name = "ApiError";
    this.code = params.code;
    this.status = params.status;
    this.details = params.details;
    this.correlationId = params.correlationId;
  }
}

/**
 * TTL 5 phút, `Map` in-memory cấp module — giới hạn ĐÃ BIẾT, chấp nhận
 * được cho phạm vi PLAN này (§1 điểm 4): chỉ chống trùng lặp XẢY RA TRONG
 * CÙNG 1 LẦN CHẠY PROCESS, không sống sót qua bot restart. `telegram_update_receipts`
 * (Protocol CAS Lease Fencing) KHÔNG bảo vệ nhánh long-polling này — bot
 * không claim lease nào cho Update nó nhận (PLAN §1 điểm 4, sửa lập luận sai
 * ở bản trước).
 */
const IDEMPOTENCY_KEY_TTL_MS = 5 * 60 * 1000;
const idempotencyKeyCache = new Map<string, { key: string; expiresAt: number }>();

function resolveIdempotencyKey(logicalKey: string | undefined): string {
  if (!logicalKey) return randomUUID();
  const now = Date.now();
  const cached = idempotencyKeyCache.get(logicalKey);
  if (cached && cached.expiresAt > now) return cached.key;
  const key = randomUUID();
  idempotencyKeyCache.set(logicalKey, { key, expiresAt: now + IDEMPOTENCY_KEY_TTL_MS });
  return key;
}

function buildUrl(path: string, query?: Record<string, string | number | undefined>): string {
  const url = new URL(path, BASE);
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined) continue;
      url.searchParams.set(key, String(value));
    }
  }
  return url.toString();
}

function buildHeaders(
  actorCtx: BotActorContext,
  idempotencyKey: string,
  extra?: Record<string, string>,
): Record<string, string> {
  return {
    "Content-Type": "application/json",
    // Header thật `bot-service-key.guard.ts:12` là `X-Service-Key`, KHÔNG
    // phải `x-api-key` (bug gốc gây 401 toàn bộ, xem PLAN §0.1).
    "X-Service-Key": SERVICE_KEY,
    "X-Bot-Actor-Telegram-User-Id": String(actorCtx.telegramUserId),
    "X-Bot-Actor-Telegram-Chat-Id": String(actorCtx.telegramChatId),
    "X-Bot-Actor-Telegram-Update-Id": String(actorCtx.telegramUpdateId),
    "X-Bot-Actor-Message-Thread-Id": String(actorCtx.messageThreadId),
    "Idempotency-Key": idempotencyKey,
    "X-Correlation-ID": actorCtx.correlationId,
    ...(extra ?? {}),
  };
}

interface HncaErrorResponseBody {
  success: false;
  error: {
    code?: string;
    message?: string;
    details?: unknown;
    correlation_id?: string;
  };
}

/**
 * `apiCall<T>(path, actorCtx, opts?)` — chữ ký MỚI, thay cho
 * `apiCall<T>(path, opts?)` cũ. `path` PHẢI gồm sẵn prefix `/v1/bot/...`.
 * Mọi lỗi HTTP ném `ApiError` (không còn `Error` nhét chuỗi thô) — call
 * site bắt `.code` để trả lời đúng học viên theo PLAN §0.2.
 */
export async function apiCall<T>(
  path: string,
  actorCtx: BotActorContext,
  opts: ApiCallOptions = {},
): Promise<T> {
  const { query, idempotencyKey, headers: extraHeaders, ...rest } = opts;
  const url = buildUrl(path, query);
  const resolvedIdempotencyKey = resolveIdempotencyKey(idempotencyKey);

  const res = await fetch(url, {
    ...rest,
    headers: buildHeaders(actorCtx, resolvedIdempotencyKey, extraHeaders),
  });

  if (res.ok) {
    return res.json() as Promise<T>;
  }

  let parsed: HncaErrorResponseBody | undefined;
  try {
    parsed = (await res.json()) as HncaErrorResponseBody;
  } catch {
    parsed = undefined;
  }

  throw new ApiError({
    code: parsed?.error?.code ?? "UNKNOWN_ERROR",
    status: res.status,
    message: parsed?.error?.message ?? `hnca-api ${path} trả lỗi ${res.status} (response không phải JSON hợp lệ)`,
    details: parsed?.error?.details,
    correlationId: parsed?.error?.correlation_id,
  });
}
