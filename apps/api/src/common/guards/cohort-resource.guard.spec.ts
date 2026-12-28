import type { ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import {
  COHORT_SCOPE_KEY,
  type CohortScopeOptions,
} from "../decorators/cohort-scope.decorator";
import { HncaException } from "../exceptions/hnca.exception";
import type { CohortsService } from "../../modules/cohorts/cohorts.service";
import type { EnrollmentService } from "../../modules/enrollment/enrollment.service";
import { CohortResourceGuard } from "./cohort-resource.guard";

function makeContext(
  scope: CohortScopeOptions | undefined,
  request: Partial<Request>,
): ExecutionContext {
  const handler = () => undefined;
  if (scope) Reflect.defineMetadata(COHORT_SCOPE_KEY, scope, handler);

  return {
    getHandler: () => handler,
    getClass: () => class TestController {},
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

function makeGuard(overrides: {
  getStaffCohortSummary?: jest.Mock;
  getStudentProgress?: jest.Mock;
} = {}) {
  const cohortsService = {
    getStaffCohortSummary: overrides.getStaffCohortSummary ?? jest.fn(),
  } as unknown as CohortsService;
  const enrollmentService = {
    getStudentProgress: overrides.getStudentProgress ?? jest.fn(),
  } as unknown as EnrollmentService;

  return {
    guard: new CohortResourceGuard(new Reflector(), cohortsService, enrollmentService),
    getStaffCohortSummary: cohortsService.getStaffCohortSummary as jest.Mock,
    getStudentProgress: enrollmentService.getStudentProgress as jest.Mock,
  };
}

describe("CohortResourceGuard", () => {
  it.each([
    ["staff", ["trainer"]],
    ["staff", ["academic_admin"]],
    ["student", ["student"]],
  ] as const)(
    "%s %j: id lớp không phải chuỗi chữ số thập phân 1..bigint ⇒ VALIDATION_FAILED, không hỏi service",
    async (audience, roles) => {
      for (const id of [" 7", "7\n", "0x7", "0b111", "0o7", "+7", "-7", "abc", "", "0", "9223372036854775808", undefined]) {
        const { guard, getStaffCohortSummary, getStudentProgress } = makeGuard();
        const ctx = makeContext(
          { param: "id", audience },
          { params: id === undefined ? {} : { id }, user: { userId: "42", roles } as never },
        );
        await expect(guard.canActivate(ctx)).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
        expect(getStaffCohortSummary).not.toHaveBeenCalled();
        expect(getStudentProgress).not.toHaveBeenCalled();
      }
    },
  );

  it("\"007\" được kiểm phạm vi như lớp 7", async () => {
    const { guard, getStudentProgress } = makeGuard();
    const ctx = makeContext(
      { param: "id", audience: "student" },
      { params: { id: "007" }, user: { userId: "42", roles: ["student"] } as never },
    );
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(getStudentProgress).toHaveBeenCalledWith(42n, 7n);
  });

  it("blocks an unassigned trainer at the route boundary even when downstream data exists", async () => {
    const { guard, getStaffCohortSummary } = makeGuard({
      getStaffCohortSummary: jest.fn().mockRejectedValue(
        new HncaException({ code: "NOT_ASSIGNED", message: "not assigned" }),
      ),
    });
    const ctx = makeContext(
      { param: "id", audience: "staff" },
      {
        params: { id: "7" },
        user: { userId: "42", roles: ["trainer"] } as never,
      },
    );

    await expect(guard.canActivate(ctx)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(getStaffCohortSummary).toHaveBeenCalledWith(7n, 42n, false);
  });

  it.each(["academic_admin", "super_admin"])(
    "%s explicitly bypasses the staff assignment predicate",
    async (role) => {
      const { guard, getStaffCohortSummary } = makeGuard();
      const ctx = makeContext(
        { param: "id", audience: "staff" },
        {
          params: { id: "7" },
          user: { userId: "42", roles: [role] } as never,
        },
      );

      await expect(guard.canActivate(ctx)).resolves.toBe(true);
      expect(getStaffCohortSummary).not.toHaveBeenCalled();
    },
  );

  it("passes an enrolled student for the R-03 student predicate", async () => {
    const { guard, getStudentProgress } = makeGuard({
      getStudentProgress: jest.fn().mockResolvedValue({ progress: { cohort_id: 7 } }),
    });
    const ctx = makeContext(
      { param: "id", audience: "student" },
      {
        params: { id: "7" },
        user: { userId: "42", roles: ["student"] } as never,
      },
    );

    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(getStudentProgress).toHaveBeenCalledWith(42n, 7n);
  });

  it("blocks a student without an enrollment", async () => {
    const { guard } = makeGuard({
      getStudentProgress: jest.fn().mockRejectedValue(
        new HncaException({ code: "NOT_ENROLLED", message: "not enrolled" }),
      ),
    });
    const ctx = makeContext(
      { param: "id", audience: "student" },
      {
        params: { id: "7" },
        user: { userId: "42", roles: ["student"] } as never,
      },
    );

    await expect(guard.canActivate(ctx)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("passes immediately with no metadata and does not call either owning service", async () => {
    const { guard, getStaffCohortSummary, getStudentProgress } = makeGuard();

    await expect(guard.canActivate(makeContext(undefined, {}))).resolves.toBe(true);
    expect(getStaffCohortSummary).not.toHaveBeenCalled();
    expect(getStudentProgress).not.toHaveBeenCalled();
  });
});
