import "dotenv/config";
import { Bot } from "grammy";
import { handleStart, handleMessage } from "./handlers.js";
import { startHeartbeat } from "./heartbeat.js";

const bot = new Bot(process.env.TELEGRAM_BOT_TOKEN ?? "");

// Không có bot.catch() = 1 lỗi trong handler (vd hnca-api timeout, LLM lỗi)
// có thể làm crash cả process long-polling (grammY ném lên top-level nếu
// không có error boundary) — mất luôn khả năng trả lời MỌI học viên khác,
// không chỉ người vừa gặp lỗi. Log lỗi, giữ bot sống để tiếp tục nhận tin
// nhắn kế tiếp.
bot.catch((err) => {
  console.error(`[hnca-bot] lỗi chưa bắt trong handler (update ${err.ctx.update.update_id}):`, err.error);
});

// Logic thật sống ở `handlers.ts` (tách riêng để test được mà không kích
// hoạt long-polling/heartbeat thật — xem docstring file đó). `bot.command`
// đăng ký TRƯỚC `bot.on("message:text")` — grammY dừng chuỗi middleware sau
// khi 1 handler match và không gọi `next()`, nên `/start ...` không rơi
// xuống `handleMessage`.
bot.command("start", handleStart);
bot.on("message:text", handleMessage);

bot.start();
console.log("[hnca-bot] đang chạy (long polling)");

startHeartbeat(bot, {
  kumaPushUrl: process.env.KUMA_PUSH_URL,
  hncaApiUrl: process.env.HNCA_API_URL ?? "http://localhost:3001",
  intervalMs: process.env.HEARTBEAT_INTERVAL_MS
    ? Number(process.env.HEARTBEAT_INTERVAL_MS)
    : undefined,
  // Cloudflare Access Service Token (09. SPEC-deployment.md §7.2/§9.2) —
  // status.example.invalid đứng sau Access, push cần credential
  // này mới qua được. Để trống ở .env = pushKuma() không gắn header, tiếp
  // tục bị Access chặn (xem heartbeat.ts docstring).
  cfAccessClientId: process.env.CF_ACCESS_CLIENT_ID,
  cfAccessClientSecret: process.env.CF_ACCESS_CLIENT_SECRET,
});
