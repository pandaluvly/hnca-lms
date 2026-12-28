import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import type { Request } from "express";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { buildWebAuditContext } from "../audit/audit-context.util";
import { CurriculumService } from "./curriculum.service";
import type {
  CurriculumVersionResponseDto,
  LessonResponseDto,
} from "./curriculum.types";
import {
  cloneCurriculumVersionBodySchema,
  type CloneCurriculumVersionBody,
} from "./dto/clone-curriculum-version.dto";
import {
  createCurriculumVersionBodySchema,
  type CreateCurriculumVersionBody,
} from "./dto/create-curriculum-version.dto";
import {
  createLessonBodySchema,
  type CreateLessonBody,
} from "./dto/create-lesson.dto";
import {
  curriculumVersionIdParamSchema,
  type CurriculumVersionIdParam,
} from "./dto/curriculum-version-id.param";

interface SuccessEnvelope<T> {
  success: true;
  data: T;
}

/**
 * Phòng vệ kiểu, KHÔNG phải luồng nghiệp vụ thật: cả hai route dưới đây đi
 * qua `AuthGuard` (không `@Public()`) nên `req.user` LUÔN được set trước khi
 * tới handler. Nhánh này chỉ để thoả kiểu `ResolvedWebUser | undefined` của
 * `@CurrentUser` mà không dùng non-null assertion — cùng pattern đã có ở
 * `cohort-sessions.controller.ts`.
 *
 * Quan trọng với audit: nếu vì lý do nào đó actor thiếu, phải TỪ CHỐI command
 * chứ không ghi audit `actor_id = null` (null trong §7.3 chỉ dành cho actor
 * hệ thống cron/worker — ghi null cho một hành động Web sẽ là bằng chứng sai).
 */
function requireActor(user: ResolvedWebUser | undefined): ResolvedWebUser {
  if (!user) {
    throw new HncaException({
      code: "UNAUTHORIZED",
      message: "Missing authenticated actor.",
    });
  }
  return user;
}

/**
 * `CurriculumModule` command surface trên route gốc `curriculum-versions` —
 * `:id/publish` và `:id/clone` (SPEC-api §14), cộng hai lệnh khai sinh thêm ở
 * SPEC-web §8 v4.11: `POST /v1/curriculum-versions` (lệnh 2) và
 * `POST /v1/curriculum-versions/:id/lessons` (lệnh 3).
 *
 * Cả bốn yêu cầu Actor tối thiểu `academic_admin` (không phải `trainer`).
 * Hai lệnh v4.11 KHÔNG nhận `@CurrentUser`: §7.3 SPEC-security không liệt kê
 * chúng trong nhóm phải ghi audit, nên không có chỗ nào cần actor id.
 */
@Controller("curriculum-versions")
@UseGuards(AuthGuard, RbacGuard)
export class CurriculumController {
  constructor(private readonly curriculumService: CurriculumService) {}

  /**
   * Lệnh 2. Đặt TRƯỚC `:id/publish` không quan trọng về routing (path khác
   * hẳn), nhưng giữ thứ tự "tạo → chuyển trạng thái" cho dễ đọc.
   */
  @Post()
  @Roles("academic_admin")
  @HttpCode(HttpStatus.CREATED)
  async createVersion(
    @Body(new ZodValidationPipe(createCurriculumVersionBodySchema))
    body: CreateCurriculumVersionBody,
  ): Promise<SuccessEnvelope<CurriculumVersionResponseDto>> {
    const data = await this.curriculumService.createCurriculumVersion(body);
    return { success: true, data };
  }

  /** Lệnh 3 — version phải còn `draft` (INV-002), kiểm ở Service. */
  @Post(":id/lessons")
  @Roles("academic_admin")
  @HttpCode(HttpStatus.CREATED)
  async createLesson(
    @Param(new ZodValidationPipe(curriculumVersionIdParamSchema))
    params: CurriculumVersionIdParam,
    @Body(new ZodValidationPipe(createLessonBodySchema))
    body: CreateLessonBody,
  ): Promise<SuccessEnvelope<LessonResponseDto>> {
    const data = await this.curriculumService.createLesson(
      BigInt(params.id),
      body,
    );
    return { success: true, data };
  }

  @Post(":id/publish")
  @Roles("academic_admin")
  @HttpCode(HttpStatus.OK)
  async publish(
    @Param(new ZodValidationPipe(curriculumVersionIdParamSchema))
    params: CurriculumVersionIdParam,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ): Promise<SuccessEnvelope<CurriculumVersionResponseDto>> {
    const data = await this.curriculumService.publishVersion(
      BigInt(params.id),
      buildWebAuditContext(requireActor(user), req),
      req.correlationId,
    );
    return { success: true, data };
  }

  @Post(":id/clone")
  @Roles("academic_admin")
  @HttpCode(HttpStatus.CREATED)
  async clone(
    @Param(new ZodValidationPipe(curriculumVersionIdParamSchema))
    params: CurriculumVersionIdParam,
    @Body(new ZodValidationPipe(cloneCurriculumVersionBodySchema))
    body: CloneCurriculumVersionBody,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ): Promise<SuccessEnvelope<CurriculumVersionResponseDto>> {
    const data = await this.curriculumService.cloneVersion(
      BigInt(params.id),
      body,
      buildWebAuditContext(requireActor(user), req),
      req.correlationId,
    );
    return { success: true, data };
  }
}
