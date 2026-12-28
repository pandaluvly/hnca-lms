import { Controller, Get, Header, HttpCode, HttpStatus, Param, Post, UseGuards } from "@nestjs/common";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { cohortSessionIdParamSchema, type CohortSessionIdParam } from "../cohorts/dto/cohort-session-id.param";
import {
  ZoomHostService,
  type HostKeyDto,
  type HostStateDto,
  type HostTokenDto,
  type PresenceDto,
} from "./zoom-host.service";

interface SuccessEnvelope<T> {
  success: true;
  data: T;
}

function requireUser(user: ResolvedWebUser | undefined): ResolvedWebUser {
  if (!user) throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
  return user;
}

/**
 * Giảng viên làm host một buổi Zoom (`.ai/DC-zoom-buoc-1.md` QĐ6/QĐ7). Mọi route: đăng nhập, role staff, rồi
 * `ZoomHostService` kiểm người gọi là staff của ĐÚNG buổi (`session_staff`) hoặc admin. Học viên không có role
 * staff nên bị `RbacGuard` chặn 403.
 */
@Controller("cohort-sessions")
@UseGuards(AuthGuard, RbacGuard)
@Roles("trainer", "mentor", "academic_admin", "super_admin")
export class ZoomHostController {
  constructor(private readonly zoomHostService: ZoomHostService) {}

  /** ZAK, mật khẩu phòng và chữ ký SDK: bí mật ngắn hạn, không được cache ở bất kỳ tầng nào. */
  @Post(":id/host-token")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "no-store")
  async hostToken(
    @Param(new ZodValidationPipe(cohortSessionIdParamSchema)) params: CohortSessionIdParam,
    @CurrentUser() user: ResolvedWebUser | undefined,
  ): Promise<SuccessEnvelope<HostTokenDto>> {
    return { success: true, data: await this.zoomHostService.issueHostToken(BigInt(params.id), requireUser(user), new Date()) };
  }

  @Get(":id/host-key")
  @Header("Cache-Control", "no-store")
  async hostKey(
    @Param(new ZodValidationPipe(cohortSessionIdParamSchema)) params: CohortSessionIdParam,
    @CurrentUser() user: ResolvedWebUser | undefined,
  ): Promise<SuccessEnvelope<HostKeyDto>> {
    return { success: true, data: await this.zoomHostService.getHostKey(BigInt(params.id), requireUser(user), new Date()) };
  }

  @Get(":id/host-state")
  @Header("Cache-Control", "no-store")
  async hostState(
    @Param(new ZodValidationPipe(cohortSessionIdParamSchema)) params: CohortSessionIdParam,
    @CurrentUser() user: ResolvedWebUser | undefined,
  ): Promise<SuccessEnvelope<HostStateDto>> {
    return { success: true, data: await this.zoomHostService.getHostState(BigInt(params.id), requireUser(user)) };
  }

  @Get(":id/presence")
  @Header("Cache-Control", "no-store")
  async presence(
    @Param(new ZodValidationPipe(cohortSessionIdParamSchema)) params: CohortSessionIdParam,
    @CurrentUser() user: ResolvedWebUser | undefined,
  ): Promise<SuccessEnvelope<PresenceDto>> {
    return { success: true, data: await this.zoomHostService.getPresence(BigInt(params.id), requireUser(user)) };
  }
}
