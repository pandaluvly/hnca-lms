import { sha256Hex } from "./crypto.util";
import {
  canonicalJson,
  canonicalPathParams,
  canonicalQueryParams,
} from "./normalizer.util";

/**
 * ActorScope discriminant — SPEC-api §9.1b. Ba kênh, ba cách resolve khác
 * nhau; đây là lớp phòng thủ thứ hai chống rò rỉ response giữa hai actor
 * khác nhau vô tình dùng trùng Idempotency-Key (xem lý do trong §9.1b).
 */
export type IdempotencyActorContext =
  | {
      channel: "bot";
      telegramUserId: string;
      telegramChatId: string;
      /** "0" nếu không có thread — caller phải tự chuẩn hoá trước khi truyền vào. */
      messageThreadId: string;
    }
  | {
      channel: "web";
      /** `he_thong.nguoi_dung.id` — KHÔNG dùng `auth_user_id` (xem §9.1b). */
      internalUserId: string;
    }
  | {
      channel: "web_anonymous";
      /** Idempotency-Key client gửi lên, chưa hash. */
      clientIdempotencyKey: string;
    };

export function resolveActorScope(ctx: IdempotencyActorContext): string {
  switch (ctx.channel) {
    case "bot":
      return `tg:${ctx.telegramUserId}:${ctx.telegramChatId}:${ctx.messageThreadId}`;
    case "web":
      return `web:${ctx.internalUserId}`;
    case "web_anonymous":
      return `anon:${sha256Hex(ctx.clientIdempotencyKey)}`;
  }
}

export interface CanonicalRequestHashInput {
  /** HTTP method, sẽ được uppercase — vd "POST". */
  method: string;
  /** Route template, vd "/v1/bot/escalations/:id/messages" — sẽ được lowercase. */
  canonicalRoute: string;
  pathParams: Record<string, string>;
  queryParams: Record<string, string | string[] | undefined>;
  actorScope: string;
  body: unknown;
}

/**
 * Canonical Request Hash Formula — nguyên văn SPEC-cross-core-bot.md v3.2 §7.1,
 * mở rộng ActorScope theo SPEC-api v2.4 §9.1b:
 *
 *   SHA-256(Method:CanonicalRoute:CanonicalPathParams:SortedQueryParams:
 *           ActorScope:CanonicalJSON(Body))
 */
export function computeIdempotencyRequestHash(
  input: CanonicalRequestHashInput,
): string {
  const parts = [
    input.method.toUpperCase(),
    input.canonicalRoute.toLowerCase(),
    canonicalPathParams(input.pathParams),
    canonicalQueryParams(input.queryParams),
    input.actorScope,
    canonicalJson(input.body ?? null),
  ];

  return sha256Hex(parts.join(":"));
}
