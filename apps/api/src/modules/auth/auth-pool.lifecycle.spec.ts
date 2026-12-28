import type { Pool } from "pg";
import * as sentry from "../../common/observability/sentry";
import { AuthPoolLifecycle } from "./auth-pool.lifecycle";

/**
 * Đóng pool `pg` của Better Auth lúc tắt máy (thêm 2026-09-07).
 *
 * Điều PHẢI chứng minh được, không phải "gọi không lỗi":
 *  - pool THẬT SỰ được đóng (một pool không đóng giữ socket sống ⇒ tiến trình không tự thoát sau
 *    `app.close()`, phải chờ Docker SIGKILL — đúng thứ nợ này sinh ra để chữa);
 *  - đóng lỗi KHÔNG được biến việc tắt máy có trật tự thành crash.
 */
function makeLifecycle(end: jest.Mock) {
  return new AuthPoolLifecycle({ end } as unknown as Pool);
}

describe("AuthPoolLifecycle", () => {
  it("gọi `pool.end()` đúng một lần khi app tắt", async () => {
    const end = jest.fn().mockResolvedValue(undefined);

    await makeLifecycle(end).onApplicationShutdown("SIGTERM");

    expect(end).toHaveBeenCalledTimes(1);
  });

  it("`pool.end()` ném ⇒ báo GlitchTip VÀ chờ gửi xong; stdout chỉ có `logId`", async () => {
    // Test này thêm ở vòng 7 vì review độc lập đo thấy: bỏ `await flushSentry()` khỏi ĐÚNG hook
    // này thì mọi test vẫn xanh — chốt của `PrismaService` không che được cho `AuthPoolLifecycle`.
    // Hai hook là hai đường riêng, mỗi đường cần chốt riêng.
    const boom = new Error("connect ECONNREFUSED postgres://user:sieu-mat@10.0.0.1:5432/db");
    const warn = jest.fn();
    const capture = jest
      .spyOn(sentry, "captureException")
      .mockImplementation(() => undefined);
    const flush = jest.spyOn(sentry, "flushSentry").mockResolvedValue(undefined);
    const lifecycle = makeLifecycle(jest.fn().mockRejectedValue(boom));
    Object.assign(lifecycle, { logger: { log: jest.fn(), warn } });

    await lifecycle.onApplicationShutdown("SIGTERM");

    const line = String(warn.mock.calls[0][0]);
    expect(line).toMatch(/logId=[0-9a-f-]{36}/);
    expect(line).not.toContain("sieu-mat");
    expect(line).not.toContain("ECONNREFUSED"); // §11.4: message không ra stdout
    expect(capture).toHaveBeenCalledTimes(1);
    expect(flush).toHaveBeenCalledTimes(1); // `captureException` chỉ xếp hàng — phải chờ gửi

    capture.mockRestore();
    flush.mockRestore();
  });

  it("`pool.end()` ném lỗi ⇒ KHÔNG ném ra ngoài, tắt máy vẫn đi tiếp", async () => {
    // Một pool đóng lỗi không được che mất tín hiệu tắt máy của cả app: Nest sẽ dừng chuỗi hook
    // nếu hook này ném, và những tài nguyên đóng SAU nó sẽ không bao giờ được đóng.
    const end = jest.fn().mockRejectedValue(new Error("pool đóng lỗi"));
    const capture = jest.spyOn(sentry, "captureException").mockImplementation(() => undefined);
    const flush = jest.spyOn(sentry, "flushSentry").mockResolvedValue(undefined);

    await expect(
      makeLifecycle(end).onApplicationShutdown("SIGTERM"),
    ).resolves.toBeUndefined();
    expect(end).toHaveBeenCalledTimes(1);
    capture.mockRestore();
    flush.mockRestore();
  });

  it("gọi hai lần chỉ `end()` MỘT lần — `pg-pool` reject ở lần thứ hai", async () => {
    // KHÔNG phải tối ưu vặt: đo trên mã nguồn `pg-pool@3.14.0` (`index.js:488-493`), `end()` lần
    // hai reject `Error("Called end on pool more than once")`. Không có chốt này thì một
    // `app.close()` gọi tay sau SIGTERM sẽ đẻ cảnh báo trông như sự cố trong khi chẳng có gì hỏng
    // — nhiễu đúng vào lúc người ta đang đọc log để tìm nguyên nhân thật.
    const end = jest.fn().mockResolvedValue(undefined);
    const lifecycle = makeLifecycle(end);

    await lifecycle.onApplicationShutdown("SIGTERM");
    await lifecycle.onApplicationShutdown("SIGTERM");

    expect(end).toHaveBeenCalledTimes(1);
  });

  it("chạy được cả khi không có signal (app.close() gọi tay)", async () => {
    const end = jest.fn().mockResolvedValue(undefined);

    await makeLifecycle(end).onApplicationShutdown();

    expect(end).toHaveBeenCalledTimes(1);
  });
});
