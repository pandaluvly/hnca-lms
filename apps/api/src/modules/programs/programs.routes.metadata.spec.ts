import { RequestMethod } from "@nestjs/common";
import { GUARDS_METADATA, METHOD_METADATA, MODULE_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { ROLES_KEY } from "../../common/decorators/roles.decorator";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { CatalogModule } from "../catalog/catalog.module";
import { AdminCurriculumController } from "../curriculum/admin-curriculum.controller";
import { AdminCoursesController } from "./admin-courses.controller";
import { AdminProgramsController } from "./admin-programs.controller";
import { ProgramsController } from "./programs.controller";
import { ProgramsModule } from "./programs.module";

type Ctor = new (...args: never[]) => object;

const ROUTES: Array<[Ctor, string, RequestMethod, string[]]> = [
  [ProgramsController, "create", RequestMethod.POST, ["academic_admin"]],
  [AdminProgramsController, "list", RequestMethod.GET, ["academic_admin", "super_admin"]],
  [AdminProgramsController, "listCourses", RequestMethod.GET, ["academic_admin", "super_admin"]],
  [AdminCoursesController, "list", RequestMethod.GET, ["academic_admin", "super_admin"]],
  [AdminCurriculumController, "getVersion", RequestMethod.GET, ["academic_admin", "super_admin"]],
];

describe("Programs and admin curriculum reads", () => {
  it.each(ROUTES)("gắn AuthGuard/RbacGuard và roles chính xác", (ctor, handler, _method, roles) => {
    expect(Reflect.getMetadata(GUARDS_METADATA, ctor)).toEqual([AuthGuard, RbacGuard]);
    expect(Reflect.getMetadata(ROLES_KEY, (ctor.prototype as Record<string, () => unknown>)[handler])).toEqual(roles);
  });

  it.each(ROUTES)("dùng đúng HTTP method", (ctor, handler, method) => {
    expect(Reflect.getMetadata(METHOD_METADATA, (ctor.prototype as Record<string, () => unknown>)[handler])).toBe(method);
  });

  it("giữ toàn bộ admin reads dưới /v1/admin", () => {
    expect(Reflect.getMetadata(PATH_METADATA, ProgramsController)).toBe("programs");
    expect(Reflect.getMetadata(PATH_METADATA, ProgramsController.prototype.create)).toBe("/");
    expect(Reflect.getMetadata(PATH_METADATA, AdminProgramsController)).toBe("admin/programs");
    expect(Reflect.getMetadata(PATH_METADATA, AdminProgramsController.prototype.list)).toBe("/");
    expect(Reflect.getMetadata(PATH_METADATA, AdminProgramsController.prototype.listCourses)).toBe(":id/courses");
    expect(Reflect.getMetadata(PATH_METADATA, AdminCoursesController)).toBe("admin/courses");
    expect(Reflect.getMetadata(PATH_METADATA, AdminCurriculumController)).toBe("admin/curriculum-versions");
    expect(Reflect.getMetadata(PATH_METADATA, AdminCurriculumController.prototype.getVersion)).toBe(":id");
  });

  it("GET /v1/admin/courses chỉ do một handler phục vụ (DR D5)", () => {
    const handlers: string[] = [];
    for (const mod of [ProgramsModule, CatalogModule]) {
      const controllers = (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, mod) ?? []) as Ctor[];
      for (const ctor of controllers) {
        if (Reflect.getMetadata(PATH_METADATA, ctor) !== "admin/courses") continue;
        for (const name of Object.getOwnPropertyNames(ctor.prototype)) {
          const fn = (ctor.prototype as Record<string, unknown>)[name];
          if (typeof fn !== "function" || name === "constructor") continue;
          if (Reflect.getMetadata(METHOD_METADATA, fn) === RequestMethod.GET && Reflect.getMetadata(PATH_METADATA, fn) === "/") {
            handlers.push(`${ctor.name}.${name}`);
          }
        }
      }
    }
    expect(handlers).toEqual(["AdminCoursesController.list"]);
  });
});
