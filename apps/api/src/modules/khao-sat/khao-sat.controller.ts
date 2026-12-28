import { Body, Controller, Get, Header, HttpCode, HttpStatus, Param, Post, Req, Res, UseGuards } from "@nestjs/common";
import type { Request, Response } from "express";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { CohortScope } from "../../common/decorators/cohort-scope.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { AuthGuard } from "../../common/guards/auth.guard";
import { CohortResourceGuard } from "../../common/guards/cohort-resource.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { buildWebAuditContext } from "../audit/audit-context.util";
import { cohortIdParamSchema, lienHeIdParamSchema, submitKhaoSatSchema, type SubmitKhaoSatBody } from "./khao-sat.dto";
import { KhaoSatService } from "./khao-sat.service";

@Controller("cohorts")
@UseGuards(AuthGuard, RbacGuard)
export class KhaoSatController {
  constructor(private readonly surveys: KhaoSatService) {}
  private actor(user: ResolvedWebUser | undefined): bigint { if (!user) throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." }); return BigInt(user.userId); }
  @Get(":cohortId/khao-sat") @Roles("student") @CohortScope({ param: "cohortId", audience: "student" }) @UseGuards(CohortResourceGuard)
  get(@Param(new ZodValidationPipe(cohortIdParamSchema)) p: { cohortId: string }, @CurrentUser() u: ResolvedWebUser | undefined) { return this.surveys.get(BigInt(p.cohortId), this.actor(u)).then((data) => ({ success: true, data })); }
  @Post(":cohortId/khao-sat") @Roles("student") @CohortScope({ param: "cohortId", audience: "student" }) @UseGuards(CohortResourceGuard) @HttpCode(HttpStatus.CREATED)
  submit(@Param(new ZodValidationPipe(cohortIdParamSchema)) p: { cohortId: string }, @Body(new ZodValidationPipe(submitKhaoSatSchema)) b: SubmitKhaoSatBody, @CurrentUser() u: ResolvedWebUser | undefined) { return this.surveys.submit(BigInt(p.cohortId), this.actor(u), b).then((data) => ({ success: true, data })); }
  @Get(":cohortId/khao-sat/ket-qua") @Roles("trainer", "academic_admin", "super_admin") @CohortScope({ param: "cohortId", audience: "staff" }) @UseGuards(CohortResourceGuard)
  results(@Param(new ZodValidationPipe(cohortIdParamSchema)) p: { cohortId: string }) { return this.surveys.results(BigInt(p.cohortId)).then((data) => ({ success: true, data })); }
  /** CSV mỗi bài nộp một dòng, BOM UTF-8, `attachment`. Có họ tên học viên nên mỗi lần tải ghi audit. */
  @Get(":cohortId/khao-sat/ket-qua.csv") @Roles("trainer", "academic_admin", "super_admin") @CohortScope({ param: "cohortId", audience: "staff" }) @UseGuards(CohortResourceGuard) @Header("Cache-Control", "no-store")
  async csv(@Param(new ZodValidationPipe(cohortIdParamSchema)) p: { cohortId: string }, @CurrentUser() u: ResolvedWebUser | undefined, @Req() req: Request, @Res() res: Response) {
    this.actor(u);
    const { fileName, body } = await this.surveys.exportCsv(BigInt(p.cohortId), buildWebAuditContext(u!, req));
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.send(body);
  }
  @Post(":cohortId/khao-sat/trich-dan/:id/rut") @Roles("academic_admin", "super_admin") @CohortScope({ param: "cohortId", audience: "staff" }) @UseGuards(CohortResourceGuard)
  withdraw(@Param(new ZodValidationPipe(lienHeIdParamSchema)) p: { cohortId: string; id: string }, @CurrentUser() u: ResolvedWebUser | undefined, @Req() req: Request) { return this.surveys.withdraw(BigInt(p.cohortId), BigInt(p.id), this.actor(u), buildWebAuditContext(u!, req)).then((data) => ({ success: true, data })); }
}
