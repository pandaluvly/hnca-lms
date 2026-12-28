import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { CohortsModule } from "../cohorts/cohorts.module";
import { EnrollmentModule } from "../enrollment/enrollment.module";
import { CohortResourceGuard } from "../../common/guards/cohort-resource.guard";
import { KhaoSatController } from "./khao-sat.controller";
import { KhaoSatService } from "./khao-sat.service";
@Module({ imports: [AuthModule, CohortsModule, EnrollmentModule], controllers: [KhaoSatController], providers: [KhaoSatService, CohortResourceGuard] })
export class KhaoSatModule {}
