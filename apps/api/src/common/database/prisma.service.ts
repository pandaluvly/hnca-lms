import {
  Injectable,
  Logger,
  OnApplicationShutdown,
  OnModuleInit,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { captureException, flushSentry } from "../observability/sentry";
import type { EnvConfig } from "../config/env.schema";

/**
 * Single Prisma connection pool cho toàn bộ hnca-api (Modular Monolith).
 * Đây là nơi DUY NHẤT trong apps/api giữ Prisma connection string thật —
 * mọi Repository nhận PrismaService qua DI, không tự new PrismaClient().
 */
@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnApplicationShutdown
{
  private readonly logger = new Logger(PrismaService.name);

  constructor(configService: ConfigService<EnvConfig, true>) {
    super({
      datasources: {
        db: { url: configService.get("DATABASE_URL", { infer: true }) },
      },
      log: [
        { emit: "event", level: "warn" },
        { emit: "event", level: "error" },
      ],
    });
  }

  async onModuleInit(): Promise<void> {
    // @ts-expect-error -- Prisma event typings not generic over log config here
    this.$on("warn", (e: { message: string }) =>
      this.logger.warn(e.message),
    );
    // @ts-expect-error -- Prisma event typings not generic over log config here
    this.$on("error", (e: { message: string }) =>
      this.logger.error(e.message),
    );
    await this.$connect();
    this.logger.log("Prisma connected.");
  }

  /**
   * `onApplicationShutdown`, **KHÔNG** `onModuleDestroy` — và đây là điểm mấu chốt, không phải
   * đổi tên cho vui.
   *
   * Đo trên chính mã nguồn `@nestjs/core@10.4.22`
   * (`nest-application-context.js:118-125`), `app.close()` chạy theo đúng thứ tự:
   *
   *     callDestroyHook()  →  callBeforeShutdownHook()  →  dispose()  →  callShutdownHook()
   *     └ onModuleDestroy                                 └ ĐÓNG HTTP SERVER   └ onApplicationShutdown
   *
   * Nghĩa là `onModuleDestroy` chạy **TRƯỚC KHI HTTP server đóng**. Bản đầu 07/09 để
   * `$disconnect()` ở đó: một request đang bay (hoặc vừa được nhận) vẫn dùng Prisma sau khi đã
   * ngắt, và Prisma **tự kết nối lại** — lúc đó không còn hook nào đóng nó nữa, tức là đúng cái
   * connection rò rỉ mà thay đổi này sinh ra để chống. Review độc lập bắt (07/09).
   *
   * Ở `onApplicationShutdown`, server đã đóng và mọi request đã xong ⇒ không còn ai gọi Prisma.
   *
   * Nói CHÍNH XÁC (bản thứ ba của câu này; hai bản trước đều bị review độc lập bác — vòng 3
   * bác "CHỈ chạy khi `enableShutdownHooks()`", vòng 4 bác "nó tự gọi `close()`"):
   *
   * - Hook vòng đời chạy khi ai đó gọi `app.close()` / `moduleRef.close()` — test trong repo này
   *   đang chứng minh điều đó. KHÔNG phải "luôn": Nest chạy chuỗi hook TUẦN TỰ và dừng ngay
   *   khi một hook reject, nên hook sau một hook ném thì không chạy (đúng lý do cả hai hook ở
   *   đây đều nuốt lỗi).
   * - `enableShutdownHooks()` KHÔNG gọi `close()`. Đo trên `@nestjs/core@10.4.22`
   *   (`nest-application-context.js:187-214`): nó đăng ký listener cho toàn bộ `ShutdownSignal`
   *   (enum 10.4.22 có ĐÚNG 11: SIGHUP/SIGINT/SIGQUIT/SIGILL/SIGTRAP/SIGABRT/SIGBUS/SIGFPE/SIGSEGV/SIGUSR2/SIGTERM — KHÔNG có SIGBREAK), và listener tự chạy lại đúng chuỗi
   *   `callDestroyHook → callBeforeShutdownHook → dispose → callShutdownHook` rồi **phát lại
   *   signal** cho process.
   * - Trên production KHÔNG có ai gọi `close()` bằng tay, còn Coolify gửi SIGTERM mỗi lần
   *   redeploy — nên trước 07/09 hook này thực tế chưa bao giờ chạy ngoài test.
   *
   * Dòng log KHÔNG phải trang trí: nó là thứ DUY NHẤT phân biệt "hook đã chạy" với "tiến trình bị
   * giết ngang" khi đo trên container thật — thiếu nó thì hai ca cho ra cùng một quan sát
   * (container biến mất) và ta lại tin vào suy đoán.
   */
  async onApplicationShutdown(signal?: string): Promise<void> {
    // NUỐT lỗi, cùng kỷ luật với `AuthPoolLifecycle` — và bản đầu 07/09 quên áp ở đây dù đã viết
    // đúng lý lẽ đó bên kia (review độc lập vòng 2 bắt).
    //
    // Nest chạy shutdown hook TUẦN TỰ theo module và DỪNG CẢ CHUỖI khi một hook reject.
    // `PrismaModule` chạy trước `AuthModule`, nên một `$disconnect()` lỗi sẽ khiến
    // `AuthPoolLifecycle` KHÔNG BAO GIỜ được gọi ⇒ pool Better Auth không đóng ⇒ tiến trình treo
    // tới lúc bị SIGKILL. Tức là hook này ném thì nó phá đúng cái mục tiêu của cả thay đổi này.
    try {
      await this.$disconnect();
      this.logger.log(`Prisma disconnected (graceful shutdown, signal=${signal ?? "none"}).`);
    } catch (err) {
      // Theo ĐÚNG khuôn §11.4 Zero-Sensitive Logging (`04. SPEC-api-v2.5.md`, siết ở
      // `common/filters/hnca-exception.filter.ts:90-118`) mà `defaultPoolErrorHandler`
      // (`auth.pool.ts`) đã lập tiền lệ: stdout chỉ mang `logId` server tự sinh, KHÔNG mang
      // message/stack; chi tiết đi GlitchTip kèm cùng `logId` để nối lại khi điều tra.
      //
      // Hai bản trước của chỗ này đều sai và đều do review độc lập bắt: bản vòng 3 log
      // `({ err, signal }, msg)` — đo thật thì `redactSensitiveFields()` biến `Error` lồng trong
      // object thành `{}`, mất CẢ message lẫn stack; bản vòng 4 log `redactSecretsInText(message)`
      // — đúng hơn nhưng vẫn là cách THỨ BA trong repo cho cùng một việc, mà `redactSecretsInText`
      // chỉ best-effort. Có tiền lệ rồi thì theo tiền lệ, đừng chế thêm.
      const logId = randomUUID();
      this.logger.warn(
        `logId=${logId} prisma disconnect failed on shutdown (signal=${signal ?? "none"})`,
      );
      captureException(err, { logId, source: "prisma-shutdown" });
      // `captureException` chỉ XẾP HÀNG event. Nest phát lại signal ngay sau chuỗi hook
      // (`nest-application-context.js:203`), tiến trình thoát, và event chưa gửi thì MẤT — tức
      // câu "chi tiết đi GlitchTip" thành lời hứa suông (review độc lập vòng 6 bắt). `flushSentry`
      // có sẵn trần 2s và tự nuốt lỗi, nên chờ ở đây không làm treo việc tắt máy.
      await flushSentry();
    }
  }
}
