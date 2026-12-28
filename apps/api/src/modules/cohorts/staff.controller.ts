import { z } from "zod";
import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query, Req, UseGuards } from "@nestjs/common";
import type { Request } from "express";
import { buildWebAuditContext } from "../audit/audit-context.util";
import { CohortScope } from "../../common/decorators/cohort-scope.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { CohortResourceGuard } from "../../common/guards/cohort-resource.guard";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { encodeCursor, decodeCursor } from "../../common/utils/cursor.util";
import { CohortsService } from "./cohorts.service";
import { SubmissionsService } from "../submissions/submissions.service";
import { staffCohortsQuerySchema, type StaffCohortsQuery } from "./dto/staff-cohorts.query";
import {
  staffCohortIdParamSchema,
  staffCohortSessionsQuerySchema,
  type StaffCohortIdParams,
  type StaffCohortSessionsQuery,
} from "./dto/staff-cohort-sessions.query";
import {
  staffCohortSubmissionsQuerySchema,
  type StaffCohortSubmissionsQuery,
} from "./dto/staff-cohort-submissions.query";
import type { StaffCohortSubmissionDto } from "../submissions/submission.types";
import type { StaffSubmissionDetailDto } from "../submissions/submission.types";
import { submissionIdParamSchema, type SubmissionIdParam } from "../submissions/dto/submission-id.param";
import type {
  StaffCohortResponseDto,
  StaffCohortSessionResponseDto,
} from "./cohorts.types";

/** Lệnh gửi nhắc không nhận tham số: chỉ chấp nhận body vắng hoặc `{}`. */
const emptyBodySchema = z.object({}).strict().optional();
type EmptyBody = z.infer<typeof emptyBodySchema>;

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

function parseSessionCursor(
  cursor: string | undefined,
): { sessionDate: Date; id: bigint } | null {
  if (cursor === undefined) return null;

  const decoded = decodeCursor(cursor);
  const sessionDate = decoded.k === undefined ? new Date("") : new Date(decoded.k);
  if (
    decoded.k === undefined ||
    Number.isNaN(sessionDate.getTime()) ||
    sessionDate.toISOString() !== decoded.k
  ) {
    throw new HncaException({
      code: "VALIDATION_FAILED",
      message: "Invalid cursor.",
    });
  }
  return { sessionDate, id: decoded.id };
}

function parseSubmissionCursor(
  cursor: string | undefined,
): { submittedAt: Date; id: bigint } | null {
  if (cursor === undefined) return null;
  const decoded = decodeCursor(cursor);
  const submittedAt = decoded.k === undefined ? new Date("") : new Date(decoded.k);
  if (
    decoded.k === undefined ||
    Number.isNaN(submittedAt.getTime()) ||
    submittedAt.toISOString() !== decoded.k
  ) {
    throw new HncaException({ code: "VALIDATION_FAILED", message: "Invalid cursor." });
  }
  return { submittedAt, id: decoded.id };
}

@Controller("staff")
@UseGuards(AuthGuard, RbacGuard)
export class StaffController {
  constructor(
    private readonly cohortsService: CohortsService,
    private readonly submissionsService: SubmissionsService,
  ) {}

