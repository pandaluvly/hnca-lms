import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { CohortsModule } from "../cohorts/cohorts.module";
import { EnrollmentModule } from "../enrollment/enrollment.module";
import { CohortResourceGuard } from "../../common/guards/cohort-resource.guard";
import { HocBuController } from "./hoc-bu.controller";
import { HocBuService } from "./hoc-bu.service";

@Module({
  imports: [AuthModule, CohortsModule, EnrollmentModule],
  controllers: [HocBuController],
  providers: [HocBuService, CohortResourceGuard],
})
export class HocBuModule {}
