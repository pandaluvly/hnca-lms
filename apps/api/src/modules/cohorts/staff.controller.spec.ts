import type { ExecutionContext } from "@nestjs/common";
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { RequestMethod } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { CohortResourceGuard } from "../../common/guards/cohort-resource.guard";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { ROLES_KEY } from "../../common/decorators/roles.decorator";
import { COHORT_SCOPE_KEY } from "../../common/decorators/cohort-scope.decorator";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { staffCohortsQuerySchema } from "./dto/staff-cohorts.query";
import { staffCohortSessionsQuerySchema } from "./dto/staff-cohort-sessions.query";
import { StaffController } from "./staff.controller";
import type { CohortsService } from "./cohorts.service";
import type { EnrollmentService } from "../enrollment/enrollment.service";
import type { SubmissionsService } from "../submissions/submissions.service";

const TRAINER: ResolvedWebUser = { userId: "42", authUserId: "a", email: "t@example.test", roles: ["trainer"] };
const ADMIN: ResolvedWebUser = { ...TRAINER, userId: "7", roles: ["super_admin"] };
const ROW = { id: "1", code: "C1", title: "Lớp", status: "upcoming", start_date: "2026-09-01", end_date: null, timezone: "Asia/Ho_Chi_Minh", capacity: 30, enrolled_count: 4, my_role: "trainer", delivery_mode: "self_paced", self_paced_pace_days: 3 };
const UNRELEASED_SESSION = { id: 301, session_date: "2026-09-01T13:00:00.000Z", duration_minutes: 120, end_time: "2026-09-01T15:00:00.000Z", status: "scheduled", is_released: false, lesson: { id: 7, order_index: 1, title: "Buổi 1 — Nhập môn" }, assignment_deadline: null, meeting_provider: "zoom", meeting_url: "https://zoom.us/j/123", meeting_passcode: "s3cret" };
const SUBMISSION_DETAIL = { id: "501", status: "submitted", attempt_no: 2, is_late: false, submitted_at: "2026-09-01T00:00:00.000Z", submission_text: "Answer", external_url: null, files: [], review: null, assignment: { id: "81", title: "Assignment", prompt_markdown: "Prompt", max_score: "10", passing_score: "5", max_attempts: 3 }, cohort: { id: "12", code: "C1", title: "Lớp" }, session: null, student: { user_id: "99", ho_ten: "Student" }, history: [], can_review: true };
function makeController(
  list = jest.fn().mockResolvedValue({ rows: [ROW], nextCursor: null }),
  listSessions = jest.fn().mockResolvedValue({ rows: [UNRELEASED_SESSION], nextCursor: null }),
  listSubmissions = jest.fn().mockResolvedValue({ rows: [], nextCursor: null }),
  getSubmission = jest.fn().mockResolvedValue(SUBMISSION_DETAIL),
) {
  return {
    controller: new StaffController(
      { listStaffCohorts: list, listStaffCohortSessions: listSessions } as unknown as CohortsService,
      { listStaffCohortSubmissions: listSubmissions, getStaffSubmission: getSubmission } as unknown as SubmissionsService,
    ),
    list,
    listSessions,
    listSubmissions,
    getSubmission,
  };
}

