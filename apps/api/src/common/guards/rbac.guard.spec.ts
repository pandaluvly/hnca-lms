import type { ExecutionContext } from "@nestjs/common";
import type { Reflector } from "@nestjs/core";
import type { Request } from "express";
import { HncaException } from "../exceptions/hnca.exception";
import { RbacGuard } from "./rbac.guard";

function makeContext(actorRoles: string[] | undefined): ExecutionContext {
  const req: Partial<Request> = {
    user: actorRoles ? ({ roles: actorRoles } as never) : undefined,
  };
  return {
    switchToHttp: () => ({ getRequest: () => req }),
    getHandler: () => ({}),
    getClass: () => ({}),
  } as unknown as ExecutionContext;
}

describe("RbacGuard", () => {
  function makeGuard(requiredRoles: string[] | undefined) {
    const reflector = {
      getAllAndOverride: () => requiredRoles,
    } as unknown as Reflector;
    return new RbacGuard(reflector);
  }

  it("route không @Roles(...) -> cho qua", () => {
    const guard = makeGuard(undefined);
    expect(guard.canActivate(makeContext([]))).toBe(true);
  });

  it("actor có đúng role -> cho qua", () => {
    const guard = makeGuard(["trainer", "mentor"] as never);
    expect(guard.canActivate(makeContext(["mentor"]))).toBe(true);
  });

  it("actor không có role phù hợp -> throw FORBIDDEN", () => {
    const guard = makeGuard(["trainer", "mentor"] as never);
    expect(() => guard.canActivate(makeContext(["student"]))).toThrow(
      HncaException,
    );
  });
});
