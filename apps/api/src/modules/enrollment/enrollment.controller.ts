import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { Request, Response } from "express";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { Roles } from "../../common/decorators/roles.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { buildWebAuditContext } from "../audit/audit-context.util";
import {
  assignExistingUserBodySchema,
  assignExistingUserParamSchema,
  type AssignExistingUserBody,
  type AssignExistingUserParam,
} from "./dto/assign-existing-user.dto";
import {
  createEnrollmentBodySchema,
  type CreateEnrollmentBody,
} from "./dto/create-enrollment.dto";
import {
  deferEnrollmentBodySchema,
  type DeferEnrollmentBody,
} from "./dto/defer-enrollment.dto";
import {
  enrollmentIdParamSchema,
  type EnrollmentIdParam,
} from "./dto/enrollment-id.param";
import {
  withdrawEnrollmentBodySchema,
  type WithdrawEnrollmentBody,
} from "./dto/withdraw-enrollment.dto";
import {
  refundEnrollmentBodySchema,
  type RefundEnrollmentBody,
} from "./dto/refund-enrollment.dto";
import { EnrollmentService } from "./enrollment.service";
import type {
  AssignedExistingUserResponseDto,
  CreatedEnrollmentResponseDto,
  EnrollmentActionResponseDto,
} from "./enrollment.types";

interface SuccessEnvelope<T> {
  success: true;
  data: T;
}

/**
 * `EnrollmentModule` command surface — SPEC-api §14 (`:id/refund` Actor
 * `finance_admin`, `:id/defer` Actor `academic_admin`) cộng lệnh khai sinh số
 * 7 ở SPEC-web §8 v4.11: `POST /v1/enrollments` (Actor `academic_admin`).
 *
 * Lệnh 7 KHÔNG nhận `@CurrentUser`: §7.3 SPEC-security không liệt kê nó trong
 * nhóm phải ghi audit. Vẫn nhận `@Req` để lấy `correlationId` cho outbox
 * event — event là thứ đi ra khỏi hệ thống, mất dấu tương quan là mất đường
 * lần khi n8n xử lý sai.
 */
@Controller("enrollments")
@UseGuards(AuthGuard, RbacGuard)
export class EnrollmentsController {
  constructor(private readonly enrollmentService: EnrollmentService) {}

  /**
   * Lệnh 7 — đường tạo `nguoi_dung` DUY NHẤT cho tới khi Phase 4 Commercial
   * có route thật (§8a mục 2).
   */
  @Post()
  @Roles("academic_admin")
  @HttpCode(HttpStatus.CREATED)
  async create(
    @Body(new ZodValidationPipe(createEnrollmentBodySchema))
    body: CreateEnrollmentBody,
    @Req() req: Request,
  ): Promise<SuccessEnvelope<CreatedEnrollmentResponseDto>> {
    const data = await this.enrollmentService.createEnrollment(
      body,
      req.correlationId,
    );
    return { success: true, data };
  }

