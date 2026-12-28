// `SPEC-worker-release-session.md` §3 — cron bật `released_at`. Dùng lại đúng
// khuôn `lease-reclaim.cron.ts`: advisory lock KHÔNG chờ, tick tự bắt lỗi và
// thử lại nhịp sau, `lastTickAt` đóng dấu trong `finally` để liveness đo được
// "còn tick" chứ không phải "tick có thành công".
//
// KHÔNG tham gia `ManagedPoller`/`shutdown.ts` — mỗi tick là 1-2 câu lệnh, không
// có batch cần drain. `pg.Pool.end()` tự đợi client đang checked-out trong
// `withAdvisoryLock`, nên graceful shutdown có sẵn miễn phí.

import type { Pool } from "pg";
import type { Logger } from "pino";
import type { SessionReleaseJobConfig } from "../../config/constants.js";
import { withAdvisoryLock } from "../../db/tx.js";
import type { CronHandle } from "../reconciliation/lease-reclaim.cron.js";
import { redactErrorMessage } from "../../runtime/retry.js";
import { sessionsReleasedTotal, sessionsReleaseMissedTotal } from "../../shared/metrics.js";
import {
  findMissedSessions,
  releaseDueSessions,
  type SessionReleaseParams,
} from "./session-release.repository.js";

export function startSessionReleaseCron(
  config: SessionReleaseJobConfig,
  params: SessionReleaseParams,
  pool: Pool,
  logger: Logger,
  /**
   * Đồng hồ, tiêm được CHỈ để test đo `lastTickAt`. Không có nó thì test buộc
   * phải assert `>=`, mà `>=` luôn đúng kể cả khi tick không đóng dấu gì —
   * test không phân biệt được đúng/sai thì không phải bằng chứng.
   * Production luôn dùng mặc định.
   *
   * ⚠️ Đồng hồ này KHÔNG dùng để quyết định mở buổi. Quyết định đó nằm trọn
   * trong SQL với `now()` của database (repository §2). Nếu có ai đó lỡ dùng
   * `now()` ở đây cho việc chọn buổi, đó là bug — không phải tính năng.
   */
  now: () => number = Date.now,
): CronHandle {
  let stopped = false;
  // Khởi tạo bằng thời điểm bootstrap, KHÔNG phải 0 — `void tick()` bên dưới là
  // bất đồng bộ, để 0 thì liveness đọc trúng khoảng đó sẽ báo stale giả.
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
      const result = await withAdvisoryLock(pool, config.lockId, async (client) => {
        const released = await releaseDueSessions(client, params);
        const missed = await findMissedSessions(client, params);
        return { released, missed };
      });

      // undefined = instance khác đang giữ lock. Bỏ lỡ một nhịp là BÌNH THƯỜNG,
      // không log, không coi là lỗi.
      if (result === undefined) return;
      // Qua được cửa lock VÀ cả hai câu SQL chạy xong ⇒ tick này thật sự làm
      // được việc. Đây mới là bằng chứng "khoẻ", không phải "không ném".
      ranWork = true;

      sessionsReleasedTotal.inc(result.released.length);

      if (result.released.length > 0) {
        // info, không phải debug: mở buổi học là sự kiện nghiệp vụ hiếm (mỗi
        // tuần một lần) và là thứ ta sẽ đi tìm trong log khi có ai hỏi "sao
        // link hiện lúc mấy giờ".
        logger.info(
          {
            job: config.name,
            count: result.released.length,
            sessions: result.released.map((s) => ({
              id: s.id,
              cohortId: s.cohortId,
              sessionDate: s.sessionDate.toISOString(),
            })),
          },
          "session release: đã mở buổi học.",
        );
      } else {
        logger.debug({ job: config.name }, "session release: không có buổi nào tới hạn mở.");
      }

      // Buổi lọt khỏi cửa sổ grace — job CỐ Ý không tự mở (§2.4), nhưng im lặng
      // thì buổi học trôi qua mà không ai biết link chưa từng hiện.
      sessionsReleaseMissedTotal.set(result.missed.length);
      if (result.missed.length > 0) {
        logger.warn(
          {
            job: config.name,
            count: result.missed.length,
            graceHours: params.graceHours,
            sessions: result.missed.map((s) => ({
              id: s.id,
              cohortId: s.cohortId,
              sessionDate: s.sessionDate.toISOString(),
            })),
          },
          "session release: có buổi quá hạn grace CHƯA được mở — cần người xử lý tay.",
        );
      }
    } catch (err) {
      logger.error(
        { job: config.name, err: redactErrorMessage(err instanceof Error ? err.message : String(err)) },
        "session release: lỗi khi chạy — thử lại ở nhịp kế tiếp.",
      );
      threw = true;
    } finally {
      // `finally` phục vụ HAI tín hiệu, xem `runtime/cron-liveness.ts`:
      //   - `lastTickAt` đóng dấu ở MỌI lối ra vì nó đo "cron CÒN TICK";
      //   - `consecutiveFailures` chỉ cộng khi tick NÉM, chỉ reset khi tick CHẠY
      //     ĐƯỢC VIỆC; lỡ nhịp vì lock giữ nguyên.
      // Chính job NÀY là ca đã trả giá 2026-09-09: hỏng 100% số nhịp vì thiếu
      // quyền UPDATE mà mọi đèn vẫn xanh. Đừng gỡ vế thứ hai.
      // Lỡ nhịp vì lock KHÔNG mang thông tin gì về sức khoẻ ⇒ không reset,
      // không cộng. Reset ở đó là lỗ hổng thật: chạy nhiều replica mà quyền
      // thắng lock luân phiên thì một job hỏng vĩnh viễn sẽ không replica nào
      // đạt nổi 3 nhịp liên tiếp — cảnh báo bị NUỐT (reviewer bắt 2026-09-09).
      if (threw) consecutiveFailures += 1;
      else if (ranWork) consecutiveFailures = 0;
      lastTickAt = now();
    }
  }

  // Chạy ngay lúc bootstrap: worker vừa restart lúc 19:30 mà phải chờ hết 5 phút
  // mới quét là 5 phút học viên không thấy link, không có lý do gì để chờ.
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
