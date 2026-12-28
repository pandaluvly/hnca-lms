import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Patch,
  Put,
  Req,
  UseGuards,
} from "@nestjs/common";
import type { Request } from "express";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { CohortScope } from "../../common/decorators/cohort-scope.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { CohortResourceGuard } from "../../common/guards/cohort-resource.guard";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { buildWebAuditContext } from "../audit/audit-context.util";
import { CohortsService } from "./cohorts.service";
import { EnrollmentService } from "../enrollment/enrollment.service";
import type {
  CohortResponseDto,
  CreatedCohortResponseDto,
  CreatedCohortSessionResponseDto,
  ProvisionTelegramContextInput,
  ProvisionTelegramContextResult,
  AssignTrainerResult,
  CohortStaffDefaultsDto,
  CohortStaffRosterDto,
  CohortStaffCandidateDto,
} from "./cohorts.types";
import {
  createCohortBodySchema,
  type CreateCohortBody,
} from "./dto/create-cohort.dto";
import {
  createCohortSessionsBodySchema,
  type CreateCohortSessionsBody,
} from "./dto/create-cohort-sessions.dto";
import {
  cohortIdParamSchema,
  type CohortIdParam,
} from "./dto/cohort-id.param";
import {
  provisionTelegramContextBodySchema,
  type ProvisionTelegramContextBody,
} from "./dto/provision-telegram-context.dto";
import {
  assignTrainerBodySchema,
  type AssignTrainerBody,
} from "./dto/assign-trainer.dto";
import {
  cohortCurriculumAccessParamSchema,
  grantCohortCurriculumAccessBodySchema,
  type CohortCurriculumAccessParam,
  type GrantCohortCurriculumAccessBody,
} from "./dto/grant-cohort-curriculum-access.dto";
import {
  manualLessonCompletionParamSchema,
  type ManualLessonCompletionParams,
} from "./dto/manual-lesson-completion.dto";
import type { ManualLessonCompletionResponseDto } from "../enrollment/enrollment.types";
import { setZaloGroupInviteUrlBodySchema, type SetZaloGroupInviteUrlBody } from "./dto/set-zalo-group-invite-url.dto";
import { returnCohortToDraftBodySchema, type ReturnCohortToDraftBody } from "./dto/return-cohort-to-draft.dto";
import { setHoiBeThongBodySchema, type SetHoiBeThongBody } from "./dto/set-hoi-be-thong.dto";
import { setZoomAutoBodySchema, type SetZoomAutoBody } from "./dto/set-zoom-auto.dto";
import {
  setCohortStaffDefaultsBodySchema,
  type SetCohortStaffDefaultsBody,
} from "./dto/set-cohort-staff-defaults.dto";
import { removeCohortStaffParamSchema, type RemoveCohortStaffParams } from "./dto/remove-cohort-staff.dto";

interface SuccessEnvelope<T> {
  success: true;
  data: T;
}

/**
 * `CohortsModule` command surface, phần `/v1/cohorts/*` — SPEC-api §14 (dòng
 * `POST /v1/cohorts/:id/open-enrollment`) cộng hai lệnh khai sinh thêm ở
 * SPEC-web §8 v4.11: `POST /v1/cohorts` (lệnh 5) và
 * `POST /v1/cohorts/:id/sessions` (lệnh 6). Actor tối thiểu `academic_admin`.
 *
 * `POST /v1/cohorts` không nhận `@CurrentUser`: §7.3 SPEC-security không liệt kê
 * nó trong nhóm phải ghi audit. Tạo buổi nhận actor để lưu `assigned_by` khi
 * default nhân sự của lớp được áp dụng.
 * `POST /v1/cohort-sessions/:id/reschedule` nằm ở controller riêng
 * (`CohortSessionsController`) vì khác prefix route (`cohort-sessions`, không
 * phải `cohorts`).
 */
@Controller("cohorts")
@UseGuards(AuthGuard, RbacGuard)
export class CohortsController {
  constructor(
    private readonly cohortsService: CohortsService,
    private readonly enrollmentService: EnrollmentService,
  ) {}

  @Post(":cohortId/lessons/:lessonId/progress/:enrollmentId/complete")
  @Roles("trainer", "academic_admin", "super_admin")
  @CohortScope({ param: "cohortId", audience: "staff" })
  @UseGuards(CohortResourceGuard)
  @HttpCode(HttpStatus.OK)
  async completeManualLessonProgress(
    @Param(new ZodValidationPipe(manualLessonCompletionParamSchema))
    params: ManualLessonCompletionParams,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ): Promise<SuccessEnvelope<ManualLessonCompletionResponseDto>> {
    if (!user) {
      throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
    }
    const data = await this.enrollmentService.completeManualLessonProgress(
      BigInt(params.cohortId),
      BigInt(params.lessonId),
      BigInt(params.enrollmentId),
      BigInt(user.userId),
      user.roles.includes("academic_admin") || user.roles.includes("super_admin"),
      buildWebAuditContext(user, req),
    );
    return { success: true, data };
  }

