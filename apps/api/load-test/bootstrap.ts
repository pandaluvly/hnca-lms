import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { AppModule } from "../src/app.module";
import type { EnvConfig } from "../src/common/config/env.schema";
import { EMBEDDING_CLIENT } from "../src/modules/rag/rag.types";
import { FakeEmbeddingClient } from "./fake-embedding.client";

/**
 * LOAD-RAG-01 (`docs/spec/10. SPEC-testing.md §8`) — bootstrap RIÊNG cho load
 * test. KHÔNG PHẢI `src/main.ts` (production entrypoint không đổi 1 dòng
 * nào ở đây) — dùng `@nestjs/testing` (`Test.createTestingModule` +
 * `.overrideProvider()`), pattern chuẩn NestJS cho e2e/kịch bản cần override
 * 1 provider trong khi giữ nguyên toàn bộ module graph còn lại.
 *
 * Override DUY NHẤT: `EMBEDDING_CLIENT` -> `FakeEmbeddingClient` (không gọi
 * Gemini thật). `VECTOR_STORE_ADAPTER` (`QdrantVectorStoreAdapter` thật),
 * `PrismaModule`, mọi guard/interceptor/filter Bot Gateway — GIỮ NGUYÊN như
 * production, nên request đi qua ĐÚNG pipeline thật (auth header, 2 bước
 * permission-check Postgres, Qdrant search qua network thật).
 *
 * KHÔNG dùng file này để chạy production — chỉ để đo LOAD-RAG-01. Chạy qua
 * `pnpm --filter @hnca/api load-test:bootstrap` (script trong package.json).
 * Cần ENV thật — xem `load-test/README.md`.
 *
 * BUG THẬT bắt được khi chạy thử (2026-08-24, Panda test trên Mac): chạy
 * file này qua `tsx` (esbuild) làm `PrismaService` nhận `configService` =
 * `undefined` trong constructor -> crash "Cannot read properties of
 * undefined (reading 'get')". Nguyên nhân: esbuild không emit
 * `design:paramtypes` đúng cho tham số kiểu GENERIC
 * (`ConfigService<EnvConfig, true>`) — NestJS DI dựa vào
 * `emitDecoratorMetadata` (tsc thật) để tự suy ra token cần inject từ TYPE
 * của tham số constructor khi không có `@Inject()` tường minh; esbuild chỉ
 * xấp xỉ AST, không chạy type-checker thật nên suy sai/rỗng với generic.
 * `run-autocannon.ts` (không dùng NestJS DI, chỉ gọi HTTP) KHÔNG bị ảnh
 * hưởng, vẫn chạy `tsx` bình thường. File NÀY (có `Test.createTestingModule`
 * -> load toàn bộ `AppModule` thật) PHẢI chạy qua `ts-node` (dùng tsc thật,
 * emit đúng metadata) — xem script `load-test:bootstrap` trong
 * `package.json`.
 */

// Guard cứng (cùng lý do `db/rag-load-test-seed.mjs` — review độc lập
// 2026-08-24): chặn boot nếu DATABASE_URL trỏ đúng tên DB production
// (`hnca`) hoặc không rõ ràng là DB test. Route LOAD-RAG-01 dù chỉ ĐỌC
// (`hasActiveEnrollment` có `SELECT ... FOR UPDATE` — khoá row tạm thời
// trong 1 statement, không mở transaction dài), fail-closed vẫn rẻ hơn tin
// tưởng comment/README.
function assertNotProductionDatabase(databaseUrl: string | undefined): void {
  const match = /\/([^/?]+)(\?.*)?$/.exec(databaseUrl ?? "");
  const dbName = match?.[1];
  if (!dbName) {
    throw new Error(
      "DATABASE_URL không đọc được tên DB (fail-closed) — không khởi động load-test bootstrap.",
    );
  }
  if (dbName === "hnca") {
    throw new Error(
      `DATABASE_URL trỏ đúng tên DB production ("hnca") — TUYỆT ĐỐI KHÔNG chạy load test ở đây (RULES §E8 🔴).`,
    );
  }
  if (!dbName.toLowerCase().includes("test")) {
    throw new Error(
      `DATABASE_URL trỏ DB "${dbName}" — tên không chứa "test", không đủ rõ ràng đây là DB test. ` +
        `Đổi DATABASE_URL sang DB test (vd hnca_test) trước khi chạy.`,
    );
  }
}

async function bootstrap(): Promise<void> {
  assertNotProductionDatabase(process.env.DATABASE_URL);

  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(EMBEDDING_CLIENT)
    .useClass(FakeEmbeddingClient)
    .compile();

  const app = moduleRef.createNestApplication({
    logger: ["log", "warn", "error"],
  });

  // Khớp nguyên main.ts thật — /health/* nằm ngoài prefix /v1.
  app.setGlobalPrefix("v1", {
    exclude: ["health", "health/(.*)"],
  });

  const config = app.get(ConfigService<EnvConfig, true>);
  const port = config.get("PORT", { infer: true });

  await app.listen(port);
  Logger.warn(
    `[LOAD-TEST ONLY — EMBEDDING_CLIENT MOCKED, KHÔNG GỌI GEMINI THẬT] ` +
      `hnca-api (load-test bootstrap) listening on :${port}`,
    "LoadTestBootstrap",
  );
}

bootstrap().catch((err: unknown) => {
  console.error("Fatal load-test bootstrap error:", err);
  process.exit(1);
});
