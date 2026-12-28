import { Body, Controller, Get, HttpCode, Param, Patch, Post, Req, UseGuards } from "@nestjs/common";
import type { Request } from "express";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { buildWebAuditContext } from "../audit/audit-context.util";
import {
  adminBaiBodySchema,
  duyetBodySchema,
  lyDoBodySchema,
  type AdminBaiBody,
  type DuyetBody,
  type LyDoBody,
} from "./thu-vien-duyet.dto";
import { ThuVienDuyetService } from "./thu-vien-duyet.service";
import { idParamSchema } from "./thu-vien.dto";

function actor(user: ResolvedWebUser | undefined): ResolvedWebUser {
  if (!user) throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
  return user;
}

/** Hàng chờ duyệt, duyệt, từ chối, gỡ (`.ai/DC-thu-vien-pr2-viet-duyet.md` H11). Chỉ giảng viên, mentor, quản trị. */
@Controller("thu-vien")
@UseGuards(AuthGuard, RbacGuard)
export class ThuVienDuyetController {
  constructor(private readonly service: ThuVienDuyetService) {}

  @Get("cho-duyet")
  @Roles("trainer", "mentor", "academic_admin", "super_admin")
  async choDuyet(@CurrentUser() user: ResolvedWebUser | undefined) {
    return { success: true as const, data: await this.service.choDuyet(actor(user)) };
  }

  @Get("cho-duyet/:id")
  @Roles("trainer", "mentor", "academic_admin", "super_admin")
  async chiTietChoDuyet(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param(new ZodValidationPipe(idParamSchema)) params: { id: string },
  ) {
    return { success: true as const, data: await this.service.chiTietChoDuyet(actor(user), params.id) };
  }

  @Post("bai/:id/duyet")
  @HttpCode(200)
  @Roles("trainer", "mentor", "academic_admin", "super_admin")
  async duyet(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param(new ZodValidationPipe(idParamSchema)) params: { id: string },
    @Body(new ZodValidationPipe(duyetBodySchema)) body: DuyetBody,
    @Req() req: Request,
  ) {
    const resolved = actor(user);
    return { success: true as const, data: await this.service.duyet(resolved, params.id, body, buildWebAuditContext(resolved, req)) };
  }

  @Post("bai/:id/tu-choi")
  @HttpCode(200)
  @Roles("trainer", "mentor", "academic_admin", "super_admin")
  async tuChoi(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param(new ZodValidationPipe(idParamSchema)) params: { id: string },
    @Body(new ZodValidationPipe(lyDoBodySchema)) body: LyDoBody,
    @Req() req: Request,
  ) {
    const resolved = actor(user);
    return { success: true as const, data: await this.service.tuChoi(resolved, params.id, body, buildWebAuditContext(resolved, req)) };
  }

  @Post("bai/:id/go")
  @HttpCode(200)
  @Roles("trainer", "mentor", "academic_admin", "super_admin")
  async go(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param(new ZodValidationPipe(idParamSchema)) params: { id: string },
    @Body(new ZodValidationPipe(lyDoBodySchema)) body: LyDoBody,
    @Req() req: Request,
  ) {
    const resolved = actor(user);
    return { success: true as const, data: await this.service.go(resolved, params.id, body, buildWebAuditContext(resolved, req)) };
  }
}

/** Cờ Bé Thông, ghim, nhóm (`.ai/DC-thu-vien-pr2-viet-duyet.md` H12). Chỉ quản trị học vụ và quản trị tối cao. */
@Controller("admin/thu-vien")
@UseGuards(AuthGuard, RbacGuard)
export class ThuVienAdminController {
  constructor(private readonly service: ThuVienDuyetService) {}

  @Patch("bai/:id")
  @Roles("academic_admin", "super_admin")
  async capNhat(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param(new ZodValidationPipe(idParamSchema)) params: { id: string },
    @Body(new ZodValidationPipe(adminBaiBodySchema)) body: AdminBaiBody,
    @Req() req: Request,
  ) {
    const resolved = actor(user);
    return { success: true as const, data: await this.service.capNhatQuanTri(resolved, params.id, body, buildWebAuditContext(resolved, req)) };
  }
}
