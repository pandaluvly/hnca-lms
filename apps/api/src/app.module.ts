import { MiddlewareConsumer, Module, NestModule, type NestApplicationOptions } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { APP_FILTER, APP_INTERCEPTOR } from "@nestjs/core";
import { validateEnv } from "./common/config/env.schema";
import { PrismaModule } from "./common/database/prisma.module";
import { HncaExceptionFilter } from "./common/filters/hnca-exception.filter";
import { IdempotencyModule } from "./common/idempotency/idempotency.module";
import { CorrelationIdInterceptor } from "./common/interceptors/correlation-id.interceptor";
import { IdempotencyPreReservationInterceptor } from "./common/interceptors/idempotency-pre-reservation.interceptor";
import { CorrelationIdMiddleware } from "./common/middleware/correlation-id.middleware";
import { AssistantModule } from "./modules/assistant/assistant.module";
import { AuditModule } from "./modules/audit/audit.module";
import { AuthModule } from "./modules/auth/auth.module";
import { BotGatewayModule } from "./modules/bot-gateway/bot-gateway.module";
import { CohortsModule } from "./modules/cohorts/cohorts.module";
import { CommercialModule } from "./modules/commercial/commercial.module";
import { CurriculumModule } from "./modules/curriculum/curriculum.module";
import { EnrollmentModule } from "./modules/enrollment/enrollment.module";
import { EventsModule } from "./modules/events/events.module";
import { FormsModule } from "./modules/forms/forms.module";
import { HealthModule } from "./modules/health/health.module";
import { KnowledgeDocumentsModule } from "./modules/knowledge-documents/knowledge-documents.module";
import { MeModule } from "./modules/me/me.module";
import { StorageModule } from "./modules/storage/storage.module";
import { SubmissionsModule } from "./modules/submissions/submissions.module";
import { UsersModule } from "./modules/users/users.module";
import { ZaloChannelModule } from "./modules/zalo-channel/zalo-channel.module";
import { ZaloLinkModule } from "./modules/zalo-link/zalo-link.module";
import { AgyUsageModule } from "./modules/agy-usage/agy-usage.module";
import { CatalogModule } from "./modules/catalog/catalog.module";
import { ZaloStaffGroupsModule } from "./modules/zalo-staff-groups/zalo-staff-groups.module";
import { ProgramsModule } from "./modules/programs/programs.module";
import { McpModule } from "./modules/mcp/mcp.module";
import { AdminOverviewModule } from "./modules/admin-overview/admin-overview.module";
import { WebsiteOrdersModule } from "./modules/website-orders/website-orders.module";
import { ZoomHostModule } from "./modules/zoom-host/zoom-host.module";
import { ZoomRecordingModule } from "./modules/zoom-recording/zoom-recording.module";
import { ZoomWebhookModule } from "./modules/zoom-webhook/zoom-webhook.module";
import { KhaoSatModule } from "./modules/khao-sat/khao-sat.module";
import { ChungNhanModule } from "./modules/chung-nhan/chung-nhan.module";
import { HocBuModule } from "./modules/hoc-bu/hoc-bu.module";
import { ThuVienModule } from "./modules/thu-vien/thu-vien.module";
import { SttModule } from "./modules/stt/stt.module";

/**
 * Options passed to `NestFactory.create(AppModule, ...)` in `main.ts`; tests that boot `AppModule`
 * pass the same object to `createNestApplication`.
 *
 * `rawBody: true` keeps the received bytes on `req.rawBody` next to the parsed `req.body`; parsing
 * itself (JSON + urlencoded, default limits) is unchanged for every route.
 * `WebsiteOrderSignatureGuard` needs those bytes: the partner's HMAC covers the body exactly as sent.
 */
