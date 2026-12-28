import { Controller, Get, Param, UseGuards } from "@nestjs/common";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { Roles } from "../../common/decorators/roles.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { CohortReadinessService } from "./cohort-readiness.service";
import type { CohortReadinessDto } from "./cohort-readiness.types";
import { cohortIdParamSchema, type CohortIdParam } from "./dto/cohort-id.param";

/** `GET /v1/cohorts/:id/san-sang-khai-giang` — chỉ quản trị, cùng cổng với các route quản trị lớp khác. */
@Controller("cohorts")
@UseGuards(AuthGuard, RbacGuard)
export class CohortReadinessController {
  constructor(private readonly readiness: CohortReadinessService) {}

  @Get(":id/san-sang-khai-giang")
  @Roles("academic_admin", "super_admin")
  async getReadiness(
    @Param(new ZodValidationPipe(cohortIdParamSchema)) params: CohortIdParam,
  ): Promise<{ success: true; data: CohortReadinessDto }> {
    return { success: true, data: await this.readiness.getReadiness(BigInt(params.id)) };
  }
}
