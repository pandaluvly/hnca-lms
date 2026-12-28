import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { WebsiteOrdersModule } from "../website-orders/website-orders.module";
import { ZaloLinkModule } from "../zalo-link/zalo-link.module";
import { AdminLearnerHubCountsController, AdminLearnersWithoutClassController, AdminOverviewController } from "./admin-overview.controller";
import { AdminOverviewRepository } from "./admin-overview.repository";
import { AdminOverviewService } from "./admin-overview.service";
import { LearnerHubCountsService } from "./learner-hub-counts.service";

@Module({
  imports: [AuthModule, WebsiteOrdersModule, ZaloLinkModule],
  controllers: [AdminOverviewController, AdminLearnersWithoutClassController, AdminLearnerHubCountsController],
  providers: [AdminOverviewRepository, AdminOverviewService, LearnerHubCountsService],
})
export class AdminOverviewModule {}