  @Patch(":id/zalo-group-invite-url")
  @Roles("academic_admin", "super_admin")
  async setZaloGroupInviteUrl(
    @Param(new ZodValidationPipe(cohortIdParamSchema)) params: CohortIdParam,
    @Body(new ZodValidationPipe(setZaloGroupInviteUrlBodySchema, "UNPROCESSABLE_ENTITY")) body: SetZaloGroupInviteUrlBody,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ): Promise<SuccessEnvelope<{ zalo_group_invite_url: string | null }>> {
    if (!user) throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
    return { success: true, data: await this.cohortsService.setZaloGroupInviteUrl(BigInt(params.id), body.zalo_group_invite_url, buildWebAuditContext(user, req)) };
  }

  /** Bật/tắt việc học viên của lớp hỏi Bé Thông — `.ai/DC-co-hoi-be-thong-va-han-nop-bai.md` QĐ5. */
  @Patch(":id/hoi-be-thong")
  @Roles("academic_admin", "super_admin")
  async setHoiBeThong(
    @Param(new ZodValidationPipe(cohortIdParamSchema)) params: CohortIdParam,
    @Body(new ZodValidationPipe(setHoiBeThongBodySchema)) body: SetHoiBeThongBody,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ): Promise<SuccessEnvelope<{ cho_phep_hoi_be_thong: boolean }>> {
    if (!user) throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
    return { success: true, data: await this.cohortsService.setHoiBeThong(BigInt(params.id), body.cho_phep_hoi_be_thong, buildWebAuditContext(user, req)) };
  }

  /** Bật/tắt Zoom tự động của lớp — `.ai/DC-zoom-buoc-1.md` QĐ10. Bật có thể trả `409 ZOOM_LICENSE_CONFLICT`. */
  @Patch(":id/zoom-auto")
  @Roles("academic_admin", "super_admin")
  async setZoomAuto(
    @Param(new ZodValidationPipe(cohortIdParamSchema)) params: CohortIdParam,
    @Body(new ZodValidationPipe(setZoomAutoBodySchema)) body: SetZoomAutoBody,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ): Promise<SuccessEnvelope<{ zoom_auto: boolean }>> {
    if (!user) throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
    return { success: true, data: await this.cohortsService.setZoomAuto(BigInt(params.id), body.zoom_auto, buildWebAuditContext(user, req)) };
  }

  @Post(":id/curriculum-access")
  @Roles("academic_admin")
  @HttpCode(HttpStatus.CREATED)
  async grantCurriculumAccess(
    @Param(new ZodValidationPipe(cohortIdParamSchema)) params: CohortIdParam,
    @Body(new ZodValidationPipe(grantCohortCurriculumAccessBodySchema))
    body: GrantCohortCurriculumAccessBody,
    @CurrentUser() user: ResolvedWebUser | undefined,
  ): Promise<SuccessEnvelope<{ created: boolean }>> {
    if (!user) {
      throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
    }
    const data = await this.cohortsService.grantCurriculumAccess(
      BigInt(params.id),
      BigInt(body.curriculumVersionId),
      BigInt(user.userId),
      "web",
    );
    return { success: true, data };
  }

  @Delete(":id/curriculum-access/:curriculumVersionId")
  @Roles("academic_admin")
  @HttpCode(HttpStatus.OK)
  async revokeCurriculumAccess(
    @Param(new ZodValidationPipe(cohortCurriculumAccessParamSchema))
    params: CohortCurriculumAccessParam,
    @CurrentUser() user: ResolvedWebUser | undefined,
  ): Promise<SuccessEnvelope<{ revoked: boolean }>> {
    if (!user) {
      throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
    }
    const data = await this.cohortsService.revokeCurriculumAccess(
      BigInt(params.id),
      BigInt(params.curriculumVersionId),
      BigInt(user.userId),
      "web",
    );
    return { success: true, data };
  }

  /** Lệnh 5 — luôn tạo `draft`; mở tuyển sinh đi qua `:id/open-enrollment`. */
  @Post()
  @Roles("academic_admin")
  @HttpCode(HttpStatus.CREATED)
  async create(
    @Body(new ZodValidationPipe(createCohortBodySchema))
    body: CreateCohortBody,
  ): Promise<SuccessEnvelope<CreatedCohortResponseDto>> {
    const data = await this.cohortsService.createCohort(body);
    return { success: true, data };
  }

