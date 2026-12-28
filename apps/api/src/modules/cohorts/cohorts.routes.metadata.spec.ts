import { GUARDS_METADATA, PATH_METADATA, METHOD_METADATA } from "@nestjs/common/constants";
import { RequestMethod } from "@nestjs/common";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { CohortResourceGuard } from "../../common/guards/cohort-resource.guard";
import { COHORT_SCOPE_KEY } from "../../common/decorators/cohort-scope.decorator";
import { ROLES_KEY } from "../../common/decorators/roles.decorator";
import { CohortReadinessController } from "./cohort-readiness.controller";
import { CohortSessionsController } from "./cohort-sessions.controller";
import { CohortsController } from "./cohorts.controller";
import { StaffController } from "./staff.controller";
import { assignTrainerBodySchema } from "./dto/assign-trainer.dto";
import { setZaloGroupInviteUrlBodySchema } from "./dto/set-zalo-group-invite-url.dto";
import { setCohortStaffDefaultsBodySchema } from "./dto/set-cohort-staff-defaults.dto";
import { setSessionStaffBodySchema } from "./dto/set-session-staff.dto";

/**
 * CỔNG QUYỀN LÀ HÀNH VI — xoá `@UseGuards`/`@Roles` khỏi controller thì mọi
 * unit test service vẫn xanh, trong khi route thành ai gọi cũng được. Review
 * độc lập bắt lỗ này ở lát A; lát B canh ngay từ đầu.
 *
 * §8a mục 3: RBAC KHÔNG phân cấp — role phải KHỚP CHÍNH XÁC
 * `["academic_admin"]`, không phải "có chứa".
 */
type Ctor = new (...args: never[]) => object;

const ROUTES: Array<[string, Ctor, string, string[]]> = [
  ["POST /v1/cohorts (lệnh 5)", CohortsController, "create", ["academic_admin"]],
  ["POST /v1/cohorts/:id/sessions (lệnh 6)", CohortsController, "createSessions", ["academic_admin"]],
  ["POST /v1/cohorts/:id/return-to-draft", CohortsController, "returnToDraft", ["academic_admin"]],
  ["POST /v1/cohorts/:id/trainers (Task 5)", CohortsController, "assignTrainer", ["academic_admin", "super_admin"]],
  ["POST /v1/cohorts/:id/staffing-defaults/apply (T-b)", CohortsController, "applyStaffingDefaults", ["academic_admin", "super_admin"]],
  ["POST /v1/cohorts/:cohortId/lessons/:lessonId/progress/:enrollmentId/complete", CohortsController, "completeManualLessonProgress", ["trainer", "academic_admin", "super_admin"]],
  ["POST /v1/cohort-sessions/:id/release (R-40)", CohortSessionsController, "release", ["academic_admin", "super_admin"]],
  ["POST /v1/cohort-sessions/:id/recording (T5)", CohortSessionsController, "setRecording", ["academic_admin", "super_admin", "trainer", "mentor"]],
  ["POST /v1/cohort-sessions/:id/zoom-intervals/assign", CohortSessionsController, "assignZoomIntervals", ["academic_admin", "super_admin"]],
  ["POST /v1/cohort-sessions/:id/zoom-intervals/unassign", CohortSessionsController, "unassignZoomIntervals", ["academic_admin", "super_admin"]],
];

/** D16 — `PUT /v1/cohort-sessions/:id/location` (PLAN-web-hoc-vien-F-offline Task 1). Cùng luật
 * quyền D4 (`setRecording`), nhưng method là PUT chứ không POST — tách riêng khỏi `ROUTES` ở trên
 * vì `it.each(ROUTES)("... là POST, không phải GET" ...)` giả định CẢ MẢNG là POST. */
const PUT_ROUTES: Array<[string, Ctor, string, string[]]> = [
  ["PUT /v1/cohort-sessions/:id/location (F-T1)", CohortSessionsController, "setLocation", ["academic_admin", "super_admin", "trainer", "mentor"]],
  ["PUT /v1/cohorts/:id/staffing-defaults (T-b)", CohortsController, "setStaffingDefaults", ["academic_admin", "super_admin"]],
  ["PUT /v1/cohort-sessions/:id/staff/:role (T-b)", CohortSessionsController, "setStaffing", ["academic_admin", "super_admin"]],
  ["PUT /v1/cohort-sessions/:id/attendance/:enrollmentId", CohortSessionsController, "overrideAttendance", ["academic_admin", "super_admin"]],
];

