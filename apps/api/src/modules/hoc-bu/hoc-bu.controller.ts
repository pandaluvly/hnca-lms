import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query, Req, UseGuards } from "@nestjs/common";
import type { Request } from "express";
import { CohortScope } from "../../common/decorators/cohort-scope.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { AuthGuard } from "../../common/guards/auth.guard";
import { CohortResourceGuard } from "../../common/guards/cohort-resource.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { buildWebAuditContext } from "../audit/audit-context.util";
import {
  cohortIdParamSchema,
  hocBuIdParamSchema,
  ungVienQuerySchema,
  xepHocBuBodySchema,
  type UngVienQuery,
  type XepHocBuBody,
} from "./hoc-bu.dto";
import { HocBuService } from "./hoc-bu.service";

function actor(user: ResolvedWebUser | undefined): ResolvedWebUser {
  if (!user) throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
  return user;
}

/** Quản trị: nợ buổi, chọn buổi học bù, xếp và huỷ học bù (`.ai/DR-hoc-bu-bat-buoc.md` §B). */
@Controller()
@UseGuards(AuthGuard, RbacGuard)
export class HocBuController {
  constructor(private readonly service: HocBuService) {}

  @Get("cohorts/:cohortId/hoc-bu")
  @Roles("academic_admin", "super_admin")
  @CohortScope({ param: "cohortId", audience: "staff" })
  @UseGuards(CohortResourceGuard)
  async listOwed(@Param(new ZodValidationPipe(cohortIdParamSchema)) params: { cohortId: string }) {
    return { success: true, data: await this.service.listOwed(BigInt(params.cohortId)) };
  }

  @Get("cohorts/:cohortId/hoc-bu/buoi-bu")
  @Roles("academic_admin", "super_admin")
  @CohortScope({ param: "cohortId", audience: "staff" })
  @UseGuards(CohortResourceGuard)
  async listCandidates(
    @Param(new ZodValidationPipe(cohortIdParamSchema)) params: { cohortId: string },
    @Query(new ZodValidationPipe(ungVienQuerySchema)) query: UngVienQuery,
  ) {
    return { success: true, data: await this.service.listCandidates(BigInt(params.cohortId), BigInt(query.buoi_goc_id)) };
  }

  @Get("cohorts/:cohortId/hoc-bu/goi-y")
  @Roles("academic_admin", "super_admin")
  @CohortScope({ param: "cohortId", audience: "staff" })
  @UseGuards(CohortResourceGuard)
  async listHints(@Param(new ZodValidationPipe(cohortIdParamSchema)) params: { cohortId: string }) {
    return { success: true, data: await this.service.listHints(BigInt(params.cohortId)) };
  }

  @Post("cohorts/:cohortId/hoc-bu")
  @Roles("academic_admin", "super_admin")
  @CohortScope({ param: "cohortId", audience: "staff" })
  @UseGuards(CohortResourceGuard)
  @HttpCode(HttpStatus.CREATED)
  async assign(
    @Param(new ZodValidationPipe(cohortIdParamSchema)) params: { cohortId: string },
    @Body(new ZodValidationPipe(xepHocBuBodySchema)) body: XepHocBuBody,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ) {
    const resolved = actor(user);
    const data = await this.service.assign(
      BigInt(params.cohortId),
      { enrollmentId: BigInt(body.enrollment_id), buoiGocId: BigInt(body.buoi_goc_id), buoiBuId: BigInt(body.buoi_bu_id) },
      BigInt(resolved.userId),
      buildWebAuditContext(resolved, req),
      req.correlationId,
    );
    return { success: true, data };
  }

  @Post("hoc-bu/:id/huy")
  @Roles("academic_admin", "super_admin")
  @HttpCode(HttpStatus.OK)
  async cancel(
    @Param(new ZodValidationPipe(hocBuIdParamSchema)) params: { id: string },
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ) {
    const resolved = actor(user);
    const data = await this.service.cancel(BigInt(params.id), BigInt(resolved.userId), buildWebAuditContext(resolved, req), req.correlationId);
    return { success: true, data };
  }
}
