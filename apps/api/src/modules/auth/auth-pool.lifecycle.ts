import { Inject, Injectable, Logger, OnApplicationShutdown } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { captureException, flushSentry } from "../../common/observability/sentry";
import { HNCA_AUTH_POOL } from "./auth.tokens";

/**
 * Đóng pool `pg` của Better Auth khi app tắt.
 *
 * Vì sao cần một class riêng: pool là một giá trị (`Pool` của `pg`), không phải class của ta, nên
 * không gắn được `OnApplicationShutdown` lên chính nó. Đây là chỗ nhỏ nhất giữ được vòng đời.
 *
 * Nói CHÍNH XÁC (bản thứ ba của câu này; hai bản trước đều bị review độc lập bác — vòng 3
 * bác "CHỈ chạy khi `enableShutdownHooks()`", vòng 4 bác "nó tự gọi `close()`"):
   *
 * - Hook vòng đời chạy khi ai đó gọi `app.close()` / `moduleRef.close()` — test trong repo này
 *   đang chứng minh điều đó. KHÔNG phải "luôn": Nest chạy chuỗi hook TUẦN TỰ và dừng ngay khi
 *   một hook reject, nên hook sau một hook ném thì không chạy (đúng lý do cả hai hook ở đây
 *   đều nuốt lỗi).
 * - `enableShutdownHooks()` KHÔNG gọi `close()`. Đo trên `@nestjs/core@11.2.16`
 *   (`nest-application-context.js:190-225`): nó đăng ký listener cho toàn bộ `ShutdownSignal`
 *   (enum 11.2.16 có ĐÚNG 11: SIGHUP/SIGINT/SIGQUIT/SIGILL/SIGTRAP/SIGABRT/SIGBUS/SIGFPE/SIGSEGV/SIGUSR2/SIGTERM — KHÔNG có SIGBREAK), và listener tự chạy lại đúng chuỗi
 *   `callDestroyHook → callBeforeShutdownHook → dispose → callShutdownHook` rồi **phát lại
 *   signal** cho process.
 * - Trên production KHÔNG có ai gọi `close()` bằng tay, còn Coolify gửi SIGTERM mỗi lần
 *   redeploy — nên trước 07/09 hook này thực tế chưa bao giờ chạy ngoài test.
 *
 * Vì vậy viết hook mà quên bật `enableShutdownHooks()` là cách tạo cảm giác an toàn giả — hai
 * thứ đó phải đi cùng một lần sửa, và ở đây chúng đi cùng.
 *
 * `pool.end()` **KHÔNG idempotent** — bản đầu 07/09 ghi ngược, review độc lập bắt. Đo trên chính
 * mã nguồn `pg-pool@3.14.0` (`index.js:488-493`): gọi lần hai **reject** với
 * `Error("Called end on pool more than once")`. Nên có cờ `ended` chặn lần gọi thứ hai — nếu
 * không, một `app.close()` gọi tay sau SIGTERM sẽ đẻ ra cảnh báo trông như sự cố trong khi chẳng
 * có gì hỏng.
 *
 * try/catch giữ nguyên cho lỗi THẬT: lỗi lúc đóng KHÔNG được biến việc tắt máy có trật tự thành
 * crash — Nest sẽ dừng chuỗi hook nếu hook này ném, và tài nguyên đóng SAU nó sẽ không bao giờ
 * được đóng.
 */
@Injectable()
export class AuthPoolLifecycle implements OnApplicationShutdown {
  private readonly logger = new Logger(AuthPoolLifecycle.name);
  private ended = false;

  constructor(@Inject(HNCA_AUTH_POOL) private readonly pool: Pool) {}

  async onApplicationShutdown(signal?: string): Promise<void> {
    if (this.ended) return;
    this.ended = true;
    try {
      await this.pool.end();
      this.logger.log(`Better Auth pool đã đóng (signal=${signal ?? "none"}).`);
    } catch (err) {
      // Không ném lên: một pool đóng lỗi không được biến việc tắt máy có trật tự thành crash.
      // Cùng khuôn §11.4 và cùng tiền lệ `defaultPoolErrorHandler` ngay trong `auth.pool.ts`:
      // stdout chỉ `logId`, chi tiết sang GlitchTip.
      const logId = randomUUID();
      this.logger.warn(
        `logId=${logId} better-auth pool end failed on shutdown (signal=${signal ?? "none"})`,
      );
      captureException(err, { logId, source: "better-auth-pool-shutdown" });
      // `captureException` chỉ XẾP HÀNG event. Nest phát lại signal ngay sau chuỗi hook
      // (`nest-application-context.js:203`), tiến trình thoát, và event chưa gửi thì MẤT — tức
      // câu "chi tiết đi GlitchTip" thành lời hứa suông (review độc lập vòng 6 bắt). `flushSentry`
      // có sẵn trần 2s và tự nuốt lỗi, nên chờ ở đây không làm treo việc tắt máy.
      await flushSentry();
    }
  }
}
