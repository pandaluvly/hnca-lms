import { Body, Controller, Header, HttpCode, HttpStatus, Post, UseGuards } from "@nestjs/common";
import { ZaloServiceKeyGuard } from "../../common/guards/zalo-service-key.guard";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { ZaloLinkService } from "../zalo-link/zalo-link.service";
import type { ZaloBotLinkResponse } from "../zalo-link/zalo-link.types";
import { linkZaloByPhoneBodySchema, type LinkZaloByPhoneBody } from "./dto/link-zalo-by-phone.dto";

@Controller("channels/zalo/link")
@UseGuards(ZaloServiceKeyGuard)
export class ZaloChannelLinkController {
  constructor(private readonly zaloLinkService: ZaloLinkService) {}

  @Post("by-phone")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "private, no-store")
  async linkByPhone(
    @Body(new ZodValidationPipe(linkZaloByPhoneBodySchema)) body: LinkZaloByPhoneBody,
  ): Promise<{ success: true; data: ZaloBotLinkResponse }> {
    const result = await this.zaloLinkService.linkByPhoneFromBot(body.zalo_user_id, body.sdt, body.zalo_display_name);
    return { success: true, data: result };
  }
}
