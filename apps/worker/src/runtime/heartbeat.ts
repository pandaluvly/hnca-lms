// Heartbeat cho hnca-worker — RULES §V9 / CLAUDE.md, đóng gap đã ghi ở memory
// `hnca-worker-monitoring-gap.md` (2026-08-27).
//
// hnca-worker có `/readyz` (health.ts) nhưng đó là HTTP thụ động — Coolify tự
// poll, KHÔNG phải Kuma, và chỉ bắt được "process chết hẳn/DB không nối
// được lúc bootstrap". Nó KHÔNG bắt được kiểu lỗi đã trả giá thật ở
// hnca-api: poller/cron bên trong ngưng tick (deadlock, promise treo,
// setInterval bị dequeue) mà process vẫn sống, `/readyz` vẫn trả 200.
//
// Giải pháp giống hnca-bot (`apps/bot/src/heartbeat.ts`) — đẩy heartbeat ra
// Kuma Push monitor, không chờ ai ping vào, và CHỈ push khi dependency thật
// còn sống (không phải push suông chứng minh setInterval còn chạy):
//   1. `pool.query('SELECT 1')` — Postgres nội bộ còn nối được.
//   2. `pollersHealthy()` — cờ `outboxPollerHealthy && deliveryPollerHealthy`
//      (main.ts) đã có sẵn, do `onLoopError()` của từng Poller lật khi loop
//      chết hẳn (poller.ts).
//   3. `cronsHealthy()` (thêm 2026-08-31) — 4 cron lease-reclaim CÒN TICK
//      hay không. Bản đầu của file này cố ý bỏ qua cron với lý do "cron
//      không chết hẳn theo cách cần chặn heartbeat"; lý do đó **đúng cho
//      tick LỖI nhưng sai cho tick KHÔNG XẢY RA**. Cron ngưng tick hẳn
//      (setInterval bị dequeue, event loop bị bỏ đói) mà 2 poller vẫn chạy
//      ⇒ Kuma vẫn xanh — đúng "đèn xanh giả" §V9 cấm, và không có lớp nào
//      khác bắt được. Chi tiết cách đo + cửa sổ chờ: `cron-liveness.ts`.
//
// KUMA_PUSH_URL chưa cấu hình = coi như CHƯA CÓ monitor (đúng tinh thần
// §V9.5c "monitor chưa diễn tập = chưa tồn tại") — log cảnh báo 1 lần lúc
// khởi động, không tự ý coi optional rồi im luôn.
//
// Cloudflare Access Service Token (CF_ACCESS_CLIENT_ID/SECRET) — copy đúng
// pattern hnca-bot vì Kuma cùng đứng sau `status.example.invalid` (Cloudflare
// Access), và parse JSON `{ok:boolean}` thay vì tin `res.ok` —
// đúng bug đã trả giá ở KNOWN_ISSUES.md 2026-08-22 (trang login Access trả
// HTTP 200, không phải 401/403).

import type { Pool } from "pg";
import type { Logger } from "pino";
import { assertConnected } from "../db/pool.js";
import type { CronLivenessResult } from "./cron-liveness.js";

const DEFAULT_INTERVAL_MS = 60_000;
const CHECK_TIMEOUT_MS = 5_000;

export interface WorkerHeartbeatConfig {
  kumaPushUrl?: string;
  intervalMs?: number;
  cfAccessClientId?: string;
  cfAccessClientSecret?: string;
}

/** Dùng lại `assertConnected` (db/pool.ts) — cùng câu `SELECT 1` + timeout race đã có sẵn cho bootstrap/`/readyz`. */
async function checkDb(pool: Pool): Promise<void> {
  const ok = await assertConnected(pool, CHECK_TIMEOUT_MS);
  if (!ok) {
    throw new Error("assertConnected(pool) trả false — Postgres không nối được hoặc timeout");
  }
}

/** Exported để test trực tiếp — cùng hợp đồng với `apps/bot/src/heartbeat.ts` (parse JSON, không tin `res.ok`). */
export async function pushKuma(pushUrl: string, cfAccessClientId?: string, cfAccessClientSecret?: string): Promise<void> {
  const headers: Record<string, string> = {};
  if (cfAccessClientId && cfAccessClientSecret) {
    headers["CF-Access-Client-Id"] = cfAccessClientId;
    headers["CF-Access-Client-Secret"] = cfAccessClientSecret;
  }

  const res = await fetch(pushUrl, {
    headers,
    signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`push Kuma trả ${res.status}`);
  }

  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new Error(
      "push Kuma trả 200 nhưng body không phải JSON hợp lệ — nhiều khả năng bị chặn bởi lớp " +
        "trước Kuma (vd Cloudflare Access trả trang login HTML), KHÔNG PHẢI push thành công thật",
    );
  }
  const isOk = typeof body === "object" && body !== null && (body as { ok?: unknown }).ok === true;
  if (!isOk) {
    throw new Error(`push Kuma trả JSON nhưng "ok" không phải true: ${JSON.stringify(body)}`);
  }
}

