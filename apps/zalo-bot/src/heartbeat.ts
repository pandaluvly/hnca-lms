import type pg from "pg";
import { createCronLivenessCheck, type CronLivenessSource } from "./cron-liveness.js";
import type { ParseAlertTracker } from "./parse-alert.js";

/**
 * Heartbeat + cảnh báo parse-fail cho apps/zalo-bot — RULES §V9, nợ N8.
 * Plan đã duyệt: `.ai/PLAN-N8-canh-bao-parse-fail-zalo.md`.
 *
 * TRƯỚC BẢN NÀY apps/zalo-bot KHÔNG CÓ MONITOR NÀO — dù nó là app chạy nền
 * nhận tin học viên thật. Process treo / mất kết nối DB / parser mù hình dạng
 * đều diễn ra trong im lặng tuyệt đối. Đúng họ lỗi đã trả giá 2 lần: `hnca-api`
 * (Running, log sạch, mà hostname DB không resolve) và chính webhook Zalo
 * 2026-09-03 (mất 100% lưu lượng, 2 tiếng mới biết).
 *
 * Chọn kiểu ĐẨY (Kuma Push) chứ không chờ ai ping vào: cùng lý do
 * `apps/bot/src/heartbeat.ts` và `panda-os/tools/vps-heartbeat/` chọn đẩy.
 *
 * HAI TÍN HIỆU PHÂN BIỆT ĐƯỢC, không gộp làm một:
 *   1. IM LẶNG (không push) => process chết / DB đứt. Kuma tự đỏ sau cửa sổ chờ.
 *      Không tự báo "tôi hỏng" vì lúc đó chính app có thể không tự biết.
 *   2. push `status=down` => app còn sống nhưng PARSE ĐANG HỎNG (ngưỡng N8 vượt).
 *      Telegram nhận được lý do cụ thể, không phải đoán.
 *
 * Mỗi chu kỳ PHẢI chạm dependency thật (`select 1`) trước khi push — push suông
 * chỉ chứng minh setInterval còn chạy, đúng thứ §V9.3 cấm ("ping trang chủ trả ok").
 */

const DEFAULT_INTERVAL_MS = 60_000;
const CHECK_TIMEOUT_MS = 5_000;
/** Số lần thử nhịp flush cuối lúc tắt máy trước khi đành chịu và log to. */
const FLUSH_ATTEMPTS = 3;
const FLUSH_RETRY_DELAY_MS = 500;

export interface ZaloHeartbeatConfig {
  kumaPushUrl?: string;
  intervalMs?: number;
  /** Cloudflare Access Service Token — CẢ HAI phải có mới gắn header. */
  cfAccessClientId?: string;
  cfAccessClientSecret?: string;
}

/**
 * Đẩy một nhịp lên Kuma Push monitor.
 *
 * BẪY ĐÃ TRẢ GIÁ (KNOWN_ISSUES.md 2026-08-22, vá ở `apps/bot`): Kuma nằm sau
 * Cloudflare Access policy chỉ cho chủ hệ thống. Request thiếu credential KHÔNG bị trả
 * 401/403 — Access trả **trang login HTML với HTTP 200**. Code chỉ check
 * `res.ok` sẽ coi trang login đó là push thành công và im lặng mãi mãi dù chưa
 * từng chạm tới Kuma thật. Nên ở đây: parse JSON và ĐÒI `ok === true`.
 * Đây đúng là ca "200 giả" mà diễn tập keyword monitor #15 (2026-09-04) đã chứng
 * minh là có thật, không phải lo xa.
 *
 * Exported để test trực tiếp mà không cần dựng cả interval.
 */
