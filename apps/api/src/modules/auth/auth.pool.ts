import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { captureException } from "../../common/observability/sentry";

/**
 * Phần "quyết định thuần" của cấu hình Better Auth, tách khỏi `auth.config.ts`
 * — file này **KHÔNG import `better-auth`**.
 *
 * Lý do tách: `better-auth` là ESM-only. Muốn test nó trong jest phải nới
 * `transformIgnorePatterns` theo từng gói ESM transitive (`jose`, ...), mà đó
 * là cấu hình dùng chung cho toàn bộ test suite của `apps/api`. Hai mảnh dưới
 * đây là nơi ĐÃ TỪNG có bug thật, nên chúng cần regression gate — đưa ra đây
 * là cách có gate mà không phải đánh đổi cấu hình chung.
 */

/** Schema Postgres chứa 4 bảng của Better Auth — tách khỏi 4 schema nghiệp vụ. */
export const BETTER_AUTH_SCHEMA = "auth";

/** Chặn treo lúc MỞ kết nối (bắt tay TCP/TLS/auth). */
export const BETTER_AUTH_CONNECTION_TIMEOUT_MS = 10_000;

/**
 * Chặn treo SAU khi đã nối. Đặt hai lớp, và chúng KHÁC NHAU về bản chất —
 * đừng đọc lướt (review độc lập vòng 6 bắt đúng chỗ tôi nói gộp làm một):
 *
 * - `statement_timeout` (đặt qua `options`, phía **SERVER**): Postgres tự
 *   HUỶ câu lệnh và nhả khoá. Đây mới là thứ thật sự dừng công việc.
 * - `query_timeout` (phía **CLIENT**, `pg`): client thôi chờ và trả lỗi,
 *   nhưng câu lệnh **vẫn chạy tiếp trên server và vẫn giữ khoá**.
 *
 * Chỉ có `query_timeout` thì người dùng hết treo nhưng DB vẫn bị câu lệnh
 * chết giữ khoá — nên phải có `statement_timeout`. Để client nhỉnh hơn server
 * để server kịp huỷ trước rồi trả lỗi rõ ràng, thay vì client bỏ chờ trước.
 */
export const BETTER_AUTH_STATEMENT_TIMEOUT_MS = 15_000;
export const BETTER_AUTH_QUERY_TIMEOUT_MS = 20_000;

/**
 * Tham số `options` gửi cho Postgres lúc mở connection.
 *
 * - `search_path=auth`: giữ 4 bảng Better Auth trong schema riêng, để
 *   `apps/api/prisma/schema.prisma` vẫn tả đúng 66 bảng nghiệp vụ canonical.
 * - `statement_timeout`: xem docstring hằng ở trên.
 *
 * ⚠️ `options` áp lúc MỞ connection. Chen PgBouncer ở chế độ transaction
 * pooling vào giữa thì cả hai tham số này có thể không còn dính theo session
 * ⇒ Better Auth đọc/ghi nhầm `public` và mất timeout. Hiện chưa có PgBouncer.
 * Đây là loại hỏng ÂM THẦM, ghi ở đây để người thêm pooler sau này thấy.
 */
export function betterAuthPoolOptions(): string {
  return `-c search_path=${BETTER_AUTH_SCHEMA} -c statement_timeout=${BETTER_AUTH_STATEMENT_TIMEOUT_MS}`;
}

/**
 * Handler mặc định cho sự kiện `error` của pool.
 *
 * Theo ĐÚNG khuôn §11.4 Zero-Sensitive Logging mà repo đã siết ở
 * `common/filters/hnca-exception.filter.ts:90-118`: log ứng dụng chỉ ghi
 * `logId` do server tự sinh, **không** ghi message/stack; toàn bộ chi tiết đi
 * sang GlitchTip kèm cùng `logId` để nối lại được khi điều tra.
 *
 * Export để test được — đây chính là chỗ vòng 3 bắt lỗi (thiếu listener) và
 * vòng 5 bắt lỗi (in nguyên stack), nên nó cần gate riêng.
 */
export function defaultPoolErrorHandler(err: Error): void {
  const logId = randomUUID();
  console.error(`[better-auth-pool] logId=${logId} idle client error`);
  captureException(err, { logId, source: "better-auth-pool" });
}

/**
 * Tạo pool cho Better Auth, KÈM listener `error` bắt buộc.
 *
 * Vì sao listener là bắt buộc (bug review độc lập bắt vòng 3): `pg-pool` gọi
 * `pool.emit("error", err, client)` VÔ ĐIỀU KIỆN khi một client ĐANG RẢNH bị
 * rớt (`pg-pool@3.14.0/index.js:62`). `Pool` kế thừa `EventEmitter`, mà phát
 * `"error"` không listener thì Node NÉM ngay trong callback socket ⇒ uncaught
 * exception. `apps/api` không có `process.on("uncaughtException")` ⇒ **sập cả
 * tiến trình hnca-api**, không riêng auth.
 *
 * Không hiếm chút nào: mỗi lần Coolify restart/redeploy resource Postgres là
 * mọi connection đang rảnh đều rớt. Prisma tự nuốt lỗi này nên API trước đây
 * không có chế độ hỏng đó — chính pool này mới đưa nó vào.
 *
 * Nuốt CÓ CHỦ ĐÍCH: pool tự loại client hỏng và mở lại ở lần dùng kế tiếp,
 * nên chỉ cần ghi log để còn điều tra, tuyệt đối không để nó giết tiến trình.
 */
export function createBetterAuthPool(
  databaseUrl: string,
  onError: (err: Error) => void = defaultPoolErrorHandler,
): Pool {
  const pool = new Pool({
    connectionString: databaseUrl,
    options: betterAuthPoolOptions(),
    connectionTimeoutMillis: BETTER_AUTH_CONNECTION_TIMEOUT_MS,
    query_timeout: BETTER_AUTH_QUERY_TIMEOUT_MS,
  });
  pool.on("error", onError);
  return pool;
}

