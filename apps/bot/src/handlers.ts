import { randomUUID } from "node:crypto";
import type { Context } from "grammy";
import { apiCall, ApiError, type BotActorContext } from "./apiClient.js";
import { replyAsAgent } from "./agent.js";

/**
 * Logic handler TÁCH RIÊNG khỏi `bot.ts` (module có side-effect `bot.start()`
 * + `startHeartbeat()` chạy ngay lúc import) — để `handlers.spec.ts` import
 * và test được `buildActorContext`/`handleStart`/`handleMessage` mà KHÔNG
 * kích hoạt long-polling/heartbeat thật. `bot.ts` chỉ còn là entrypoint mỏng
 * wiring 2 handler này vào `Bot` instance thật.
 */

/** `POST /v1/bot/telegram/link` — API-BOT-01, Ingress Class A (Bootstrap Exception). */
export const TELEGRAM_LINK_PATH = "/v1/bot/telegram/link";

interface AllowedContextEntry {
  cohort_id: number;
  cohort_code: string;
  telegram_chat_id: number;
  context_type: "cohort_group";
  title: string;
}

export interface LinkTelegramAccountResult {
  success: true;
  user_id: number;
  ho_ten: string;
  email: string;
  allowed_contexts: AllowedContextEntry[];
}

/**
 * Build 1 LẦN đầu mỗi handler — gồm `correlationId: randomUUID()` sinh 1 lần
 * cho CẢ Update (PLAN §1 điểm 5, §3.4), truyền xuống mọi `apiCall`/tool gọi
 * trong cùng lượt xử lý tin nhắn đó (KHÔNG sinh lại ở `agent.ts`/`tools/*`).
 */
export function buildActorContext(ctx: Context): BotActorContext {
  if (!ctx.from || !ctx.chat) {
    throw new Error("Update thiếu ctx.from/ctx.chat — không build được BotActorContext.");
  }
  return {
    telegramUserId: ctx.from.id,
    telegramChatId: ctx.chat.id,
    telegramUpdateId: ctx.update.update_id,
    messageThreadId: ctx.message?.message_thread_id ?? 0,
    correlationId: randomUUID(),
  };
}

/**
 * `bot.command("start", ...)` — MỚI (PLAN §3.4), chạy TRƯỚC `message:text`
 * (grammY: middleware không gọi `next()` thì dừng chuỗi, command match trước
 * message:text vì đăng ký trước — `/start ...` không rơi xuống `handleMessage`).
 * Parse payload `link_<token>` từ `ctx.match`, gọi `POST /v1/bot/telegram/link`.
 *
 * Body PHẢI gửi ĐỦ `{id, username, first_name, last_name}` dù Controller chỉ
 * *dùng* `username` (đọc `id` từ header, "Server Overrides Client Input") —
 * `linkTelegramAccountBodySchema` là `.strict()` với `id` BẮT BUỘC, thiếu sẽ
 * bị `ZodValidationPipe` từ chối TRƯỚC khi vào Controller (PLAN §3.4, bug đã
 * sửa từ bản nháp trước).
 */
export async function handleStart(ctx: Context): Promise<void> {
  // BUG THẬT phát hiện ở review độc lập (Claude Opus qua Fleet, 2026-08-29):
  // thiếu guard này -> học viên gõ `/start link_...` TRONG NHÓM vẫn link được
  // tài khoản và bot `ctx.reply()` họ tên thật CÔNG KHAI giữa nhóm (route
  // `telegram/link` là Ingress Class A, KHÔNG qua `TelegramContextGuard` nên
  // request không hề bị chặn ở tầng server) — phá đúng nguyên tắc "nhóm im
  // lặng hoàn toàn" (PLAN §4.1) VÀ lộ PII. Cùng pattern `handleMessage`.
  if (ctx.chat?.type !== "private") return;

  const actorCtx = buildActorContext(ctx);
  const payload = typeof ctx.match === "string" ? ctx.match : "";
  const token = payload.startsWith("link_") ? payload.slice("link_".length) : undefined;

  if (!token) {
    await ctx.reply(
      "Chào bạn! Để bắt đầu, bạn cần dùng đúng đường link kích hoạt được gửi riêng cho bạn (dạng /start link_...).",
    );
    return;
  }

  try {
    const result = await apiCall<LinkTelegramAccountResult>(TELEGRAM_LINK_PATH, actorCtx, {
      method: "POST",
      idempotencyKey: `${actorCtx.telegramUpdateId}:telegram/link:0`,
      body: JSON.stringify({
        link_token: token,
        telegram_user: {
          id: ctx.from!.id,
          username: ctx.from!.username,
          first_name: ctx.from!.first_name,
          last_name: ctx.from!.last_name,
        },
      }),
    });
    await ctx.reply(`Xin chào ${result.ho_ten}! Tài khoản Telegram của bạn đã được liên kết thành công.`);
  } catch (err) {
    if (err instanceof ApiError && err.status === 400) {
      await ctx.reply("Link kích hoạt không hợp lệ hoặc đã hết hạn. Bạn liên hệ mentor để được cấp lại link nhé.");
      return;
    }
    if (err instanceof ApiError && err.status === 409) {
      await ctx.reply(
        "Link này đã được một tài khoản Telegram khác dùng trước đó. Liên hệ mentor nếu bạn nghĩ đây là nhầm lẫn.",
      );
      return;
    }
    console.error("[hnca-bot] lỗi khi liên kết tài khoản Telegram:", err);
    await ctx.reply("Có lỗi xảy ra khi liên kết tài khoản. Bạn thử lại sau hoặc liên hệ mentor nhé.");
  }
}

/**
 * Bỏ hẳn logic `/hoc-vien` + `/cau-hoi` cũ — không có route thay thế trực
 * tiếp cho `/hoc-vien` (PLAN §4.1), `/cau-hoi` thay bằng tool `tra_cuu_kien_thuc`
 * BÊN TRONG agent (chỉ chạy ở chat riêng, xem dưới).
 *
 * Nhóm lớp (`!isPrivate`): CHỐT giữ nguyên hành vi im lặng hiện tại (PLAN
 * §4.1 — RAG-trong-group để dành phase sau) — không chạy agent, không gọi
 * API nào (khác code cũ còn gọi `/hoc-vien`+`/cau-hoi` để "log" trước khi bỏ
 * qua; 2 route đó không còn tồn tại nên không còn gì để log qua đường đó).
 */
export async function handleMessage(ctx: Context): Promise<void> {
  if (!ctx.chat || !ctx.message?.text) return;
  const isPrivate = ctx.chat.type === "private";
  if (!isPrivate) return;

  const actorCtx = buildActorContext(ctx);
  const reply = await replyAsAgent(actorCtx, ctx.message.text);
  await ctx.reply(reply);
}
