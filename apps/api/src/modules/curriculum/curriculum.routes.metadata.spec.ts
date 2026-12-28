import { GUARDS_METADATA, PATH_METADATA, METHOD_METADATA } from "@nestjs/common/constants";
import { RequestMethod } from "@nestjs/common";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { ROLES_KEY } from "../../common/decorators/roles.decorator";
import { CoursesController } from "./courses.controller";
import { CurriculumController } from "./curriculum.controller";
import { LessonsController } from "./lessons.controller";

/**
 * CỔNG QUYỀN LÀ HÀNH VI, KHÔNG PHẢI TRANG TRÍ — nên phải có test.
 *
 * Review độc lập 2026-09-05 chỉ ra: mọi unit test service đều gọi thẳng
 * `service.createCourse(...)`, nên xoá `@UseGuards(AuthGuard, RbacGuard)` hay
 * `@Roles("academic_admin")` khỏi controller thì toàn bộ suite VẪN XANH —
 * trong khi thực tế 7 lệnh khai sinh trở thành route ai gọi cũng được, kể cả
 * chưa đăng nhập. Đây đúng loại lỗ mà `me.module.spec.ts` đã đóng ở tầng DI;
 * tầng metadata route thì chưa ai canh.
 *
 * Đọc metadata thay vì dựng e2e HTTP: rẻ hơn nhiều, và cái cần khẳng định
 * chính là "decorator có nằm đúng chỗ không" — phần THI HÀNH metadata đó đã
 * là việc của Nest và của `rbac.guard.spec.ts`.
 *
 * §8a mục 3: RBAC KHÔNG phân cấp — `super_admin` cũng KHÔNG qua được
 * `@Roles("academic_admin")`. Vì vậy danh sách role phải KHỚP CHÍNH XÁC
 * `["academic_admin"]`, không phải "có chứa academic_admin".
 */

type Ctor = new (...args: never[]) => object;

const ROUTES: Array<[string, Ctor, string]> = [
  ["POST /v1/courses (lệnh 1)", CoursesController, "create"],
  ["POST /v1/curriculum-versions (lệnh 2)", CurriculumController, "createVersion"],
  [
    "POST /v1/curriculum-versions/:id/lessons (lệnh 3)",
    CurriculumController,
    "createLesson",
  ],
  ["POST /v1/lessons/:id/assignment (lệnh 4)", LessonsController, "createAssignment"],
];

describe("7 lệnh khai sinh — cổng quyền trên route (lát A)", () => {
  it.each(ROUTES)("%s: controller gắn AuthGuard + RbacGuard", (_name, ctor) => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, ctor) as unknown[];
    expect(guards).toEqual([AuthGuard, RbacGuard]);
  });

  it.each(ROUTES)(
    "%s: @Roles KHỚP CHÍNH XÁC [academic_admin] (RBAC không phân cấp)",
    (_name, ctor, handler) => {
      const roles = Reflect.getMetadata(
        ROLES_KEY,
        (ctor.prototype as Record<string, () => unknown>)[handler],
      );
      expect(roles).toEqual(["academic_admin"]);
    },
  );

  it.each(ROUTES)("%s: là POST, không phải GET", (_name, ctor, handler) => {
    const method = Reflect.getMetadata(
      METHOD_METADATA,
      (ctor.prototype as Record<string, () => unknown>)[handler],
    );
    expect(method).toBe(RequestMethod.POST);
  });

  it("path của từng route đúng như §8 freeze", () => {
    expect(Reflect.getMetadata(PATH_METADATA, CoursesController)).toBe("courses");
    expect(Reflect.getMetadata(PATH_METADATA, LessonsController)).toBe("lessons");
    expect(Reflect.getMetadata(PATH_METADATA, CurriculumController)).toBe(
      "curriculum-versions",
    );
    expect(
      Reflect.getMetadata(PATH_METADATA, CoursesController.prototype.create),
    ).toBe("/");
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        LessonsController.prototype.createAssignment,
      ),
      // "assignment" số ít — quan hệ 1-1, không phải collection.
    ).toBe(":id/assignment");
    // Lệnh 2 nằm ở GỐC `curriculum-versions`, không phải một sub-path — thiếu
    // dòng này thì "bao phủ đủ 4 route" là nói quá (review vòng 2 bắt).
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        CurriculumController.prototype.createVersion,
      ),
    ).toBe("/");
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        CurriculumController.prototype.createLesson,
      ),
    ).toBe(":id/lessons");
  });
});
