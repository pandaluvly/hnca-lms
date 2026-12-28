import { Body, Controller, Header, HttpCode, HttpStatus, Post, UseGuards } from "@nestjs/common";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { Public } from "../../common/decorators/public.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { ZaloLinkService } from "./zalo-link.service";
import { unlinkByTokenBodySchema, type UnlinkByTokenBody } from "./dto/unlink-by-token.dto";

interface SuccessEnvelope<T> {
  success: true;
  data: T;
}

/**
 * Bề mặt CÔNG KHAI của `ZaloLinkModule` — chỉ MỘT route, người bấm nút trong email KHÔNG có
 * phiên đăng nhập (DC-zalo-T1b §"Quyết định thiết kế" mục 4/5). `@UseGuards` cấp class giữ
 * nguyên (AuthGuard/RbacGuard) dù route duy nhất bên dưới `@Public()` — không có route thứ hai
 * nào trong controller này cần session.
 */
@Controller("zalo-links")
@UseGuards(AuthGuard, RbacGuard)
export class ZaloLinkPublicController {
  constructor(private readonly zaloLinkService: ZaloLinkService) {}

  /**
   * `POST /v1/zalo-links/unlink-by-token` — bề mặt xác thực MỚI, không phiên đăng nhập, chỉ token
   * ký HMAC trong email (DC-zalo-T1b §"Quyết định thiết kế" mục 4/5). `@Public()` bắt buộc vì
   * người bấm nút này CHƯA BAO GIỜ đăng nhập trên trình duyệt đó. POST (không GET) để máy quét
   * link tự động của hộp thư (thường mở GET, không mở POST) không gỡ nhầm liên kết.
   */
  @Public()
  @Post("unlink-by-token")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "private, no-store")
  async unlinkByToken(
    @Body(new ZodValidationPipe(unlinkByTokenBodySchema)) body: UnlinkByTokenBody,
  ): Promise<SuccessEnvelope<{ unlinked: true }>> {
    await this.zaloLinkService.unlinkByToken(body.token);
    return { success: true, data: { unlinked: true } };
  }
}
