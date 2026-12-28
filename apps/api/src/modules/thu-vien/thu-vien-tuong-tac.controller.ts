import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Put, Query, Req, UseGuards } from "@nestjs/common";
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
  binhLuanQuerySchema,
  idParamSchema,
  suaBinhLuanBodySchema,
  taoBinhLuanBodySchema,
  type BinhLuanQuery,
  type SuaBinhLuanBody,
  type TaoBinhLuanBody,
} from "./thu-vien.dto";
import { ThuVienTuongTacService } from "./thu-vien-tuong-tac.service";

const MOI_VAI = ["student", "trainer", "mentor", "academic_admin", "super_admin"] as const;

function actor(user: ResolvedWebUser | undefined): ResolvedWebUser {
  if (!user) throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
  return user;
}

/** Thích, bình luận, theo dõi tác giả của mục Tài liệu. Vai vào route như phần đọc; quyền đọc Tài liệu chạy trong service. */
@Controller("thu-vien")
@UseGuards(AuthGuard, RbacGuard)
export class ThuVienTuongTacController {
  constructor(private readonly service: ThuVienTuongTacService) {}

  @Put("bai/:id/thich")
  @Roles(...MOI_VAI)
  async thich(@CurrentUser() user: ResolvedWebUser | undefined, @Param(new ZodValidationPipe(idParamSchema)) params: { id: string }) {
    return { success: true as const, data: await this.service.thich(actor(user), BigInt(params.id)) };
  }

  @Delete("bai/:id/thich")
  @Roles(...MOI_VAI)
  async boThich(@CurrentUser() user: ResolvedWebUser | undefined, @Param(new ZodValidationPipe(idParamSchema)) params: { id: string }) {
    return { success: true as const, data: await this.service.boThich(actor(user), BigInt(params.id)) };
  }

  @Put("tac-gia/:id/theo-doi")
  @Roles(...MOI_VAI)
  async theoDoi(@CurrentUser() user: ResolvedWebUser | undefined, @Param(new ZodValidationPipe(idParamSchema)) params: { id: string }) {
    return { success: true as const, data: await this.service.theoDoi(actor(user), BigInt(params.id)) };
  }

  @Delete("tac-gia/:id/theo-doi")
  @Roles(...MOI_VAI)
  async boTheoDoi(@CurrentUser() user: ResolvedWebUser | undefined, @Param(new ZodValidationPipe(idParamSchema)) params: { id: string }) {
    return { success: true as const, data: await this.service.boTheoDoi(actor(user), BigInt(params.id)) };
  }

  @Get("bai/:id/binh-luan")
  @Roles(...MOI_VAI)
  async listBinhLuan(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param(new ZodValidationPipe(idParamSchema)) params: { id: string },
    @Query(new ZodValidationPipe(binhLuanQuerySchema)) query: BinhLuanQuery,
  ) {
    const trang = await this.service.listBinhLuan(actor(user), BigInt(params.id), query.cursor);
    return { success: true as const, next_cursor: trang.next_cursor, data: trang.items };
  }

  @Post("bai/:id/binh-luan")
  @Roles(...MOI_VAI)
  @HttpCode(HttpStatus.CREATED)
  async taoBinhLuan(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param(new ZodValidationPipe(idParamSchema)) params: { id: string },
    @Body(new ZodValidationPipe(taoBinhLuanBodySchema)) body: TaoBinhLuanBody,
  ) {
    return { success: true as const, data: await this.service.taoBinhLuan(actor(user), BigInt(params.id), body) };
  }

  @Patch("binh-luan/:id")
  @Roles(...MOI_VAI)
  async suaBinhLuan(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param(new ZodValidationPipe(idParamSchema)) params: { id: string },
    @Body(new ZodValidationPipe(suaBinhLuanBodySchema)) body: SuaBinhLuanBody,
  ) {
    return { success: true as const, data: await this.service.suaBinhLuan(actor(user), BigInt(params.id), body) };
  }

  @Delete("binh-luan/:id")
  @Roles(...MOI_VAI)
  async xoaBinhLuan(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param(new ZodValidationPipe(idParamSchema)) params: { id: string },
    @Req() req: Request,
  ) {
    const resolved = actor(user);
    return { success: true as const, data: await this.service.xoaBinhLuan(resolved, BigInt(params.id), buildWebAuditContext(resolved, req)) };
  }
}
