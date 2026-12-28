import type pg from "pg";
import { pushKuma, withTimeout } from "./heartbeat.js";
import type { ZaloBotApi } from "./types.js";

export const ZALO_MONTHLY_CAP = 3_000;
/** 80% của trần: từ mức này Kuma nhận `down` và bot ngừng gửi typing để dành lượt cho câu trả lời. */
export const ZALO_OUTBOUND_ALERT_THRESHOLD = 2_400;
/**
 * Nhịp đẩy Kuma của bộ đếm tin (mẫu heartbeat, `KUMA_PUSH_INTERVAL_MS`). Push monitor tương ứng
 * phải có cửa sổ chờ ≥ 2 lần nhịp này (RULES §V9; xem `09. SPEC-deployment.md`).
 */
export const OUTBOUND_KUMA_PUSH_INTERVAL_MS = 60_000;
const OUTBOUND_KUMA_CHECK_TIMEOUT_MS = 5_000;

export type ZaloOutboundKind = "reply" | "group_reply" | "notice" | "echo" | "notification" | "typing" | "session_reminder" | "thank_you";

export type OutboundSendResult = { ok: boolean; reason?: "cap" | "send_failed" };

function vietnamMonth(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit" }).formatToParts(now);
  return `${parts.find((p) => p.type === "year")?.value}-${parts.find((p) => p.type === "month")?.value}`;
}

/**
 * Gửi một tin (hoặc một lượt typing) qua khoá tuần tự theo tháng: đếm, kiểm trần, gửi, ghi một
 * dòng đếm. Lượt lỗi (`ok !== true`) không ghi dòng nào. Typing bị bỏ qua khi số đếm đã tới 80%.
 */
export function createOutboundSender(options: { pool: pg.Pool; zaloClient: ZaloBotApi }) {
  return async (chatId: string, text: string, kind: ZaloOutboundKind): Promise<OutboundSendResult> => {
    const failed = (reason: "cap" | "send_failed"): OutboundSendResult => (
      kind === "session_reminder" || kind === "thank_you" || kind === "notification" ? { ok: false, reason } : { ok: false }
    );
    const month = vietnamMonth();
    let client: pg.PoolClient | undefined;
    const canLock = typeof (options.pool as unknown as { connect?: unknown }).connect === "function";
    try {
      client = canLock
        ? await options.pool.connect()
        : options.pool as unknown as pg.PoolClient;
      if (canLock) {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [month]);
      }
      let count: number;
      try {
        const countResult = await client.query("SELECT count(*)::int AS count FROM he_thong.zalo_outbound_messages WHERE thang = $1", [month]);
        count = Number(countResult.rows[0]?.count ?? 0);
      } catch {
        console.warn("[zalo-bot] outbound_counter_read_failed");
        if (canLock) await client.query("ROLLBACK");
        return failed("send_failed");
      }
      if (count >= ZALO_MONTHLY_CAP) {
        console.warn("[zalo-bot] outbound_cap_reached");
        if (canLock) await client.query("COMMIT");
        return failed("cap");
      }
      if (kind === "typing" && count >= ZALO_OUTBOUND_ALERT_THRESHOLD) {
        if (canLock) await client.query("COMMIT");
        return failed("send_failed");
      }
      const sent = kind === "typing"
        ? (options.zaloClient.sendChatAction
            ? await options.zaloClient.sendChatAction({ chat_id: chatId, action: "typing" })
            : { ok: false })
        : await options.zaloClient.sendMessage({ chat_id: chatId, text });
      if (!sent.ok) {
        if (canLock) await client.query("COMMIT");
        return sent.ok ? { ok: true } : failed("send_failed");
      }
      try {
        await client.query(
          "INSERT INTO he_thong.zalo_outbound_messages (thang, chat_id, loai) VALUES ($1, $2, $3)",
          [month, chatId, kind],
        );
        if (canLock) await client.query("COMMIT");
      } catch {
        if (canLock) await client.query("ROLLBACK").catch(() => undefined);
        console.warn("[zalo-bot] outbound_counter_write_failed");
      }
      return { ok: true };
    } catch {
      if (canLock) await client?.query("ROLLBACK").catch(() => undefined);
      console.warn("[zalo-bot] outbound_send_failed");
      return failed("send_failed");
    } finally {
      if (canLock) client?.release();
    }
  };
}

export type StopOutboundKuma = () => Promise<void>;

/**
 * Đẩy định kỳ số tin đã gửi trong tháng lên Kuma Push monitor: dưới 80% ⇒ `up`, từ 80% ⇒ `down`
 * kèm số đếm. Mỗi nhịp đọc bộ đếm thật trong DB; đọc lỗi thì KHÔNG đẩy (Kuma tự đỏ sau cửa sổ
 * chờ). Header Cloudflare Access gắn như `pushKuma` của heartbeat. Không có URL ⇒ `undefined`
 * (bootstrap đã cảnh báo một lần lúc khởi động).
 */
export function startOutboundKumaAlert(options: {
  pool: pg.Pool;
  kumaPushUrl?: string;
  intervalMs?: number;
  cfAccessClientId?: string;
  cfAccessClientSecret?: string;
}): StopOutboundKuma | undefined {
  const pushUrl = options.kumaPushUrl;
  if (!pushUrl) return undefined;
  const intervalMs = options.intervalMs !== undefined && Number.isFinite(options.intervalMs) && options.intervalMs > 0
    ? options.intervalMs
    : OUTBOUND_KUMA_PUSH_INTERVAL_MS;

  let inFlight = false;
  let current: Promise<void> = Promise.resolve();

  const tick = async (): Promise<void> => {
    inFlight = true;
    try {
      const result = await withTimeout(
        options.pool.query("SELECT count(*)::int AS count FROM he_thong.zalo_outbound_messages WHERE thang = $1", [vietnamMonth()]),
        OUTBOUND_KUMA_CHECK_TIMEOUT_MS,
        "outbound count",
      );
      const count = Number(result.rows[0]?.count ?? 0);
      const alerting = count >= ZALO_OUTBOUND_ALERT_THRESHOLD;
      await pushKuma(pushUrl, {
        status: alerting ? "down" : "up",
        msg: alerting ? `ZALO OUTBOUND 80% (${count}/${ZALO_MONTHLY_CAP})` : `OK (${count}/${ZALO_MONTHLY_CAP})`,
        cfAccessClientId: options.cfAccessClientId,
        cfAccessClientSecret: options.cfAccessClientSecret,
      });
    } catch {
      console.warn("[zalo-bot] outbound_kuma_push_failed");
    } finally {
      inFlight = false;
    }
  };

  const run = (): void => {
    if (inFlight) return;
    current = tick();
  };
  const handle = setInterval(run, intervalMs);
  handle.unref?.();
  run();

  return async () => {
    clearInterval(handle);
    await current;
  };
}