  @Get("cohorts")
  @Roles("mentor", "trainer", "academic_admin", "super_admin")
  async listCohorts(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Query(new ZodValidationPipe(staffCohortsQuerySchema)) query: StaffCohortsQuery,
  ): Promise<{ success: true; next_cursor: string | null; data: StaffCohortResponseDto[] }> {
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Missing authenticated actor.",
      });
    }
    const isAdminBypass =
      user.roles.includes("academic_admin") || user.roles.includes("super_admin");
    const page = await this.cohortsService.listStaffCohorts(
      BigInt(user.userId),
      isAdminBypass,
      query.status ?? null,
      Math.min(query.limit ?? DEFAULT_LIMIT, MAX_LIMIT),
      query.cursor === undefined ? null : decodeCursor(query.cursor),
    );
    return {
      success: true,
      next_cursor:
        page.nextCursor === null ? null : encodeCursor({ id: page.nextCursor }),
      data: page.rows,
    };
  }

  @Get("cohorts/:id/sessions")
  @Roles("mentor", "trainer", "academic_admin", "super_admin")
  @CohortScope({ param: "id", audience: "staff" })
  @UseGuards(CohortResourceGuard)
  async listCohortSessions(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param(new ZodValidationPipe(staffCohortIdParamSchema)) params: StaffCohortIdParams,
    @Query(new ZodValidationPipe(staffCohortSessionsQuerySchema))
    query: StaffCohortSessionsQuery,
  ): Promise<{
    success: true;
    next_cursor: string | null;
    data: StaffCohortSessionResponseDto[];
  }> {
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Missing authenticated actor.",
      });
    }
    const isAdminBypass =
      user.roles.includes("academic_admin") || user.roles.includes("super_admin");
    const page = await this.cohortsService.listStaffCohortSessions(
      BigInt(user.userId),
      isAdminBypass,
      params.id,
      Math.min(query.limit ?? DEFAULT_LIMIT, MAX_LIMIT),
      parseSessionCursor(query.cursor),
    );
    return {
      success: true,
      next_cursor:
        page.nextCursor === null
          ? null
          : encodeCursor({
              id: page.nextCursor.id,
              k: page.nextCursor.sessionDate.toISOString(),
            }),
      data: page.rows,
    };
  }

  @Get("cohorts/:id/submissions")
  @Roles("mentor", "trainer", "academic_admin", "super_admin")
  @CohortScope({ param: "id", audience: "staff" })
  @UseGuards(CohortResourceGuard)
  async listCohortSubmissions(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param(new ZodValidationPipe(staffCohortIdParamSchema)) params: StaffCohortIdParams,
    @Query(new ZodValidationPipe(staffCohortSubmissionsQuerySchema))
    query: StaffCohortSubmissionsQuery,
  ): Promise<{ success: true; next_cursor: string | null; data: StaffCohortSubmissionDto[] }> {
    if (!user) {
      throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
    }
    const page = await this.submissionsService.listStaffCohortSubmissions(
      BigInt(user.userId),
      params.id,
      query.status ?? "submitted",
      Math.min(query.limit ?? DEFAULT_LIMIT, MAX_LIMIT),
      parseSubmissionCursor(query.cursor),
    );
    return {
      success: true,
      next_cursor:
        page.nextCursor === null
          ? null
          : encodeCursor({ id: page.nextCursor.id, k: page.nextCursor.submittedAt.toISOString() }),
      data: page.rows,
    };
  }

  @Get("cohorts/:id/progress")
  @Roles("mentor", "trainer", "academic_admin", "super_admin")
  @CohortScope({ param: "id", audience: "staff" })
  @UseGuards(CohortResourceGuard)
  async getCohortProgress(
    @Param(new ZodValidationPipe(staffCohortIdParamSchema)) params: StaffCohortIdParams,
  ) {
    return { success: true, data: await this.cohortsService.getStaffCohortProgress(params.id) };
  }

  @Get("cohorts/:id/zalo-link-status")
  @Roles("trainer", "academic_admin", "super_admin")
  @CohortScope({ param: "id", audience: "staff" })
  @UseGuards(CohortResourceGuard)
  async getCohortZaloLinkStatus(
    @Param(new ZodValidationPipe(staffCohortIdParamSchema)) params: StaffCohortIdParams,
  ) {
    return { success: true, data: await this.cohortsService.getCohortZaloLinkStatus(params.id) };
  }

  @Post("cohorts/:id/zalo-link-reminders")
  @Roles("academic_admin", "super_admin")
  @HttpCode(HttpStatus.OK)
  async sendZaloLinkReminders(
    @Param(new ZodValidationPipe(staffCohortIdParamSchema)) params: StaffCohortIdParams,
    @Body(new ZodValidationPipe(emptyBodySchema)) _body: EmptyBody,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ) {
    if (!user) throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
    return {
      success: true,
      data: await this.cohortsService.sendZaloLinkReminders(params.id, buildWebAuditContext(user, req), req.correlationId),
    };
  }

  @Get("submissions/:id")
  @Roles("mentor", "trainer", "academic_admin", "super_admin")
  async getStaffSubmission(
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Param(new ZodValidationPipe(submissionIdParamSchema)) params: SubmissionIdParam,
  ): Promise<{ success: true; data: StaffSubmissionDetailDto }> {
    if (!user) {
      throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
    }
    return {
      success: true,
      data: await this.submissionsService.getStaffSubmission(BigInt(params.id), BigInt(user.userId), user.roles),
    };
  }
}