const GET_ROUTES: Array<[string, Ctor, string, string[]]> = [
  ["GET /v1/cohorts/:id/staff (T-b2)", CohortsController, "listStaffRoster", ["trainer", "mentor", "academic_admin", "super_admin"]],
  ["GET /v1/cohorts/:id/staff/candidates (T-b2)", CohortsController, "listStaffCandidates", ["academic_admin", "super_admin"]],
  ["GET /v1/cohorts/:id/san-sang-khai-giang", CohortReadinessController, "getReadiness", ["academic_admin", "super_admin"]],
  ["GET /v1/cohort-sessions/:id/diem-danh", CohortSessionsController, "getAttendanceBoard", ["academic_admin", "super_admin"]],
];

const DELETE_ROUTES: Array<[string, Ctor, string, string[]]> = [
  ["DELETE /v1/cohorts/:id/trainers/:trainerId (T-b2)", CohortsController, "removeTrainer", ["academic_admin", "super_admin"]],
];

const PATCH_ROUTES: Array<[string, Ctor, string, string[]]> = [
  ["PATCH /v1/cohorts/:id/zalo-group-invite-url", CohortsController, "setZaloGroupInviteUrl", ["academic_admin", "super_admin"]],
  ["PATCH /v1/cohorts/:id/hoi-be-thong", CohortsController, "setHoiBeThong", ["academic_admin", "super_admin"]],
  ["PATCH /v1/cohorts/:id/zoom-auto", CohortsController, "setZoomAuto", ["academic_admin", "super_admin"]],
  ["PATCH /v1/cohort-sessions/:id/assignment-deadline", CohortSessionsController, "setAssignmentDeadline", ["academic_admin", "super_admin", "trainer", "mentor"]],
  ["PATCH /v1/cohort-sessions/:id/bai-tap-bat-buoc", CohortSessionsController, "setBaiTapBatBuoc", ["academic_admin", "super_admin", "trainer", "mentor"]],
];

const STAFF_ROUTES: Array<[string, Ctor, string, string[]]> = [
  ["GET /v1/staff/cohorts (R-16)", StaffController, "listCohorts", ["mentor", "trainer", "academic_admin", "super_admin"]],
  ["GET /v1/staff/cohorts/:id/sessions (R-39)", StaffController, "listCohortSessions", ["mentor", "trainer", "academic_admin", "super_admin"]],
];

describe("7 lệnh khai sinh — cổng quyền trên route (lát B)", () => {
  it.each(ROUTES)("%s: controller gắn AuthGuard + RbacGuard", (_name, ctor) => {
    expect(Reflect.getMetadata(GUARDS_METADATA, ctor)).toEqual([
      AuthGuard,
      RbacGuard,
    ]);
  });

  it.each(ROUTES)(
    "%s: @Roles khớp chính xác với contract",
    (_name, ctor, handler, expectedRoles) => {
      const roles = Reflect.getMetadata(
        ROLES_KEY,
        (ctor.prototype as Record<string, () => unknown>)[handler],
      );
      expect(roles).toEqual(expectedRoles);
    },
  );

  it.each(ROUTES)("%s: là POST, không phải GET", (_name, ctor, handler) => {
    expect(
      Reflect.getMetadata(
        METHOD_METADATA,
        (ctor.prototype as Record<string, () => unknown>)[handler],
      ),
    ).toBe(RequestMethod.POST);
  });

  it("path của hai route đúng như §8 freeze", () => {
    expect(Reflect.getMetadata(PATH_METADATA, CohortsController)).toBe("cohorts");
    // Lệnh 5 nằm ở GỐC `cohorts`.
    expect(
      Reflect.getMetadata(PATH_METADATA, CohortsController.prototype.create),
    ).toBe("/");
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        CohortsController.prototype.createSessions,
      ),
    ).toBe(":id/sessions");
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        CohortsController.prototype.assignTrainer,
      ),
    ).toBe(":id/trainers");
    expect(Reflect.getMetadata(PATH_METADATA, CohortsController.prototype.applyStaffingDefaults)).toBe(":id/staffing-defaults/apply");
    expect(Reflect.getMetadata(PATH_METADATA, CohortsController.prototype.returnToDraft)).toBe(":id/return-to-draft");
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        CohortsController.prototype.completeManualLessonProgress,
      ),
    ).toBe(":cohortId/lessons/:lessonId/progress/:enrollmentId/complete");
    expect(Reflect.getMetadata(PATH_METADATA, CohortSessionsController)).toBe(
      "cohort-sessions",
    );
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        CohortSessionsController.prototype.release,
      ),
    ).toBe(":id/release");
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        CohortSessionsController.prototype.setRecording,
      ),
    ).toBe(":id/recording");
  });

  it("manual completion scopes trainer access to the exact cohort", () => {
    expect(
      Reflect.getMetadata(
        GUARDS_METADATA,
        CohortsController.prototype.completeManualLessonProgress,
      ),
    ).toEqual([CohortResourceGuard]);
    expect(
      Reflect.getMetadata(
        COHORT_SCOPE_KEY,
        CohortsController.prototype.completeManualLessonProgress,
      ),
    ).toEqual({ param: "cohortId", audience: "staff" });
  });
});