  @Post(":id/refund")
  @Roles("finance_admin")
  @HttpCode(HttpStatus.OK)
  async refund(
    @Param(new ZodValidationPipe(enrollmentIdParamSchema))
    params: EnrollmentIdParam,
    @Body(new ZodValidationPipe(refundEnrollmentBodySchema))
    body: RefundEnrollmentBody,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ): Promise<SuccessEnvelope<EnrollmentActionResponseDto>> {
    // Phòng vệ kiểu: route đi qua `AuthGuard` (không `@Public()`) nên
    // `req.user` LUÔN được set trước khi tới đây — nhánh này không phải
    // luồng nghiệp vụ thật, cùng pattern `CohortSessionsController` (B8).
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Missing authenticated actor.",
      });
    }

    const data = await this.enrollmentService.refundEnrollment(
      BigInt(params.id),
      BigInt(user.userId),
      { reason: body.reason },
      buildWebAuditContext(user, req),
      req.correlationId,
    );
    return { success: true, data };
  }

  @Post(":id/defer")
  @Roles("academic_admin")
  @HttpCode(HttpStatus.OK)
  async defer(
    @Param(new ZodValidationPipe(enrollmentIdParamSchema))
    params: EnrollmentIdParam,
    @Body(new ZodValidationPipe(deferEnrollmentBodySchema))
    body: DeferEnrollmentBody,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ): Promise<SuccessEnvelope<EnrollmentActionResponseDto>> {
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Missing authenticated actor.",
      });
    }

    const data = await this.enrollmentService.deferEnrollment(
      BigInt(params.id),
      BigInt(user.userId),
      {
        reason: body.reason,
        creditAmount: new Prisma.Decimal(body.creditAmount),
        expiresAt: new Date(body.expiresAt),
      },
      buildWebAuditContext(user, req),
      req.correlationId,
    );
    return { success: true, data };
  }

  /**
   * `POST /v1/enrollments/:id/suspend` — DR-web-hoc-vien-v1 D15 ("Khoá có sẵn"), Actor
   * `academic_admin`/`super_admin`. Không có body — lệnh chỉ đổi `status`, cùng hình dạng
   * `:id/release` (`CohortSessionsController`).
   */
  @Post(":id/suspend")
  @Roles("academic_admin", "super_admin")
  @HttpCode(HttpStatus.OK)
  async suspend(
    @Param(new ZodValidationPipe(enrollmentIdParamSchema))
    params: EnrollmentIdParam,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ): Promise<SuccessEnvelope<EnrollmentActionResponseDto>> {
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Missing authenticated actor.",
      });
    }

    const data = await this.enrollmentService.suspendEnrollment(
      BigInt(params.id),
      buildWebAuditContext(user, req),
    );
    return { success: true, data };
  }

  /**
   * `POST /v1/enrollments/:id/withdraw` — rút học viên khỏi lớp (không hoàn tiền), Actor
   * `academic_admin`/`super_admin`. Body `{ reason }` chỉ vào audit.
   */
  @Post(":id/withdraw")
  @Roles("academic_admin", "super_admin")
  @HttpCode(HttpStatus.OK)
  async withdraw(
    @Param(new ZodValidationPipe(enrollmentIdParamSchema))
    params: EnrollmentIdParam,
    @Body(new ZodValidationPipe(withdrawEnrollmentBodySchema))
    body: WithdrawEnrollmentBody,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ): Promise<SuccessEnvelope<EnrollmentActionResponseDto>> {
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Missing authenticated actor.",
      });
    }

    const data = await this.enrollmentService.withdrawEnrollment(
      BigInt(params.id),
      { reason: body.reason },
      buildWebAuditContext(user, req),
      req.correlationId,
    );
    return { success: true, data };
  }

  /** `POST /v1/enrollments/:id/reactivate` — nghịch đảo `:id/suspend` (D15), cùng Actor. */
  @Post(":id/reactivate")
  @Roles("academic_admin", "super_admin")
  @HttpCode(HttpStatus.OK)
  async reactivate(
    @Param(new ZodValidationPipe(enrollmentIdParamSchema))
    params: EnrollmentIdParam,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ): Promise<SuccessEnvelope<EnrollmentActionResponseDto>> {
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Missing authenticated actor.",
      });
    }

    const data = await this.enrollmentService.reactivateEnrollment(
      BigInt(params.id),
      buildWebAuditContext(user, req),
    );
    return { success: true, data };
  }
}

/**
 * `POST /v1/cohorts/:cohortId/enrollments/existing-user` — gán học viên CÓ SẴN vào lớp (mới hoặc mở
 * lại ghi danh cũ). Actor `academic_admin`/`super_admin`. `201` khi tạo ghi danh mới, `200` khi mở lại.
 * Đặt dưới gốc `cohorts` (đúng hợp đồng đường dẫn) nên là controller riêng, không chung `enrollments`.
 */
@Controller("cohorts")
@UseGuards(AuthGuard, RbacGuard)
export class CohortEnrollmentsController {
  constructor(private readonly enrollmentService: EnrollmentService) {}

  @Post(":cohortId/enrollments/existing-user")
  @Roles("academic_admin", "super_admin")
  async assignExistingUser(
    @Param(new ZodValidationPipe(assignExistingUserParamSchema))
    params: AssignExistingUserParam,
    @Body(new ZodValidationPipe(assignExistingUserBodySchema))
    body: AssignExistingUserBody,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SuccessEnvelope<AssignedExistingUserResponseDto>> {
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Missing authenticated actor.",
      });
    }

    const result = await this.enrollmentService.assignExistingUser(
      BigInt(params.cohortId),
      BigInt(body.user_id),
      buildWebAuditContext(user, req),
      req.correlationId,
    );
    res.status(result.created ? HttpStatus.CREATED : HttpStatus.OK);
    return { success: true, data: result.data };
  }
}