describe("StaffController.listCohorts (R-16)", () => {
  it("trainer có phân công chỉ nhận response allowlist", async () => {
    const { controller, list } = makeController(); const result = await controller.listCohorts(TRAINER, {});
    expect(list).toHaveBeenCalledWith(42n, false, null, 20, null);
    expect(Object.keys(result.data[0] ?? {}).sort()).toEqual(["capacity", "code", "delivery_mode", "end_date", "enrolled_count", "id", "my_role", "self_paced_pace_days", "start_date", "status", "timezone", "title"]);
  });
  it("admin bypass P-STAFF và nhận mọi lớp", async () => { const { controller, list } = makeController(); await controller.listCohorts(ADMIN, {}); expect(list).toHaveBeenCalledWith(7n, true, null, 20, null); });
  it("student không thuộc @Roles nên RbacGuard trả 403", () => { expect(Reflect.getMetadata(ROLES_KEY, StaffController.prototype.listCohorts)).toEqual(["mentor", "trainer", "academic_admin", "super_admin"]); });
  it("route và guards đúng", () => { expect(Reflect.getMetadata(PATH_METADATA, StaffController)).toBe("staff"); expect(Reflect.getMetadata(PATH_METADATA, StaffController.prototype.listCohorts)).toBe("cohorts"); expect(Reflect.getMetadata(METHOD_METADATA, StaffController.prototype.listCohorts)).toBe(RequestMethod.GET); expect(Reflect.getMetadata(GUARDS_METADATA, StaffController)).toEqual([AuthGuard, RbacGuard]); });
  it("param lạ bị .strict() chặn", () => { expect(staffCohortsQuerySchema.safeParse({ bogus: "1" }).success).toBe(false); });
});

describe("StaffController.getStaffSubmission (R-19)", () => {
  it("truyền actor, vai trò và id vào service, rồi trả envelope", async () => {
    const { controller, getSubmission } = makeController();

    await expect(controller.getStaffSubmission(TRAINER, { id: "501" })).resolves.toEqual({ success: true, data: SUBMISSION_DETAIL });
    expect(getSubmission).toHaveBeenCalledWith(501n, 42n, TRAINER.roles);
  });

  it("R-19 có route staff, role đọc và GET", () => {
    expect(Reflect.getMetadata(PATH_METADATA, StaffController.prototype.getStaffSubmission)).toBe("submissions/:id");
    expect(Reflect.getMetadata(METHOD_METADATA, StaffController.prototype.getStaffSubmission)).toBe(RequestMethod.GET);
    expect(Reflect.getMetadata(ROLES_KEY, StaffController.prototype.getStaffSubmission)).toEqual(["mentor", "trainer", "academic_admin", "super_admin"]);
  });
});