/**
 * Trả về hàm dừng heartbeat (dùng lúc graceful shutdown/test), hoặc
 * `undefined` nếu KUMA_PUSH_URL chưa cấu hình (không dựng interval vô ích).
 */
export function startHeartbeat(
  pool: Pool,
  pollersHealthy: () => boolean,
  config: WorkerHeartbeatConfig,
  logger: Logger,
  /**
   * Liveness của 4 cron (`createCronLivenessCheck`). Optional để không bắt
   * mọi call site/test cũ phải khai — VẮNG MẶT = bỏ qua vế cron, đúng hành vi
   * trước 2026-08-31. `main.ts` LUÔN truyền; chỉ test mới được bỏ trống.
   */
  cronsLiveness?: () => CronLivenessResult,
): (() => void) | undefined {
  if (!config.kumaPushUrl) {
    logger.warn(
      "[heartbeat] KUMA_PUSH_URL chưa cấu hình — hnca-worker ĐANG CHẠY KHÔNG CÓ PUSH MONITOR NÀO " +
        "(RULES §V9). Tạo Push monitor trong Uptime Kuma rồi dán URL vào env KUMA_PUSH_URL.",
    );
    return undefined;
  }

  const intervalMs =
    config.intervalMs !== undefined && Number.isFinite(config.intervalMs) && config.intervalMs > 0
      ? config.intervalMs
      : (() => {
          if (config.intervalMs !== undefined) {
            logger.warn(`[heartbeat] intervalMs không hợp lệ (${config.intervalMs}) — dùng mặc định ${DEFAULT_INTERVAL_MS}ms`);
          }
          return DEFAULT_INTERVAL_MS;
        })();
  let lastPushFailed = false;

  const tick = async (): Promise<void> => {
    try {
      await checkDb(pool);
      if (!pollersHealthy()) {
        throw new Error("poller(s) unhealthy (onLoopError đã lật cờ)");
      }
      const crons = cronsLiveness?.();
      if (crons && !crons.ok) {
        // Nêu ĐÍCH DANH job nào hỏng + hỏng KIỂU GÌ. Kuma chỉ báo được "đỏ";
        // muốn biết vì sao đỏ thì phải đọc log ở đây, nên thông điệp phải tự
        // đủ nghĩa, không bắt người trực đi đoán.
        //
        // Hai kiểu hỏng nói ra RIÊNG, không gộp — vì việc phải làm khác nhau:
        // "ngưng tick" là scheduler chết (restart có thể cứu), "lỗi mọi nhịp"
        // là công việc bị chặn (restart vô ích, phải đi tìm `err` trong log —
        // ca 2026-09-09 là thiếu GRANT trên DB, restart bao nhiêu lần cũng thế).
        const reasons: string[] = [];
        if (crons.stale.length > 0) {
          const detail = crons.stale.map((s) => `${s.name} (im ${s.staleMs}ms > ngưỡng ${s.thresholdMs}ms)`).join(", ");
          reasons.push(`cron(s) ngưng tick: ${detail}`);
        }
        if (crons.failing.length > 0) {
          const detail = crons.failing.map((f) => `${f.name} (${f.failures} nhịp liên tiếp ném lỗi ≥ ngưỡng ${f.limit})`).join(", ");
          reasons.push(`cron(s) lỗi liên tiếp — TÌM "err" TRONG LOG, restart không chữa được: ${detail}`);
        }
        throw new Error(reasons.join(" | "));
      }
      await pushKuma(config.kumaPushUrl as string, config.cfAccessClientId, config.cfAccessClientSecret);
      if (lastPushFailed) {
        logger.info("[heartbeat] hồi phục — push Kuma lại thành công");
        lastPushFailed = false;
      }
    } catch (err) {
      lastPushFailed = true;
      // KHÔNG push khi có lỗi — im lặng ở đây là ĐÚNG Ý ĐỒ (Kuma tự đỏ sau
      // khi hết cửa sổ chờ). Log local để còn tra cứu nếu process vẫn sống.
      logger.error(
        { err: err instanceof Error ? err.message : String(err) },
        "[heartbeat] check thất bại, KHÔNG push (Kuma sẽ tự báo đỏ).",
      );
    }
  };

  const handle = setInterval(() => {
    void tick();
  }, intervalMs);
  void tick(); // push ngay lần đầu, không đợi hết interval đầu tiên mới biết sống hay chết

  return () => clearInterval(handle);
}
