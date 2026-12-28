import type pg from "pg";
import { pushKuma, withTimeout } from "./heartbeat.js";

/**
 * Canh "Zalo ngừng giao tin": `/health` và heartbeat vẫn xanh khi Zalo không gọi webhook nữa, vì
 * app không nhận request nào để mà hỏng. Tín hiệu duy nhất là tin hợp lệ cuối cùng đã ghi vào
 * `he_thong.zalo_inbox_events`.
 *
 * Mỗi nhịp đọc `max(received_at)` từ DB (sống sót qua restart): tin cuối nằm trong cửa sổ ⇒ `up`;
 * quá cửa sổ hoặc chưa có tin nào ⇒ `down`. Đọc DB lỗi ⇒ KHÔNG đẩy (Kuma tự đỏ sau cửa sổ chờ).
 *
 * Cửa sổ mặc định 72 giờ: trên hnca-prod (23/09–06/10) khoảng hở dài nhất giữa hai tin lúc bot
 * hoạt động bình thường là ~47,5 giờ. `down` nghĩa là "không có tin" — có thể Zalo ngừng giao,
 * cũng có thể học viên im thật; người nhận cảnh báo kiểm `getWebhookInfo` để phân biệt.
 */
export const INBOUND_SILENCE_DEFAULT_HOURS = 72;
export const INBOUND_KUMA_PUSH_INTERVAL_MS = 60_000;
const INBOUND_CHECK_TIMEOUT_MS = 5_000;

export type StopInboundSilenceKuma = () => Promise<void>;

function positiveOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

export function startInboundSilenceKumaAlert(options: {
  pool: pg.Pool;
  kumaPushUrl?: string;
  intervalMs?: number;
  silenceHours?: number;
  cfAccessClientId?: string;
  cfAccessClientSecret?: string;
}): StopInboundSilenceKuma | undefined {
  const pushUrl = options.kumaPushUrl;
  if (!pushUrl) return undefined;
  const intervalMs = positiveOr(options.intervalMs, INBOUND_KUMA_PUSH_INTERVAL_MS);
  const silenceHours = positiveOr(options.silenceHours, INBOUND_SILENCE_DEFAULT_HOURS);
  const silenceMs = silenceHours * 3_600_000;

  let inFlight = false;
  let current: Promise<void> = Promise.resolve();

  const tick = async (): Promise<void> => {
    inFlight = true;
    try {
      const result = await withTimeout(
        options.pool.query<{ last: Date | null }>("SELECT max(received_at) AS last FROM he_thong.zalo_inbox_events"),
        INBOUND_CHECK_TIMEOUT_MS,
        "inbound last",
      );
      const last = result.rows[0]?.last ?? null;
      const ageMs = last === null ? Number.POSITIVE_INFINITY : Date.now() - new Date(last).getTime();
      const silent = ageMs > silenceMs;
      await pushKuma(pushUrl, {
        status: silent ? "down" : "up",
        msg: silent
          ? `ZALO IM LANG: khong co webhook hop le trong ${silenceHours}h`
          : `OK (tin cuoi ${Math.floor(ageMs / 60_000)} phut truoc)`,
        cfAccessClientId: options.cfAccessClientId,
        cfAccessClientSecret: options.cfAccessClientSecret,
      });
    } catch {
      console.warn("[zalo-bot] inbound_kuma_push_failed");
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
