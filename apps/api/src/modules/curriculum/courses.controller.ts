import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from "@nestjs/common";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { Roles } from "../../common/decorators/roles.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { CurriculumService } from "./curriculum.service";
import type { CourseResponseDto } from "./curriculum.types";
import {
  createCourseBodySchema,
  type CreateCourseBody,
} from "./dto/create-course.dto";

interface SuccessEnvelope<T> {
  success: true;
  data: T;
}

/**
 * `POST /v1/courses` — lệnh khai sinh số 1 (SPEC-web §8 v4.11).
 *
 * Controller riêng vì route gốc là `courses`, không phải `curriculum-versions`
 * — cùng cách `CohortsModule` tách `cohort-sessions.controller.ts`. Vẫn nằm
 * trong `CurriculumModule` theo §4 Ownership Matrix: `lop_hoc.courses` do
 * module này sở hữu, không đẻ module mới cho một route.
 *
 * KHÔNG có `@CurrentUser`/`buildWebAuditContext`: §7.3 SPEC-security không
 * liệt kê lệnh này trong 6 lệnh phải ghi audit, nên không có gì cần actor.
 * `RbacGuard` vẫn chặn đúng role — RBAC không phân cấp, `super_admin` cũng
 * KHÔNG qua được (§8a mục 3).
 */
@Controller("courses")
@UseGuards(AuthGuard, RbacGuard)
export class CoursesController {
  constructor(private readonly curriculumService: CurriculumService) {}

  @Post()
  @Roles("academic_admin")
  @HttpCode(HttpStatus.CREATED)
  async create(
    @Body(new ZodValidationPipe(createCourseBodySchema))
    body: CreateCourseBody,
  ): Promise<SuccessEnvelope<CourseResponseDto>> {
    const data = await this.curriculumService.createCourse(body);
    return { success: true, data };
  }
}
