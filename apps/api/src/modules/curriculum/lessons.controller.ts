import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from "@nestjs/common";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { Roles } from "../../common/decorators/roles.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { CurriculumService } from "./curriculum.service";
import type { AssignmentResponseDto } from "./curriculum.types";
import {
  createAssignmentBodySchema,
  type CreateAssignmentBody,
} from "./dto/create-assignment.dto";
import {
  lessonIdParamSchema,
  type LessonIdParam,
} from "./dto/lesson-id.param";

interface SuccessEnvelope<T> {
  success: true;
  data: T;
}

/**
 * `POST /v1/lessons/:id/assignment` — lệnh khai sinh số 4 (SPEC-web §8 v4.11).
 * Route gốc `lessons` nên tách controller, cùng lý do `courses.controller.ts`.
 *
 * `assignment` số ít trong path là CỐ Ý, khớp nguyên văn §8: quan hệ
 * lesson ↔ assignment là 1-1 (`assignments.lesson_id` UNIQUE ở migration
 * 002), không phải collection.
 */
@Controller("lessons")
@UseGuards(AuthGuard, RbacGuard)
export class LessonsController {
  constructor(private readonly curriculumService: CurriculumService) {}

  @Post(":id/assignment")
  @Roles("academic_admin")
  @HttpCode(HttpStatus.CREATED)
  async createAssignment(
    @Param(new ZodValidationPipe(lessonIdParamSchema))
    params: LessonIdParam,
    @Body(new ZodValidationPipe(createAssignmentBodySchema))
    body: CreateAssignmentBody,
  ): Promise<SuccessEnvelope<AssignmentResponseDto>> {
    const data = await this.curriculumService.createAssignment(
      BigInt(params.id),
      body,
    );
    return { success: true, data };
  }
}