  /** Lệnh 6 — nhận mảng, ghi trong MỘT transaction (§8: ghi nửa vời ⇒ lịch sai). */
  @Post(":id/sessions")
  @Roles("academic_admin")
  @HttpCode(HttpStatus.CREATED)
  async createSessions(
    @Param(new ZodValidationPipe(cohortIdParamSchema))
    params: CohortIdParam,
    @Body(new ZodValidationPipe(createCohortSessionsBodySchema))
    body: CreateCohortSessionsBody,
    @CurrentUser() user: ResolvedWebUser,
  ): Promise<SuccessEnvelope<CreatedCohortSessionResponseDto[]>> {
    const data = await this.cohortsService.createSessions(
      BigInt(params.id),
      BigInt(user.userId),
      body,
    );
    return { success: true, data };
  }

  @Post(":id/trainers")
  @Roles("academic_admin", "super_admin")
  @HttpCode(HttpStatus.CREATED)
  async assignTrainer(
    @Param(new ZodValidationPipe(cohortIdParamSchema))
    params: CohortIdParam,
    @Body(new ZodValidationPipe(assignTrainerBodySchema))
    body: AssignTrainerBody,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ): Promise<SuccessEnvelope<AssignTrainerResult>> {
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Missing authenticated actor.",
      });
    }

    const data = await this.cohortsService.assignTrainer(
      BigInt(params.id),
      body.trainer_id,
      body.role,
      buildWebAuditContext(user, req),
    );
    return { success: true, data };
  }

  @Get(":id/staff")
  @Roles("trainer", "mentor", "academic_admin", "super_admin")
  @CohortScope({ param: "id", audience: "staff" })
  @UseGuards(CohortResourceGuard)
  async listStaffRoster(
    @Param(new ZodValidationPipe(cohortIdParamSchema)) params: CohortIdParam,
    @CurrentUser() user: ResolvedWebUser | undefined,
  ): Promise<SuccessEnvelope<CohortStaffRosterDto[]>> {
    if (!user) throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
    const isAdminBypass = user.roles.includes("academic_admin") || user.roles.includes("super_admin");
    return { success: true, data: await this.cohortsService.listCohortStaffRoster(BigInt(params.id), BigInt(user.userId), isAdminBypass) };
  }

  @Get(":id/staff/candidates")
  @Roles("academic_admin", "super_admin")
  async listStaffCandidates(
    @Param(new ZodValidationPipe(cohortIdParamSchema)) params: CohortIdParam,
  ): Promise<SuccessEnvelope<CohortStaffCandidateDto[]>> {
    return { success: true, data: await this.cohortsService.listCohortStaffCandidates(BigInt(params.id)) };
  }

  @Delete(":id/trainers/:trainerId")
  @Roles("academic_admin", "super_admin")
  @HttpCode(HttpStatus.OK)
  async removeTrainer(
    @Param(new ZodValidationPipe(removeCohortStaffParamSchema)) params: RemoveCohortStaffParams,
  ): Promise<SuccessEnvelope<{ removed: boolean }>> {
    return { success: true, data: await this.cohortsService.removeTrainerFromCohort(BigInt(params.id), BigInt(params.trainerId)) };
  }

  @Get(":id/staffing-defaults")
  @Roles("trainer", "mentor", "academic_admin", "super_admin")
  @CohortScope({ param: "id", audience: "staff" })
  @UseGuards(CohortResourceGuard)
  async getStaffingDefaults(
    @Param(new ZodValidationPipe(cohortIdParamSchema)) params: CohortIdParam,
    @CurrentUser() user: ResolvedWebUser | undefined,
  ): Promise<SuccessEnvelope<CohortStaffDefaultsDto>> {
    if (!user) throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
    const isAdminBypass = user.roles.includes("academic_admin") || user.roles.includes("super_admin");
    return {
      success: true,
      data: await this.cohortsService.getCohortStaffDefaults(BigInt(params.id), BigInt(user.userId), isAdminBypass),
    };
  }

  @Put(":id/staffing-defaults")
  @Roles("academic_admin", "super_admin")
  async setStaffingDefaults(
    @Param(new ZodValidationPipe(cohortIdParamSchema)) params: CohortIdParam,
    @Body(new ZodValidationPipe(setCohortStaffDefaultsBodySchema)) body: SetCohortStaffDefaultsBody,
    @CurrentUser() user: ResolvedWebUser | undefined,
  ): Promise<SuccessEnvelope<CohortStaffDefaultsDto>> {
    if (!user) throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
    return {
      success: true,
      data: await this.cohortsService.setCohortStaffDefaults(BigInt(params.id), BigInt(user.userId), {
        leadId: body.lead_id === null ? null : BigInt(body.lead_id),
        assistantId: body.assistant_id === null ? null : BigInt(body.assistant_id),
        technicianId: body.technician_id === null ? null : BigInt(body.technician_id),
      }),
    };
  }

  @Post(":id/staffing-defaults/apply")
  @Roles("academic_admin", "super_admin")
  @HttpCode(HttpStatus.OK)
  async applyStaffingDefaults(
    @Param(new ZodValidationPipe(cohortIdParamSchema)) params: CohortIdParam,
    @CurrentUser() user: ResolvedWebUser | undefined,
  ): Promise<SuccessEnvelope<{ applied: number }>> {
    if (!user) throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
    return {
      success: true,
      data: await this.cohortsService.applyCohortStaffDefaults(BigInt(params.id), BigInt(user.userId)),
    };
  }

  @Post(":id/open-enrollment")
  @Roles("academic_admin")
  @HttpCode(HttpStatus.OK)
  async openEnrollment(
    @Param(new ZodValidationPipe(cohortIdParamSchema))
    params: CohortIdParam,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ): Promise<SuccessEnvelope<CohortResponseDto>> {
    // Phòng vệ kiểu: route đi qua `AuthGuard` (không `@Public()`) nên
    // `req.user` LUÔN được set trước khi tới đây — cùng pattern
    // `CohortSessionsController`/`EnrollmentsController`, không phải nhánh
    // nghiệp vụ thật. Quan trọng với audit: actor thiếu -> TỪ CHỐI command,
    // không ghi `actor_id = null` (§7.3: null chỉ dành cho actor hệ thống).
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Missing authenticated actor.",
      });
    }

    const data = await this.cohortsService.openEnrollment(
      BigInt(params.id),
      buildWebAuditContext(user, req),
      req.correlationId,
    );
    return { success: true, data };
  }

  @Post(":id/return-to-draft")
  @Roles("academic_admin")
  @HttpCode(HttpStatus.OK)
  async returnToDraft(
    @Param(new ZodValidationPipe(cohortIdParamSchema))
    params: CohortIdParam,
    @Body(new ZodValidationPipe(returnCohortToDraftBodySchema))
    body: ReturnCohortToDraftBody,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ): Promise<SuccessEnvelope<CohortResponseDto>> {
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Missing authenticated actor.",
      });
    }

    const data = await this.cohortsService.returnToDraft(
      BigInt(params.id),
      { reason: body.reason },
      buildWebAuditContext(user, req),
    );
    return { success: true, data };
  }

  /**
   * `POST /v1/cohorts/:id/telegram-contexts` — SPEC-web v4.10 §8 / 04. SPEC-
   * api-v2.5.md v2.6 §14 (Việc 4). Route mỏng: chỉ dispatch theo
   * `body.contextType` sang 1 trong 2 hàm `CohortsService` riêng (Panda chốt
   * qua AskUserQuestion, xem `.ai/PLAN-telegram-contexts-write-path.md §2`) —
   * KHÔNG tự quyết định business rule ở tầng Controller.
   */
  @Post(":id/telegram-contexts")
  @Roles("academic_admin")
  @HttpCode(HttpStatus.OK)
  async provisionTelegramContext(
    @Param(new ZodValidationPipe(cohortIdParamSchema))
    params: CohortIdParam,
    @Body(new ZodValidationPipe(provisionTelegramContextBodySchema))
    body: ProvisionTelegramContextBody,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ): Promise<SuccessEnvelope<ProvisionTelegramContextResult>> {
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Missing authenticated actor.",
      });
    }

    const cohortId = BigInt(params.id);
    const auditContext = buildWebAuditContext(user, req);
    const input: ProvisionTelegramContextInput = {
      telegramChatId: BigInt(body.telegramChatId),
      messageThreadId: BigInt(body.messageThreadId),
      title: body.title ?? null,
      replaceExisting: body.replaceExisting,
    };

    const data =
      body.contextType === "cohort_group"
        ? await this.cohortsService.provisionCohortGroupContext(
            cohortId,
            input,
            auditContext,
            req.correlationId,
          )
        : await this.cohortsService.provisionStaffOperationsContext(
            cohortId,
            input,
            auditContext,
            req.correlationId,
          );
    return { success: true, data };
  }
}
