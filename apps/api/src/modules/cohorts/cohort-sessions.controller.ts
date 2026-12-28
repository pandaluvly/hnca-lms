import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Req,
  UseGuards,
} from "@nestjs/common";
import type { Request } from "express";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { Roles } from "../../common/decorators/roles.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { buildWebAuditContext } from "../audit/audit-context.util";
import { CohortsService } from "./cohorts.service";
import type {
  CohortSessionResponseDto,
  ReleasedCohortSessionResponseDto,
  SetSessionRecordingResponseDto,
  SetSessionLocationResponseDto,
  OpenCheckinResponseDto,
  SetAssignmentDeadlineResponseDto,
  SetBaiTapBatBuocResponseDto,
  CheckinCodeResponseDto,
  CheckinAttendeesResponseDto,
  SessionStaffingDto,
} from "./cohorts.types";
import {
  cohortSessionIdParamSchema,
  type CohortSessionIdParam,
} from "./dto/cohort-session-id.param";
import {
  rescheduleSessionBodySchema,
  type RescheduleSessionBody,
} from "./dto/reschedule-session.dto";
import {
  setSessionRecordingBodySchema,
  type SetSessionRecordingBody,
} from "./dto/set-recording.dto";
import {
  setAssignmentDeadlineBodySchema,
  type SetAssignmentDeadlineBody,
} from "./dto/set-assignment-deadline.dto";
import {
  setBaiTapBatBuocBodySchema,
  type SetBaiTapBatBuocBody,
} from "./dto/set-bai-tap-bat-buoc.dto";
import {
  setSessionLocationBodySchema,
  type SetSessionLocationBody,
} from "./dto/set-location.dto";
import {
  attendanceOverrideBodySchema,
  attendanceOverrideParamSchema,
  type AttendanceOverrideBody,
  type AttendanceOverrideParam,
} from "./dto/override-attendance.dto";
import {
  assignZoomIntervalsBodySchema,
  unassignZoomIntervalsBodySchema,
  type AssignZoomIntervalsBody,
  type UnassignZoomIntervalsBody,
} from "./dto/zoom-intervals.dto";
import type { AssignZoomIntervalsResult, AttendanceOverrideResult } from "./attendance-override.service";
import type { AttendanceBoard } from "./attendance-board.service";
import {
  sessionStaffRoleParamSchema,
  setSessionStaffBodySchema,
  type SessionStaffRoleParam,
  type SetSessionStaffBody,
} from "./dto/set-session-staff.dto";

interface SuccessEnvelope<T> {
  success: true;
  data: T;
}

/**
 * `CohortsModule` command surface, phần `/v1/cohort-sessions/*` — SPEC-api
 * §14, dòng `POST /v1/cohort-sessions/:id/reschedule`. Actor tối thiểu
 * `academic_admin`.
 */
@Controller("cohort-sessions")
@UseGuards(AuthGuard, RbacGuard)
export class CohortSessionsController {
  constructor(private readonly cohortsService: CohortsService) {}

