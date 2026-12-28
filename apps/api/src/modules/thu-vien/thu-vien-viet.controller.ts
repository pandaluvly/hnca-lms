import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, Req, UseGuards } from "@nestjs/common";
import type { Request } from "express";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { buildWebAuditContext } from "../audit/audit-context.util";
import { ThuVienVietService } from "./thu-vien-viet.service";
import {
  baiAnhParamSchema,
  cuaToiQuerySchema,
  suaBaiBodySchema,
  taoAnhBodySchema,
  taoBaiBodySchema,
  type CuaToiQuery,
  type SuaBaiBody,
  type TaoAnhBody,
  type TaoBaiBody,
} from "./thu-vien-viet.dto";
import { idParamSchema } from "./thu-vien.dto";

function actor(user: ResolvedWebUser | undefined): ResolvedWebUser {
  if (!user) throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
  return user;
}

/**
 * Mục Tài liệu — phần viết bài (`.ai/DC-thu-vien-pr2-viet-duyet.md` H6). Vai vào route: học viên và staff; học viên còn phải
 * có ghi danh `active`/`completed` (cổng `ThuVienAccessService`).
 */
@Controller("thu-vien")
@UseGuards(AuthGuard, RbacGuard)
export class ThuVienVietController {
  constructor(private readonly service: ThuVienVietService) {}

  @Post("bai")
  @Roles("student", "trainer", "mentor", "academic_admin", "super_admin")
  async taoNhap(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Body(new ZodValidationPipe(taoBaiBodySchema)) body: TaoBaiBody,
  ) {
    return { success: true as const, data: await this.service.taoNhap(actor(user), body) };
  }

  @Patch("bai/:id")
  @Roles("student", "trainer", "mentor", "academic_admin", "super_admin")
  async sua(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param(new ZodValidationPipe(idParamSchema)) params: { id: string },
    @Body(new ZodValidationPipe(suaBaiBodySchema)) body: SuaBaiBody,
    @Req() req: Request,
  ) {
    const resolved = actor(user);
    return { success: true as const, data: await this.service.sua(resolved, params.id, body, buildWebAuditContext(resolved, req)) };
  }

  @Post("bai/:id/gui")
  @HttpCode(200)
  @Roles("student", "trainer", "mentor", "academic_admin", "super_admin")
  async gui(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param(new ZodValidationPipe(idParamSchema)) params: { id: string },
    @Req() req: Request,
  ) {
    const resolved = actor(user);
    return { success: true as const, data: await this.service.gui(resolved, params.id, buildWebAuditContext(resolved, req)) };
  }

  @Delete("bai/:id")
  @Roles("student", "trainer", "mentor", "academic_admin", "super_admin")
  async xoaNhap(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param(new ZodValidationPipe(idParamSchema)) params: { id: string },
  ) {
    return { success: true as const, data: await this.service.xoaNhap(actor(user), params.id) };
  }

  @Get("cua-toi")
  @Roles("student", "trainer", "mentor", "academic_admin", "super_admin")
  async cuaToi(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Query(new ZodValidationPipe(cuaToiQuerySchema)) query: CuaToiQuery,
  ) {
    return { success: true as const, data: await this.service.cuaToi(actor(user), query) };
  }

  @Get("bai/:id/ban-cua-toi")
  @Roles("student", "trainer", "mentor", "academic_admin", "super_admin")
  async banCuaToi(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param(new ZodValidationPipe(idParamSchema)) params: { id: string },
  ) {
    return { success: true as const, data: await this.service.banCuaToi(actor(user), params.id) };
  }

  @Post("bai/:id/anh")
  @Roles("student", "trainer", "mentor", "academic_admin", "super_admin")
  async xinUrlAnh(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param(new ZodValidationPipe(idParamSchema)) params: { id: string },
    @Body(new ZodValidationPipe(taoAnhBodySchema)) body: TaoAnhBody,
  ) {
    return { success: true as const, data: await this.service.xinUrlAnh(actor(user), params.id, body) };
  }

  @Post("bai/:id/anh/:anhId/xong")
  @HttpCode(200)
  @Roles("student", "trainer", "mentor", "academic_admin", "super_admin")
  async xacNhanAnh(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param(new ZodValidationPipe(baiAnhParamSchema)) params: { id: string; anhId: string },
  ) {
    return { success: true as const, data: await this.service.xacNhanAnh(actor(user), params.id, params.anhId) };
  }
}
