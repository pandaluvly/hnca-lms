import { Global, Module } from "@nestjs/common";
import { IdempotencyRepository } from "./idempotency.repository";

/**
 * Global vì cả IdempotencyPreReservationInterceptor (đăng ký APP_INTERCEPTOR
 * ở AppModule) lẫn mọi Application Service (Phase 2+, gọi verifyAndComplete
 * trong transaction của chính nó) đều cần inject IdempotencyRepository.
 */
@Global()
@Module({
  providers: [IdempotencyRepository],
  exports: [IdempotencyRepository],
})
export class IdempotencyModule {}
