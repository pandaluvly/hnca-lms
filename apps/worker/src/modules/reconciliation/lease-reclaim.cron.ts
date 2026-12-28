// §10.1 (advisory lock, KHÔNG chờ) + §10.3 (reclaim) — 1 cron = 1 job trong
// `LEASE_RECLAIM_JOBS` (config/constants.ts). Cron KHÔNG tham gia
// `ManagedPoller`/`shutdown.ts` (không có "batch đang xử lý" cần drain — mỗi
// tick là đúng 1 câu UPDATE trong 1 statement). `pg.Pool.end()` (shutdown.ts
// bước 5, không sửa) tự đợi client đang checked-out bên trong
// `withAdvisoryLock` của 1 tick đang chạy dở — graceful shutdown có sẵn miễn
// phí từ hành vi `pg.Pool`, không cần cơ chế thêm ở đây.

import type { Pool } from "pg";
import type { Logger } from "pino";
import type { LeaseReclaimJobConfig } from "../../config/constants.js";
import { withAdvisoryLock } from "../../db/tx.js";
import { redactErrorMessage } from "../../runtime/retry.js";
import { leaseReclaimedTotal } from "../../shared/metrics.js";
import { reclaimExpiredLeases } from "./lease-reclaim.repository.js";

/**
 * `name`/`intervalMs`/`lastTickAt`/`consecutiveFailures` thoả
 * `CronLivenessSource` (`runtime/cron-liveness.ts`) — heartbeat đọc qua đây để
 * biết cron còn tick hay đã đứng hình, VÀ để biết nó có đang lỗi mọi nhịp hay
 * không. Xem docstring cron-liveness.ts cho lý do cần cả hai tín hiệu, và vì
 * sao chỉ một mình "còn tick" đã để lọt một sự cố thật.
 */
export interface CronHandle {
  stop(): void;
  readonly name: string;
  readonly intervalMs: number;
  lastTickAt(): number;
  /**
   * Số nhịp LIÊN TIẾP gần nhất đã ném lỗi. Về 0 khi một tick CHẠY ĐƯỢC VIỆC —
   * KHÔNG phải "khi một tick không ném": nhịp lỡ vì advisory lock cũng không
   * ném, và nó phải GIỮ NGUYÊN chuỗi (xem `runtime/cron-liveness.ts`).
   */
  consecutiveFailures(): number;
}

