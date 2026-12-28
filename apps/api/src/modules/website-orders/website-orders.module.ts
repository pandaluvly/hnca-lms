import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { EnrollmentModule } from "../enrollment/enrollment.module";
import { UsersModule } from "../users/users.module";
import { WebsiteOrderSignatureGuard } from "./website-order-signature.guard";
import { WebsiteOrderWithdrawService } from "./website-order-withdraw.service";
import { WebsiteOrdersAdminController } from "./website-orders-admin.controller";
import { WebsiteOrdersAdminService } from "./website-orders-admin.service";
import { WebsiteOrdersController } from "./website-orders.controller";
import { WebsiteOrdersRepository } from "./website-orders.repository";
import { WebsiteOrdersService } from "./website-orders.service";

/**
 * Paid orders pushed by the partner website (`.ai/DR-website-paid-orders.md`). Reuses
 * `UsersService.provisionStudent` and the cohort lock / seat count of `EnrollmentRepository`, so the
 * website path and the admin path (`POST /v1/enrollments`) apply one capacity rule. The staff console
 * (`/v1/admin/website-orders`, `.ai/DR-website-orders-needs-review.md`) lives here too so reprocessing
 * calls the same `WebsiteOrdersService.processInbox`.
 */
@Module({
  imports: [AuthModule, UsersModule, EnrollmentModule],
  controllers: [WebsiteOrdersController, WebsiteOrdersAdminController],
  providers: [
    WebsiteOrderSignatureGuard,
    WebsiteOrdersRepository,
    WebsiteOrdersService,
    WebsiteOrderWithdrawService,
    WebsiteOrdersAdminService,
  ],
  exports: [WebsiteOrdersAdminService],
})
export class WebsiteOrdersModule {}
