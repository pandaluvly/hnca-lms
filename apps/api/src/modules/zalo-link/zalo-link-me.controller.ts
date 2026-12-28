import { Controller, Delete, Get, Header, HttpCode, HttpStatus, UseGuards } from "@nestjs/common";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { ZaloLinkService } from "./zalo-link.service";

interface SuccessEnvelope<T> {
  success: true;
  data: T;
}

interface MyZaloLinkDto {
  zalo_user_id: string;
  linked_at: string;
  linked_via: string;
}

/**
 * `/v1/me/zalo-link` — DC-zalo-T1b §"Quyết định thiết kế" mục 7. KHÔNG `@Roles(...)`: mọi vai có
 * session đều tự quản được liên kết Zalo của chính mình (cùng luật `PATCH /v1/me` cho SĐT — số
 * điện thoại/Zalo thuộc về NGƯỜI, không thuộc về vai trò). `userId` LUÔN đến từ session
 * (`@CurrentUser()`); không route nào ở đây nhận tham số `id` — không có bề mặt để gỡ nhầm liên
 * kết của người khác.
 */
@Controller("me/zalo-link")
@UseGuards(AuthGuard, RbacGuard)
export class ZaloLinkMeController {
  constructor(private readonly zaloLinkService: ZaloLinkService) {}

  @Get()
  @Header("Cache-Control", "private, no-store")
  async getMine(@CurrentUser() user: ResolvedWebUser | undefined): Promise<SuccessEnvelope<MyZaloLinkDto | null>> {
    if (!user) {
      throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
    }
    const link = await this.zaloLinkService.getMyActiveLink(BigInt(user.userId));
    return {
      success: true,
      data: link
        ? { zalo_user_id: link.zaloUserId, linked_at: link.linkedAt.toISOString(), linked_via: link.linkedVia }
        : null,
    };
  }

  @Delete()
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "private, no-store")
  async unlinkMine(@CurrentUser() user: ResolvedWebUser | undefined): Promise<SuccessEnvelope<{ unlinked: true }>> {
    if (!user) {
      throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
    }
    await this.zaloLinkService.unlinkSelf(BigInt(user.userId));
    return { success: true, data: { unlinked: true } };
  }
}
