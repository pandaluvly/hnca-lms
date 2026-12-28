import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import { CohortsService } from "../../modules/cohorts/cohorts.service";
import { EnrollmentService } from "../../modules/enrollment/enrollment.service";
import {
  COHORT_SCOPE_KEY,
  type CohortScopeOptions,
} from "../decorators/cohort-scope.decorator";
import { HncaException } from "../exceptions/hnca.exception";
import { isWithinPgBigint } from "../utils/pg-bigint-id";

@Injectable()
export class CohortResourceGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly cohortsService: CohortsService,
    private readonly enrollmentService: EnrollmentService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const scope = this.reflector.getAllAndOverride<CohortScopeOptions | undefined>(
      COHORT_SCOPE_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!scope) return true;

    const req = context.switchToHttp().getRequest<Request>();
    const rawCohortId = req.params[scope.param];
    if (
      typeof rawCohortId !== "string" ||
      !/^[0-9]+$/.test(rawCohortId) ||
      /^0+$/.test(rawCohortId) ||
      !isWithinPgBigint(rawCohortId)
    ) {
      // Guards run before parameter pipes, so this guard validates the id it
      // authorizes itself: anything that is not a decimal id in 1..bigint max
      // is rejected here with the same 400 the route's validation would give,
      // never passed through unchecked.
      throw new HncaException({
        code: "VALIDATION_FAILED",
        message: "Request validation failed.",
        details: {
          formErrors: [],
          fieldErrors: { [scope.param]: ["must be a positive integer id"] },
        },
      });
    }

    const actor = req.user ?? req.actor;
    if (!actor) {
      throw new HncaException({
        code: "FORBIDDEN",
        message: "Không xác định được actor để kiểm tra phạm vi lớp học.",
      });
    }

    const cohortId = BigInt(rawCohortId);
    const actorUserId = BigInt(actor.userId);

    try {
      if (scope.audience === "staff") {
        const isAdminBypass = actor.roles.includes("academic_admin") ||
          actor.roles.includes("super_admin");
        if (isAdminBypass) return true;

        await this.cohortsService.getStaffCohortSummary(cohortId, actorUserId, false);
        return true;
      }

      await this.enrollmentService.getStudentProgress(actorUserId, cohortId);
      return true;
    } catch (error) {
      if (
        error instanceof HncaException &&
        (error.code === "NOT_ASSIGNED" || error.code === "NOT_ENROLLED")
      ) {
        throw new HncaException({
          code: "FORBIDDEN",
          message: "Actor không được phép truy cập lớp học này.",
        });
      }
      throw error;
    }
  }
}
