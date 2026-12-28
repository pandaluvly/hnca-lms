import { Body, Controller, Header, HttpCode, HttpStatus, Post, UseGuards } from "@nestjs/common";
import { ZaloServiceKeyGuard } from "../../common/guards/zalo-service-key.guard";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { UsersService } from "../users/users.service";
import { zaloVideoCatOkBodySchema, type ZaloVideoCatOkBody } from "../zoom-recording/video-cat.dto";
import { VideoCatService, type ZaloVideoCatOkDto } from "../zoom-recording/video-cat.service";

/**
 * zalo-bot gọi khi tin chữ chuẩn hoá thành "ok" (`.ai/DR-cat-dau-cuoi-video-buoi-hoc.md` §5.3), TRƯỚC nhánh hỏi Bé Thông.
 * Người gửi chưa liên kết, không có vai quản trị, hoặc không có buổi chờ đúng chat này ⇒ `khong_ap_dung` (bot chuyển tin
 * cho Bé Thông như thường). Quyền kiểm ở server (tài khoản liên kết + vai + tin xin duyệt đã gửi tới chat này).
 */
@Controller("channels/zalo/video-cat")
@UseGuards(ZaloServiceKeyGuard)
export class ZaloChannelVideoCatController {
  constructor(
    private readonly usersService: UsersService,
    private readonly videoCatService: VideoCatService,
  ) {}

  @Post("ok")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "private, no-store")
  async ok(@Body(new ZodValidationPipe(zaloVideoCatOkBodySchema)) body: ZaloVideoCatOkBody): Promise<{ success: true; data: ZaloVideoCatOkDto }> {
    const resolved = await this.usersService.resolveZaloActor(body.zalo_user_id);
    if (resolved.status !== "ok") return { success: true, data: { ket_qua: "khong_ap_dung" } };
    const data = await this.videoCatService.zaloOk({ userId: BigInt(resolved.actor.userId), roles: resolved.actor.roles }, body.zalo_user_id);
    return { success: true, data };
  }
}
