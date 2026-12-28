import { Module } from "@nestjs/common";
import { R2Client } from "./r2.client";
import { StorageRepository } from "./storage.repository";
import { StorageService } from "./storage.service";

/**
 * B10 dựng tối thiểu (chỉ CAS attach). B14 thêm `R2Client` + presigned
 * upload (API-BOT-09) — vẫn KHÔNG có `controllers` riêng, route
 * `/v1/bot/assignments/presigned-upload` sống ở `BotGatewayController`
 * (Pure Adapter pattern, §12), `StorageModule` chỉ export `StorageService`
 * cho module khác gọi qua Exported Application Facade. `PrismaService` là
 * `@Global()` — không cần import lại, cùng pattern `CommercialModule` (B9).
 */
@Module({
  providers: [StorageRepository, StorageService, R2Client],
  exports: [StorageService, R2Client],
})
export class StorageModule {}
