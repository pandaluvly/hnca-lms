import { Module } from "@nestjs/common";
import { EscalationsRepository } from "./escalations.repository";
import { EscalationsService } from "./escalations.service";

/**
 * `EscalationsModule` — SPEC-api §12 Ownership Matrix. Không có `controllers`
 * riêng (KHÔNG có route Web nào code ở B15 — `POST /v1/escalations/:id/reply`
 * §14 Web Core Command Matrix vẫn ngoài scope, chỉ 6 route Bot Gateway
 * API-BOT-12→17 dùng module này qua `BotGatewayModule`). `PrismaService`/
 * `OutboxWriterService` đều `@Global()` — không cần import lại, cùng
 * convention `SubmissionsModule`/`StorageModule`.
 */
@Module({
  providers: [EscalationsRepository, EscalationsService],
  exports: [EscalationsService],
})
export class EscalationsModule {}
