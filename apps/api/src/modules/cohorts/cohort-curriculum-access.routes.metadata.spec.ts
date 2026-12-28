import { RequestMethod } from "@nestjs/common";
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
  ROUTE_ARGS_METADATA,
} from "@nestjs/common/constants";
import { ROLES_KEY } from "../../common/decorators/roles.decorator";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { CohortsController } from "./cohorts.controller";

describe("cohort curriculum access commands", () => {
  it.each([
    ["grantCurriculumAccess", RequestMethod.POST, ":id/curriculum-access"],
    ["revokeCurriculumAccess", RequestMethod.DELETE, ":id/curriculum-access/:curriculumVersionId"],
  ] as const)("%s is protected for academic admins", (handler, method, path) => {
    expect(Reflect.getMetadata(GUARDS_METADATA, CohortsController)).toEqual([
      AuthGuard,
      RbacGuard,
    ]);
    expect(
      Reflect.getMetadata(
        ROLES_KEY,
        (CohortsController.prototype as unknown as Record<string, () => unknown>)[handler],
      ),
    ).toEqual(["academic_admin"]);
    expect(
      Reflect.getMetadata(
        METHOD_METADATA,
        (CohortsController.prototype as unknown as Record<string, () => unknown>)[handler],
      ),
    ).toBe(method);
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        (CohortsController.prototype as unknown as Record<string, () => unknown>)[handler],
      ),
    ).toBe(path);
  });
});

it("revoke parses both route params through its real ZodValidationPipe before calling the command", async () => {
  const revokeCurriculumAccess = jest.fn().mockResolvedValue({ revoked: true });
  const controller = new CohortsController({ revokeCurriculumAccess } as never, {} as never);
  const routeArgs = Reflect.getMetadata(
    ROUTE_ARGS_METADATA,
    CohortsController,
    "revokeCurriculumAccess",
  ) as Record<string, { index: number; pipes: unknown[] }>;
  const paramPipe = Object.values(routeArgs).find(({ index }) => index === 0)?.pipes[0];
  expect(paramPipe).toBeInstanceOf(ZodValidationPipe);
  const params = (paramPipe as ZodValidationPipe<{ id: string; curriculumVersionId: string }>).transform({
    id: "12",
    curriculumVersionId: "34",
  });

  await expect(
    controller.revokeCurriculumAccess(params, { userId: "56" } as never),
  ).resolves.toEqual({ success: true, data: { revoked: true } });
  expect(revokeCurriculumAccess).toHaveBeenCalledWith(12n, 34n, 56n, "web");
});
