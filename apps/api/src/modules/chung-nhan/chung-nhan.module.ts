import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { CohortsModule } from "../cohorts/cohorts.module";
import { EnrollmentModule } from "../enrollment/enrollment.module";
import { StorageModule } from "../storage/storage.module";
import { CohortResourceGuard } from "../../common/guards/cohort-resource.guard";
import { ChungNhanAdminController, ChungNhanPublicController } from "./chung-nhan.controller";
import { ChungNhanTaiSanService } from "./chung-nhan-tai-san";
import { ChungNhanService } from "./chung-nhan.service";

@Module({
  imports: [AuthModule, CohortsModule, EnrollmentModule, StorageModule],
  controllers: [ChungNhanAdminController, ChungNhanPublicController],
  providers: [ChungNhanService, ChungNhanTaiSanService, CohortResourceGuard],
})
export class ChungNhanModule {}
