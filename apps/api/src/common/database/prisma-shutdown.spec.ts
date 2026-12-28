import { OnApplicationShutdown } from "@nestjs/common";
import * as sentry from "../observability/sentry";
import { PrismaService } from "./prisma.service";

/**
 * THỨ TỰ VÒNG ĐỜI của việc ngắt Prisma — chốt 2026-09-07 sau review độc lập.
 *
 * Vì sao đây là test đáng có nhất trong cụm graceful shutdown: đo trên chính mã nguồn
 * `@nestjs/core@10.4.22` (`nest-application-context.js:118-125`), `app.close()` chạy
 *
 *     callDestroyHook() → callBeforeShutdownHook() → dispose() → callShutdownHook()
 *     └ onModuleDestroy                              └ ĐÓNG HTTP SERVER  └ onApplicationShutdown
 *
 * Đặt `$disconnect()` ở `onModuleDestroy` (bản đầu 07/09) nghĩa là ngắt DB **trong khi server còn
 * đang phục vụ**: request đang bay vẫn gọi Prisma, Prisma TỰ KẾT NỐI LẠI, và lúc đó không còn hook
 * nào đóng nó — đúng cái rò rỉ mà cả thay đổi này sinh ra để chống.
 *
 * Test soi HỢP ĐỒNG (hook nào được cài), không soi kết quả `$disconnect()`. Lý do: một test kiểu
 * "gọi hàm rồi kiểm `$disconnect` đã chạy" vẫn XANH y hệt khi hàm đó mang tên `onModuleDestroy` —
 * tức là không phân biệt được đúng thứ đang cần phân biệt.
 */
describe("PrismaService — ngắt kết nối SAU khi HTTP server đóng", () => {
  it("cài `onApplicationShutdown`, KHÔNG cài `onModuleDestroy`", () => {
    const proto = PrismaService.prototype as unknown as Record<string, unknown>;

    expect(typeof proto.onApplicationShutdown).toBe("function");
    // Còn `onModuleDestroy` nghĩa là ai đó đã đặt lại việc ngắt vào nhóm hook chạy TRƯỚC
    // `dispose()` — chỗ sai đúng bằng bản đầu.
    expect(proto.onModuleDestroy).toBeUndefined();
  });

  it("`$disconnect()` ném ⇒ hook KHÔNG ném ra ngoài — hook sau nó vẫn được chạy", async () => {
    // Nest chạy shutdown hook TUẦN TỰ và DỪNG CẢ CHUỖI khi một hook reject. `PrismaModule` chạy
    // trước `AuthModule`, nên `$disconnect()` ném sẽ khiến `AuthPoolLifecycle` không bao giờ được
    // gọi ⇒ pool Better Auth không đóng ⇒ tiến trình treo tới lúc bị SIGKILL. Tức hook này ném là
    // nó phá đúng mục tiêu của cả thay đổi (review độc lập vòng 2 bắt).
    const warn = jest.fn();
    const boom = new Error("mất kết nối");
    const service = Object.create(PrismaService.prototype) as PrismaService &
      OnApplicationShutdown;
    Object.assign(service, {
      $disconnect: jest.fn().mockRejectedValue(boom),
      logger: { log: jest.fn(), warn },
    });

    const spy = jest.spyOn(sentry, "captureException").mockImplementation(() => undefined);
    const flushSpy = jest.spyOn(sentry, "flushSentry").mockResolvedValue(undefined);

    await expect(service.onApplicationShutdown("SIGTERM")).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("SIGTERM");
    spy.mockRestore();
    flushSpy.mockRestore();
  });


  it("stdout KHÔNG mang message/stack — chỉ `logId`, chi tiết đi GlitchTip (§11.4)", async () => {
    // Đây là hợp đồng §11.4 Zero-Sensitive Logging (`04. SPEC-api-v2.5.md`), theo đúng tiền lệ
    // `defaultPoolErrorHandler` trong `auth.pool.ts`. Hai bản trước của chỗ này đều tự chế cách
    // riêng và đều sai: bọc `Error` vào object thì `redactSensitiveFields` xoá sạch nó, còn
    // `redactSecretsInText(message)` thì chỉ best-effort. Test đo ĐÚNG câu hợp đồng: dòng log
    // không được chứa bất kỳ mảnh nào của message.
    const warn = jest.fn();
    const captured: unknown[] = [];
    const boom = new Error("connect ECONNREFUSED postgres://user:sieu-mat@10.0.0.1:5432/db");
    const service = Object.create(PrismaService.prototype) as PrismaService &
      OnApplicationShutdown;
    Object.assign(service, {
      $disconnect: jest.fn().mockRejectedValue(boom),
      logger: { log: jest.fn(), warn },
    });
    const spy = jest
      .spyOn(sentry, "captureException")
      .mockImplementation((...args: unknown[]) => {
        captured.push(args);
      });
    const flushSpy = jest.spyOn(sentry, "flushSentry").mockResolvedValue(undefined);

    await service.onApplicationShutdown("SIGTERM");

    const line = String(warn.mock.calls[0][0]);
    expect(line).toMatch(/logId=[0-9a-f-]{36}/); // có mã để nối với GlitchTip
    expect(line).toContain("SIGTERM");
    expect(line).not.toContain("sieu-mat"); // bí mật
    expect(line).not.toContain("ECONNREFUSED"); // §11.4: cả message cũng không ra stdout
    // Chi tiết KHÔNG bị nuốt — nó đi đường GlitchTip, kèm cùng `logId` để nối lại được.
    expect(captured).toHaveLength(1);
    expect((captured[0] as unknown[])[0]).toBe(boom);
    // …và phải FLUSH: `captureException` chỉ xếp hàng. Nest phát lại signal ngay sau chuỗi hook
    // (`nest-application-context.js:203`) rồi tiến trình thoát, nên không chờ gửi thì câu "chi
    // tiết đi GlitchTip" là lời hứa suông (review độc lập vòng 6 bắt).
    expect(flushSpy).toHaveBeenCalledTimes(1);

    spy.mockRestore();
    flushSpy.mockRestore();
  });

  it("`$disconnect()` được gọi trong hook, và hook nuốt `signal` để log phân biệt được", async () => {
    const disconnect = jest.fn().mockResolvedValue(undefined);
    const logged: string[] = [];
    const service = Object.create(PrismaService.prototype) as PrismaService &
      OnApplicationShutdown;
    Object.assign(service, {
      $disconnect: disconnect,
      logger: { log: (msg: string) => logged.push(msg) },
    });

    await service.onApplicationShutdown("SIGTERM");

    expect(disconnect).toHaveBeenCalledTimes(1);
    // Dòng log là bằng chứng DUY NHẤT phân biệt "hook đã chạy" với "tiến trình bị giết ngang"
    // khi đo trên container thật — thiếu nó thì hai ca cho ra cùng một quan sát.
    expect(logged.join("\n")).toContain("SIGTERM");
  });
});
