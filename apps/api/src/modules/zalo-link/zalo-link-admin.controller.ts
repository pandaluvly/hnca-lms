import { Body, Controller, Get, Header, HttpCode, HttpStatus, Param, Post, Query, UseGuards } from "@nestjs/common";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { ZaloLinkService } from "./zalo-link.service";
import { zaloLinkIdParamSchema, type ZaloLinkIdParam } from "./dto/zalo-link-id.param";
import { zaloLinkRequestsQuerySchema, type ZaloLinkRequestsQuery } from "./dto/zalo-link-requests.query";
import {
  approveZaloLinkRequestBodySchema,
  type ApproveZaloLinkRequestBody,
} from "./dto/approve-zalo-link-request.dto";

interface SuccessEnvelope<T> {
  success: true;
  data: T;
}

interface ListEnvelope<T> {
  success: true;
  data: T[];
  next_cursor: null;
}

interface ZaloLinkRequestDto {
  id: number;
  zalo_user_id: string;
  sdt_khai: string;
  created_at: string;
  zalo_display_name_suggestion: string | null;
}

function requireUser(user: ResolvedWebUser | undefined): ResolvedWebUser {
  if (!user) {
    throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
  }
  return user;
}

/**
 * `/v1/admin/zalo-link-requests` — DC-zalo-T1b §"Quyết định thiết kế" mục 6, cổng vai khớp
 * `/quan-tri` (`academic_admin`/`super_admin`). Danh sách KHÔNG phân trang (không có route nào
 * khác trong T1b dùng cursor cho danh sách này) — `next_cursor: null` cố định, cùng khuôn mọi
 * `ListEnvelope` khác trong hệ thống chỉ có MỘT hình dạng.
 */
@Controller("admin/zalo-link-requests")
@UseGuards(AuthGuard, RbacGuard)
export class ZaloLinkAdminController {
  constructor(private readonly zaloLinkService: ZaloLinkService) {}

  @Get()
  @Roles("academic_admin", "super_admin")
  @Header("Cache-Control", "private, no-store")
  async list(
    @Query(new ZodValidationPipe(zaloLinkRequestsQuerySchema)) query: ZaloLinkRequestsQuery,
    @CurrentUser() user: ResolvedWebUser | undefined,
  ): Promise<ListEnvelope<ZaloLinkRequestDto>> {
    requireUser(user);
    const rows = await this.zaloLinkService.listRequestsByStatus(query.status);
    return {
      success: true,
      next_cursor: null,
      data: rows.map((r) => ({
        id: Number(r.id),
        zalo_user_id: r.zaloUserId,
        sdt_khai: r.sdtKhai,
        created_at: r.createdAt.toISOString(),
        zalo_display_name_suggestion: r.zaloDisplayNameSuggestion,
      })),
    };
  }

  /**
   * DC §"Quyết định thiết kế" mục 6 — approve đi qua CÙNG đường ghi với tự ghép
   * (`linked_via='staff'`, unique ở DB chặn trùng/đè, cùng emit email báo chính chủ).
   */
  @Post(":id/approve")
  @Roles("academic_admin", "super_admin")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "private, no-store")
  async approve(
    @Param(new ZodValidationPipe(zaloLinkIdParamSchema)) params: ZaloLinkIdParam,
    @Body(new ZodValidationPipe(approveZaloLinkRequestBodySchema)) body: ApproveZaloLinkRequestBody,
    @CurrentUser() user: ResolvedWebUser | undefined,
  ): Promise<SuccessEnvelope<{ link_id: number }>> {
    const actor = requireUser(user);
    const result = await this.zaloLinkService.staffApproveRequest(
      BigInt(params.id),
      BigInt(actor.userId),
      body.userId,
      body.zaloDisplayName,
    );
    return { success: true, data: { link_id: Number(result.linkId) } };
  }

  @Post(":id/reject")
  @Roles("academic_admin", "super_admin")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "private, no-store")
  async reject(
    @Param(new ZodValidationPipe(zaloLinkIdParamSchema)) params: ZaloLinkIdParam,
    @CurrentUser() user: ResolvedWebUser | undefined,
  ): Promise<SuccessEnvelope<{ id: number; status: "rejected" }>> {
    const actor = requireUser(user);
    await this.zaloLinkService.staffRejectRequest(BigInt(params.id), BigInt(actor.userId));
    return { success: true, data: { id: Number(params.id), status: "rejected" } };
  }
}

/** `/v1/admin/zalo-links/:id/unlink` — resource khác (`zalo_links`, không phải `zalo_link_requests`). */
@Controller("admin/zalo-links")
@UseGuards(AuthGuard, RbacGuard)
export class ZaloLinkAdminUnlinkController {
  constructor(private readonly zaloLinkService: ZaloLinkService) {}

  @Post(":id/unlink")
  @Roles("academic_admin", "super_admin")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "private, no-store")
  async unlink(
    @Param(new ZodValidationPipe(zaloLinkIdParamSchema)) params: ZaloLinkIdParam,
    @CurrentUser() user: ResolvedWebUser | undefined,
  ): Promise<SuccessEnvelope<{ unlinked: true }>> {
    requireUser(user);
    await this.zaloLinkService.staffUnlinkById(BigInt(params.id));
    return { success: true, data: { unlinked: true } };
  }
}
