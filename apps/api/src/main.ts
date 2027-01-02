import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { NestFactory } from "@nestjs/core";
import { RedactingLogger } from "./common/observability/redacting.logger";
import { toNodeHandler } from "better-auth/node";
import { AppModule, HNCA_APP_OPTIONS } from "./app.module";
import type { EnvConfig } from "./common/config/env.schema";
import { captureException, flushSentry, initSentry } from "./common/observability/sentry";
import type { HncaAuth } from "./modules/auth/auth.config";
import { HNCA_AUTH } from "./modules/auth/auth.tokens";
import { mountOAuthDiscovery } from "./modules/auth/oauth-discovery";
// Nhánh đường dẫn Better Auth tự phục vụ (đăng nhập Google, callback, đăng
// xuất, get-session, OAuth provider). KHÔNG đi qua router của Nest nên KHÔNG
// dính global prefix `/v1` — và đó là chủ đích: callback URL đăng ký ở Google
// Cloud Console là `<BETTER_AUTH_URL>/api/auth/callback/google`, đổi tiền tố
// đồng nghĩa phải sửa cả Cloud Console.
import { BETTER_AUTH_BASE_PATH } from "./modules/auth/oauth-resource";
import { configureHttpApp } from "./configure-http-app";

async function bootstrap(): Promise<void> {
  // TRƯỚC NestFactory.create() — xem docstring `common/observability/sentry.ts`
  // cho lý do hàm này đọc `process.env` thẳng thay vì qua ConfigService.
  initSentry();

  // `RedactingLogger` thay logger mặc định NGAY tại `create()` — không dùng
  // `app.useLogger()` sau đó, vì mọi log phát ra TRONG lúc khởi tạo module sẽ
  // đi bằng logger cũ. §6.3/§6.7: object nào đi qua log đều bị redact theo khoá
  // (`email`, `sdt`, ...). Xem giới hạn thật ở docstring `redacting.logger.ts`.
  const logger = new RedactingLogger();
  logger.setLogLevels(["log", "warn", "error"]);
  const app = await NestFactory.create(AppModule, { ...HNCA_APP_OPTIONS, logger });

  configureHttpApp(app);

  const config = app.get(ConfigService<EnvConfig, true>);

  // CORS — Cố ý KHÔNG cấu hình CORS ở đây vì ứng dụng web (apps/web) và API
  // chia sẻ cùng MỘT origin (https://app.hungnghiepcungai.com). Mọi request từ
  // web tới API đều là same-origin request, trình duyệt không phát preflight
  // và không đòi CORS header. Tuyệt đối không bật lại CORS ở đây.
  // Chi tiết xem quyết định kiến trúc tại `.ai/DR-auth-one-origin.md`.

  // Better Auth mount TAY, KHÔNG dùng `@thallesp/nestjs-better-auth`
  // (`.ai/PLAN-auth-google-oauth.md` §4 Q2). Gói cộng đồng đó bắt đặt
  // `bodyParser: false` toàn ứng dụng — mà
  // `IdempotencyPreReservationInterceptor` đọc `req.body` để dựng Canonical
  // Request Hash, tắt body parser sẽ làm hash tính ra giá trị SAI trên cả 21
  // route Bot Gateway, âm thầm, không test nào bắt được.
  //
  // Đo trên chính mã nguồn `better-call@1.4.0`
  // (`dist/adapters/node/request.mjs` hàm `getRequest`): khi stream đã bị
  // middleware trước đó đọc hết, nó TỰ dựng lại body từ `req.body` đã parse
  // (`canReadRawBody()` false ⇒ nhánh `serializeParsedBody`). Nên mount SAU
  // body parser mặc định của Nest là an toàn, và ta giữ nguyên `req.body`
  // cho mọi route khác — không phải đánh đổi gì.
  const auth = app.get<HncaAuth>(HNCA_AUTH);
  app.use(BETTER_AUTH_BASE_PATH, toNodeHandler(auth));

  // Discovery OAuth ở gốc origin (`/.well-known/*`) cho client MCP — xem `oauth-discovery.ts`.
  mountOAuthDiscovery(
    app.getHttpAdapter().getInstance(),
    auth,
    config.get("BETTER_AUTH_URL", { infer: true }),
  );

  // ---------------------------------------------------------------------
  // GRACEFUL SHUTDOWN (bật 2026-09-07, đóng nợ `.ai/KNOWN_ISSUES.md`)
  //
  // Nói CHÍNH XÁC: hook vòng đời vẫn chạy nếu ai đó gọi `app.close()` bằng tay
  // (test trong repo đang làm vậy). `enableShutdownHooks()` KHÔNG gọi `close()`
  // — đo trên `@nestjs/core@11.2.16` (`nest-application-context.js:190-225`),
  // nó đăng ký listener cho cả 11 `ShutdownSignal` (SIGHUP/SIGINT/SIGQUIT/SIGILL/SIGTRAP/SIGABRT/SIGBUS/SIGFPE/SIGSEGV/SIGUSR2/SIGTERM)
  // rồi tự chạy lại chuỗi
  // `callDestroyHook → callBeforeShutdownHook → dispose → callShutdownHook` và
  // phát lại signal. Trên production KHÔNG ai gọi `close()` bằng tay, còn
  // Coolify gửi SIGTERM mỗi lần redeploy ⇒ trước hôm nay hook ngắt Prisma (có
  // từ Phase 1) chưa chạy lần nào ngoài test, connection bị cắt cụt.
  //
  // ⚠️ Bật hook làm MỌI hook hiện có bắt đầu chạy thật lần đầu. Đã rà: apps/api
  // chỉ có đúng hai chỗ, và cả hai đều là đóng tài nguyên, không có tác dụng
  // phụ nghiệp vụ nào —
  //   1. `PrismaService.onApplicationShutdown` → `$disconnect()`;
  //   2. `AuthPoolLifecycle.onApplicationShutdown` → `pool.end()` (thêm cùng
  //      lần sửa này; trước đó pool của Better Auth vô chủ, không ai đóng nổi).
  //
  // CẢ HAI đều ở `onApplicationShutdown`, KHÔNG phải `onModuleDestroy`: Nest
  // chạy `onModuleDestroy` TRƯỚC khi đóng HTTP server
  // (`nest-application-context.js:119-126`), nên ngắt DB ở đó là ngắt trong
  // lúc còn đang phục vụ request. Và cả hai đều NUỐT lỗi, vì Nest dừng cả
  // chuỗi hook khi một hook reject — hook đầu ném là hook sau không chạy.
  //
  // KHÔNG tự đặt hạn `SHUTDOWN_GRACE_MS` như `apps/worker`: worker có việc
  // ĐANG CHẠY DỞ phải nhả lease nên cần trần cứng, còn api chỉ đóng server +
  // hai pool. Đặt thêm một trần ở đây là dựng con số không ai đo, và nó sẽ
  // giết một shutdown lành mạnh chỉ vì đoán sai.
  //
  // ĐO THẬT trên VPS 07/09 (`docker inspect ... .Config.StopTimeout` của cả 3
  // container hnca-api): `<nil>` ⇒ Coolify dùng mặc định Docker = **10 giây**.
  // Ngân sách tắt máy của ta nằm gọn trong đó: đường THÀNH CÔNG chỉ có
  // `$disconnect()` + `pool.end()` (mili-giây, không flush gì); đường LỖI mới
  // thêm `flushSentry()` với trần 2s mỗi hook ⇒ xấu nhất ~4s. Còn dư ~6s.
  app.enableShutdownHooks();

  const port = config.get("PORT", { infer: true });

  await app.listen(port);
  Logger.log(`hnca-api listening on :${port}`, "Bootstrap");
}

bootstrap().catch((err: unknown) => {
  console.error("Fatal bootstrap error:", err);
  // Lỗi làm chết bootstrap là loại đáng xem nhất (module dựng hỏng, DB/Qdrant
  // không nối được) và cũng là loại dễ mất nhất nếu exit trước khi SDK kịp
  // gửi — đây chính là lý do `initSentry()` được đặt trước NestFactory.create.
  // Không có bước này thì việc init sớm chẳng đem lại gì cho api.
  // DSN vắng ⇒ cả hai hàm là no-op.
  captureException(err, { phase: "bootstrap" });
  void flushSentry().finally(() => process.exit(1));
});
