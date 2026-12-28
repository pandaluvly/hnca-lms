import { Module } from "@nestjs/common";
import { EnrollmentModule } from "../enrollment/enrollment.module";
import { CohortsModule } from "../cohorts/cohorts.module";
import { CurriculumModule } from "../curriculum/curriculum.module";
import { EscalationsModule } from "../escalations/escalations.module";
import { NotificationsModule } from "../notifications/notifications.module";
import { RagModule } from "../rag/rag.module";
import { StorageModule } from "../storage/storage.module";
import { SubmissionsModule } from "../submissions/submissions.module";
import { UsersModule } from "../users/users.module";
import { BotGatewayController } from "./bot-gateway.controller";
import { BotGatewayRepo } from "./bot-gateway.repository";
import { BotGatewayIngressService } from "./bot-gateway-ingress.service";

/**
 * `imports: [UsersModule, EnrollmentModule]` — `BotGatewayIngressService`
 * gọi `UsersService.resolveBotActorByTelegramUserId` (API-BOT-06/08) và
 * `EnrollmentService.hasActiveEnrollment` (API-BOT-06, Exported Application
 * Facade tối thiểu thêm ở B12) qua DI, KHÔNG import Repository của 2 module
 * đó (§12 "Read-only Dependencies: All Domain Facades" — cùng nguyên tắc
 * B9 `CommercialModule`/B10 `StorageModule`).
 *
 * `BotIngressClassGuard` (dùng ở Controller qua `@UseGuards`) cần
 * `UsersService` qua DI — `UsersModule` import ở đây thoả luôn nhu cầu đó
 * (guard không tự khai `imports` riêng, chỉ inject theo Nest DI graph của
 * module chứa Controller sử dụng nó).
 *
 * `PrismaService`/`OutboxWriterService` đều `@Global()` — không cần import
 * lại. B12 CHƯA emit event nào (§13.2: API-BOT-02..08 không có dòng
 * `Event:` nào trong Written columns) nên không cần `EventsModule` tường
 * minh ở đây (đã `@Global()` sẵn nếu sau này cần).
 */
/**
 * B14: thêm `StorageModule`/`SubmissionsModule` — `BotGatewayIngressService`
 * gọi `StorageService.createUploadIntent` (API-BOT-09) và
 * `SubmissionsService.getOpenAssignments` (API-BOT-11) qua DI, cùng nguyên
 * tắc "All Domain Facades" (§12). API-BOT-10 (`submitAssignmentViaBot`) gọi
 * `SubmissionsService.resolveSubmissionContext` (đọc + HEAD R2, TRƯỚC khi mở
 * transaction) rồi `writeSubmission` (ghi, TRONG transaction) — D23
 * (`.ai/DR-web-hoc-vien-v1.md` §8 D23 item 2), thay cho `submitAssignmentInTx`
 * cũ (đã xoá, gộp đọc+HEAD+ghi trong một transaction).
 *
 * B15: thêm `EscalationsModule` — `BotGatewayIngressService` gọi
 * `EscalationsService.createTicket`/`resolveStaffReply`/`reopenTicket`/
 * `resolveTicket`/`appendMessage`/`getOpenTicketsForActor` (API-BOT-12..17)
 * qua DI, cùng nguyên tắc "All Domain Facades" (§12). `UsersModule` đã import
 * sẵn từ B12 — dùng thêm cho `UsersService.resolveTelegramUserId` (B15,
 * API-BOT-13 response field `student_telegram_user_id`).
 *
 * B-RAG: thêm `RagModule` — `BotGatewayIngressService` gọi
 * `RagQueryService.queryKnowledge` (API-BOT-24) qua DI, cùng nguyên tắc "All
 * Domain Facades" (§12 SPEC-api / §11 SPEC-rag). Đóng 24/24 Bot Gateway.
 */
@Module({
  imports: [
    UsersModule,
    EnrollmentModule,
    StorageModule,
    SubmissionsModule,
    EscalationsModule,
    CohortsModule,
    CurriculumModule,
    NotificationsModule,
    RagModule,
  ],
  controllers: [BotGatewayController],
  providers: [BotGatewayRepo, BotGatewayIngressService],
  exports: [BotGatewayIngressService],
})
export class BotGatewayModule {}
