import { Controller, Get, Header, Query, UseGuards } from "@nestjs/common";
import { Roles } from "../../common/decorators/roles.decorator";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { decodeCursor, encodeCursor } from "../../common/utils/cursor.util";
import { AdminOverviewService } from "./admin-overview.service";
import type { AdminOverview, LearnerWithoutClassItem } from "./admin-overview.types";
import {
  LEARNERS_WITHOUT_CLASS_DEFAULT_LIMIT,
  learnersWithoutClassQuerySchema,
  type LearnersWithoutClassQuery,
} from "./dto/learners-without-class.query";
import { LearnerHubCountsService, type LearnerHubCounts } from "./learner-hub-counts.service";

@Controller("admin/overview")
@UseGuards(AuthGuard, RbacGuard)
export class AdminOverviewController {
  constructor(private readonly service: AdminOverviewService) {}

  @Get()
  @Roles("academic_admin", "super_admin")
  async getOverview(): Promise<{ success: true; data: AdminOverview }> {
    return { success: true, data: await this.service.getOverview() };
  }
}

/** Số việc đang chờ trên các thẻ của trang gom `/quan-tri/hoc-vien`; cùng vai với ba trang đích. */
@Controller("admin/learner-hub-counts")
@UseGuards(AuthGuard, RbacGuard)
export class AdminLearnerHubCountsController {
  constructor(private readonly service: LearnerHubCountsService) {}

  @Get()
  @Roles("academic_admin", "super_admin")
  @Header("Cache-Control", "private, no-store")
  async getCounts(): Promise<{ success: true; data: LearnerHubCounts }> {
    return { success: true, data: await this.service.getCounts() };
  }
}

/** Danh sách học viên chưa có lớp — cùng định nghĩa với khối "Cần chú ý" của tổng quan. */
@Controller("admin/learners-without-class")
@UseGuards(AuthGuard, RbacGuard)
export class AdminLearnersWithoutClassController {
  constructor(private readonly service: AdminOverviewService) {}

  @Get()
  @Roles("academic_admin", "super_admin")
  async list(
    @Query(new ZodValidationPipe(learnersWithoutClassQuerySchema)) query: LearnersWithoutClassQuery,
  ): Promise<{ success: true; next_cursor: string | null; data: LearnerWithoutClassItem[] }> {
    const page = await this.service.listLearnersWithoutClass(
      query.cursor === undefined ? null : decodeCursor(query.cursor).id,
      query.limit ?? LEARNERS_WITHOUT_CLASS_DEFAULT_LIMIT,
    );
    return {
      success: true,
      next_cursor: page.nextAfterId === null ? null : encodeCursor({ id: page.nextAfterId }),
      data: page.items,
    };
  }
}