describe("T-b2 roster/candidate/remove route metadata", () => {
  it.each([...GET_ROUTES, ...DELETE_ROUTES])("%s: roles chính xác", (_name, ctor, handler, expectedRoles) => {
    expect(Reflect.getMetadata(ROLES_KEY, (ctor.prototype as Record<string, () => unknown>)[handler])).toEqual(expectedRoles);
  });

  it.each(GET_ROUTES)("%s: là GET", (_name, ctor, handler) => {
    expect(Reflect.getMetadata(METHOD_METADATA, (ctor.prototype as Record<string, () => unknown>)[handler])).toBe(RequestMethod.GET);
  });

  it.each(DELETE_ROUTES)("%s: là DELETE", (_name, ctor, handler) => {
    expect(Reflect.getMetadata(METHOD_METADATA, (ctor.prototype as Record<string, () => unknown>)[handler])).toBe(RequestMethod.DELETE);
  });

  it("khung sẵn sàng khai giảng nằm dưới `cohorts`, path `:id/san-sang-khai-giang`", () => {
    expect(Reflect.getMetadata(PATH_METADATA, CohortReadinessController)).toBe("cohorts");
    expect(Reflect.getMetadata(PATH_METADATA, CohortReadinessController.prototype.getReadiness)).toBe(":id/san-sang-khai-giang");
  });
});

describe("D16 — cổng quyền PUT /v1/cohort-sessions/:id/location (lát F, Task 1)", () => {
  it.each(PUT_ROUTES)("%s: controller gắn AuthGuard + RbacGuard", (_name, ctor) => {
    expect(Reflect.getMetadata(GUARDS_METADATA, ctor)).toEqual([AuthGuard, RbacGuard]);
  });

  it.each(PUT_ROUTES)(
    "%s: @Roles khớp chính xác với contract (cùng luật D4)",
    (_name, ctor, handler, expectedRoles) => {
      const roles = Reflect.getMetadata(
        ROLES_KEY,
        (ctor.prototype as Record<string, () => unknown>)[handler],
      );
      expect(roles).toEqual(expectedRoles);
    },
  );

  it.each(PUT_ROUTES)("%s: là PUT, không phải POST/GET", (_name, ctor, handler) => {
    expect(
      Reflect.getMetadata(
        METHOD_METADATA,
        (ctor.prototype as Record<string, () => unknown>)[handler],
      ),
    ).toBe(RequestMethod.PUT);
  });

  it("path đúng cho location và staffing", () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, CohortSessionsController.prototype.setLocation),
    ).toBe(":id/location");
    expect(Reflect.getMetadata(PATH_METADATA, CohortsController.prototype.setStaffingDefaults)).toBe(":id/staffing-defaults");
    expect(Reflect.getMetadata(PATH_METADATA, CohortSessionsController.prototype.setStaffing)).toBe(":id/staff/:role");
  });
});

describe("Email vào học — cổng quyền PATCH link nhóm Zalo", () => {
  it.each(PATCH_ROUTES)("%s: AuthGuard/RbacGuard, role và method đúng", (_name, ctor, handler, roles) => {
    expect(Reflect.getMetadata(GUARDS_METADATA, ctor)).toEqual([AuthGuard, RbacGuard]);
    expect(Reflect.getMetadata(ROLES_KEY, (ctor.prototype as Record<string, () => unknown>)[handler])).toEqual(roles);
    expect(Reflect.getMetadata(METHOD_METADATA, (ctor.prototype as Record<string, () => unknown>)[handler])).toBe(RequestMethod.PATCH);
  });

  it("body chỉ nhận link mời Zalo hợp lệ hoặc null", () => {
    expect(setZaloGroupInviteUrlBodySchema.safeParse({ zalo_group_invite_url: "https://zalo.me/g/invite" }).success).toBe(true);
    expect(setZaloGroupInviteUrlBodySchema.safeParse({ zalo_group_invite_url: "https://zalo.me/g/" }).success).toBe(false);
    expect(setZaloGroupInviteUrlBodySchema.safeParse({ zalo_group_invite_url: "https://example.test/group" }).success).toBe(false);
    expect(setZaloGroupInviteUrlBodySchema.safeParse({ zalo_group_invite_url: null }).success).toBe(true);
  });

  it("path đúng :id/zalo-group-invite-url", () => {
    expect(Reflect.getMetadata(PATH_METADATA, CohortsController.prototype.setZaloGroupInviteUrl)).toBe(":id/zalo-group-invite-url");
  });
});

