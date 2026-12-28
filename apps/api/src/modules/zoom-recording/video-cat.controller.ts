import { Body, Controller, Get, Header, HttpCode, HttpStatus, Param, Post, Req, UseGuards } from "@nestjs/common";
import type { Request } from "express";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { buildWebAuditContext } from "../audit/audit-context.util";
import { cohortSessionIdParamSchema, type CohortSessionIdParam } from "../cohorts/dto/cohort-session-id.param";
import { duyetVideoCatBodySchema, type DuyetVideoCatBody } from "./video-cat.dto";
import { VideoCatService, type VideoCatDto } from "./video-cat.service";

function requireUser(user: ResolvedWebUser | undefined): ResolvedWebUser {
  if (!user) throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
  return user;
}

/**
 * Trang quản trị xem và duyệt mốc cắt đầu/cuối video buổi học (`.ai/DR-cat-dau-cuoi-video-buoi-hoc.md` §5.3). Chỉ
 * `academic_admin|super_admin`. Phản hồi có URL ký (nghe thử) nên `no-store`.
 */
@Controller()
@UseGuards(AuthGuard, RbacGuard)
export class VideoCatController {
  constructor(private readonly videoCatService: VideoCatService) {}

  @Get("cohort-sessions/:id/video-cat")
  @Roles("academic_admin", "super_admin")
  @Header("Cache-Control", "no-store")
  async get(
    @Param(new ZodValidationPipe(cohortSessionIdParamSchema)) params: CohortSessionIdParam,
  ): Promise<{ success: true; data: VideoCatDto }> {
    return { success: true, data: await this.videoCatService.get(BigInt(params.id)) };
  }

  @Post("cohort-sessions/:id/video-cat/duyet")
  @Roles("academic_admin", "super_admin")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "no-store")
  async duyet(
    @Param(new ZodValidationPipe(cohortSessionIdParamSchema)) params: CohortSessionIdParam,
    @Body(new ZodValidationPipe(duyetVideoCatBodySchema)) body: DuyetVideoCatBody,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ): Promise<{ success: true; data: VideoCatDto }> {
    const actor = requireUser(user);
    const data = await this.videoCatService.duyetWeb(BigInt(params.id), body.dau_giay, body.cuoi_giay, buildWebAuditContext(actor, req));
    return { success: true, data };
  }
}