export async function pushKuma(
  pushUrl: string,
  options: {
    status: "up" | "down";
    msg: string;
    cfAccessClientId?: string;
    cfAccessClientSecret?: string;
  },
): Promise<void> {
  // Dùng URL object thay vì nối chuỗi: push URL của Kuma có thể đã kèm sẵn
  // `?status=up&msg=OK&ping=` khi copy từ UI — nối thêm sẽ ra 2 tham số `status`
  // và Kuma đọc cái nào là tuỳ nó. `set` ghi đè dứt khoát.
  const url = new URL(pushUrl);
  url.searchParams.set("status", options.status);
  url.searchParams.set("msg", options.msg);

  const headers: Record<string, string> = {};
  if (options.cfAccessClientId && options.cfAccessClientSecret) {
    headers["CF-Access-Client-Id"] = options.cfAccessClientId;
    headers["CF-Access-Client-Secret"] = options.cfAccessClientSecret;
  }

  const res = await fetch(url, { headers, signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
  if (!res.ok) {
    throw new Error(`push Kuma tra ${res.status}`);
  }

  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new Error(
      "push Kuma tra 200 nhung body khong phai JSON hop le — nhieu kha nang bi chan boi lop " +
        "truoc Kuma (vd Cloudflare Access tra trang login HTML), KHONG PHAI push thanh cong that",
    );
  }
  const isOk = typeof body === "object" && body !== null && (body as { ok?: unknown }).ok === true;
  if (!isOk) {
    throw new Error(`push Kuma tra JSON nhung "ok" khong phai true: ${JSON.stringify(body)}`);
  }
}

async function checkDatabase(pool: pg.Pool): Promise<void> {
  // `select 1` chạm DB THẬT. Không dùng `pool.totalCount` hay cờ nội bộ nào —
  // đó là hỏi chính mình, không phải hỏi dây.
  //
  // PHẢI có timeout: `pg` không tự bỏ cuộc khi DB treo (khác hẳn DB từ chối
  // ngay). Không timeout thì một nhịp có thể kẹt vô hạn — kết hợp với interval
  // 60s sẽ đẻ ra hàng đống tick chồng nhau (review vòng 4 bắt).
  await withTimeout(pool.query("select 1"), CHECK_TIMEOUT_MS, "select 1");
}

/** Bọc timeout mà không cần AbortSignal — `pg` không nhận signal cho query. */
export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label}: qua ${ms}ms`)), ms);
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

/**
 * Dựng heartbeat. Trả hàm dừng, hoặc `undefined` nếu chưa cấu hình
 * `KUMA_PUSH_URL` (không dựng interval vô ích).
 *
 * Thiếu `KUMA_PUSH_URL` KHÔNG được coi là "tuỳ chọn" rồi im luôn — đúng tinh
 * thần §V9 "monitor chưa diễn tập = chưa tồn tại": nói to một lần lúc khởi động.
 */
/**
 * Hàm dừng heartbeat. `await` nó sẽ CHỜ nhịp đang bay kết thúc.
 *
 * Phải chờ được, không chỉ `clearInterval`: SIGTERM rơi đúng lúc đang đẩy
 * `down` mà `process.exit` chạy trước thì cảnh báo bị nuốt — mất đúng thứ cả
 * cơ chế chốt sinh ra để giữ (review độc lập vòng 5 bắt).
 */
export type StopHeartbeat = () => Promise<void>;

export function startZaloHeartbeat(
  pool: pg.Pool,
  tracker: ParseAlertTracker,
  config: ZaloHeartbeatConfig,
  cronLivenessSources: readonly CronLivenessSource[] = [],
): StopHeartbeat | undefined {
  if (!config.kumaPushUrl) {
    console.warn(
      "[heartbeat] KUMA_PUSH_URL chua cau hinh — apps/zalo-bot DANG CHAY KHONG CO MONITOR NAO " +
        "(RULES §V9). Tao Push monitor trong Uptime Kuma roi dan URL vao env KUMA_PUSH_URL.",
    );
    return undefined;
  }
  const pushUrl = config.kumaPushUrl;
  const cronsLiveness = createCronLivenessCheck(cronLivenessSources);

  const intervalMs =
    config.intervalMs !== undefined && Number.isFinite(config.intervalMs) && config.intervalMs > 0
      ? config.intervalMs
      : (() => {
          if (config.intervalMs !== undefined) {
            console.warn(
              `[heartbeat] intervalMs khong hop le (${String(config.intervalMs)}) — dung mac dinh ${DEFAULT_INTERVAL_MS}ms`,
            );
          }
          return DEFAULT_INTERVAL_MS;
        })();

  let lastPushFailed = false;
  let lastAlerting: boolean | undefined;
  // Chỉ MỘT nhịp được chạy tại một thời điểm.
  //
  // Không có cờ này thì nhịp chậm (DB treo, mạng lag) chồng lên nhịp sau, và
  // hai lời gọi push có thể về ĐẢO THỨ TỰ: `up` của nhịp cũ hạ cánh sau `down`
  // của nhịp mới ⇒ Kuma tưởng đã hồi phục trong khi đang hỏng. Review vòng 4
  // bắt đúng chỗ này.
  let inFlight = false;
  // Giữ lời hứa của nhịp đang bay để `stop()` còn chờ được.
  let current: Promise<void> = Promise.resolve();

  const tick = async (): Promise<void> => {
    inFlight = true;
    try {
      await checkDatabase(pool);

      // Chỉ ĐỌC ở đây. Chốt được xoá SAU khi push thành công (xem dưới) — chốt
      // tồn tại vì lấy mẫu mỗi 60s từng nuốt mất ca "3 fail rồi 1 tin tốt lọt
      // giữa hai nhịp" (review độc lập bắt, 2026-09-05).
      const snap = tracker.snapshot();
      const crons = cronsLiveness();
      const reasons: string[] = [];
      if (snap.alerting) reasons.push(`PARSE FAIL: ${snap.reason}`);
      if (crons.stale.length > 0) {
        reasons.push(
          `CRON STALE: ${crons.stale.map((entry) => `${entry.name} (im ${entry.staleMs}ms > ${entry.thresholdMs}ms)`).join(", ")}`,
        );
      }
      if (crons.failing.length > 0) {
        reasons.push(
          `CRON FAILING: ${crons.failing.map((entry) => `${entry.name} (${entry.failures} loi lien tiep >= ${entry.limit})`).join(", ")}`,
        );
      }
      const status = reasons.length > 0 ? "down" : "up";
      const msg = reasons.length > 0
        ? reasons.join(" | ")
        : `OK (parse ok=${snap.totalSuccesses} fail=${snap.totalFailures})`;

      await pushKuma(pushUrl, {
        status,
        msg,
        cfAccessClientId: config.cfAccessClientId,
        cfAccessClientSecret: config.cfAccessClientSecret,
      });

      // Xoá chốt CHỈ SAU KHI `down` đã đẩy đi thật. Đặt trước lời gọi trên thì
      // một lỗi mạng / một lần bị Cloudflare Access chặn là mất luôn cảnh báo,
      // nhịp sau đẩy `up` như chưa có gì xảy ra (review vòng 3 bắt đúng chỗ này).
      // Chỉ xoá ĐÚNG cái chốt vừa đọc. Chốt mới sinh trong lúc đang push phải
      // sống sót để nhịp sau đẩy tiếp — xoá vô điều kiện là nuốt cảnh báo.
      if (snap.latchId !== undefined) {
        tracker.clearLatch(snap.latchId);
      }

      // Log chuyển trạng thái, không log mỗi nhịp — 1440 dòng/ngày là rác.
      if (lastAlerting !== snap.alerting) {
        if (snap.alerting) {
          console.error(`[heartbeat] BAO DONG parse-fail, day status=down len Kuma: ${snap.reason}`);
        } else if (lastAlerting !== undefined) {
          console.log("[heartbeat] parse da hoi phuc, day status=up len Kuma");
        }
        lastAlerting = snap.alerting;
      }
      if (lastPushFailed) {
        console.log("[heartbeat] hoi phuc — push Kuma lai thanh cong");
        lastPushFailed = false;
      }
    } catch (err) {
      lastPushFailed = true;
      // KHÔNG push khi check lỗi — im lặng ở đây là ĐÚNG Ý ĐỒ (Kuma tự đỏ sau
      // cửa sổ chờ). Log local để còn tra nếu process vẫn sống.
      console.error(
        `[heartbeat] check that bai, KHONG push (Kuma se tu bao do): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    } finally {
      inFlight = false;
    }
  };

  const run = (): void => {
    // Guard nằm Ở ĐÂY, không nằm trong `tick`.
    //
    // Đặt trong `tick` thì nhịp bị bỏ qua VẪN gán `current` thành một Promise
    // rỗng đã resolve ⇒ `stop()` mất tham chiếu tới nhịp THẬT đang treo và
    // không chờ nữa — đúng race review độc lập vòng 6 bắt được. `current` chỉ
    // được đổi khi có nhịp thật sự chạy.
    if (inFlight) {
      console.warn("[heartbeat] nhip truoc chua xong, BO QUA nhip nay (tranh push dao thu tu)");
      return;
    }
    current = tick();
    void current;
  };

  const handle = setInterval(run, intervalMs);
  // Đừng giữ process sống chỉ vì cái interval này khi mọi thứ khác đã đóng.
  handle.unref?.();
  run(); // đẩy ngay nhịp đầu, không đợi hết interval mới biết sống hay chết

  let stopping: Promise<void> | undefined;

  const doStop = async (): Promise<void> => {
    clearInterval(handle);
    // `tick` tự nuốt mọi lỗi nên `current` không bao giờ reject; `await` ở đây
    // chỉ để CHỜ push đang bay hạ cánh trước khi tiến trình đóng.
    await current;

    // NHỊP FLUSH CUỐI — bắt buộc, không phải cho chắc.
    //
    // Trong lúc nhịp cuối còn đang bay, webhook vẫn có thể nhận tin và sinh
    // CHỐT MỚI. Interval đã bị xoá ⇒ không còn nhịp nào đẩy nó ⇒ cảnh báo biến
    // mất đúng vào lúc tiến trình tắt (review độc lập vòng 7 bắt). Một nhịp
    // nữa ở đây đẩy nốt trạng thái cuối cùng.
    //
    // Gọi TRƯỚC `pool.end()` — nó còn cần `select 1`. Thứ tự dừng đúng nằm ở
    // `bootstrap.ts`: đóng HTTP server (ngừng nhận tin) -> dừng heartbeat -> đóng pool.
    //
    // CÓ RETRY: `tick()` nuốt mọi lỗi, nên một nhịp flush hỏng (mạng chớp, Access
    // chặn) sẽ im lặng mang theo chốt chưa gửi xuống mồ — tiến trình `exit(0)`
    // ngay sau đó, không còn nhịp nào nữa (review độc lập vòng 8 bắt).
    for (let attempt = 1; attempt <= FLUSH_ATTEMPTS; attempt += 1) {
      await tick();
      if (!tracker.snapshot().alerting) return;
      if (attempt < FLUSH_ATTEMPTS) {
        await new Promise((r) => setTimeout(r, FLUSH_RETRY_DELAY_MS));
      }
    }

    // Hết lượt mà vẫn đỏ ⇒ nói TO. Im ở đây là tái phạm đúng lỗi N8 sinh ra để
    // chống: hỏng mà không ai biết.
    if (tracker.snapshot().alerting) {
      console.error(
        "[heartbeat] TAT MAY MA VAN CON CANH BAO CHUA GUI DUOC len Kuma sau " +
          `${FLUSH_ATTEMPTS} lan thu: ${tracker.snapshot().reason ?? ""}`,
      );
    }
  };

  /**
   * Idempotent: hai signal (SIGTERM rồi SIGINT) gọi chồng nhau phải dùng CHUNG
   * một lần dừng. Không có cờ này thì nhịp flush thứ hai chạy song song với
   * nhịp thứ nhất — flush cố ý không đi qua in-flight guard nên không có gì
   * chặn (review độc lập vòng 8 bắt).
   */
  return () => {
    stopping ??= doStop();
    return stopping;
  };
}