export const HNCA_APP_OPTIONS = { rawBody: true } as const satisfies NestApplicationOptions;

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateEnv,
    }),
    PrismaModule,
    IdempotencyModule, // B5 — global, generic CAS engine (chưa route nào dùng ở Phase 1)
    EventsModule, // B6 — global, OutboxWriter helper
    // Phase 3 lô 3a — global, AuditWriter helper (08. SPEC-security §7.3).
    // Cùng lý do @Global() với EventsModule: mọi command thuộc ma trận §7.3
    // ghi audit trong transaction của chính module đó.
    AuditModule,
    UsersModule, // B4 — Account Claim Facade + actor resolution
    AuthModule, // B4 — Better Auth session boundary
    HealthModule,
    MeModule,
    CurriculumModule, // B7 (Phase 2) — publish/clone curriculum-versions
    ProgramsModule,
    KnowledgeDocumentsModule,
    CohortsModule, // B8 (Phase 2) — open-enrollment, reschedule session
    // CommercialModule: dựng TỐI THIỂU ở B9 (không phải Phase 4 đầy đủ) —
    // chỉ export CommercialService (2 method: createFullRefund,
    // grantTuitionCredit) cho EnrollmentModule gọi qua Exported Application
    // Facade (§3.2). Orders/coupons/SePay webhook/payment ledger vẫn CHƯA
    // code — xem docstring CommercialModule + .ai/CHECKPOINT (B9).
    CommercialModule,
    EnrollmentModule, // B9 (Phase 2) — refund (REF-01), defer
    // StorageModule: dựng TỐI THIỂU ở B10 — chỉ export StorageService (1
    // method: attachUploadsToSubmission, CAS §16.2) cho SubmissionsModule
    // gọi qua Exported Application Facade (§3.2). Presigned-upload/
    // complete-upload BTVN vẫn CHƯA code — xem docstring StorageModule +
    // .ai/CHECKPOINT (B10).
    StorageModule,
    SubmissionsModule, // B10 (Phase 2) — submit assignment, review submission
    FormsModule, // B11 (Phase 2) — submit form response (INV-016 ẩn danh)
    // BotGatewayModule: B12 (Phase 3) — Ingress Class B (API-BOT-02..08):
    // lease FSM (claim/renew-lease/complete/fail) trên
    // `telegram_update_receipts`, join-request authorize/complete,
    // membership sync. Class A (API-BOT-01) và Class C (API-BOT-09..24)
    // CHƯA code — xem .ai/CHECKPOINT (B12) cho breakdown Phase 3 tiếp theo.
    BotGatewayModule,
    AssistantModule, // Mục 3+5 (`.ai/DC-be-thong-web-muc-3-5.md`) — POST /v1/me/assistant/messages
    ZaloChannelModule,
    ZaloLinkModule, // DC-zalo-T1b — resolveByPhone (T1), token hủy + trang công khai (T2), staff/tự gỡ (T3)
    AgyUsageModule,
    CatalogModule,
    ZaloStaffGroupsModule,
    McpModule, // `.ai/DR-programs-va-mcp.md` D3 — `/mcp`, bearer token OAuth
    AdminOverviewModule,
    WebsiteOrdersModule, // `.ai/DR-website-paid-orders.md` — POST /v1/integrations/website/orders
    KhaoSatModule,
    ChungNhanModule,
    HocBuModule,
    ThuVienModule,
    ZoomWebhookModule, // `.ai/DC-zoom-buoc-1.md` QĐ2 — POST /v1/zoom/webhook
    ZoomHostModule, // `.ai/DC-zoom-buoc-1.md` QĐ6/QĐ7 (T7) — host-token, host-key, host-state, presence
    ZoomRecordingModule, // `.ai/DC-zoom-buoc-1.md` T8 — URL ký xem lại bản ghi đã chép sang R2
    SttModule, // `.ai/DC-zoom-buoc-1.md` T9a — /v1/stt/jobs/* cho apps/stt, transcript của buổi
  ],
  providers: [
    { provide: APP_FILTER, useClass: HncaExceptionFilter },
    { provide: APP_INTERCEPTOR, useClass: CorrelationIdInterceptor },
    // Global nhưng tự no-op nếu route không có @IdempotentCommand(...) —
    // xem comment đầu file idempotency-pre-reservation.interceptor.ts.
    { provide: APP_INTERCEPTOR, useClass: IdempotencyPreReservationInterceptor },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(CorrelationIdMiddleware).forRoutes("*");
  }
}
