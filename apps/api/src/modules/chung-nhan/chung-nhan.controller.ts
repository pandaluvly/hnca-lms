import { Body, Controller, Get, Header, HttpCode, HttpStatus, Param, Post, Req, Res, UseGuards } from "@nestjs/common";
import type { Request, Response } from "express";
import { CohortScope } from "../../common/decorators/cohort-scope.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Public } from "../../common/decorators/public.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { AuthGuard } from "../../common/guards/auth.guard";
import { CohortResourceGuard } from "../../common/guards/cohort-resource.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { buildWebAuditContext } from "../audit/audit-context.util";
import {
  chungNhanIdParamSchema,
  cohortIdParamSchema,
  thuHoiBodySchema,
  type ThuHoiBody,
} from "./chung-nhan.dto";
import { ChungNhanService } from "./chung-nhan.service";

function actor(user: ResolvedWebUser | undefined): ResolvedWebUser {
  if (!user) throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
  return user;
}

/** Quản trị: xem điều kiện, cấp hàng loạt, thu hồi. */
@Controller()
@UseGuards(AuthGuard, RbacGuard)
export class ChungNhanAdminController {
  constructor(private readonly service: ChungNhanService) {}

  @Get("cohorts/:cohortId/chung-nhan")
  @Roles("academic_admin", "super_admin")
  @CohortScope({ param: "cohortId", audience: "staff" })
  @UseGuards(CohortResourceGuard)
  async list(@Param(new ZodValidationPipe(cohortIdParamSchema)) params: { cohortId: string }) {
    return { success: true, data: await this.service.list(BigInt(params.cohortId)) };
  }

  @Post("cohorts/:cohortId/chung-nhan")
  @Roles("academic_admin", "super_admin")
  @CohortScope({ param: "cohortId", audience: "staff" })
  @UseGuards(CohortResourceGuard)
  @HttpCode(HttpStatus.CREATED)
  async issue(
    @Param(new ZodValidationPipe(cohortIdParamSchema)) params: { cohortId: string },
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ) {
    const resolved = actor(user);
    const data = await this.service.issue(BigInt(params.cohortId), BigInt(resolved.userId), buildWebAuditContext(resolved, req));
    return { success: true, data };
  }

  @Post("chung-nhan/:id/thu-hoi")
  @Roles("academic_admin", "super_admin")
  @HttpCode(HttpStatus.OK)
  async revoke(
    @Param(new ZodValidationPipe(chungNhanIdParamSchema)) params: { id: string },
    @Body(new ZodValidationPipe(thuHoiBodySchema)) body: ThuHoiBody,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ) {
    const resolved = actor(user);
    const data = await this.service.revoke(BigInt(params.id), body.lyDo, BigInt(resolved.userId), buildWebAuditContext(resolved, req));
    return { success: true, data };
  }
}

/**
 * Tra cứu công khai theo mã. Không có session: mã ngẫu nhiên 60 bit là thứ duy nhất chứng minh người
 * gọi biết chứng nhận. Mã sai dạng và mã không tồn tại trả cùng một 404.
 */
@Controller("chung-nhan")
@UseGuards(AuthGuard, RbacGuard)
export class ChungNhanPublicController {
  constructor(private readonly service: ChungNhanService) {}

  /** `@Public()` vì người xem chứng nhận (nhà tuyển dụng, người thân) không có tài khoản; mã 60 bit là bằng chứng biết chứng nhận. */
  @Public()
  @Get(":ma")
  @Header("Cache-Control", "no-store")
  async lookup(@Param("ma") ma: string) {
    return { success: true, data: await this.service.lookup(ma) };
  }

  /** `@Public()` vì người tải PDF từ trang tra cứu không có tài khoản; cùng mã 60 bit, thu hồi hoặc mã lạ đều 404. */
  @Public()
  @Get(":ma/pdf")
  async pdf(@Param("ma") ma: string, @Res() res: Response): Promise<void> {
    const { ma: canonical, bytes } = await this.service.pdf(ma);
    res
      .status(200)
      .set({
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="chung-nhan-${canonical}.pdf"`,
        "Content-Length": String(bytes.length),
        "Cache-Control": "no-store",
      })
      .send(bytes);
  }
}
