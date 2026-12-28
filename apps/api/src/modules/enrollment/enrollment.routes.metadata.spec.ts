import { GUARDS_METADATA, PATH_METADATA, METHOD_METADATA } from "@nestjs/common/constants";
import { RequestMethod } from "@nestjs/common";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { ROLES_KEY } from "../../common/decorators/roles.decorator";
import { CohortEnrollmentsController, EnrollmentsController } from "./enrollment.controller";

/**
 * CỔNG QUYỀN LÀ HÀNH VI — xoá `@UseGuards`/`@Roles` thì unit test service vẫn
 * xanh trong khi route thành ai gọi cũng được. Với lệnh 7 hậu quả nặng nhất
 * trong cả bảy lệnh: đây là đường TẠO `nguoi_dung` và CẤP ROLE — route không
 * gác đồng nghĩa người lạ tự cấp cho mình một suất học và một role trong hệ
 * thống.
 *
 * §8a mục 3: RBAC KHÔNG phân cấp — role phải KHỚP CHÍNH XÁC.
 */
describe("7 lệnh khai sinh — cổng quyền trên route (lát C)", () => {
  it("controller gắn AuthGuard + RbacGuard", () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, EnrollmentsController)).toEqual(
      [AuthGuard, RbacGuard],
    );
  });

  it("lệnh 7 @Roles KHỚP CHÍNH XÁC [academic_admin]", () => {
    expect(
      Reflect.getMetadata(ROLES_KEY, EnrollmentsController.prototype.create),
    ).toEqual(["academic_admin"]);
  });

  // Hai route cũ phải GIỮ NGUYÊN role của chúng — lát C không được đụng vào.
  // `:id/refund` là `finance_admin`, KHÔNG phải `academic_admin`.
  it("route refund/defer giữ nguyên role cũ", () => {
    expect(
      Reflect.getMetadata(ROLES_KEY, EnrollmentsController.prototype.refund),
    ).toEqual(["finance_admin"]);
    expect(
      Reflect.getMetadata(ROLES_KEY, EnrollmentsController.prototype.defer),
    ).toEqual(["academic_admin"]);
  });

  it("lệnh 7 là POST tại gốc `enrollments`", () => {
    expect(Reflect.getMetadata(PATH_METADATA, EnrollmentsController)).toBe(
      "enrollments",
    );
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        EnrollmentsController.prototype.create,
      ),
    ).toBe("/");
    expect(
      Reflect.getMetadata(
        METHOD_METADATA,
        EnrollmentsController.prototype.create,
      ),
    ).toBe(RequestMethod.POST);
  });

  // DR-web-hoc-vien-v1 D15 (Việc 4, lát C) — "Khoá có sẵn": staff khoá/mở lại một học viên.
  // `trainer` KHÔNG được liệt — cùng chỗ RbacGuard (đã có unit test riêng, `rbac.guard.spec.ts`)
  // ném FORBIDDEN cho actor không khớp role yêu cầu; hai test này khoá đúng phần route-specific
  // (role nào được liệt), guard tổng quát khoá phần còn lại.
  it("`:id/suspend` và `:id/reactivate` @Roles KHỚP CHÍNH XÁC [academic_admin, super_admin]", () => {
    expect(
      Reflect.getMetadata(ROLES_KEY, EnrollmentsController.prototype.suspend),
    ).toEqual(["academic_admin", "super_admin"]);
    expect(
      Reflect.getMetadata(
        ROLES_KEY,
        EnrollmentsController.prototype.reactivate,
      ),
    ).toEqual(["academic_admin", "super_admin"]);
  });

  it("`:id/suspend` và `:id/reactivate` là POST đúng path, dưới `enrollments`", () => {
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        EnrollmentsController.prototype.suspend,
      ),
    ).toBe(":id/suspend");
    expect(
      Reflect.getMetadata(
        METHOD_METADATA,
        EnrollmentsController.prototype.suspend,
      ),
    ).toBe(RequestMethod.POST);
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        EnrollmentsController.prototype.reactivate,
      ),
    ).toBe(":id/reactivate");
    expect(
      Reflect.getMetadata(
        METHOD_METADATA,
        EnrollmentsController.prototype.reactivate,
      ),
    ).toBe(RequestMethod.POST);
  });

  it("`:id/withdraw` @Roles KHỚP CHÍNH XÁC [academic_admin, super_admin], POST đúng path", () => {
    const handler = EnrollmentsController.prototype.withdraw;
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(["academic_admin", "super_admin"]);
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(":id/withdraw");
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.POST);
  });

  // Gán học viên có sẵn vào lớp (`docs/spec/SPEC-gan-lop.md`): đường dẫn nằm dưới `cohorts`, hai vai staff.
  it("`existing-user` gắn AuthGuard + RbacGuard, @Roles KHỚP CHÍNH XÁC [academic_admin, super_admin], POST đúng path", () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, CohortEnrollmentsController)).toEqual([AuthGuard, RbacGuard]);
    expect(Reflect.getMetadata(PATH_METADATA, CohortEnrollmentsController)).toBe("cohorts");
    const handler = CohortEnrollmentsController.prototype.assignExistingUser;
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(["academic_admin", "super_admin"]);
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(":cohortId/enrollments/existing-user");
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.POST);
  });
});
