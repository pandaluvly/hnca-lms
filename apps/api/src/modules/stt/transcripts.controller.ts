import { Controller, Get, Header, Param, Query, UseGuards } from "@nestjs/common";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { cohortSessionIdParamSchema, type CohortSessionIdParam } from "../cohorts/dto/cohort-session-id.param";
import { transcriptQuerySchema, type TranscriptQuery } from "./stt.dto";
import { TranscriptsService } from "./transcripts.service";

function requireUser(user: ResolvedWebUser | undefined): ResolvedWebUser {
  if (!user) throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
  return user;
}

/**
 * `GET /v1/me/cohort-sessions/:id/transcript?part=N` — nội dung VTT (`text/vtt`) của một phần bản ghi buổi học, cho học
 * viên của buổi (`.ai/DC-zoom-buoc-1.md` T9a). Cổng xem nằm trong câu SQL lấy khoá R2; không đủ điều kiện ⇒ 403,
 * đủ điều kiện mà chưa có bản chữ ⇒ 404 `TRANSCRIPT_NOT_READY`.
 */
@Controller("me")
@UseGuards(AuthGuard, RbacGuard)
export class StudentTranscriptController {
  constructor(private readonly transcriptsService: TranscriptsService) {}

  @Get("cohort-sessions/:id/transcript")
  @Roles("student")
  @Header("Content-Type", "text/vtt; charset=utf-8")
  @Header("Cache-Control", "no-store")
  @Header("X-Content-Type-Options", "nosniff")
  read(
    @Param(new ZodValidationPipe(cohortSessionIdParamSchema)) params: CohortSessionIdParam,
    @Query(new ZodValidationPipe(transcriptQuerySchema)) query: TranscriptQuery,
    @CurrentUser() user: ResolvedWebUser | undefined,
  ): Promise<string> {
    return this.transcriptsService.readForStudent(requireUser(user), BigInt(params.id), query.part);
  }
}

/**
 * `GET /v1/cohort-sessions/:id/transcript?part=N` — như route học viên, cho staff: admin, staff được gán đúng buổi,
 * hoặc giảng viên được gán lớp của buổi.
 */
@Controller("cohort-sessions")
@UseGuards(AuthGuard, RbacGuard)
export class StaffTranscriptController {
  constructor(private readonly transcriptsService: TranscriptsService) {}

  @Get(":id/transcript")
  @Roles("trainer", "mentor", "academic_admin", "super_admin")
  @Header("Content-Type", "text/vtt; charset=utf-8")
  @Header("Cache-Control", "no-store")
  @Header("X-Content-Type-Options", "nosniff")
  read(
    @Param(new ZodValidationPipe(cohortSessionIdParamSchema)) params: CohortSessionIdParam,
    @Query(new ZodValidationPipe(transcriptQuerySchema)) query: TranscriptQuery,
    @CurrentUser() user: ResolvedWebUser | undefined,
  ): Promise<string> {
    return this.transcriptsService.readForStaff(requireUser(user), BigInt(params.id), query.part);
  }
}