export function startLeaseReclaimCron(
  config: LeaseReclaimJobConfig,
  pool: Pool,
  logger: Logger,
  /**
   * Đồng hồ, tiêm được CHỈ để test đo được `lastTickAt`. Không có nó thì test
   * buộc phải assert `>=` — mà `>=` luôn đúng kể cả khi tick không đóng dấu
   * gì cả, tức là test không phân biệt được đúng/sai (bài học task 2b:
   * instrument không phân biệt được thì không phải bằng chứng). Production
   * luôn dùng mặc định `Date.now`.
   */
  now: () => number = Date.now,
): CronHandle {
  let stopped = false;
  // Khởi tạo bằng thời điểm bootstrap, KHÔNG phải 0 — `void tick()` ngay bên
  // dưới là bất đồng bộ, nên có một khoảng ngắn chưa tick lần nào. Để 0 thì
  // heartbeat đọc trúng khoảng đó sẽ báo stale giả ngay lúc khởi động.
  let lastTickAt = now();
  // Chuỗi lỗi LIÊN TIẾP (cron-liveness.ts). Reset khi một tick CHẠY ĐƯỢC VIỆC;
  // nhịp lỡ vì advisory lock GIỮ NGUYÊN — reset ở đó nuốt mất cảnh báo khi chạy
  // nhiều replica (lock luân phiên ⇒ không replica nào đạt nổi ngưỡng).
  let consecutiveFailures = 0;

  async function tick(): Promise<void> {
    if (stopped) return;
    // BA lối ra, và chuỗi lỗi xử lý mỗi lối một kiểu — xem `cron-liveness.ts`:
    //   thành công -> reset 0 · ném lỗi -> +1 · LỠ NHỊP VÌ LOCK -> GIỮ NGUYÊN.
    // Nhánh lỡ nhịp `return` sớm ngay TRONG `try` nên chỉ `finally` thấy được
    // cả ba; hai cờ (không phải một) vì "không ném" KHÔNG đồng nghĩa "chạy được".
    let threw = false;
    let ranWork = false;
    try {
      // §10.1 — pg_try_advisory_lock KHÔNG CHỜ. undefined = instance khác
      // đang giữ lock -> bỏ lỡ 1 nhịp, KHÔNG log, KHÔNG coi là lỗi (verbatim
      // §10.1 "Cron bị bỏ lỡ một nhịp là bình thường").
      const count = await withAdvisoryLock(pool, config.lockId, (client) => reclaimExpiredLeases(client, config));
      if (count === undefined) return;
      // Qua được cửa lock VÀ repository trả kết quả ⇒ tick này thật sự làm được
      // việc. Đây mới là bằng chứng "khoẻ", không phải "không ném".
      ranWork = true;

      leaseReclaimedTotal.inc({ table: config.table }, count);

      if (count > 0) {
        // warn: reclaim thật nghĩa là 1 worker instance vừa crash/OOM — đáng chú ý.
        logger.warn({ job: config.name, table: config.table, count }, "lease reclaim: đưa job treo về lại hàng đợi.");
      } else {
        // debug: phần lớn tick không reclaim gì — tránh spam log info/warn mỗi 5-10 phút mãi mãi.
        logger.debug({ job: config.name }, "lease reclaim: không có lease hết hạn.");
      }
    } catch (err) {
      logger.error(
        { job: config.name, err: redactErrorMessage(err instanceof Error ? err.message : String(err)) },
        "lease reclaim: lỗi khi chạy — thử lại ở nhịp kế tiếp.",
      );
      threw = true;
    } finally {
      // `finally` phục vụ HAI tín hiệu, xem `runtime/cron-liveness.ts`:
      //   - `lastTickAt` đóng dấu ở MỌI lối ra (thành công · lỡ nhịp vì lock ·
      //     ném lỗi) vì nó đo "cron CÒN TICK", không đo "tick thành công";
      //   - `consecutiveFailures` thì ngược lại: chỉ cộng khi tick NÉM, chỉ
      //     reset khi tick CHẠY ĐƯỢC VIỆC. Lỡ nhịp vì advisory lock giữ nguyên
      //     (§10.1 coi là bình thường) — không tự dồn thành báo động giả, mà
      //     cũng không xoá lịch sử lỗi của một cụm nhiều replica.
      // Từ 2026-09-09 heartbeat đỏ vì HAI lý do, không còn chỉ "tick không xảy
      // ra nữa": job lỗi liên tiếp quá ngưỡng cũng phải kêu.
      // Lỡ nhịp vì lock KHÔNG mang thông tin gì về sức khoẻ ⇒ không reset,
      // không cộng. Reset ở đó là lỗ hổng thật: chạy nhiều replica mà quyền
      // thắng lock luân phiên thì một job hỏng vĩnh viễn sẽ không replica nào
      // đạt nổi 3 nhịp liên tiếp — cảnh báo bị NUỐT (reviewer bắt 2026-09-09).
      if (threw) consecutiveFailures += 1;
      else if (ranWork) consecutiveFailures = 0;
      lastTickAt = now();
    }
  }

  // Chạy ngay lúc bootstrap — nếu worker vừa restart sau crash, không chờ
  // hết intervalMs đầu tiên mới quét lease hết hạn (RULES §V9: đèn xanh giả).
  void tick();
  const timer = setInterval(() => void tick(), config.intervalMs);

  return {
    stop() {
      stopped = true;
      clearInterval(timer);
    },
    name: config.name,
    intervalMs: config.intervalMs,
    lastTickAt: () => lastTickAt,
    consecutiveFailures: () => consecutiveFailures,
  };
}
