import { Controller, Get, Header, Query, UseGuards } from "@nestjs/common";
import { Roles } from "../../common/decorators/roles.decorator";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { decodeCursor, encodeCursor } from "../../common/utils/cursor.util";
import { CurriculumService } from "../curriculum/curriculum.service";
import type { AdminCourseResponseDto } from "../curriculum/curriculum.types";
import {
  adminCoursesQuerySchema,
  type AdminCoursesQuery,
} from "./dto/admin-courses-query.dto";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

/** R-26 — mọi course (cursor theo `id`), mỗi dòng kèm `hien_tren_danh_muc` và `open_cohorts` cho thẻ "Khóa học" của `/quan-tri`. */
@Controller("admin/courses")
@UseGuards(AuthGuard, RbacGuard)
export class AdminCoursesController {
  constructor(private readonly curriculumService: CurriculumService) {}

  @Get()
  @Roles("academic_admin", "super_admin")
  @Header("Cache-Control", "private, no-store")
  async list(
    @Query(new ZodValidationPipe(adminCoursesQuerySchema)) query: AdminCoursesQuery,
  ): Promise<{ success: true; next_cursor: string | null; data: AdminCourseResponseDto[] }> {
    const cursor = query.cursor === undefined ? null : decodeCursor(query.cursor).id;
    const page = await this.curriculumService.listAdminCourses(
      Math.min(query.limit ?? DEFAULT_LIMIT, MAX_LIMIT),
      cursor,
    );
    return {
      success: true,
      next_cursor: page.nextCursor === null ? null : encodeCursor({ id: page.nextCursor }),
      data: page.rows,
    };
  }
}