  @Post(":id/reschedule")
  @Roles("academic_admin")
  @HttpCode(HttpStatus.OK)
  async reschedule(
    @Param(new ZodValidationPipe(cohortSessionIdParamSchema))
    params: CohortSessionIdParam,
    @Body(new ZodValidationPipe(rescheduleSessionBodySchema))
    body: RescheduleSessionBody,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ): Promise<SuccessEnvelope<CohortSessionResponseDto>> {
    // Phòng vệ kiểu: route đi qua `AuthGuard` (không `@Public()`) nên
    // `req.user` LUÔN được set trước khi tới đây — nhánh này không phải
    // luồng nghiệp vụ thật, chỉ để thỏa `ResolvedWebUser | undefined` của
    // `CurrentUser` mà không dùng non-null assertion.
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Missing authenticated actor.",
      });
    }

    const data = await this.cohortsService.rescheduleSession(
      BigInt(params.id),
      BigInt(user.userId),
      {
        newSessionDate: new Date(body.newSessionDate),
        reason: body.reason,
      },
      buildWebAuditContext(user, req),
      req.correlationId,
    );
    return { success: true, data };
  }

  /**
   * Sửa hoặc xoá (`null`) hạn nộp của một buổi — `.ai/DC-co-hoi-be-thong-va-han-nop-bai.md` QĐ6.
   * Route riêng: `reschedule` không đụng `assignment_deadline`. AA/SA mọi lớp; trainer/mentor chỉ
   * lớp mình được gán (`CohortsService.setSessionAssignmentDeadline` kiểm `trainer_assignments`).
   */
  @Patch(":id/assignment-deadline")
  @Roles("academic_admin", "super_admin", "trainer", "mentor")
  async setAssignmentDeadline(
    @Param(new ZodValidationPipe(cohortSessionIdParamSchema))
    params: CohortSessionIdParam,
    @Body(new ZodValidationPipe(setAssignmentDeadlineBodySchema))
    body: SetAssignmentDeadlineBody,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ): Promise<SuccessEnvelope<SetAssignmentDeadlineResponseDto>> {
    if (!user) {
      throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
    }
    const isAdminBypass =
      user.roles.includes("academic_admin") || user.roles.includes("super_admin");
    const data = await this.cohortsService.setSessionAssignmentDeadline(
      BigInt(params.id),
      BigInt(user.userId),
      isAdminBypass,
      body.assignment_deadline === null ? null : new Date(body.assignment_deadline),
      buildWebAuditContext(user, req),
    );
    return { success: true, data };
  }

  /**
   * Bật/tắt việc bài tập của buổi tính vào điều kiện cấp chứng nhận (`.ai/DR-hoc-bu-bat-buoc.md` §A).
   * Cùng luật quyền `setAssignmentDeadline`.
   */
  @Patch(":id/bai-tap-bat-buoc")
  @Roles("academic_admin", "super_admin", "trainer", "mentor")
  async setBaiTapBatBuoc(
    @Param(new ZodValidationPipe(cohortSessionIdParamSchema))
    params: CohortSessionIdParam,
    @Body(new ZodValidationPipe(setBaiTapBatBuocBodySchema))
    body: SetBaiTapBatBuocBody,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ): Promise<SuccessEnvelope<SetBaiTapBatBuocResponseDto>> {
    if (!user) {
      throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
    }
    const isAdminBypass =
      user.roles.includes("academic_admin") || user.roles.includes("super_admin");
    const data = await this.cohortsService.setSessionBaiTapBatBuoc(
      BigInt(params.id),
      BigInt(user.userId),
      isAdminBypass,
      body.bat_buoc,
      buildWebAuditContext(user, req),
    );
    return { success: true, data };
  }

  @Post(":id/release")
  @Roles("academic_admin", "super_admin")
  @HttpCode(HttpStatus.OK)
  async release(
    @Param(new ZodValidationPipe(cohortSessionIdParamSchema))
    params: CohortSessionIdParam,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ): Promise<SuccessEnvelope<ReleasedCohortSessionResponseDto>> {
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Missing authenticated actor.",
      });
    }

    const data = await this.cohortsService.releaseSession(
      BigInt(params.id),
      BigInt(user.userId),
      buildWebAuditContext(user, req),
    );
    return { success: true, data };
  }

  @Get(":id/staffing")
  @Roles("trainer", "mentor", "academic_admin", "super_admin")
  async getStaffing(
    @Param(new ZodValidationPipe(cohortSessionIdParamSchema)) params: CohortSessionIdParam,
    @CurrentUser() user: ResolvedWebUser | undefined,
  ): Promise<SuccessEnvelope<SessionStaffingDto>> {
    if (!user) throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
    const isAdminBypass = user.roles.includes("academic_admin") || user.roles.includes("super_admin");
    return {
      success: true,
      data: await this.cohortsService.getSessionStaffing(BigInt(params.id), BigInt(user.userId), isAdminBypass),
    };
  }

  @Put(":id/staff/:role")
  @Roles("academic_admin", "super_admin")
  @HttpCode(HttpStatus.OK)
  async setStaffing(
    @Param(new ZodValidationPipe(sessionStaffRoleParamSchema)) params: SessionStaffRoleParam,
    @Body(new ZodValidationPipe(setSessionStaffBodySchema)) body: SetSessionStaffBody,
    @CurrentUser() user: ResolvedWebUser | undefined,
  ): Promise<SuccessEnvelope<SessionStaffingDto>> {
    if (!user) throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
    return {
      success: true,
      data: await this.cohortsService.setSessionStaff(
        BigInt(params.id),
        BigInt(user.userId),
        params.role,
        body.user_id === null ? null : BigInt(body.user_id),
      ),
    };
  }

  /**
   * `POST /v1/cohort-sessions/:id/recording` — DR-web-hoc-vien-v1 D4. AA/SA ghi được mọi lớp;
   * trainer/mentor chỉ lớp mình được gán (`CohortsService.setSessionRecording` kiểm
   * `trainer_assignments`, `:id` ở đây là SESSION id nên không gắn `@CohortScope`/
   * `CohortResourceGuard` như R-39 được — hai guard đó đọc thẳng route param làm `cohort_id`).
   */
  @Post(":id/recording")
  @Roles("academic_admin", "super_admin", "trainer", "mentor")
  @HttpCode(HttpStatus.OK)
  async setRecording(
    @Param(new ZodValidationPipe(cohortSessionIdParamSchema))
    params: CohortSessionIdParam,
    @Body(new ZodValidationPipe(setSessionRecordingBodySchema))
    body: SetSessionRecordingBody,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ): Promise<SuccessEnvelope<SetSessionRecordingResponseDto>> {
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Missing authenticated actor.",
      });
    }

    const isAdminBypass =
      user.roles.includes("academic_admin") || user.roles.includes("super_admin");
    const data = await this.cohortsService.setSessionRecording(
      BigInt(params.id),
      BigInt(user.userId),
      isAdminBypass,
      body.url,
      buildWebAuditContext(user, req),
    );
    return { success: true, data };
  }

  /**
   * `PUT /v1/cohort-sessions/:id/location` — DR-web-hoc-vien-v1 D16. Cùng luật quyền D4:
   * AA/SA ghi được mọi lớp; trainer/mentor chỉ lớp mình được gán
   * (`CohortsService.setSessionLocation` kiểm `trainer_assignments`).
   *
   * Body chuyển THẲNG xuống Service, không tự phán xử ở đây — `normalizeSessionLocationInput`
   * (Control ruling, remediation review CHANGES_REQUESTED trên `56b070e`) quyết định "set" (name/
   * address non-empty, map_url null hoặc chuỗi) hay "clear" (cả ba null, trả buổi về online-only)
   * hay `400 VALIDATION_FAILED` (tổ hợp khác).
   */
  @Put(":id/location")
  @Roles("academic_admin", "super_admin", "trainer", "mentor")
  @HttpCode(HttpStatus.OK)
  async setLocation(
    @Param(new ZodValidationPipe(cohortSessionIdParamSchema))
    params: CohortSessionIdParam,
    @Body(new ZodValidationPipe(setSessionLocationBodySchema))
    body: SetSessionLocationBody,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ): Promise<SuccessEnvelope<SetSessionLocationResponseDto>> {
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Missing authenticated actor.",
      });
    }

    const isAdminBypass =
      user.roles.includes("academic_admin") || user.roles.includes("super_admin");
    const data = await this.cohortsService.setSessionLocation(
      BigInt(params.id),
      BigInt(user.userId),
      isAdminBypass,
      { name: body.name, address: body.address, mapUrl: body.map_url },
      buildWebAuditContext(user, req),
      req.correlationId,
    );
    return { success: true, data };
  }

  /**
   * `GET /v1/cohort-sessions/:id/diem-danh` — một lần tải cho thẻ "Điểm danh": học viên kèm trạng thái và nguồn, khoảng Zoom chưa khớp
   * và đã khớp, cảnh báo chứng nhận (`.ai/DC-sua-tay-diem-danh.md` T3). Chỉ AA/SA, không ghi DB.
   */
  @Get(":id/diem-danh")
  @Roles("academic_admin", "super_admin")
  @Header("Cache-Control", "private, no-store")
  async getAttendanceBoard(
    @Param(new ZodValidationPipe(cohortSessionIdParamSchema))
    params: CohortSessionIdParam,
  ): Promise<SuccessEnvelope<AttendanceBoard>> {
    return { success: true, data: await this.cohortsService.getSessionAttendanceBoard(BigInt(params.id)) };
  }

  /**
   * `POST /v1/cohort-sessions/:id/zoom-intervals/assign` — quản trị gán các khoảng Zoom chưa khớp cho một ghi danh của lớp rồi đưa
   * buổi về hàng đợi tính lại (`.ai/DC-sua-tay-diem-danh.md` T1). Chỉ AA/SA: thao tác đổi kết quả điểm danh và điều kiện chứng nhận.
   */
  @Post(":id/zoom-intervals/assign")
  @Roles("academic_admin", "super_admin")
  @HttpCode(HttpStatus.OK)
  async assignZoomIntervals(
    @Param(new ZodValidationPipe(cohortSessionIdParamSchema))
    params: CohortSessionIdParam,
    @Body(new ZodValidationPipe(assignZoomIntervalsBodySchema))
    body: AssignZoomIntervalsBody,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ): Promise<SuccessEnvelope<AssignZoomIntervalsResult>> {
    if (!user) {
      throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
    }
    const data = await this.cohortsService.assignZoomIntervals(
      BigInt(params.id),
      body.interval_ids.map((id) => BigInt(id)),
      BigInt(body.enrollment_id),
      BigInt(user.userId),
      buildWebAuditContext(user, req),
    );
    return { success: true, data };
  }

  /** `POST /v1/cohort-sessions/:id/zoom-intervals/unassign` — bỏ gán các khoảng gán tay, rồi đưa buổi về tính lại. */
  @Post(":id/zoom-intervals/unassign")
  @Roles("academic_admin", "super_admin")
  @HttpCode(HttpStatus.OK)
  async unassignZoomIntervals(
    @Param(new ZodValidationPipe(cohortSessionIdParamSchema))
    params: CohortSessionIdParam,
    @Body(new ZodValidationPipe(unassignZoomIntervalsBodySchema))
    body: UnassignZoomIntervalsBody,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ): Promise<SuccessEnvelope<AssignZoomIntervalsResult>> {
    if (!user) {
      throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
    }
    const data = await this.cohortsService.unassignZoomIntervals(
      BigInt(params.id),
      body.interval_ids.map((id) => BigInt(id)),
      buildWebAuditContext(user, req),
    );
    return { success: true, data };
  }

  /**
   * `PUT /v1/cohort-sessions/:id/attendance/:enrollmentId` — ghi đè trạng thái một học viên trong một buổi (lý do bắt buộc),
   * hoặc `{ tra_ve_zoom: true }`: dòng sửa tay được trả về cho Zoom, dòng chưa có hoặc đã theo Zoom giữ nguyên; cả hai đều
   * đưa buổi về tính lại.
   */
  @Put(":id/attendance/:enrollmentId")
  @Roles("academic_admin", "super_admin")
  @HttpCode(HttpStatus.OK)
  async overrideAttendance(
    @Param(new ZodValidationPipe(attendanceOverrideParamSchema))
    params: AttendanceOverrideParam,
    @Body(new ZodValidationPipe(attendanceOverrideBodySchema))
    body: AttendanceOverrideBody,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ): Promise<SuccessEnvelope<AttendanceOverrideResult>> {
    if (!user) {
      throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
    }
    const data = await this.cohortsService.overrideSessionAttendance(
      BigInt(params.id),
      BigInt(params.enrollmentId),
      body,
      BigInt(user.userId),
      buildWebAuditContext(user, req),
    );
    return { success: true, data };
  }

  /**
   * `POST /v1/cohort-sessions/:id/check-in/open` — DR-web-hoc-vien-v1 §7 D17. Cùng luật quyền
   * D4/D16: AA/SA mở được MỌI lớp; trainer/mentor CHỈ lớp mình được gán
   * (`CohortsService.openCheckin` kiểm `trainer_assignments`).
   */
  @Post(":id/check-in/open")
  @Roles("academic_admin", "super_admin", "trainer", "mentor")
  @HttpCode(HttpStatus.OK)
  async openCheckin(
    @Param(new ZodValidationPipe(cohortSessionIdParamSchema))
    params: CohortSessionIdParam,
    @CurrentUser() user: ResolvedWebUser | undefined,
    @Req() req: Request,
  ): Promise<SuccessEnvelope<OpenCheckinResponseDto>> {
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Missing authenticated actor.",
      });
    }

    const isAdminBypass =
      user.roles.includes("academic_admin") || user.roles.includes("super_admin");
    const data = await this.cohortsService.openCheckin(
      BigInt(params.id),
      BigInt(user.userId),
      isAdminBypass,
      buildWebAuditContext(user, req),
    );
    return { success: true, data };
  }

  /**
   * `GET /v1/cohort-sessions/:id/check-in/code` — mã check-in hiện tại + hạn, để staff chiếu QR.
   * Cùng luật quyền `openCheckin`. `now` truyền `new Date()` thật — tests gọi thẳng
   * `CohortsService.getCheckinCode` với `now` cố định (docstring Service).
   */
  @Get(":id/check-in/code")
  @Roles("academic_admin", "super_admin", "trainer", "mentor")
  async getCheckinCode(
    @Param(new ZodValidationPipe(cohortSessionIdParamSchema))
    params: CohortSessionIdParam,
    @CurrentUser() user: ResolvedWebUser | undefined,
  ): Promise<SuccessEnvelope<CheckinCodeResponseDto>> {
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Missing authenticated actor.",
      });
    }

    const isAdminBypass =
      user.roles.includes("academic_admin") || user.roles.includes("super_admin");
    const data = await this.cohortsService.getCheckinCode(
      BigInt(params.id),
      BigInt(user.userId),
      isAdminBypass,
      new Date(),
    );
    return { success: true, data };
  }

  /**
   * `GET /v1/cohort-sessions/:id/check-in/attendees` — số + tên người đã check-in (DR §7 D17).
   * Cùng luật quyền `openCheckin`.
   */
  @Get(":id/check-in/attendees")
  @Roles("academic_admin", "super_admin", "trainer", "mentor")
  async getCheckinAttendees(
    @Param(new ZodValidationPipe(cohortSessionIdParamSchema))
    params: CohortSessionIdParam,
    @CurrentUser() user: ResolvedWebUser | undefined,
  ): Promise<SuccessEnvelope<CheckinAttendeesResponseDto>> {
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Missing authenticated actor.",
      });
    }

    const isAdminBypass =
      user.roles.includes("academic_admin") || user.roles.includes("super_admin");
    const data = await this.cohortsService.getCheckinAttendees(
      BigInt(params.id),
      BigInt(user.userId),
      isAdminBypass,
    );
    return { success: true, data };
  }
}
