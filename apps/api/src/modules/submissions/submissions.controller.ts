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
import { Prisma } from "@prisma/client";
import type { Request } from "express";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { Roles } from "../../common/decorators/roles.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { buildWebAuditContext } from "../audit/audit-context.util";
import {
  assignmentIdParamSchema,
  type AssignmentIdParam,
} from "./dto/assignment-id.param";
import {
  submitAssignmentBodySchema,
  type SubmitAssignmentBody,
} from "./dto/submit-assignment.dto";
import {
  submissionIdParamSchema,
  type SubmissionIdParam,
} from "./dto/submission-id.param";
import {
  reviewSubmissionBodySchema,
  type ReviewSubmissionBody,
} from "./dto/review-submission.dto";
import { SubmissionsService } from "./submissions.service";
import type {
  ReviewSubmissionResponseDto,
  SubmitAssignmentResponseDto,
} from "./submission.types";

interface SuccessEnvelope<T> {
  success: true;
  data: T;
}

/**
 * `SubmissionsModule` command surface — SPEC-api §14, hai dòng
 * `POST /v1/assignments/:id/submissions` (Actor `student`) và
 * `POST /v1/submissions/:id/review` (Actor `mentor`/`trainer`).
 */
@Controller()
@UseGuards(AuthGuard, RbacGuard)
export class SubmissionsController {
  constructor(private readonly submissionsService: SubmissionsService) {}

  @Post("assignments/:id/submissions")
  @Roles("student")
  @HttpCode(HttpStatus.OK)
  async submit(
    @Param(new ZodValidationPipe(assignmentIdParamSchema))
    params: AssignmentIdParam,
    @Body(new ZodValidationPipe(submitAssignmentBodySchema))
    body: SubmitAssignmentBody,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ): Promise<SuccessEnvelope<SubmitAssignmentResponseDto>> {
    // Phòng vệ kiểu: route đi qua `AuthGuard` (không `@Public()`) nên
    // `req.user` LUÔN được set trước khi tới đây — cùng pattern
    // `EnrollmentsController` (B9), không phải nhánh nghiệp vụ thật.
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Missing authenticated actor.",
      });
    }

    const data = await this.submissionsService.submitAssignment(
      BigInt(params.id),
      BigInt(user.userId),
      {
        uploadIds: body.uploadIds,
        submissionText: body.submissionText ?? null,
        externalUrl: body.externalUrl ?? null,
        cohortId: body.cohort_id !== undefined ? BigInt(body.cohort_id) : null,
      },
      req.correlationId,
    );
    return { success: true, data };
  }

  @Post("submissions/:id/review")
  @Roles("mentor", "trainer")
  @HttpCode(HttpStatus.OK)
  async review(
    @Param(new ZodValidationPipe(submissionIdParamSchema))
    params: SubmissionIdParam,
    @Body(new ZodValidationPipe(reviewSubmissionBodySchema))
    body: ReviewSubmissionBody,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ): Promise<SuccessEnvelope<ReviewSubmissionResponseDto>> {
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Missing authenticated actor.",
      });
    }

    const data = await this.submissionsService.reviewSubmission(
      BigInt(params.id),
      BigInt(user.userId),
      {
        status: body.status,
        feedbackText: body.feedbackText,
        score: body.score ? new Prisma.Decimal(body.score) : null,
      },
      buildWebAuditContext(user, req),
      req.correlationId,
    );
    return { success: true, data };
  }
}
