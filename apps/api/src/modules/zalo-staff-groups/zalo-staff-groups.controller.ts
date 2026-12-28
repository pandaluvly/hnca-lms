import { Controller, Delete, Get, Header, HttpCode, HttpStatus, Param, Post, UseGuards } from "@nestjs/common";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { ZaloStaffGroupsService } from "./zalo-staff-groups.service";

@Controller("admin/zalo-staff-groups")
@UseGuards(AuthGuard, RbacGuard)
@Roles("academic_admin", "super_admin")
export class ZaloStaffGroupsController {
  constructor(private readonly service: ZaloStaffGroupsService) {}

  @Get()
  @Header("Cache-Control", "private, no-store")
  async list() {
    const rows = await this.service.list();
    return { success: true, data: rows.map((row) => ({
      chat_id: row.chatId, last_seen: row.lastSeen.toISOString(), recent_sender_names: row.recentSenderNames,
      status: row.cohortTitle ? `cohort:${row.cohortTitle}` : row.isStaffGroup ? "staff" : "unassigned",
    })) };
  }

  @Post(":chatId")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "private, no-store")
  async add(@Param("chatId") chatId: string, @CurrentUser() user: ResolvedWebUser | undefined) {
    if (!user) throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
    await this.service.add(chatId, BigInt(user.userId));
    return { success: true, data: { chat_id: chatId } };
  }

  @Delete(":chatId")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "private, no-store")
  async remove(@Param("chatId") chatId: string, @CurrentUser() user: ResolvedWebUser | undefined) {
    if (!user) throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
    await this.service.remove(chatId, BigInt(user.userId));
    return { success: true, data: { chat_id: chatId } };
  }
}
