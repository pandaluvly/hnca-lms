import { Body, Controller, Get, Header, HttpCode, HttpStatus, Param, Post, Query, Req, UseGuards } from "@nestjs/common";
import type { Request } from "express";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { decodeCursor, encodeCursor } from "../../common/utils/cursor.util";
import { buildWebAuditContext } from "../audit/audit-context.util";
import {
  resolveWebsiteOrderBodySchema,
  websiteOrderIdParamSchema,
  websiteOrdersListQuerySchema,
  type ResolveWebsiteOrderBody,
  type WebsiteOrderIdParam,
  type WebsiteOrdersListQuery,
} from "./dto/website-orders-admin.dto";
import {
  WebsiteOrdersAdminService,
  type WebsiteOrderCommandResult,
  type WebsiteOrderDetail,
  type WebsiteOrderListItem,
} from "./website-orders-admin.service";

function requireUser(user: ResolvedWebUser | undefined): ResolvedWebUser {
  if (!user) throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
  return user;
}

/**
 * `/v1/admin/website-orders` — staff console for orders from the partner website
 * (`.ai/DR-website-orders-needs-review.md` §3). Every route is `academic_admin`/`super_admin` only.
 */
@Controller("admin/website-orders")
@UseGuards(AuthGuard, RbacGuard)
@Roles("academic_admin", "super_admin")
export class WebsiteOrdersAdminController {
  constructor(private readonly service: WebsiteOrdersAdminService) {}

  @Get()
  @Header("Cache-Control", "private, no-store")
  async list(
    @Query(new ZodValidationPipe(websiteOrdersListQuerySchema)) query: WebsiteOrdersListQuery,
  ): Promise<{ success: true; next_cursor: string | null; data: WebsiteOrderListItem[] }> {
    const page = await this.service.list(
      query.trang_thai,
      query.limit,
      query.cursor === undefined ? null : decodeCursor(query.cursor).id,
    );
    return {
      success: true,
      next_cursor: page.nextCursor === null ? null : encodeCursor({ id: page.nextCursor }),
      data: page.rows,
    };
  }

  /** Number of `needs_review` orders, for the card on `/quan-tri`. */
  @Get("summary")
  @Header("Cache-Control", "private, no-store")
  async summary(): Promise<{ success: true; data: { needs_review: number } }> {
    return { success: true, data: { needs_review: await this.service.countNeedsReview() } };
  }

  @Get(":id")
  @Header("Cache-Control", "private, no-store")
  async detail(
    @Param(new ZodValidationPipe(websiteOrderIdParamSchema)) params: WebsiteOrderIdParam,
  ): Promise<{ success: true; data: WebsiteOrderDetail }> {
    return { success: true, data: await this.service.detail(BigInt(params.id)) };
  }

  @Post(":id/xu-ly-lai")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "private, no-store")
  async reprocess(
    @Param(new ZodValidationPipe(websiteOrderIdParamSchema)) params: WebsiteOrderIdParam,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ): Promise<{ success: true; data: WebsiteOrderCommandResult }> {
    const ctx = buildWebAuditContext(requireUser(user), req);
    return { success: true, data: await this.service.reprocess(BigInt(params.id), ctx, req.correlationId) };
  }

  @Post(":id/da-xu-ly")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "private, no-store")
  async resolve(
    @Param(new ZodValidationPipe(websiteOrderIdParamSchema)) params: WebsiteOrderIdParam,
    @Body(new ZodValidationPipe(resolveWebsiteOrderBodySchema)) body: ResolveWebsiteOrderBody,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ): Promise<{ success: true; data: WebsiteOrderCommandResult }> {
    const ctx = buildWebAuditContext(requireUser(user), req);
    return { success: true, data: await this.service.resolve(BigInt(params.id), body.ghi_chu, ctx) };
  }
}
