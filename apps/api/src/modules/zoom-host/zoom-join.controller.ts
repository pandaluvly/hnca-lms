import { Controller, Get, Header, HttpCode, HttpStatus, Param, Post, UseGuards } from "@nestjs/common";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { cohortSessionIdParamSchema, type CohortSessionIdParam } from "../cohorts/dto/cohort-session-id.param";
import { ZoomJoinService, type CohostCandidatesDto, type JoinTokenDto, type StaffJoinTokenDto } from "./zoom-join.service";

interface SuccessEnvelope<T> {
  success: true;
  data: T;
}

function requireUser(user: ResolvedWebUser | undefined): ResolvedWebUser {
  if (!user) throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
  return user;
}

/**
 * Vào phòng Zoom bằng trang web `/zoom/hoc.html` (`.ai/DC-zoom-t6-vao-hoc-web.md`). Mọi route: đăng nhập, role, rồi
 * `ZoomJoinService` kiểm quyền với ĐÚNG buổi trong câu SQL/phân công. Phản hồi chứa `tk`, chữ ký và mật khẩu phòng
 * nên `no-store`. Các route là POST có đăng nhập: bot xem trước link chỉ GET được trang tĩnh, không gọi các route này.
 */
@Controller()
@UseGuards(AuthGuard, RbacGuard)
export class ZoomJoinController {
  constructor(private readonly zoomJoinService: ZoomJoinService) {}

  @Post("me/cohort-sessions/:id/join-token")
  @Roles("student")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "no-store")
  async learnerJoinToken(
    @Param(new ZodValidationPipe(cohortSessionIdParamSchema)) params: CohortSessionIdParam,
    @CurrentUser() user: ResolvedWebUser | undefined,
  ): Promise<SuccessEnvelope<JoinTokenDto>> {
    const actor = requireUser(user);
    return { success: true, data: await this.zoomJoinService.issueLearnerJoinToken(BigInt(actor.userId), BigInt(params.id), new Date()) };
  }

  @Post("cohort-sessions/:id/staff-join-token")
  @Roles("trainer", "mentor", "academic_admin", "super_admin")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "no-store")
  async staffJoinToken(
    @Param(new ZodValidationPipe(cohortSessionIdParamSchema)) params: CohortSessionIdParam,
    @CurrentUser() user: ResolvedWebUser | undefined,
  ): Promise<SuccessEnvelope<StaffJoinTokenDto>> {
    return { success: true, data: await this.zoomJoinService.issueStaffJoinToken(BigInt(params.id), requireUser(user), new Date()) };
  }

  @Get("cohort-sessions/:id/cohost-candidates")
  @Roles("trainer", "mentor", "academic_admin", "super_admin")
  @Header("Cache-Control", "no-store")
  async cohostCandidates(
    @Param(new ZodValidationPipe(cohortSessionIdParamSchema)) params: CohortSessionIdParam,
    @CurrentUser() user: ResolvedWebUser | undefined,
  ): Promise<SuccessEnvelope<CohostCandidatesDto>> {
    return { success: true, data: await this.zoomJoinService.getCohostCandidates(BigInt(params.id), requireUser(user), new Date()) };
  }
}
