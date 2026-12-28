import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { ZaloLinkRepository } from "./zalo-link.repository";
import { ZaloLinkService } from "./zalo-link.service";
import { ZaloUnlinkTokenService } from "./zalo-unlink-token";
import { ZaloLinkPublicController } from "./zalo-link-public.controller";
import { ZaloLinkMeController } from "./zalo-link-me.controller";
import { ZaloLinkAdminController, ZaloLinkAdminUnlinkController } from "./zalo-link-admin.controller";

/**
 * DC-zalo-T1b Q1: `ZaloLinkService` là facade domain (endpoint kênh Zalo + guard service key
 * thuộc một phiên khác — `apps/api/src/modules/assistant/**`/`packages/assistant/**`/
 * `apps/zalo-bot/**`, không chạm module này). Bốn controller ở đây là bề mặt HTTP RIÊNG của
 * module này: token hủy công khai (Task 2); tự quản `/me/zalo-link` + staff `/admin/zalo-link-*`
 * (Task 3) — không đi qua Zalo/bot-gateway.
 *
 * `AuthModule` PHẢI có trong `imports`: cả bốn controller dùng `AuthGuard`, guard đó cần
 * `AuthService` + `HNCA_AUTH` qua DI mà `AuthModule` KHÔNG `@Global()` — cùng lý do
 * `me.module.ts` khai `AuthModule`. Thiếu nó thì `AppModule` thật không boot được (Nest ném lỗi
 * resolve dependency ngay lúc khởi động); test tự dựng module tối thiểu (kiểu
 * `zalo-link-admin-rbac.integration.spec.ts`) không thấy lỗi này vì nó tự khai `AuthService`
 * làm provider thẳng, không đi qua `ZaloLinkModule`.
 */
@Module({
  imports: [AuthModule],
  controllers: [ZaloLinkPublicController, ZaloLinkMeController, ZaloLinkAdminController, ZaloLinkAdminUnlinkController],
  providers: [ZaloLinkRepository, ZaloLinkService, ZaloUnlinkTokenService],
  exports: [ZaloLinkService],
})
export class ZaloLinkModule {}
