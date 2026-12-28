import type { Bot } from "grammy";

/**
 * Heartbeat cho hnca-bot — RULES §V9.
 *
 * hnca-bot là process long-polling THUẦN, không mở HTTP port nào (xem
 * Dockerfile: chỉ `CMD ["node", "dist/bot.js"]`) — không có gì để Kuma
 * "ping vào" được. Trước bản này, hnca-bot KHÔNG có bất kỳ monitor nào:
 * process có thể treo/mất kết nối Telegram/mất kết nối hnca-api trong im
 * lặng tuyệt đối (không ai gọi handler ⇒ không exception, không log) —
 * đúng họ lỗi đã trả giá thật với `hnca-api` (log sạch, Running, nhưng dây
 * đứt phía sau, GlitchTip cũng im vì không có request nào bắn lỗi).
 *
 * Giải pháp: **đẩy heartbeat ra ngoài** (Kuma Push monitor), không phải chờ
 * ai ping vào — cùng lý do `panda-os/tools/vps-heartbeat/` chọn kiểu đẩy
 * cho tầng VPS. Mỗi chu kỳ, PHẢI xác nhận cả 2 dependency thật trước khi
 * push — push suông (chỉ chứng minh setInterval còn chạy) sẽ tái phạm lỗi
 * "ping trang chủ trả ok" mà §V9.3 đã cấm:
 *   1. `bot.api.getMe()` — bot còn nối được Telegram (token hợp lệ, mạng ra
 *      ngoài còn sống, long-polling chưa treo).
 *   2. `GET ${HNCA_API_URL}/health/ready` — hnca-bot phụ thuộc HOÀN TOÀN
 *      vào hnca-api (mọi đọc/ghi đi qua `apiClient.ts`), nên bot "sống"
 *      nhưng hnca-api chết vẫn phải coi là KHÔNG khoẻ. Endpoint này gọi
 *      qua network nội bộ Coolify (`HNCA_API_URL=http://hnca-api:3001`),
 *      KHÔNG expose gì mới ra internet — khác hẳn phương án Kuma tự ping
 *      hnca-api qua domain public đã bị hoãn (xem `.ai/CONTEXT.md`, mục
 *      "monitor Uptime Kuma cho hnca-api" — hoãn vì expose domain public
 *      sẽ lộ toàn bộ `hnca-api` ra internet, không chỉ 1 route).
 *
 * Chỉ khi CẢ HAI pass mới push. Bất kỳ lỗi nào → không push → Kuma tự đỏ
 * sau khi hết cửa sổ chờ (không cần bot tự báo "tôi đang hỏng", vì lúc đó
 * có thể chính bot cũng không tự biết).
 *
 * KUMA_PUSH_URL chưa cấu hình = coi như CHƯA CÓ monitor (đúng tinh thần
 * §V9.5c "monitor chưa diễn tập = chưa tồn tại") — log cảnh báo 1 lần lúc
 * khởi động, không tự ý coi là optional rồi im luôn.
 *
 * **Cập nhật 2026-08-24 (`09. SPEC-deployment.md` §7.2/§9.2, đóng luôn bug
 * đã ghi ở `KNOWN_ISSUES.md` 2026-08-22):** `status.example.invalid` (nơi host
 * Kuma) đứng sau Cloudflare Access policy chỉ cho chủ hệ thống — request không kèm
 * credential hợp lệ bị Access chặn, trả về **trang login HTML với HTTP
 * 200** (không phải 401/403). Bug gốc: `pushKuma()` chỉ check `res.ok`
 * (200-299) nên coi trang login đó là push thành công, im lặng luôn dù
 * chưa từng chạm tới Kuma thật. Sửa 2 việc cùng lúc:
 *   1. Gắn header `CF-Access-Client-Id`/`CF-Access-Client-Secret` (Cloudflare
 *      Access Service Token, tạo qua Zero Trust → Access → Service Auth) khi
 *      CẢ HAI biến env đều có — thiếu 1 trong 2 thì KHÔNG gắn gì (tránh gửi
 *      nửa credential trông như đang cố xác thực mà sai).
 *   2. Không dừng ở `res.ok` nữa — Kuma push endpoint thật LUÔN trả JSON
 *      dạng `{ok: boolean, msg?: string}` (xác nhận qua Uptime Kuma wiki
 *      Internal API). Parse JSON và đòi `ok === true` mới coi là thành
 *      công; parse lỗi (HTML) hoặc `ok !== true` đều ném lỗi — đúng bẫy
 *      "200 giả" đã phát hiện.
 */

const DEFAULT_INTERVAL_MS = 60_000;
const CHECK_TIMEOUT_MS = 5_000;