describe("Cờ hỏi Bé Thông + hạn nộp từng buổi — path PATCH", () => {
  it("path đúng :id/hoi-be-thong và :id/assignment-deadline", () => {
    expect(Reflect.getMetadata(PATH_METADATA, CohortsController.prototype.setHoiBeThong)).toBe(":id/hoi-be-thong");
    expect(Reflect.getMetadata(PATH_METADATA, CohortSessionsController.prototype.setAssignmentDeadline)).toBe(":id/assignment-deadline");
  });
});

describe("Cờ Zoom tự động — path PATCH", () => {
  it("path đúng :id/zoom-auto", () => {
    expect(Reflect.getMetadata(PATH_METADATA, CohortsController.prototype.setZoomAuto)).toBe(":id/zoom-auto");
  });
});

describe("R-16 — cổng quyền staff", () => {
  it.each(STAFF_ROUTES)("%s: AuthGuard/RbacGuard và roles đúng", (_name, ctor, handler, roles) => {
    expect(Reflect.getMetadata(GUARDS_METADATA, ctor)).toEqual([AuthGuard, RbacGuard]);
    expect(Reflect.getMetadata(ROLES_KEY, (ctor.prototype as Record<string, () => unknown>)[handler])).toEqual(roles);
  });

  it("R-39 có CohortResourceGuard ở method boundary", () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, StaffController.prototype.listCohortSessions)).toEqual([CohortResourceGuard]);
  });
});

describe("Task 5 — body gán giảng viên", () => {
  it("chỉ nhận enum public trainer|mentor và từ chối key thừa", () => {
    expect(
      assignTrainerBodySchema.safeParse({ trainer_id: "99", role: "trainer" }),
    ).toMatchObject({
      success: true,
      data: { trainer_id: 99n, role: "trainer" },
    });
    expect(
      assignTrainerBodySchema.safeParse({
        trainer_id: "99",
        role: "lead_trainer",
      }).success,
    ).toBe(false);
    expect(
      assignTrainerBodySchema.safeParse({
        trainer_id: "99",
        role: "mentor",
        ignored: true,
      }).success,
    ).toBe(false);
  });
});

describe("T-b — DTO và guard cho phân công nhân sự", () => {
  it("default và slot body strict, user_id có thể null để gỡ", () => {
    expect(setCohortStaffDefaultsBodySchema.safeParse({ lead_id: "1", assistant_id: null, technician_id: 3 }).success).toBe(true);
    expect(setCohortStaffDefaultsBodySchema.safeParse({ lead_id: "1", assistant_id: null }).success).toBe(false);
    expect(setSessionStaffBodySchema.safeParse({ user_id: null }).success).toBe(true);
    expect(setSessionStaffBodySchema.safeParse({ user_id: "4", extra: true }).success).toBe(false);
  });

  it("reader dùng P-STAFF còn writer chặn trainer và mentor", () => {
    expect(Reflect.getMetadata(ROLES_KEY, CohortsController.prototype.getStaffingDefaults)).toEqual(["trainer", "mentor", "academic_admin", "super_admin"]);
    expect(Reflect.getMetadata(GUARDS_METADATA, CohortsController.prototype.getStaffingDefaults)).toEqual([CohortResourceGuard]);
    expect(Reflect.getMetadata(ROLES_KEY, CohortSessionsController.prototype.getStaffing)).toEqual(["trainer", "mentor", "academic_admin", "super_admin"]);
    expect(Reflect.getMetadata(ROLES_KEY, CohortsController.prototype.setStaffingDefaults)).toEqual(["academic_admin", "super_admin"]);
    expect(Reflect.getMetadata(ROLES_KEY, CohortSessionsController.prototype.setStaffing)).toEqual(["academic_admin", "super_admin"]);
  });
});

describe("sửa tay điểm danh — đường dẫn route", () => {
  it.each([
    ["assignZoomIntervals", ":id/zoom-intervals/assign"],
    ["unassignZoomIntervals", ":id/zoom-intervals/unassign"],
    ["overrideAttendance", ":id/attendance/:enrollmentId"],
    ["getAttendanceBoard", ":id/diem-danh"],
  ] as const)("%s: path %s", (handler, path) => {
    expect(Reflect.getMetadata(PATH_METADATA, CohortSessionsController.prototype[handler])).toBe(path);
  });
});