describe("StaffController.listCohortSessions (R-39)", () => {
  it("trả buổi chưa mở cùng meeting_url và tập khoá chính xác", async () => {
    const { controller, listSessions } = makeController();
    const result = await controller.listCohortSessions(TRAINER, { id: 12n }, {});

    expect(listSessions).toHaveBeenCalledWith(42n, false, 12n, 20, null);
    expect(result.data).toEqual([UNRELEASED_SESSION]);
    expect(Object.keys(result.data[0] ?? {}).sort()).toEqual(["assignment_deadline", "duration_minutes", "end_time", "id", "is_released", "lesson", "meeting_passcode", "meeting_provider", "meeting_url", "session_date", "status"]);
  });

  it("chặn trainer không phụ trách tại biên trước khi service stub có thể trả dữ liệu", async () => {
    const listSessions = jest.fn().mockResolvedValue({ rows: [UNRELEASED_SESSION], nextCursor: null });
    const getStaffCohortSummary = jest.fn().mockRejectedValue(
      new HncaException({ code: "NOT_ASSIGNED", message: "not assigned" }),
    );
    const cohortsService = { listStaffCohortSessions: listSessions, getStaffCohortSummary } as unknown as CohortsService;
    const controller = new StaffController(
      cohortsService,
      { listStaffCohortSubmissions: listSessions } as unknown as SubmissionsService,
    );
    const guard = new CohortResourceGuard(new Reflector(), cohortsService, {} as EnrollmentService);
    const context = {
      getHandler: () => StaffController.prototype.listCohortSessions,
      getClass: () => StaffController,
      switchToHttp: () => ({ getRequest: () => ({ params: { id: "12" }, user: TRAINER }) }),
    } as unknown as ExecutionContext;

    await expect((async () => { await guard.canActivate(context); return controller.listCohortSessions(TRAINER, { id: 12n }, {}); })()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(getStaffCohortSummary).toHaveBeenCalledWith(12n, 42n, false);
    expect(listSessions).not.toHaveBeenCalled();
  });

  it("student không thuộc @Roles nên RbacGuard trả 403", () => {
    expect(Reflect.getMetadata(ROLES_KEY, StaffController.prototype.listCohortSessions)).toEqual(["mentor", "trainer", "academic_admin", "super_admin"]);
  });

  it("route R-39 có CohortScope staff và CohortResourceGuard", () => {
    expect(Reflect.getMetadata(PATH_METADATA, StaffController.prototype.listCohortSessions)).toBe("cohorts/:id/sessions");
    expect(Reflect.getMetadata(METHOD_METADATA, StaffController.prototype.listCohortSessions)).toBe(RequestMethod.GET);
    expect(Reflect.getMetadata(GUARDS_METADATA, StaffController.prototype.listCohortSessions)).toEqual([CohortResourceGuard]);
  });

  it("param lạ của R-39 bị .strict() chặn", () => {
    expect(staffCohortSessionsQuerySchema.safeParse({ bogus: "1" }).success).toBe(false);
  });
});

describe("StaffController.listCohortSubmissions (R-18)", () => {
  it("truyền cohort, actor, phân trang và status mặc định submitted cho service", async () => {
    const { controller, listSubmissions } = makeController();

    await controller.listCohortSubmissions(TRAINER, { id: 12n }, {});

    expect(listSubmissions).toHaveBeenCalledWith(42n, 12n, "submitted", 20, null);
  });

  it("R-18 có route, role, CohortScope staff và CohortResourceGuard", () => {
    expect(Reflect.getMetadata(PATH_METADATA, StaffController.prototype.listCohortSubmissions)).toBe("cohorts/:id/submissions");
    expect(Reflect.getMetadata(METHOD_METADATA, StaffController.prototype.listCohortSubmissions)).toBe(RequestMethod.GET);
    expect(Reflect.getMetadata(ROLES_KEY, StaffController.prototype.listCohortSubmissions)).toEqual(["mentor", "trainer", "academic_admin", "super_admin"]);
    expect(Reflect.getMetadata(COHORT_SCOPE_KEY, StaffController.prototype.listCohortSubmissions)).toEqual({ param: "id", audience: "staff" });
    expect(Reflect.getMetadata(GUARDS_METADATA, StaffController.prototype.listCohortSubmissions)).toEqual([CohortResourceGuard]);
  });
});

describe("StaffController.getCohortZaloLinkStatus", () => {
  it("GET cohorts/:id/zalo-link-status chỉ cho trainer + admin, có CohortScope staff và CohortResourceGuard", () => {
    const handler = StaffController.prototype.getCohortZaloLinkStatus;
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe("cohorts/:id/zalo-link-status");
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.GET);
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(["trainer", "academic_admin", "super_admin"]);
    expect(Reflect.getMetadata(COHORT_SCOPE_KEY, handler)).toEqual({ param: "id", audience: "staff" });
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([CohortResourceGuard]);
  });
});

describe("StaffController.sendZaloLinkReminders", () => {
  it("POST cohorts/:id/zalo-link-reminders chỉ cho academic_admin + super_admin", () => {
    const handler = StaffController.prototype.sendZaloLinkReminders;
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe("cohorts/:id/zalo-link-reminders");
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.POST);
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(["academic_admin", "super_admin"]);
  });
});

describe("StaffController.getCohortProgress (A-T3)", () => {
  it("có route, role, CohortScope staff và CohortResourceGuard", () => {
    expect(Reflect.getMetadata(PATH_METADATA, StaffController.prototype.getCohortProgress)).toBe("cohorts/:id/progress");
    expect(Reflect.getMetadata(METHOD_METADATA, StaffController.prototype.getCohortProgress)).toBe(RequestMethod.GET);
    expect(Reflect.getMetadata(ROLES_KEY, StaffController.prototype.getCohortProgress)).toEqual(["mentor", "trainer", "academic_admin", "super_admin"]);
    expect(Reflect.getMetadata(COHORT_SCOPE_KEY, StaffController.prototype.getCohortProgress)).toEqual({ param: "id", audience: "staff" });
    expect(Reflect.getMetadata(GUARDS_METADATA, StaffController.prototype.getCohortProgress)).toEqual([CohortResourceGuard]);
  });
});