export interface HeartbeatConfig {
  kumaPushUrl?: string;
  hncaApiUrl: string;
  intervalMs?: number;
  /** Cloudflare Access Service Token (§7.2/§9.2) — cả 2 phải có mới gắn header. */
  cfAccessClientId?: string;
  cfAccessClientSecret?: string;
}

/** grammY khai báo `AbortSignal` từ package `abort-controller` (polyfill cũ),
 * không trùng type với `AbortSignal` toàn cục của Node 20 — truyền thẳng
 * `AbortSignal.timeout(...)` vào `bot.api.*` bị TS chặn (2 type xung đột dù
 * cùng tên). Bọc timeout bằng `Promise.race` thay vì phụ thuộc `AbortSignal`
 * để né việc này, không cần ép kiểu (`as`) qua 2 type không tương thích. */
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label}: quá ${ms}ms`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

async function checkTelegram(bot: Bot): Promise<void> {
  await withTimeout(bot.api.getMe(), CHECK_TIMEOUT_MS, "bot.api.getMe()");
}

async function checkHncaApi(hncaApiUrl: string): Promise<void> {
  const res = await fetch(`${hncaApiUrl}/health/ready`, {
    signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`hnca-api /health/ready trả ${res.status}`);
  }
}

/** Exported để test trực tiếp (apps/bot trước đây 0 test — xem KNOWN_ISSUES.md). */
export async function pushKuma(
  pushUrl: string,
  cfAccessClientId?: string,
  cfAccessClientSecret?: string,
): Promise<void> {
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

  // Bug đã ghi ở KNOWN_ISSUES.md (2026-08-22): Cloudflare Access trả trang
  // login HTML với HTTP 200 khi request bị chặn — `res.ok` một mình coi
  // nhầm là thành công. Kuma push endpoint thật LUÔN trả JSON
  // `{ok: boolean, msg?: string}` — parse và đòi `ok === true`.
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

/** Trả về hàm dừng heartbeat (dùng lúc graceful shutdown/test), hoặc `undefined`
 * nếu KUMA_PUSH_URL chưa cấu hình (không dựng interval vô ích). */
export function startHeartbeat(bot: Bot, config: HeartbeatConfig): (() => void) | undefined {
  if (!config.kumaPushUrl) {
    console.warn(
      "[heartbeat] KUMA_PUSH_URL chưa cấu hình — hnca-bot ĐANG CHẠY KHÔNG CÓ MONITOR NÀO " +
        "(RULES §V9). Tạo Push monitor trong Uptime Kuma rồi dán URL vào env KUMA_PUSH_URL.",
    );
    return undefined;
  }

  // review_diff (panda-review, 2026-08-22): env sai kiểu (vd "60s") -> Number()
  // ra NaN, "0" -> 0 — `?? DEFAULT_INTERVAL_MS` KHÔNG bắt được NaN/0 (chỉ bắt
  // null/undefined). setInterval(NaN) chạy ~mỗi 1ms -> bão getMe() (rủi ro
  // 429/ban token Telegram) + spam Kuma. Validate rõ, fallback + warn thay vì
  // tin giá trị đầu vào.
  const intervalMs =
    config.intervalMs !== undefined && Number.isFinite(config.intervalMs) && config.intervalMs > 0
      ? config.intervalMs
      : (() => {
          if (config.intervalMs !== undefined) {
            console.warn(
              `[heartbeat] intervalMs không hợp lệ (${config.intervalMs}) — dùng mặc định ${DEFAULT_INTERVAL_MS}ms`,
            );
          }
          return DEFAULT_INTERVAL_MS;
        })();
  let lastPushFailed = false;

  const tick = async (): Promise<void> => {
    try {
      await checkTelegram(bot);
      await checkHncaApi(config.hncaApiUrl);
      await pushKuma(config.kumaPushUrl as string, config.cfAccessClientId, config.cfAccessClientSecret);
      if (lastPushFailed) {
        console.log("[heartbeat] hồi phục — push Kuma lại thành công");
        lastPushFailed = false;
      }
    } catch (err) {
      lastPushFailed = true;
      // KHÔNG push khi có lỗi — im lặng ở đây là ĐÚNG Ý ĐỒ (Kuma tự đỏ sau
      // khi hết cửa sổ chờ). Log local để còn tra cứu nếu process vẫn sống.
      console.error(
        `[heartbeat] check thất bại, KHÔNG push (Kuma sẽ tự báo đỏ): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  };

  const handle = setInterval(() => {
    void tick();
  }, intervalMs);
  void tick(); // push ngay lần đầu, không đợi hết interval đầu tiên mới biết sống hay chết

  return () => clearInterval(handle);
}
