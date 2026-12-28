import { Injectable, Logger, Optional } from "@nestjs/common";
import { SESSION_RELEASE_LEAD_MINUTES, selectRecordingParts } from "@hnca/shared";
import { zaloLinkStatusResponseSchema, type ZaloLinkStatusResponseDto } from "./dto/zalo-link-status.dto";
import { PrismaService } from "../../common/database/prisma.service";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { AuditWriterService } from "../audit/audit-writer.service";
import type { AuditChannel, AuditContext } from "../audit/audit.types";
import { OutboxWriterService } from "../events/outbox-writer.service";
import { EscalationsService } from "../escalations/escalations.service";
import { UsersService } from "../users/users.service";
import { CurriculumService } from "../curriculum/curriculum.service";
import type { PrismaTransactionClient } from "../../common/database/base.repository";
import { CohortsRepository } from "./cohorts.repository";
import {
  AttendanceOverrideService,
  type AssignZoomIntervalsResult,
  type AttendanceOverrideResult,
} from "./attendance-override.service";
import type { AttendanceOverrideBody } from "./dto/override-attendance.dto";
import { AttendanceBoardService, type AttendanceBoard } from "./attendance-board.service";
import { randomBytes } from "node:crypto";
import { timingSafeStringEqual } from "../../common/utils/timing-safe.util";
import {
  extractYoutubeVideoId,
  normalizeSessionLocationInput,
  toStoredTrainerAssignmentRole,
  toPublicTrainerAssignmentRole,
  checkinWindowIndex,
  checkinWindowEnd,
  computeCheckinCode,
  CHECKIN_LATE_THRESHOLD_MINUTES,
  CHECKIN_OPEN_BEFORE_MINUTES,
  RETURN_TO_DRAFT_FROM_STATUSES,
} from "./cohorts.types";
import type {
  CohortResponseDto,
  CohortSessionRecord,
  CohortSessionResponseDto,
  ReleasedCohortSessionRecord,
  ReleasedCohortSessionResponseDto,
  SetAssignmentDeadlineResponseDto,
  SetBaiTapBatBuocResponseDto,
  StudentHocBuDto,
  RecordedCohortSessionRecord,
  SetSessionRecordingResponseDto,
  CohortSessionLocationDto,
  SetSessionLocationBodyInput,
  SetSessionLocationInput,
  SetSessionLocationResponseDto,
  UpdatedSessionLocationRecord,
  CohortWithCurriculumStatusRecord,
  ProvisionTelegramContextInput,
  ProvisionTelegramContextResult,
  ProvisionableTelegramContextType,
  RescheduleSessionInput,
  StaffCohortSummaryResult,
  TelegramContextForCohortTypeRecord,
  UpcomingSessionDto,
  UpcomingSessionRecord,
  PastSessionDto,
  PastSessionRecord,
  PastSessionRecordingState,
  SessionRecordingFileRecord,
  StudentCohortSessionRecord,
  CohortRecord,
  CreateCohortSessionInput,
  CreatedCohortResponseDto,
  CreatedCohortSessionRecord,
  CreatedCohortSessionResponseDto,
  CohortStatus,
  StaffCohortResponseDto,
  StaffCohortSessionRecord,
  StaffCohortSessionResponseDto,
  AssignTrainerResult,
  AssignableTrainerRole,
  CohortSessionDetailResponseDto,
  CohortSessionStatus,
  StudentSessionDetailRecord,
  OpenCheckinResponseDto,
  OpenedCheckinRecord,
  CheckinCodeResponseDto,
  CheckinAttendeesResponseDto,
  SelfCheckinResponseDto,
  CohortStaffDefaultsDto,
  SessionStaffingDto,
  SessionStaffRole,
  CohortStaffRosterDto,
  CohortStaffCandidateDto,
} from "./cohorts.types";
import type { CreateCohortBody } from "./dto/create-cohort.dto";
import type { CreateCohortSessionsBody } from "./dto/create-cohort-sessions.dto";
import { Prisma } from "@prisma/client";
import { ACTIVE_ENROLLMENT_STATUS } from "./cohorts.types";
import { SubmissionsRepository } from "../submissions/submissions.repository";
import { recomputeLessonProgress } from "../lesson-progress/lesson-progress.repository";
import {
  zoomLicenseConflict,
  zoomLicenseConflictWithinRequest,
  zoomWindowsConflict,
} from "./zoom-host.rules";

function isCurriculumAccessTriggerViolation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { code, meta, name, message } = error as {
    code?: unknown;
    meta?: { code?: unknown };
    name?: unknown;
    message?: unknown;
  };
  return (code === "P2010" && meta?.code === "P0001")
    || (name === "PrismaClientUnknownRequestError"
      && typeof message === "string"
      && message.includes("P0001"));
}

const DEADLINE_CHECK_CONSTRAINT = "chk_cohort_sessions_deadline_after_start";

function isSessionStaffUniqueViolation(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) return error.code === "P2002";
  if (!error || typeof error !== "object") return false;
  const candidate = error as { code?: unknown; meta?: { code?: unknown }; message?: unknown };
  return (candidate.code === "P2010" && candidate.meta?.code === "23505")
    || (typeof candidate.message === "string" && candidate.message.includes("23505"));
}

/**
 * Vi phạm `chk_cohort_sessions_deadline_after_start` (23514). Prisma không gắn mã cho lỗi CHECK:
 * nó ném `PrismaClientUnknownRequestError` với tên constraint nằm trong message.
 */
function isDeadlineCheckViolation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { meta, message } = error as { meta?: { code?: unknown }; message?: unknown };
  if (meta?.code === "23514") return true;
  return typeof message === "string" && message.includes(DEADLINE_CHECK_CONSTRAINT);
}

function deadlineBeforeSession(): HncaException {
  return new HncaException({
    code: "DEADLINE_BEFORE_SESSION",
    message: "assignment_deadline must not be before the session start (session_date).",
  });
}

/** Trạng thái bản ghi của một buổi, cùng luật `ZoomRecordingService.getStudentRecording`: có phần chọn được ⇒ `co` khi buổi
 * đã qua bước cắt đầu/cuối, chưa qua thì `dang_xu_ly`; chưa có phần nào mà còn dòng đang chờ hoặc sẽ thử lại ⇒ `dang_xu_ly`;
 * còn lại `chua_co`. */
function recordingState(files: SessionRecordingFileRecord[]): PastSessionRecordingState {
  const copied = files.flatMap((file) =>
    file.status === "copied" && file.r2Key !== null && file.meetingUuid !== null
      ? [{ id: file.fileId.toString(), meetingUuid: file.meetingUuid, recordingType: file.recordingType, recordingStart: file.recordingStart, r2Key: file.r2Key }]
      : [],
  );
  if (selectRecordingParts(copied).length > 0) return files.every((file) => file.videoMo) ? "co" : "dang_xu_ly";
  return files.some((file) => file.status === "pending" || file.status === "copying" || file.retriable) ? "dang_xu_ly" : "chua_co";
}

function toUpcomingSessionDto(row: UpcomingSessionRecord): UpcomingSessionDto {
  const session: UpcomingSessionDto = {
    cohort_session_id: Number(row.cohortSessionId),
    cohort_id: Number(row.cohortId),
    cohort_code: row.cohortCode,
    session_number: row.sessionNumber,
    title: row.title,
    start_time: row.sessionDate.toISOString(),
    end_time: new Date(row.sessionDate.getTime() + row.durationMinutes * 60_000).toISOString(),
    is_rescheduled: row.isRescheduled,
  };
  if (row.meetingUrl !== null) session.meeting_url = row.meetingUrl;
  return session;
}

/**
 * Application Service cho các command đã freeze cho `CohortsModule`:
 *   - `POST /v1/cohorts/:id/open-enrollment`   (SPEC-api §14 / SPEC-web §8)
 *   - `POST /v1/cohort-sessions/:id/reschedule`(SPEC-api §14 / SPEC-web §8)
 *   - `POST /v1/cohorts`                        (SPEC-web §8 v4.11, lệnh 5)
 *   - `POST /v1/cohorts/:id/sessions`           (SPEC-web §8 v4.11, lệnh 6)
 *
 * Hai lệnh sau là "lệnh khai sinh dữ liệu" thêm ở v4.11 — trước đó không có
 * đường hợp lệ nào sinh ra lớp học đầu tiên. Ngoài danh sách này không tự
 * sáng tác endpoint (RULES "No spec → no code"); route sửa/xoá chưa đặc tả
 * (§8a mục 4).
 *
 * Cả hai đều thuộc Class A theo §7, nhưng generic Web idempotency
 * (`he_thong.idempotency_records`) vẫn tắt (`CONTRA-14` mở) — chạy như
 * business transaction thường: domain invariant check + business write +
 * outbox write cùng MỘT `prisma.$transaction`, giống quy ước B7.
 */

/** Trần số học viên mỗi lượt gửi email nhắc liên kết Zalo. */
export const LINK_REMINDER_MAX_PER_RUN = 200;
@Injectable()
export class CohortsService {
  private readonly logger = new Logger(CohortsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cohortsRepo: CohortsRepository,
    private readonly outbox: OutboxWriterService,
    private readonly audit: AuditWriterService,
    private readonly escalationsService?: EscalationsService,
    private readonly usersService?: UsersService,
    private readonly curriculumService?: CurriculumService,
    @Optional() private readonly submissionsRepo?: SubmissionsRepository,
  ) {
    this.attendanceOverride = new AttendanceOverrideService(prisma, audit);
    this.attendanceBoard = new AttendanceBoardService(prisma);
  }

  private readonly attendanceOverride: AttendanceOverrideService;
  private readonly attendanceBoard: AttendanceBoardService;

  /** `GET /v1/cohort-sessions/:id/diem-danh` — dữ liệu thẻ Điểm danh của trang buổi quản trị (T3). */
  getSessionAttendanceBoard(sessionId: bigint): Promise<AttendanceBoard> {
    return this.attendanceBoard.getBoard(sessionId);
  }

  /** `POST /v1/cohort-sessions/:id/zoom-intervals/assign` — `.ai/DC-sua-tay-diem-danh.md` T1. */
  assignZoomIntervals(
    sessionId: bigint,
    intervalIds: readonly bigint[],
    enrollmentId: bigint,
    actorId: bigint,
    auditContext: AuditContext,
  ): Promise<AssignZoomIntervalsResult> {
    return this.attendanceOverride.assignIntervals(sessionId, intervalIds, enrollmentId, actorId, auditContext);
  }

  /** `POST /v1/cohort-sessions/:id/zoom-intervals/unassign`. */
  unassignZoomIntervals(
    sessionId: bigint,
    intervalIds: readonly bigint[],
    auditContext: AuditContext,
  ): Promise<AssignZoomIntervalsResult> {
    return this.attendanceOverride.unassignIntervals(sessionId, intervalIds, auditContext);
  }

  /** `PUT /v1/cohort-sessions/:id/attendance/:enrollmentId`. */
  overrideSessionAttendance(
    sessionId: bigint,
    enrollmentId: bigint,
    body: AttendanceOverrideBody,
    actorId: bigint,
    auditContext: AuditContext,
  ): Promise<AttendanceOverrideResult> {
    return this.attendanceOverride.overrideAttendance(sessionId, enrollmentId, body, actorId, auditContext);
  }

  async grantCurriculumAccess(
    cohortId: bigint,
    curriculumVersionId: bigint,
    actorId: bigint,
    kenh: AuditChannel,
  ): Promise<{ created: boolean }> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const pin = await this.cohortsRepo.findCohortCurriculumPin(cohortId, { tx });
        if (pin === null) {
          throw new HncaException({ code: "COHORT_NOT_FOUND", message: "Cohort not found." });
        }
        const version = await this.cohortsRepo.findCurriculumVersionForAccess(
          curriculumVersionId,
          { tx },
        );
        if (!version || version.courseId !== pin.courseId || version.status !== "published") {
          throw new HncaException({
            code: "INVALID_STATE_TRANSITION",
            message: "Curriculum version must be published and belong to the cohort course.",
          });
        }
        // Chỉ version tạo sau version lớp đang ghim (id identity tăng dần). Cấp chính version
        // đang ghim hoặc version cũ hơn mở bài lớp chưa release qua đường đọc version được cấp.
        if (curriculumVersionId <= pin.curriculumVersionId) {
          throw new HncaException({
            code: "INVALID_STATE_TRANSITION",
            message: "Curriculum version must be newer than the cohort's pinned version.",
          });
        }
        const created = await this.cohortsRepo.grantCurriculumAccess(
          cohortId,
          curriculumVersionId,
          actorId,
          { tx },
        );
        if (created) {
          await this.audit.write(tx, {
            actorId,
            kenh,
            action: "web.cohort.grant_curriculum_access",
            resourceType: "cohort",
            resourceId: cohortId,
            beforeState: null,
            afterState: { curriculum_version_id: curriculumVersionId.toString() },
            ipAddress: null,
            userAgent: null,
          });
        }
        return { created };
      });
    } catch (error) {
      if (isCurriculumAccessTriggerViolation(error)) {
        throw new HncaException({
          code: "INVALID_STATE_TRANSITION",
          message: "Curriculum version state changed concurrently.",
        });
      }
      throw error;
    }
  }

  async revokeCurriculumAccess(
    cohortId: bigint,
    curriculumVersionId: bigint,
    actorId: bigint,
    kenh: AuditChannel,
  ): Promise<{ revoked: boolean }> {
    return this.prisma.$transaction(async (tx) => {
      const revoked = await this.cohortsRepo.revokeCurriculumAccess(
        cohortId,
        curriculumVersionId,
        { tx },
      );
      if (revoked) {
        await this.audit.write(tx, {
          actorId,
          kenh,
          action: "web.cohort.revoke_curriculum_access",
          resourceType: "cohort",
          resourceId: cohortId,
          beforeState: { curriculum_version_id: curriculumVersionId.toString() },
          afterState: null,
          ipAddress: null,
          userAgent: null,
        });
      }
      return { revoked };
    });
  }

  async listStaffCohorts(
    actorUserId: bigint,
    isAdminBypass: boolean,
    status: CohortStatus | null,
    limit: number,
    cursor: { id: bigint } | null,
  ): Promise<{ rows: StaffCohortResponseDto[]; nextCursor: bigint | null }> {
    const rows = await this.cohortsRepo.findStaffCohorts(
      actorUserId,
      isAdminBypass,
      status,
      cursor?.id ?? null,
      limit + 1,
    );
    const pageRows = rows.slice(0, limit);
    return {
      rows: pageRows.map((row) => ({
        id: row.id.toString(),
        code: row.code,
        title: row.title,
        status: row.status,
        start_date: row.startDate.toISOString().slice(0, 10),
        end_date: row.endDate?.toISOString().slice(0, 10) ?? null,
        timezone: row.timezone,
        capacity: row.capacity,
        enrolled_count: row.enrolledCount,
        my_role: row.myRole,
        delivery_mode: row.deliveryMode,
        self_paced_pace_days: row.selfPacedPaceDays,
        zalo_group_invite_url: row.zaloGroupInviteUrl,
        cho_phep_hoi_be_thong: row.choPhepHoiBeThong,
      })),
      nextCursor: rows.length > limit ? pageRows.at(-1)?.id ?? null : null,
    };
  }

  async setZaloGroupInviteUrl(
    cohortId: bigint,
    zaloGroupInviteUrl: string | null,
    auditContext: AuditContext,
  ): Promise<{ zalo_group_invite_url: string | null }> {
    return this.prisma.$transaction(async (tx) => {
      const outcome = await this.cohortsRepo.setZaloGroupInviteUrl(cohortId, zaloGroupInviteUrl, { tx });
      if (outcome === "not_found") throw new HncaException({ code: "COHORT_NOT_FOUND", message: "Cohort not found." });
      if (outcome === "blocked_enrollable") {
        throw new HncaException({
          code: "COHORT_MISSING_ZALO_GROUP",
          message: "Cohort is accepting enrollments; the Zalo group link can be replaced but not removed.",
        });
      }
      await this.audit.write(tx, {
        actorId: auditContext.actorId,
        kenh: auditContext.kenh,
        action: "web.cohort.set_zalo_group_invite_url",
        resourceType: "cohort",
        resourceId: cohortId,
        beforeState: null,
        afterState: { zalo_group_invite_url: zaloGroupInviteUrl },
        ipAddress: auditContext.ipAddress,
        userAgent: auditContext.userAgent,
      });
      return { zalo_group_invite_url: zaloGroupInviteUrl };
    });
  }

  /**
   * `PATCH /v1/cohorts/:id/hoi-be-thong` — khoá dòng lớp để `before_state` là đúng giá trị bị
   * thay; UPDATE và audit cùng transaction.
   */
  async setHoiBeThong(
    cohortId: bigint,
    choPhepHoiBeThong: boolean,
    auditContext: AuditContext,
  ): Promise<{ cho_phep_hoi_be_thong: boolean }> {
    return this.prisma.$transaction(async (tx) => {
      const before = await this.cohortsRepo.lockCohortHoiBeThong(cohortId, { tx });
      if (before === null) throw new HncaException({ code: "COHORT_NOT_FOUND", message: "Cohort not found." });
      await this.cohortsRepo.setCohortHoiBeThong(cohortId, choPhepHoiBeThong, { tx });
      await this.audit.write(tx, {
        actorId: auditContext.actorId,
        kenh: auditContext.kenh,
        action: "web.cohort.set_hoi_be_thong",
        resourceType: "cohort",
        resourceId: cohortId,
        beforeState: { cho_phep_hoi_be_thong: before },
        afterState: { cho_phep_hoi_be_thong: choPhepHoiBeThong },
        ipAddress: auditContext.ipAddress,
        userAgent: auditContext.userAgent,
      });
      return { cho_phep_hoi_be_thong: choPhepHoiBeThong };
    });
  }

  /**
   * `PATCH /v1/cohorts/:id/zoom-auto` — khoá dòng lớp rồi mới ghi cờ. Bật cờ lấy khoá host Zoom và kiểm
   * mọi buổi tương lai của lớp với các buổi Zoom sẵn có: chồng giờ ⇒ `409 ZOOM_LICENSE_CONFLICT`, cờ
   * không đổi. Tắt cờ chỉ đổi cờ; meeting đã tạo không bị xoá.
   */
  async setZoomAuto(
    cohortId: bigint,
    zoomAuto: boolean,
    auditContext: AuditContext,
  ): Promise<{ zoom_auto: boolean }> {
    return this.prisma.$transaction(async (tx) => {
      const before = await this.cohortsRepo.lockCohortZoomAutoForUpdate(cohortId, { tx });
      if (before === null) throw new HncaException({ code: "COHORT_NOT_FOUND", message: "Cohort not found." });
      await this.cohortsRepo.lockZoomCohort(cohortId, { tx });
      if (zoomAuto && !before) {
        await this.cohortsRepo.lockZoomHost({ tx });
        const conflict = await this.cohortsRepo.findZoomConflictForCohortFutureSessions(cohortId, { tx });
        if (conflict) throw zoomLicenseConflict(conflict);
      }
      await this.cohortsRepo.setCohortZoomAuto(cohortId, zoomAuto, { tx });
      await this.audit.write(tx, {
        actorId: auditContext.actorId,
        kenh: auditContext.kenh,
        action: "web.cohort.set_zoom_auto",
        resourceType: "cohort",
        resourceId: cohortId,
        beforeState: { zoom_auto: before },
        afterState: { zoom_auto: zoomAuto },
        ipAddress: auditContext.ipAddress,
        userAgent: auditContext.userAgent,
      });
      return { zoom_auto: zoomAuto };
    });
  }

  /**
   * `PATCH /v1/cohort-sessions/:id/assignment-deadline` — `null` xoá hạn. Hạn trước
   * `session_date` ⇒ `400 DEADLINE_BEFORE_SESSION`, kiểm sau khi khoá dòng buổi nên `session_date`
   * không đổi giữa lúc kiểm và lúc ghi. Buổi đã huỷ vẫn sửa được. Bài đã nộp giữ nguyên cờ nộp
   * muộn; hạn mới chỉ tác động tới bài nộp sau. AA/SA sửa mọi lớp; trainer/mentor chỉ lớp mình được
   * gán — kiểm sau khi khoá dòng buổi, trước mọi kiểm nghiệp vụ và trước khi ghi.
   */
  async setSessionAssignmentDeadline(
    sessionId: bigint,
    actorUserId: bigint,
    isAdminBypass: boolean,
    assignmentDeadline: Date | null,
    auditContext: AuditContext,
  ): Promise<SetAssignmentDeadlineResponseDto> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const session = await this.cohortsRepo.lockSessionForDeadline(sessionId, { tx });
        if (!session) {
          throw new HncaException({ code: "SESSION_NOT_FOUND", message: "Cohort session not found." });
        }
        await this.assertActorAssignedToCohort(session.cohortId, actorUserId, isAdminBypass, tx);
        if (assignmentDeadline !== null && assignmentDeadline.getTime() < session.sessionDate.getTime()) {
          throw deadlineBeforeSession();
        }
        await this.cohortsRepo.setSessionAssignmentDeadline(sessionId, assignmentDeadline, { tx });
        await this.audit.write(tx, {
          actorId: auditContext.actorId,
          kenh: auditContext.kenh,
          action: "web.cohort_session.set_assignment_deadline",
          resourceType: "cohort_session",
          resourceId: sessionId,
          beforeState: { assignment_deadline: session.assignmentDeadline?.toISOString() ?? null },
          afterState: { assignment_deadline: assignmentDeadline?.toISOString() ?? null },
          reason: null,
          ipAddress: auditContext.ipAddress,
          userAgent: auditContext.userAgent,
        });
        return {
          id: sessionId.toString(),
          session_date: session.sessionDate.toISOString(),
          assignment_deadline: assignmentDeadline?.toISOString() ?? null,
        };
      });
    } catch (error) {
      if (isDeadlineCheckViolation(error)) throw deadlineBeforeSession();
      throw error;
    }
  }

  /**
   * `PATCH /v1/cohort-sessions/:id/bai-tap-bat-buoc` — bật/tắt việc buổi này tính vào điều kiện cấp
   * chứng nhận. Khoá dòng buổi trước khi đọc giá trị cũ để audit ghi đúng trạng thái đã đổi. AA/SA
   * sửa mọi lớp; trainer/mentor chỉ lớp mình được gán, kiểm ngay sau khi khoá dòng buổi.
   */
  async setSessionBaiTapBatBuoc(
    sessionId: bigint,
    actorUserId: bigint,
    isAdminBypass: boolean,
    batBuoc: boolean,
    auditContext: AuditContext,
  ): Promise<SetBaiTapBatBuocResponseDto> {
    return this.prisma.$transaction(async (tx) => {
      const session = await this.cohortsRepo.lockSessionForBaiTapBatBuoc(sessionId, { tx });
      if (!session) {
        throw new HncaException({ code: "SESSION_NOT_FOUND", message: "Cohort session not found." });
      }
      await this.assertActorAssignedToCohort(session.cohortId, actorUserId, isAdminBypass, tx);
      await this.cohortsRepo.setSessionBaiTapBatBuoc(sessionId, batBuoc, { tx });
      await this.audit.write(tx, {
        actorId: auditContext.actorId,
        kenh: auditContext.kenh,
        action: "web.cohort_session.set_bai_tap_bat_buoc",
        resourceType: "cohort_session",
        resourceId: sessionId,
        beforeState: { bai_tap_bat_buoc: session.baiTapBatBuoc },
        afterState: { bai_tap_bat_buoc: batBuoc },
        reason: null,
        ipAddress: auditContext.ipAddress,
        userAgent: auditContext.userAgent,
      });
      return { id: sessionId.toString(), bai_tap_bat_buoc: batBuoc };
    });
  }

  /** Lịch học bù đang hiệu lực của học viên ở lớp gốc `cohortId`. */
  async listStudentHocBu(userId: bigint, cohortId: bigint): Promise<StudentHocBuDto[]> {
    const rows = await this.cohortsRepo.findStudentHocBu(userId, cohortId);
    return rows.map((row) => ({
      id: row.id.toString(),
      buoi_goc: { so_thu_tu: row.buoiGoc.soThuTu, ten_buoi: row.buoiGoc.tenBuoi },
      buoi_bu: {
        id: Number(row.buoiBu.id),
        session_date: row.buoiBu.sessionDate.toISOString(),
        duration_minutes: row.buoiBu.durationMinutes,
        end_time: new Date(row.buoiBu.sessionDate.getTime() + row.buoiBu.durationMinutes * 60_000).toISOString(),
        timezone: row.buoiBu.timezone,
      },
    }));
  }

  async listStaffCohortSessions(
    actorUserId: bigint,
    isAdminBypass: boolean,
    cohortId: bigint,
    limit: number,
    cursor: { sessionDate: Date; id: bigint } | null,
  ): Promise<{
    rows: StaffCohortSessionResponseDto[];
    nextCursor: { sessionDate: Date; id: bigint } | null;
  }> {
    const rows = await this.cohortsRepo.findStaffCohortSessions(
      actorUserId,
      isAdminBypass,
      cohortId,
      limit + 1,
      cursor,
    );
    const pageRows = rows.slice(0, limit);
    const lastRow = pageRows.at(-1);

    return {
      rows: pageRows.map((row) => this.toStaffCohortSessionDto(row)),
      nextCursor:
        rows.length > limit && lastRow !== undefined
          ? { sessionDate: lastRow.sessionDate, id: lastRow.id }
          : null,
    };
  }

  /**
   * `POST /v1/cohorts/:id/trainers`: `user_roles` thuộc UsersModule nên role
   * phải được kiểm qua facade trước write. Bỏ check này sẽ cấp P-STAFF cho
   * học viên qua `trainer_assignments`, tức một lỗ hổng phân quyền thật.
   */
  async assignTrainer(
    cohortId: bigint,
    trainerId: bigint,
    role: AssignableTrainerRole,
    auditContext: AuditContext,
  ): Promise<AssignTrainerResult> {
    const usersService = this.usersService;
    if (!usersService) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "UsersService is required to assign a trainer.",
      });
    }

    return this.prisma.$transaction(async (tx) => {
      const cohort = await this.cohortsRepo.findCohortIdIfExists(cohortId, {
        tx,
      });
      if (!cohort) {
        throw new HncaException({
          code: "COHORT_NOT_FOUND",
          message: "Cohort not found.",
        });
      }

      const roles = await usersService.getRolesByUserId(trainerId, tx);
      if (!roles) {
        throw new HncaException({
          code: "USER_NOT_FOUND",
          message: "User not found.",
        });
      }
      if (!roles.includes("trainer") && !roles.includes("mentor") && !roles.includes("academic_admin")) {
        throw new HncaException({
          code: "NOT_A_TRAINER_OR_MENTOR",
          message: "Assigned user must have trainer, mentor, or academic admin role.",
        });
      }
      const storedRole = toStoredTrainerAssignmentRole(role);
      const created = await this.cohortsRepo.assignTrainerIfAbsent(
        trainerId,
        cohortId,
        storedRole,
        { tx },
      );

      if (created) {
        await this.audit.write(tx, {
          actorId: auditContext.actorId,
          kenh: auditContext.kenh,
          action: "web.cohort.assign_trainer",
          resourceType: "cohort",
          resourceId: cohortId,
          beforeState: null,
          afterState: {
            trainer_id: trainerId.toString(),
            role: storedRole,
          },
          ipAddress: auditContext.ipAddress,
          userAgent: auditContext.userAgent,
        });
      }

      return { created };
    });
  }

  async listCohortStaffRoster(
    cohortId: bigint,
    actorUserId: bigint,
    isAdminBypass: boolean,
  ): Promise<CohortStaffRosterDto[]> {
    if (!isAdminBypass && !(await this.cohortsRepo.isTrainerAssignedToCohort(cohortId, actorUserId))) {
      throw new HncaException({ code: "NOT_ASSIGNED", message: "Actor is not assigned to this cohort." });
    }
    return (await this.cohortsRepo.findCohortStaffRoster(cohortId)).map((row) => ({
      user_id: row.userId.toString(),
      ho_ten: row.hoTen,
      role: toPublicTrainerAssignmentRole(row.role),
    }));
  }

  async listCohortStaffCandidates(cohortId: bigint): Promise<CohortStaffCandidateDto[]> {
    if (!(await this.cohortsRepo.findCohortIdIfExists(cohortId))) {
      throw new HncaException({ code: "COHORT_NOT_FOUND", message: "Cohort not found." });
    }
    if (!this.usersService) {
      throw new HncaException({ code: "INTERNAL_SERVER_ERROR", message: "UsersService is required to list staff candidates." });
    }
    return (await this.usersService.listCohortStaffCandidates(cohortId)).map((row) => ({
      user_id: row.id.toString(), ho_ten: row.hoTen,
    }));
  }

  async removeTrainerFromCohort(cohortId: bigint, trainerId: bigint): Promise<{ removed: boolean }> {
    const escalationsService = this.escalationsService;
    if (!escalationsService) {
      throw new HncaException({ code: "INTERNAL_SERVER_ERROR", message: "EscalationsService is required to remove cohort staff." });
    }
    return this.prisma.$transaction(async (tx) => {
      if (!(await this.cohortsRepo.lockCohortForStaffRemoval(cohortId, { tx }))) {
        throw new HncaException({ code: "COHORT_NOT_FOUND", message: "Cohort not found." });
      }
      await this.cohortsRepo.lockTrainerAssignmentForStaffRemoval(cohortId, trainerId, { tx });
      if (await escalationsService.countOpenTicketsAssignedToStaffInCohort(cohortId, trainerId, tx)) {
        throw new HncaException({ code: "STAFF_HAS_OPEN_ESCALATIONS", message: "Reassign open escalations before removing cohort staff." });
      }
      const futureSessionIds = await this.cohortsRepo.findFutureSessionIdsForStaffRemoval(cohortId, { tx });
      await this.cohortsRepo.deleteSessionStaffForUser(futureSessionIds, trainerId, { tx });
      await this.cohortsRepo.clearCohortDefaultsForStaff(cohortId, trainerId, { tx });
      return { removed: await this.cohortsRepo.deleteTrainerAssignment(cohortId, trainerId, { tx }) };
    });
  }

  async getCohortStaffDefaults(
    cohortId: bigint,
    actorUserId: bigint,
    isAdminBypass: boolean,
  ): Promise<CohortStaffDefaultsDto> {
    const defaults = await this.cohortsRepo.findCohortStaffDefaults(cohortId);
    if (!defaults) {
      throw new HncaException({ code: "COHORT_NOT_FOUND", message: "Cohort not found." });
    }
    if (!isAdminBypass && !(await this.cohortsRepo.isTrainerAssignedToCohort(cohortId, actorUserId))) {
      throw new HncaException({ code: "NOT_ASSIGNED", message: "Actor is not assigned to this cohort." });
    }
    return this.toCohortStaffDefaultsDto(defaults);
  }

  async setCohortStaffDefaults(
    cohortId: bigint,
    actorUserId: bigint,
    defaults: { leadId: bigint | null; assistantId: bigint | null; technicianId: bigint | null },
  ): Promise<CohortStaffDefaultsDto> {
    return this.prisma.$transaction(async (tx) => {
      if (!(await this.cohortsRepo.lockCohortForStaffRemoval(cohortId, { tx }))) {
        throw new HncaException({ code: "COHORT_NOT_FOUND", message: "Cohort not found." });
      }
      const existing = await this.cohortsRepo.findCohortStaffDefaults(cohortId, { tx });
      if (!existing) {
        throw new HncaException({ code: "COHORT_NOT_FOUND", message: "Cohort not found." });
      }
      await this.assertAssignedStaff(cohortId, [defaults.leadId, defaults.assistantId, defaults.technicianId], tx);
      await this.cohortsRepo.updateCohortStaffDefaults(cohortId, defaults, { tx });
      return this.toCohortStaffDefaultsDto(defaults);
    });
  }

  async getSessionStaffing(
    sessionId: bigint,
    actorUserId: bigint,
    isAdminBypass: boolean,
  ): Promise<SessionStaffingDto> {
    const session = await this.cohortsRepo.findSessionById(sessionId);
    if (!session) {
      throw new HncaException({ code: "SESSION_NOT_FOUND", message: "Cohort session not found." });
    }
    if (!isAdminBypass && !(await this.cohortsRepo.isTrainerAssignedToCohort(session.cohortId, actorUserId))) {
      throw new HncaException({ code: "NOT_ASSIGNED", message: "Actor is not assigned to this cohort." });
    }
    return this.toSessionStaffingDto(await this.cohortsRepo.findSessionStaffing(sessionId));
  }

  async setSessionStaff(
    sessionId: bigint,
    actorUserId: bigint,
    role: SessionStaffRole,
    userId: bigint | null,
  ): Promise<SessionStaffingDto> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const session = await this.cohortsRepo.lockSessionForStaffing(sessionId, { tx });
        if (!session) {
          throw new HncaException({ code: "SESSION_NOT_FOUND", message: "Cohort session not found." });
        }
        if (userId === null) {
          await this.cohortsRepo.clearSessionStaff(sessionId, role, { tx });
        } else {
          await this.assertAssignedStaff(session.cohortId, [userId], tx);
          await this.cohortsRepo.createSessionStaff(sessionId, userId, role, actorUserId, { tx });
        }
        return this.toSessionStaffingDto(await this.cohortsRepo.findSessionStaffing(sessionId, { tx }));
      });
    } catch (error) {
      if (isSessionStaffUniqueViolation(error)) {
        throw new HncaException({ code: "SESSION_STAFF_CONFLICT", message: "Session staff role or user is already assigned." });
      }
      throw error;
    }
  }

  async applyCohortStaffDefaults(
    cohortId: bigint,
    actorUserId: bigint,
  ): Promise<{ applied: number }> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        if (!(await this.cohortsRepo.lockCohortForStaffRemoval(cohortId, { tx }))) {
          throw new HncaException({ code: "COHORT_NOT_FOUND", message: "Cohort not found." });
        }
        const defaults = await this.cohortsRepo.findCohortStaffDefaults(cohortId, { tx });
        if (!defaults) {
          throw new HncaException({ code: "COHORT_NOT_FOUND", message: "Cohort not found." });
        }
        const assignments: Array<{ role: SessionStaffRole; userId: bigint | null }> = [
          { role: "lead", userId: defaults.leadId },
          { role: "assistant", userId: defaults.assistantId },
          { role: "technician", userId: defaults.technicianId },
        ];
        await this.assertAssignedStaff(cohortId, assignments.map((assignment) => assignment.userId), tx);
        const sessionIds = await this.cohortsRepo.findNonCancelledSessionIds(cohortId, { tx });
        let applied = 0;
        for (const sessionId of sessionIds) {
          for (const assignment of assignments) {
            if (assignment.userId !== null) {
              applied += await this.cohortsRepo.insertSessionStaffIfRoleVacant(
                sessionId, assignment.userId, assignment.role, actorUserId, { tx },
              );
            }
          }
        }
        return { applied };
      });
    } catch (error) {
      if (isSessionStaffUniqueViolation(error)) {
        throw new HncaException({ code: "SESSION_STAFF_CONFLICT", message: "Session staff role or user is already assigned." });
      }
      throw error;
    }
  }

  private async assertAssignedStaff(
    cohortId: bigint,
    userIds: Array<bigint | null>,
    tx: PrismaTransactionClient,
  ): Promise<void> {
    for (const userId of new Set(userIds.filter((value): value is bigint => value !== null))) {
      if (!(await this.cohortsRepo.isTrainerAssignedToCohort(cohortId, userId, { tx }))) {
        throw new HncaException({
          code: "STAFF_NOT_ASSIGNED_TO_COHORT",
          message: "Assigned staff must belong to this cohort.",
        });
      }
    }
  }

  /** AA/SA bypass; còn lại actor phải có row `trainer_assignments` của lớp, sai ⇒ `NOT_ASSIGNED`. */
  private async assertActorAssignedToCohort(
    cohortId: bigint,
    actorUserId: bigint,
    isAdminBypass: boolean,
    tx: PrismaTransactionClient,
  ): Promise<void> {
    if (isAdminBypass) return;
    if (!(await this.cohortsRepo.isTrainerAssignedToCohort(cohortId, actorUserId, { tx }))) {
      throw new HncaException({
        code: "NOT_ASSIGNED",
        message: "Actor is not assigned to this cohort.",
      });
    }
  }

  private toCohortStaffDefaultsDto(defaults: {
    leadId: bigint | null; assistantId: bigint | null; technicianId: bigint | null;
  }): CohortStaffDefaultsDto {
    return {
      lead_id: defaults.leadId?.toString() ?? null,
      assistant_id: defaults.assistantId?.toString() ?? null,
      technician_id: defaults.technicianId?.toString() ?? null,
    };
  }

  private toSessionStaffingDto(
    assignments: Array<{ role: SessionStaffRole; userId: bigint }>,
  ): SessionStaffingDto {
    const byRole = new Map(assignments.map((assignment) => [assignment.role, assignment.userId.toString()]));
    const lead = byRole.get("lead") ?? null;
    const assistant = byRole.get("assistant") ?? null;
    return {
      lead,
      assistant,
      technician: byRole.get("technician") ?? null,
      missingLead: lead === null,
      missingAssistant: assistant === null,
    };
  }

  private toStaffCohortSessionDto(
    row: StaffCohortSessionRecord,
  ): StaffCohortSessionResponseDto {
    return {
      id: Number(row.id),
      session_date: row.sessionDate.toISOString(),
      duration_minutes: row.durationMinutes,
      end_time: new Date(
        row.sessionDate.getTime() + row.durationMinutes * 60_000,
      ).toISOString(),
      status: row.status,
      is_released: row.releasedAt !== null,
      // R-39 là staff read-model: INV-RAG-001 chỉ áp cho học viên R-03,
      // nên staff phải thấy cả tên bài và thông tin vào lớp của buổi chưa mở.
      // Che chúng ở đây làm staff không biết buổi nào cần mở thủ công.
      lesson: {
        id: Number(row.lesson.id),
        order_index: row.lesson.orderIndex,
        title: row.lesson.title,
      },
      assignment_deadline: row.assignmentDeadline?.toISOString() ?? null,
      meeting_provider: row.meetingProvider,
      meeting_url: row.meetingUrl,
      meeting_passcode: row.meetingPasscode,
      meeting_recording_id: row.meetingRecordingId,
      // Remediation F-INT-REM2 (D16) — dùng LẠI `toLocationDto` (một nguồn duy nhất cho luật
      // "location_name null = null", cùng R-03/R-40/`toSetSessionLocationDto`).
      location: this.toLocationDto(row.locationName, row.locationAddress, row.locationMapUrl),
      bai_tap_bat_buoc: row.baiTapBatBuoc,
      co_bai_tap: row.coBaiTap,
      staffing: this.toNamedSessionStaffingDto(row.staffing),
    };
  }

  private toNamedSessionStaffingDto(assignments: Array<{ role: SessionStaffRole; userId: bigint; hoTen: string }>) {
    const byRole = new Map(assignments.map((assignment) => [assignment.role, {
      user_id: assignment.userId.toString(), ho_ten: assignment.hoTen,
    }]));
    const lead = byRole.get("lead") ?? null;
    const assistant = byRole.get("assistant") ?? null;
    return {
      lead,
      assistant,
      technician: byRole.get("technician") ?? null,
      missingLead: lead === null,
      missingAssistant: assistant === null,
    };
  }

  // -------------------------------------------------------------------------
  // 7 lệnh khai sinh dữ liệu — lát B (lệnh 5-6), SPEC-web §8 v4.11 + §8a.
  //
  // Cả hai KHÔNG ghi `audit_logs` (§7.3 SPEC-security liệt kê đích danh 6 lệnh
  // khác) và KHÔNG phát domain event (cột "Domain Events Emitted" của cả hai
  // dòng §8 là "—"). Không tự thêm.
  // -------------------------------------------------------------------------

  /**
   * `POST /v1/cohorts` — Actor `academic_admin`, lệnh khai sinh số 5.
   *
   * LUÔN sinh `draft` (§8a mục 1): repository hard-code `status: "draft"` và
   * DTO không có field `status`. Mở tuyển sinh đi qua `:id/open-enrollment`,
   * nơi INV-001 (curriculum phải `published`) được kiểm — tạo thẳng
   * `enrollment_open` là vòng qua đúng cái kiểm đó.
   *
   * INV-011 kiểm tường minh: `curriculum_version.course_id` phải bằng
   * `courseId` gửi lên. Không có FK nào ép được ràng buộc này (hai FK riêng
   * biệt trỏ hai bảng khác nhau), nên bỏ qua ở đây là lớp học chạy trên giáo
   * trình của MỘT KHOÁ KHÁC mà không gì báo.
   *
   * BỌC `$transaction` + `SELECT ... FOR UPDATE` row version. Lập luận ban đầu
   * "chỉ một câu ghi nên không cần transaction" là SAI và review độc lập bắt
   * đúng: cái quyết định không phải số câu ghi, mà là điều kiện có bị request
   * khác lật giữa chừng hay không. `code` trùng thì UNIQUE index canh được,
   * nhưng `status` của version thì một transaction khác archive được ngay
   * trong khe giữa lúc đọc và lúc INSERT ⇒ cohort mới vẫn gắn vào version
   * `archived`. Cùng loại lỗi đã trả giá ở lệnh 3/4 lát A.
   */
  async createCohort(
    input: CreateCohortBody,
  ): Promise<CreatedCohortResponseDto> {
    const courseId = BigInt(input.courseId);
    const curriculumVersionId = BigInt(input.curriculumVersionId);

    return this.prisma.$transaction(async (tx) => {
    const version = await this.cohortsRepo.lockVersionForCohortBinding(
      curriculumVersionId,
      { tx },
    );
    // Version KHÔNG TỒN TẠI đi chung nhánh với version thuộc course khác, và
    // đó không phải cho tiện: một id không có thật thì đúng nghĩa là "không
    // thuộc course này". §8 chỉ freeze `400 CURRICULUM_COURSE_MISMATCH` cho
    // dòng lệnh 5 — tự thêm nhánh `404 NOT_FOUND` là tự mở rộng error
    // contract (review độc lập bắt ở bản đầu).
    if (version === null || version.courseId !== courseId) {
      throw new HncaException({
        code: "CURRICULUM_COURSE_MISMATCH",
        message:
          "curriculumVersionId does not belong to the given courseId (INV-011).",
      });
    }
    // INV-001 vế thứ hai, nguyên văn §4: "Khi phiên bản chuyển `archived`, nó
    // CHỈ BỊ CẤM GÁN CHO COHORT MỚI, các Cohort cũ vẫn đọc bình thường." Đây
    // chính là chỗ tạo Cohort mới, nên đây là chỗ duy nhất ép được vế đó —
    // `:id/open-enrollment` kiểm `published` nhưng cohort đã gắn version từ
    // trước rồi, quá muộn.
    //
    // `draft` thì KHÔNG chặn: cohort sinh ra cũng là `draft`, giáo trình được
    // publish trước khi mở tuyển sinh là luồng bình thường; INV-001 vế một chỉ
    // ràng buộc lúc chuyển sang `enrollment_open`/`upcoming`.
    //
    // Mã lỗi: `400 ARCHIVED_CURRICULUM`, freeze ở §8 lệnh 5 từ v4.12 (Panda
    // chốt 06/09/2026). KHÔNG dùng chung `UNPUBLISHED_CURRICULUM`: `archived`
    // là *đã từng publish rồi đóng*, không phải *chưa publish* — client cần
    // phân biệt hai ca để hiện đúng thông báo. Trước v4.12 chỗ này trả
    // `BAD_REQUEST` placeholder vì §8 chưa có mã nào hợp nghĩa.
    if (version.status === "archived") {
      throw new HncaException({
        code: "ARCHIVED_CURRICULUM",
        message:
          "Curriculum version is archived and cannot be bound to a new cohort (INV-001).",
      });
    }

    const startDate = parseDateOnly(input.startDate);
    const endDate =
      input.endDate === null || input.endDate === undefined
        ? null
        : parseDateOnly(input.endDate);
    // `chk_cohort_dates`: end_date IS NULL OR end_date >= start_date. So sánh
    // `<`, không phải `<=` — cùng ngày là HỢP LỆ (lớp một buổi).
    if (endDate !== null && endDate.getTime() < startDate.getTime()) {
      throw new HncaException({
        code: "INVALID_DATE_RANGE",
        message: "endDate must be >= startDate (chk_cohort_dates).",
      });
    }

    try {
      const cohort = await this.cohortsRepo.createCohort(
        {
          courseId,
          curriculumVersionId,
          code: input.code,
          title: input.title,
          capacity: input.capacity,
          startDate,
          endDate,
          timezone: input.timezone,
          choPhepHoiBeThong: input.choPhepHoiBeThong,
        },
        { tx },
      );
      return this.toCreatedCohortDto(cohort);
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new HncaException({
          code: "COHORT_CODE_TAKEN",
          message: `code "${input.code}" đã được dùng.`,
        });
      }
      throw err;
    }
    });
  }

  /**
   * `POST /v1/cohorts/:id/sessions` — Actor `academic_admin`, lệnh khai sinh
   * số 6. Nhận MẢNG, ghi trong MỘT transaction.
   *
   * Vì sao transaction là bắt buộc (§8 nói thẳng): ghi nửa vời ⇒ lịch học
   * thiếu buổi, `API-BOT-18` trả sai — và KHÔNG CÓ GÌ ĐỎ, vì mỗi INSERT lẻ
   * đều thành công. Đây là loại hỏng âm thầm, không phải loại vỡ ồn ào.
   *
   * Kiểm trùng TRONG CHÍNH REQUEST trước khi chạm DB: `UNIQUE(cohort_id,
   * lesson_id)` bắt được trùng với dữ liệu ĐÃ CÓ, nhưng hai phần tử trùng
   * nhau trong cùng một mảng thì `createMany` vỡ bằng P2002 khó đọc — và nếu
   * ai đó sau này thêm `skipDuplicates` thì nó lặng lẽ bỏ bớt buổi. Bắt sớm ở
   * đây rẻ và nói đúng tên lỗi.
   */
  async createSessions(
    cohortId: bigint,
    actorUserId: bigint,
    input: CreateCohortSessionsBody,
  ): Promise<CreatedCohortSessionResponseDto[]> {
    return this.prisma.$transaction(async (tx) => {
      // Đồng bộ với removal/apply-defaults: giữ khoá cohort từ lúc đọc default
      // đến khi ghi staffing để removal không thể xen vào giữa hai bước.
      if (!(await this.cohortsRepo.lockCohortForStaffRemoval(cohortId, { tx }))) {
        throw new HncaException({
          code: "COHORT_NOT_FOUND",
          message: "Cohort not found.",
        });
      }
      const cohort = await this.cohortsRepo.findCohortWithCurriculumStatus(
        cohortId,
        { tx },
      );
      if (!cohort) {
        throw new HncaException({
          code: "COHORT_NOT_FOUND",
          message: "Cohort not found.",
        });
      }
      const defaults = await this.cohortsRepo.findCohortStaffDefaults(cohortId, { tx });
      if (!defaults) {
        throw new HncaException({
          code: "COHORT_NOT_FOUND",
          message: "Cohort not found.",
        });
      }
      const validDefaultAssignments: Array<{ role: SessionStaffRole; userId: bigint }> = [];
      for (const assignment of [
        { role: "lead" as const, userId: defaults.leadId },
        { role: "assistant" as const, userId: defaults.assistantId },
        { role: "technician" as const, userId: defaults.technicianId },
      ]) {
        if (
          assignment.userId !== null
          && await this.cohortsRepo.isTrainerAssignedToCohort(cohortId, assignment.userId, { tx })
        ) {
          validDefaultAssignments.push({ role: assignment.role, userId: assignment.userId });
        }
      }

      for (const item of input) {
        // §8: duration_minutes trong [15, 600] — cùng biên với CHECK
        // constraint migration 003. Kiểm ở đây (không phải ở Zod) vì §8
        // freeze mã riêng `400 INVALID_DURATION`.
        if (item.durationMinutes < 15 || item.durationMinutes > 600) {
          throw new HncaException({
            code: "INVALID_DURATION",
            message: "durationMinutes must be between 15 and 600.",
          });
        }
        // `chk_cohort_sessions_deadline_after_start` (migration 051): kiểm trước khi ghi để cả mảng
        // bị từ chối bằng mã riêng, không buổi nào được ghi.
        if (
          item.assignmentDeadline !== null &&
          item.assignmentDeadline !== undefined &&
          new Date(item.assignmentDeadline).getTime() < new Date(item.sessionDate).getTime()
        ) {
          throw deadlineBeforeSession();
        }
      }

      const lessonIds = input.map((item) => BigInt(item.lessonId));
      const seen = new Set<string>();
      for (const lessonId of lessonIds) {
        const key = lessonId.toString();
        if (seen.has(key)) {
          throw new HncaException({
            code: "SESSION_ALREADY_EXISTS",
            message: `lessonId ${key} xuất hiện nhiều lần trong cùng một request.`,
          });
        }
        seen.add(key);
      }

      // INV-002 — MỘT query cho cả mảng, không lặp theo từng phần tử.
      const validIds = await this.cohortsRepo.findLessonIdsInVersion(
        cohort.curriculumVersionId,
        lessonIds,
        { tx },
      );
      const validSet = new Set(validIds.map((id) => id.toString()));
      const stray = lessonIds.find((id) => !validSet.has(id.toString()));
      if (stray !== undefined) {
        // Gộp "lesson không tồn tại" và "lesson của version khác" vào cùng một
        // mã là CỐ Ý: từ góc nhìn của cohort này, cả hai đều là "bài không
        // thuộc giáo trình của lớp", và §8 chỉ freeze một mã cho nhánh này.
        throw new HncaException({
          code: "LESSON_NOT_IN_CURRICULUM",
          message: `lessonId ${stray.toString()} không thuộc curriculum version của cohort này (INV-002).`,
        });
      }

      const inputs: CreateCohortSessionInput[] = input.map((item) => {
        const lessonId = BigInt(item.lessonId);
        return {
          cohortId,
          lessonId,
          sessionDate: new Date(item.sessionDate),
          durationMinutes: item.durationMinutes,
          // `?? null` chứ không để `undefined`: `nullish()` cho phép cả hai, và
          // Prisma coi `undefined` là "bỏ qua field" — với `createManyAndReturn`
          // kết quả trùng nhau, nhưng để `null` tường minh thì kiểu dữ liệu ở
          // `CreateCohortSessionInput` nói đúng ý ("không truyền" = NULL).
          meetingProvider: item.meetingProvider ?? null,
          meetingId: item.meetingId ?? null,
          meetingUrl: item.meetingUrl ?? null,
          meetingPasscode: item.meetingPasscode ?? null,
          assignmentDeadline:
            item.assignmentDeadline === null ||
            item.assignmentDeadline === undefined
              ? null
              : new Date(item.assignmentDeadline),
          calendarEventUid: buildCalendarEventUid(cohortId, lessonId),
        };
      });

      // Lớp Zoom: một host duy nhất ⇒ khoá + kiểm trùng giờ trong cùng transaction với lúc ghi.
      if (await this.cohortsRepo.readCohortZoomAuto(cohortId, { tx })) {
        await this.assertZoomHostFreeForNewSessions(
          inputs.map((input) => ({ startAt: input.sessionDate, durationMinutes: input.durationMinutes })),
          tx,
        );
      }

      try {
        const rows = await this.cohortsRepo.createSessions(inputs, { tx });
        for (const row of rows) {
          for (const assignment of validDefaultAssignments) {
            await this.cohortsRepo.insertSessionStaffIfRoleVacant(
              row.id,
              assignment.userId,
              assignment.role,
              actorUserId,
              { tx },
            );
          }
        }
        return rows.map((row) => this.toCreatedSessionDto(row));
      } catch (err) {
        if (isDeadlineCheckViolation(err)) throw deadlineBeforeSession();
        if (isUniqueViolation(err)) {
          throw new HncaException({
            code: "SESSION_ALREADY_EXISTS",
            message:
              "Một trong các lesson đã có buổi học trong cohort này (UNIQUE(cohort_id, lesson_id)).",
          });
        }
        throw err;
      }
    });
  }

  private toCreatedCohortDto(cohort: CohortRecord): CreatedCohortResponseDto {
    return {
      id: cohort.id.toString(),
      courseId: cohort.courseId.toString(),
      curriculumVersionId: cohort.curriculumVersionId.toString(),
      code: cohort.code,
      title: cohort.title,
      capacity: cohort.capacity,
      startDate: formatDateOnly(cohort.startDate),
      endDate: cohort.endDate === null ? null : formatDateOnly(cohort.endDate),
      timezone: cohort.timezone,
      status: cohort.status,
      choPhepHoiBeThong: cohort.choPhepHoiBeThong,
      createdAt: cohort.createdAt.toISOString(),
      updatedAt: cohort.updatedAt.toISOString(),
    };
  }

  private toCreatedSessionDto(
    row: CreatedCohortSessionRecord,
  ): CreatedCohortSessionResponseDto {
    return {
      id: row.id.toString(),
      cohortId: row.cohortId.toString(),
      lessonId: row.lessonId.toString(),
      sessionDate: row.sessionDate.toISOString(),
      durationMinutes: row.durationMinutes,
      meetingProvider: row.meetingProvider,
      meetingUrl: row.meetingUrl,
      assignmentDeadline:
        row.assignmentDeadline === null
          ? null
          : row.assignmentDeadline.toISOString(),
      calendarEventUid: row.calendarEventUid,
      calendarSequence: row.calendarSequence,
      releasePolicy: row.releasePolicy,
      status: row.status,
      createdAt: row.createdAt.toISOString(),
    };
  }

  /**
   * `POST /v1/cohorts/:id/open-enrollment` — Actor `academic_admin`.
   * Precondition (§14): Cohort `status = 'draft'`, Curriculum liên kết
   * `published` (INV-001). Actor `academic_admin` bỏ qua
   * `CohortResourceGuard`/`trainer_assignments` check (§12.3: "academic_admin,
   * finance_admin, super_admin bỏ qua check này") — route chỉ role-gate qua
   * `RbacGuard`, không có resource-ownership predicate bổ sung.
   *
   * Ghi `audit_logs` bắt buộc — `08. SPEC-security.md` §7.3 (điều kiện 1).
   * `auditContext` BẮT BUỘC (không optional) — đây là 1 trong 3 command §0.4
   * PLAN thiếu actor sẵn, route Web duy nhất gọi vào đây đã qua `AuthGuard`.
   */
  async openEnrollment(
    cohortId: bigint,
    auditContext: AuditContext,
    correlationId?: string,
  ): Promise<CohortResponseDto> {
    return this.prisma.$transaction(async (tx) => {
      const cohort = await this.cohortsRepo.findCohortWithCurriculumStatus(
        cohortId,
        { tx },
      );
      if (!cohort) {
        throw new HncaException({
          code: "COHORT_NOT_FOUND",
          message: "Cohort not found.",
        });
      }
      if (cohort.status !== "draft") {
        throw new HncaException({
          code: "INVALID_STATE_TRANSITION",
          message: `Cohort is "${cohort.status}", not "draft".`,
        });
      }
      if (cohort.curriculumVersionStatus !== "published") {
        throw new HncaException({
          code: "UNPUBLISHED_CURRICULUM",
          message:
            "Curriculum version linked to this cohort is not published (INV-001).",
        });
      }
      if (cohort.zaloGroupInviteUrl === null) {
        throw new HncaException({
          code: "COHORT_MISSING_ZALO_GROUP",
          message: "Cohort has no Zalo group link; set it before opening enrollment.",
        });
      }

      const { count: affected, updatedAt } =
        await this.cohortsRepo.openEnrollmentCas(cohortId, { tx });
      if (affected !== 1) {
        // Race giữa lúc check ở trên và UPDATE CAS này — cùng pattern
        // `publishVersion` (B7): báo lại cùng error code với precondition
        // ban đầu, không đoán state mới.
        this.logger.warn(
          `openEnrollment: CAS UPDATE affected 0 rows for cohortId=${cohortId} — concurrent state change.`,
        );
        throw new HncaException({
          code: "INVALID_STATE_TRANSITION",
          message: "Cohort state changed concurrently.",
        });
      }

      // §7.3 audit write — cùng transaction với UPDATE CAS. `updated_at`
      // là CHÍNH giá trị `openEnrollmentCas` vừa ghi xuống DB (repository trả
      // ngược lên), không phải `new Date()` sinh lại ở đây — cùng bài học
      // `publishVersion` lô 3a (PLAN mục 4.2).
      await this.audit.write(tx, {
        actorId: auditContext.actorId,
        kenh: auditContext.kenh,
        action: "web.cohort.open_enrollment",
        resourceType: "cohort",
        resourceId: cohortId,
        beforeState: {
          status: cohort.status,
          updated_at: cohort.updatedAt.toISOString(),
        },
        afterState: {
          status: "enrollment_open",
          updated_at: updatedAt.toISOString(),
        },
        ipAddress: auditContext.ipAddress,
        userAgent: auditContext.userAgent,
      });

      await this.outbox.emit(tx, {
        eventType: "cohort.enrollment_opened",
        aggregateId: cohortId,
        payload: {
          cohort_id: cohortId.toString(),
          cohort_code: cohort.code,
          course_id: cohort.courseId.toString(),
          curriculum_version_id: cohort.curriculumVersionId.toString(),
        },
        correlationId,
      });

      return this.toCohortDto({
        ...cohort,
        status: "enrollment_open",
        updatedAt,
      });
    });
  }

  /**
   * `POST /v1/cohorts/:id/return-to-draft` — Actor `academic_admin`.
   * Precondition: lớp `enrollment_open` hoặc `upcoming` và không còn ghi danh `active`/`suspended`
   * (`LIVE_ENROLLMENT_STATUSES`). Khoá dòng lớp `FOR UPDATE` trước khi đếm; ghi danh tạo song song đi qua
   * cùng khoá đó rồi đọc lại `status` (`EnrollmentService.createEnrollment`, `WebsiteOrdersService`), nên đúng
   * một bên thắng: ghi danh commit trước ⇒ đếm thấy ⇒ `COHORT_HAS_ENROLLMENTS`; về nháp commit trước ⇒ ghi danh
   * gặp lớp `draft` ⇒ `COHORT_NOT_ACCEPTING`.
   *
   * Ghi `audit_logs` cùng transaction, không phát outbox và không gửi thông báo.
   */
  async returnToDraft(
    cohortId: bigint,
    input: { reason: string },
    auditContext: AuditContext,
  ): Promise<CohortResponseDto> {
    return this.prisma.$transaction(async (tx) => {
      const cohort = await this.cohortsRepo.lockCohortStatusForUpdate(cohortId, { tx });
      if (!cohort) {
        throw new HncaException({ code: "COHORT_NOT_FOUND", message: "Cohort not found." });
      }
      if (!RETURN_TO_DRAFT_FROM_STATUSES.includes(cohort.status as (typeof RETURN_TO_DRAFT_FROM_STATUSES)[number])) {
        throw new HncaException({
          code: "INVALID_STATE_TRANSITION",
          message: `Cohort is "${cohort.status}", not "enrollment_open" or "upcoming".`,
        });
      }

      const live = await this.cohortsRepo.countLiveEnrollments(cohortId, { tx });
      if (live > 0) {
        throw new HncaException({
          code: "COHORT_HAS_ENROLLMENTS",
          message: `Cohort still has ${live} active or suspended enrollment(s).`,
        });
      }

      const { count: affected, updatedAt } = await this.cohortsRepo.returnToDraftCas(cohortId, { tx });
      if (affected !== 1) {
        this.logger.warn(
          `returnToDraft: CAS UPDATE affected 0 rows for cohortId=${cohortId} — concurrent state change.`,
        );
        throw new HncaException({
          code: "INVALID_STATE_TRANSITION",
          message: "Cohort state changed concurrently.",
        });
      }

      await this.audit.write(tx, {
        actorId: auditContext.actorId,
        kenh: auditContext.kenh,
        action: "web.cohort.return_to_draft",
        resourceType: "cohort",
        resourceId: cohortId,
        beforeState: { status: cohort.status, updated_at: cohort.updatedAt.toISOString() },
        afterState: { status: "draft", updated_at: updatedAt.toISOString() },
        reason: input.reason,
        ipAddress: auditContext.ipAddress,
        userAgent: auditContext.userAgent,
      });

      return { id: cohortId.toString(), code: cohort.code, status: "draft", updatedAt: updatedAt.toISOString() };
    });
  }

  async getUpcomingSessionsForStudent(
    actorUserId: bigint,
    cohortId: bigint | null,
    limit: number,
  ): Promise<UpcomingSessionDto[]> {
    // "Upcoming" chưa có literal riêng trong provenance matrix; B16 dùng
    // cùng semantics đã freeze cho API-BOT-23: future + non-cancelled.
    const rows = await this.cohortsRepo.findUpcomingSessionsForStudent(
      actorUserId,
      cohortId,
      limit,
      new Date(),
    );
    if (rows === null) {
      throw new HncaException({
        code: "NOT_ENROLLED",
        message: "No eligible enrollment found.",
      });
    }
    return rows.map(toUpcomingSessionDto);
  }

  /** Cohort-only read for the Zalo group toolset.  The Zalo group route has already proved group
   * membership; do not add an actor predicate here or trainers could not use their own group. */
  async getUpcomingSessionsForCohort(cohortId: bigint, limit: number): Promise<UpcomingSessionDto[]> {
    const rows = await this.cohortsRepo.findUpcomingSessionsForCohort(cohortId, limit, new Date());
    return rows.map(toUpcomingSessionDto);
  }

  /** Buổi đã diễn ra của mọi lớp `active` của học viên, kèm trạng thái bản ghi. `NOT_ENROLLED` khi không có ghi danh `active`. */
  async getPastSessionsForStudent(actorUserId: bigint, limit: number): Promise<PastSessionDto[]> {
    const rows = await this.cohortsRepo.findPastSessionsForStudent(actorUserId, limit, new Date());
    if (rows === null) {
      throw new HncaException({ code: "NOT_ENROLLED", message: "No eligible enrollment found." });
    }
    return this.withRecordingState(rows);
  }

  /** Cohort-only read cho bộ tool nhóm Zalo; cổng nhóm đã xác thực ở ingress, không thêm điều kiện actor. */
  async getPastSessionsForCohort(cohortId: bigint, limit: number): Promise<PastSessionDto[]> {
    return this.withRecordingState(await this.cohortsRepo.findPastSessionsForCohort(cohortId, limit, new Date()));
  }

  private async withRecordingState(rows: PastSessionRecord[]): Promise<PastSessionDto[]> {
    const files = await this.cohortsRepo.findRecordingFilesForSessions(
      rows.filter((row) => row.recordingVisible).map((row) => row.cohortSessionId),
    );
    const filesBySession = new Map<bigint, SessionRecordingFileRecord[]>();
    for (const file of files) {
      const group = filesBySession.get(file.cohortSessionId);
      if (group) group.push(file);
      else filesBySession.set(file.cohortSessionId, [file]);
    }
    return rows.map((row) => ({
      cohort_session_id: Number(row.cohortSessionId),
      cohort_id: Number(row.cohortId),
      cohort_code: row.cohortCode,
      session_number: row.sessionNumber,
      title: row.title,
      start_time: row.sessionDate.toISOString(),
      recording: row.recordingVisible ? recordingState(filesBySession.get(row.cohortSessionId) ?? []) : "chua_co",
    }));
  }

  async getStaffCohortSummary(
    cohortId: bigint,
    actorUserId: bigint,
    isAdminBypass: boolean,
  ): Promise<StaffCohortSummaryResult> {
    const row = await this.cohortsRepo.findStaffCohortSummary(
      cohortId,
      actorUserId,
      isAdminBypass,
      new Date(),
    );
    if (!row) {
      throw new HncaException({
        code: "NOT_ASSIGNED",
        message: "Actor is not assigned to this cohort.",
      });
    }
    if (!this.escalationsService) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "EscalationsService is unavailable.",
      });
    }
    const result: StaffCohortSummaryResult = {
      cohort_id: Number(row.cohortId),
      cohort_code: row.cohortCode,
      active_students_count: row.activeStudentsCount,
      submissions_pending_review_count: row.submissionsPendingReviewCount,
      open_escalations_count:
        await this.escalationsService.countOpenTicketsForCohort(cohortId),
    };
    if (row.nextSessionTime !== null) {
      result.next_session_time = row.nextSessionTime.toISOString();
    }
    return result;
  }

  async getCohortZaloLinkStatus(cohortId: bigint): Promise<ZaloLinkStatusResponseDto> {
    const rows = await this.cohortsRepo.findCohortZaloLinkStatus(cohortId);
    if (rows === null) throw new HncaException({ code: "COHORT_NOT_FOUND", message: "Cohort not found." });
    const students = rows.map((row) => ({
      enrollment_id: row.enrollment_id.toString(),
      user_id: row.user_id.toString(),
      ho_ten: row.ho_ten,
      linked: row.linked_at !== null,
      linked_at: row.linked_at?.toISOString() ?? null,
      last_reminder_sent_at: row.last_reminder_sent_at?.toISOString() ?? null,
    }));
    return zaloLinkStatusResponseSchema.parse({
      linked_count: students.filter((student) => student.linked).length,
      total: students.length,
      students,
    });
  }

  /**
   * Nút "gửi lại email nhắc liên kết" (`.ai/DC-email-vao-hoc-va-lien-ket-zalo.md` §4). Một event
   * outbox cho mỗi học viên `active` chưa nhắn Bé Thông, cùng transaction với audit; worker gửi email.
   * Chống spam: khoá dòng cohort + audit gần nhất ⇒ mỗi lớp ≤ 1 lượt/giờ (429); học viên đã có
   * email nhắc trong ngày giờ VN bị bỏ qua (`skipped_recent`), worker còn chặn lần nữa bằng dedupe key;
   * tối đa `LINK_REMINDER_MAX_PER_RUN` người/lượt.
   */
  async sendZaloLinkReminders(
    cohortId: bigint,
    auditContext: AuditContext,
    correlationId?: string,
  ): Promise<{ queued: number; skipped_recent: number }> {
    return this.prisma.$transaction(async (tx) => {
      const cohort = await this.cohortsRepo.lockCohortForLinkReminders(cohortId, { tx });
      if (!cohort) throw new HncaException({ code: "COHORT_NOT_FOUND", message: "Cohort not found." });
      if (!cohort.hasZaloGroup) {
        throw new HncaException({
          code: "COHORT_MISSING_ZALO_GROUP",
          message: "Cohort has no Zalo group link; reminder email would miss the group block.",
        });
      }
      if (await this.cohortsRepo.hasLinkReminderAuditWithinHour(cohortId, { tx })) {
        throw new HncaException({ code: "TOO_MANY_REQUESTS", message: "Link reminders were sent for this cohort less than an hour ago." });
      }

      const candidates = await this.cohortsRepo.findLinkReminderCandidates(cohortId, cohort.reminderDate, { tx });
      const skippedRecent = candidates.filter((candidate) => candidate.recent).length;
      const toQueue = candidates.filter((candidate) => !candidate.recent).slice(0, LINK_REMINDER_MAX_PER_RUN);
      if (toQueue.length === 0) return { queued: 0, skipped_recent: skippedRecent };

      for (const candidate of toQueue) {
        await this.outbox.emit(tx, {
          eventType: "enrollment.link_reminder_requested",
          aggregateId: candidate.enrollmentId,
          payload: {
            enrollment_id: candidate.enrollmentId.toString(),
            user_id: candidate.userId.toString(),
            cohort_id: cohortId.toString(),
            reminder_date: cohort.reminderDate,
          },
          correlationId,
        });
      }
      await this.audit.write(tx, {
        actorId: auditContext.actorId,
        kenh: auditContext.kenh,
        action: "web.cohort.send_zalo_link_reminders",
        resourceType: "cohort",
        resourceId: cohortId,
        beforeState: null,
        afterState: { queued: toQueue.length, skipped_recent: skippedRecent, reminder_date: cohort.reminderDate },
        ipAddress: auditContext.ipAddress,
        userAgent: auditContext.userAgent,
      });
      return { queued: toQueue.length, skipped_recent: skippedRecent };
    });
  }

  async getStaffCohortProgress(cohortId: bigint) {
    const cohort = await this.cohortsRepo.findStaffCohortProgress(cohortId);
    if (!cohort) throw new HncaException({ code: "COHORT_NOT_FOUND", message: "Cohort not found." });
    const readableEnrollments = cohort.enrollments.filter((enrollment) => [ACTIVE_ENROLLMENT_STATUS, "completed", "suspended"].includes(enrollment.status));
    const activeEnrollments = cohort.enrollments.filter((enrollment) => enrollment.status === ACTIVE_ENROLLMENT_STATUS);
    const visibleAssignments = await this.cohortsRepo.findVisibleStaffCohortAssignments(cohortId);
    const visibleManualLessons = await this.cohortsRepo.findVisibleStaffManualLessons(cohortId);
    const visibleByEnrollmentAssignment = new Map(visibleAssignments.map((row) => [`${row.enrollment_id}:${row.assignment_id}`, row]));
    const assignmentSeeds = [...new Map(visibleAssignments.map((row) => [row.assignment_id, row])).values()];
    const assignments = assignmentSeeds.map((assignment) => {
      const counts = { submitted: 0, needs_revision: 0, passed: 0, not_submitted: 0 };
      const missing: Array<{ user_id: string; ho_ten: string }> = [];
      for (const enrollment of readableEnrollments) {
        if (enrollment.status === ACTIVE_ENROLLMENT_STATUS && !visibleByEnrollmentAssignment.has(`${enrollment.id}:${assignment.assignment_id}`)) continue;
        const latest = enrollment.submissions.find((submission) => submission.assignmentId === assignment.assignment_id);
        if (!latest) {
          if (enrollment.status === ACTIVE_ENROLLMENT_STATUS) { counts.not_submitted += 1; missing.push({ user_id: enrollment.user.id.toString(), ho_ten: enrollment.user.hoTen }); }
          continue;
        }
        if (latest.status === "submitted") counts.submitted += 1;
        else if (latest.status === "needs_revision") counts.needs_revision += 1;
        else if (latest.status === "passed") counts.passed += 1;
      }
      return { assignment_id: assignment.assignment_id.toString(), title: assignment.title, session_id: assignment.session_id.toString(), session_date: assignment.session_date.toISOString(), deadline: assignment.deadline?.toISOString() ?? null, is_overdue: assignment.is_overdue, counts, missing };
    });
    const activeStudents = activeEnrollments;
    const students = activeStudents.map((enrollment) => {
      const latestByAssignment = new Map<bigint, (typeof enrollment.submissions)[number]>();
      for (const submission of enrollment.submissions) if (!latestByAssignment.has(submission.assignmentId)) latestByAssignment.set(submission.assignmentId, submission);
      const missingOverdue = assignments.filter((assignment) => visibleByEnrollmentAssignment.get(`${enrollment.id}:${assignment.assignment_id}`)?.student_is_overdue && !latestByAssignment.has(BigInt(assignment.assignment_id))).length;
      const passedCount = [...latestByAssignment.values()].filter((submission) => submission.status === "passed" && visibleByEnrollmentAssignment.has(`${enrollment.id}:${submission.assignmentId}`)).length;
      return {
        user_id: enrollment.user.id.toString(),
        enrollment_id: enrollment.id.toString(),
        ho_ten: enrollment.user.hoTen,
        enrollment_status: enrollment.status,
        attended_count: enrollment._count.attendanceRecords,
        passed_count: passedCount,
        missing_overdue_count: missingOverdue,
        manual_lessons: visibleManualLessons.map((lesson) => ({
          lesson_id: lesson.lesson_id.toString(),
          title: lesson.title,
          status: enrollment.lessonProgress.find((progress) => progress.lessonId === lesson.lesson_id)?.status ?? "not_started",
        })),
      };
    }).sort((left, right) => left.ho_ten.localeCompare(right.ho_ten, "vi"));
    if (!this.submissionsRepo) throw new HncaException({ code: "INTERNAL_SERVER_ERROR", message: "Submissions repository is unavailable." });
    return { pending_review_count: await this.submissionsRepo.countLatestStaffCohortSubmissions(cohortId, "submitted"), students_missing_count: students.filter((student) => student.missing_overdue_count > 0).length, assignments, students };
  }

  /**
   * `POST /v1/cohort-sessions/:id/reschedule` — Actor `academic_admin`.
   * Precondition (§14): Session `status != 'completed'`. Update
   * `session_date`, tăng `calendar_sequence + 1`, `INSERT
   * session_schedule_changes`.
   *
   * `§14` không freeze việc route này có được sửa `assignment_deadline` hay
   * không (chỉ nói "Update session_date") — B8 KHÔNG đụng
   * `cohort_sessions.assignment_deadline`, chỉ ghi `old_deadline =
   * new_deadline = assignment_deadline hiện tại` vào audit trail
   * `session_schedule_changes` (hai cột này nullable, không bắt buộc phải
   * đổi). Nếu tương lai cần route sửa deadline cùng lúc, phải đăng ký thêm
   * vào SPEC-api §14 trước — không tự mở rộng body ở đây.
   *
   * Cùng giao dịch, sau khi ghi giờ mới: buổi `release_policy = 'scheduled'` đã mở mà giờ mới sau
   * `now() + SESSION_RELEASE_LEAD_MINUTES` thì `released_at` về `NULL` (cron mở lại đúng giờ); rồi
   * `cohorts.start_date` / `end_date` đặt theo ngày giờ Việt Nam của buổi chưa huỷ sớm nhất / muộn nhất.
   * Ngày lớp trước/sau và việc bỏ cờ đã mở nằm trong `before_state` / `after_state` của audit.
   *
   * Ghi `he_thong.audit_logs` bắt buộc — §7.3 (điều kiện 1, 4). Đã có sẵn
   * `actorUserId` từ trước (§0.4 PLAN) — chỉ thêm `auditContext` (ip/user-agent).
   */
  async rescheduleSession(
    sessionId: bigint,
    actorUserId: bigint,
    input: RescheduleSessionInput,
    auditContext: AuditContext,
    correlationId?: string,
  ): Promise<CohortSessionResponseDto> {
    try {
      return await this.rescheduleSessionTx(sessionId, actorUserId, input, auditContext, correlationId);
    } catch (error) {
      // Dời buổi sang sau hạn nộp hiện có: CHECK 051 từ chối UPDATE. Không tự dời hạn theo buổi —
      // quản trị sửa hạn trước rồi mới dời buổi.
      if (isDeadlineCheckViolation(error)) throw deadlineBeforeSession();
      throw error;
    }
  }

  /** Kiểm các buổi Zoom mới với buổi sẵn có và với nhau, sau khi đã giữ khoá host. */
  private async assertZoomHostFreeForNewSessions(
    windows: Array<{ startAt: Date; durationMinutes: number }>,
    tx: PrismaTransactionClient,
  ): Promise<void> {
    await this.cohortsRepo.lockZoomHost({ tx });
    for (const window of windows) {
      const conflict = await this.cohortsRepo.findZoomWindowConflict(window, { tx });
      if (conflict) throw zoomLicenseConflict(conflict);
    }
    for (let i = 0; i < windows.length; i += 1) {
      for (let j = i + 1; j < windows.length; j += 1) {
        if (zoomWindowsConflict(windows[i]!, windows[j]!)) throw zoomLicenseConflictWithinRequest();
      }
    }
  }

  private async rescheduleSessionTx(
    sessionId: bigint,
    actorUserId: bigint,
    input: RescheduleSessionInput,
    auditContext: AuditContext,
    correlationId?: string,
  ): Promise<CohortSessionResponseDto> {
    return this.prisma.$transaction(async (tx) => {
      const session = await this.cohortsRepo.findSessionById(sessionId, {
        tx,
      });
      if (!session) {
        // Không có `SESSION_NOT_FOUND` trong Error Vocabulary §11.2 — dùng
        // `NOT_FOUND` chung, cùng cách B7 xử lý curriculum version không
        // tồn tại (không tự sáng tác code mới).
        throw new HncaException({
          code: "NOT_FOUND",
          message: "Cohort session not found.",
        });
      }
      if (session.status === "completed") {
        throw new HncaException({
          code: "SESSION_ALREADY_COMPLETED",
          message: "Cannot reschedule a session that is already completed.",
        });
      }

      // Khoá dòng lớp trước mọi việc ghi: giữ nguyên ngày lớp đọc ở đây cho tới lúc đồng bộ ngày lớp bên
      // dưới, và hai lần dời buổi cùng lớp xếp hàng thay vì chết kẹt.
      const cohort = await this.cohortsRepo.lockCohortForReschedule(session.cohortId, { tx });
      if (!cohort) {
        throw new HncaException({ code: "COHORT_NOT_FOUND", message: "Cohort not found." });
      }

      // Lớp Zoom: khoá host, kiểm trùng giờ TRƯỚC khi ghi giờ mới. Lớp không bật Zoom không lấy khoá host
      // và không kiểm.
      if (session.status !== "cancelled") {
        if (cohort.zoomAuto) {
          const durationMinutes = await this.cohortsRepo.findSessionDurationMinutes(sessionId, { tx });
          if (durationMinutes !== null) {
            await this.cohortsRepo.lockZoomHost({ tx });
            const conflict = await this.cohortsRepo.findZoomWindowConflict(
              { startAt: input.newSessionDate, durationMinutes, excludeSessionId: sessionId },
              { tx },
            );
            if (conflict) throw zoomLicenseConflict(conflict);
          }
        }
      }

      const affected = await this.cohortsRepo.rescheduleSessionCas(
        sessionId,
        input.newSessionDate,
        { tx },
      );
      if (affected !== 1) {
        this.logger.warn(
          `rescheduleSession: CAS UPDATE affected 0 rows for sessionId=${sessionId} — concurrent state change.`,
        );
        throw new HncaException({
          code: "SESSION_ALREADY_COMPLETED",
          message: "Session state changed concurrently.",
        });
      }

      await this.cohortsRepo.createScheduleChange(
        {
          sessionId,
          oldSessionDate: session.sessionDate,
          newSessionDate: input.newSessionDate,
          oldDeadline: session.assignmentDeadline,
          newDeadline: session.assignmentDeadline,
          reason: input.reason,
          changedBy: actorUserId,
        },
        { tx },
      );

      // Buổi đã mở theo lịch mà dời ra xa hơn mốc mở của cron thì bỏ cờ đã mở để cron mở lại đúng giờ;
      // rồi đồng bộ ngày lớp với các buổi chưa huỷ. Cùng giao dịch với CAS dời buổi.
      const releaseCleared = await this.cohortsRepo.clearReleasedAtIfBeyondLead(
        sessionId,
        SESSION_RELEASE_LEAD_MINUTES,
        { tx },
      );
      const syncedDates = await this.cohortsRepo.syncCohortDatesFromSessions(session.cohortId, { tx });

      // `calendarSequence` đọc trước CAS đã stale (repo dùng `{ increment: 1
      // }` nguyên tử dưới row lock, không phải app tự cộng) — đọc lại để lấy
      // giá trị thật, tránh báo sai trong outbox payload / response DTO khi
      // có race (xem docstring `rescheduleSessionCas`).
      const fresh = await this.cohortsRepo.findSessionById(sessionId, { tx });
      if (!fresh) {
        // Không thể xảy ra trong cùng transaction (không có DELETE nào cho
        // `cohort_sessions` được freeze ở §14) — phòng vệ kiểu, không phải
        // nhánh nghiệp vụ thật.
        throw new HncaException({
          code: "INTERNAL_SERVER_ERROR",
          message: "Cohort session vanished mid-transaction.",
        });
      }

      // §7.3 audit write — cùng transaction. `fresh` đã đọc lại sau CAS nên
      // `after_state` phản ánh đúng `calendar_sequence`/`updated_at` thật,
      // không phải giá trị stale đọc trước CAS (cùng lý do outbox payload
      // bên dưới dùng `fresh`, không dùng `session`).
      await this.audit.write(tx, {
        actorId: auditContext.actorId,
        kenh: auditContext.kenh,
        action: "web.cohort_session.reschedule",
        resourceType: "cohort_session",
        resourceId: sessionId,
        beforeState: {
          session_date: session.sessionDate.toISOString(),
          calendar_sequence: session.calendarSequence,
          cohort_start_date: cohort.startDate,
          cohort_end_date: cohort.endDate,
        },
        afterState: {
          session_date: fresh.sessionDate.toISOString(),
          calendar_sequence: fresh.calendarSequence,
          released_at_cleared: releaseCleared,
          cohort_start_date: syncedDates?.startDate ?? cohort.startDate,
          cohort_end_date: syncedDates?.endDate ?? cohort.endDate,
        },
        reason: input.reason,
        ipAddress: auditContext.ipAddress,
        userAgent: auditContext.userAgent,
      });

      await this.outbox.emit(tx, {
        eventType: "session.rescheduled",
        aggregateId: sessionId,
        payload: {
          cohort_session_id: sessionId.toString(),
          cohort_id: fresh.cohortId.toString(),
          old_session_date: session.sessionDate.toISOString(),
          new_session_date: fresh.sessionDate.toISOString(),
          calendar_sequence: fresh.calendarSequence,
        },
        correlationId,
      });

      return this.toSessionDto(fresh);
    });
  }

  async releaseSession(
    sessionId: bigint,
    actorUserId: bigint,
    auditContext: AuditContext,
  ): Promise<ReleasedCohortSessionResponseDto> {
    return this.prisma.$transaction(async (tx) => {
      const released = await this.cohortsRepo.releaseSessionCas(sessionId, { tx });
      if (!released) {
        const existing = await this.cohortsRepo.findSessionById(sessionId, { tx });
        throw new HncaException({
          code: existing ? "SESSION_ALREADY_RELEASED" : "SESSION_NOT_FOUND",
          message: existing ? "Cohort session is already released." : "Cohort session not found.",
        });
      }

      await this.audit.write(tx, {
        actorId: actorUserId,
        kenh: auditContext.kenh,
        action: "web.cohort_session.release",
        resourceType: "cohort_session",
        resourceId: sessionId,
        beforeState: { released_at: null },
        afterState: { released_at: released.releasedAt.toISOString() },
        reason: null,
        ipAddress: auditContext.ipAddress,
        userAgent: auditContext.userAgent,
      });
      return this.toReleasedSessionDto(released);
    });
  }

  /**
   * `POST /v1/cohort-sessions/:id/recording` (DR-web-hoc-vien-v1 D4, PLAN-web-hoc-vien-A-api
   * Việc 5) — staff dán link recording cho buổi ĐÃ học xong.
   *
   * Tách video id TRƯỚC khi mở transaction: hàm thuần `extractYoutubeVideoId`, sai định dạng
   * (không phải YouTube, hoặc id khác 11 ký tự) thì từ chối ngay bằng `400
   * UNSUPPORTED_RECORDING_URL`, không mở transaction cho việc chắc chắn không ghi được (DR D3).
   *
   * `isAdminBypass` (AA/SA) ghi được MỌI lớp; trainer/mentor CHỈ lớp mình được gán
   * (`trainer_assignments`, cùng predicate `findStaffCohortSummary`/`findStaffCohortSessions`
   * dùng) — kiểm ngay sau khi biết `cohortId` của session, trước khi chạm CAS, ném `403
   * NOT_ASSIGNED` nếu không khớp.
   *
   * "Đã kết thúc" (`end_time <= now()`) nằm NGUYÊN trong `WHERE` của `setRecordingCas` —
   * KHÔNG đọc `end_time` rồi tự so sánh ở Node trước khi quyết định ghi (memory
   * `mot-cau-ghi-khong-co-nghia-la-an-toan`, cùng bất biến `releaseSessionCas`). CAS trả `null`
   * ⇒ `409 SESSION_NOT_ENDED` — session đã được xác nhận tồn tại ở bước lookup phía trên nên
   * không cần phân biệt lại với "không tồn tại" ở đây.
   *
   * **Ghi đè được** (D4): không có gate `meeting_recording_id IS NULL` trong CAS — dán nhầm thì
   * dán lại, mỗi lần ghi đè vẫn tạo một dòng audit riêng (đúng tinh thần "mọi thao tác quản trị").
   *
   * **`lockSessionForRecording` dùng `SELECT ... FOR UPDATE`** — remediation A-T5-rem: lookup
   * cũ không khoá row, nên `before_state` audit của một lần ghi đè có thể là giá trị KHÔNG PHẢI
   * cái nó thực sự vừa thay (một transaction khác chen giữa lúc đọc và lúc ghi). Khoá ở đây giữ
   * tới hết transaction này, nên `setRecordingCas` bên dưới — CÙNG transaction — chắc chắn ghi
   * đè đúng giá trị vừa đọc, không ai chen được.
   */
  async setSessionRecording(
    sessionId: bigint,
    actorUserId: bigint,
    isAdminBypass: boolean,
    url: string,
    auditContext: AuditContext,
  ): Promise<SetSessionRecordingResponseDto> {
    const videoId = extractYoutubeVideoId(url);
    if (videoId === null) {
      throw new HncaException({
        code: "UNSUPPORTED_RECORDING_URL",
        message:
          "Recording URL must be a YouTube link (youtu.be/<id>, watch?v=<id>, or /live/<id>).",
      });
    }

    return this.prisma.$transaction(async (tx) => {
      const lookup = await this.cohortsRepo.lockSessionForRecording(sessionId, { tx });
      if (!lookup) {
        throw new HncaException({
          code: "SESSION_NOT_FOUND",
          message: "Cohort session not found.",
        });
      }

      if (!isAdminBypass) {
        const assigned = await this.cohortsRepo.isTrainerAssignedToCohort(
          lookup.cohortId,
          actorUserId,
          { tx },
        );
        if (!assigned) {
          throw new HncaException({
            code: "NOT_ASSIGNED",
            message: "Actor is not assigned to this cohort.",
          });
        }
      }

      const updated = await this.cohortsRepo.setRecordingCas(sessionId, videoId, { tx });
      if (!updated) {
        throw new HncaException({
          code: "SESSION_NOT_ENDED",
          message: "Cannot set recording before the session has ended.",
        });
      }

      await this.audit.write(tx, {
        actorId: auditContext.actorId,
        kenh: auditContext.kenh,
        action: "web.cohort_session.set_recording",
        resourceType: "cohort_session",
        resourceId: sessionId,
        beforeState: { meeting_recording_id: lookup.meetingRecordingId },
        afterState: { meeting_recording_id: updated.meetingRecordingId },
        reason: null,
        ipAddress: auditContext.ipAddress,
        userAgent: auditContext.userAgent,
      });

      return this.toSetSessionRecordingDto(updated);
    });
  }

  /**
   * `PUT /v1/cohort-sessions/:id/location` (DR-web-hoc-vien-v1 D16, PLAN-web-hoc-vien-F-offline
   * Task 1; **sửa remediation** — Control ruling, review độc lập CHANGES_REQUESTED trên `56b070e`:
   * bản đầu bắt ba field non-empty vô điều kiện, không có đường nào "xoá địa điểm" — vi phạm D16
   * "đổi được" khi buổi chuyển hẳn sang online (venue huỷ nhưng buổi vẫn học qua Zoom)).
   *
   * Body phải khớp ĐÚNG MỘT trong hai hình, kiểm bằng hàm THUẦN `normalizeSessionLocationInput`
   * (`cohorts.types.ts`, test bảng ở `cohorts.types.spec.ts`):
   *   - **set**: `name`/`address` non-empty sau trim, `mapUrl` null hoặc một chuỗi.
   *   - **clear**: CẢ BA field null ⇒ cột `location_*` về NULL, R-03/R-40 trả `location: null`.
   * Tổ hợp khác (null lẫn giá trị, rỗng/toàn khoảng trắng) ⇒ `400 VALIDATION_FAILED`, từ chối
   * TRƯỚC khi mở transaction — không round-trip DB cho request chắc chắn sai hình dạng.
   *
   * `mapUrl` (khi hình "set" VÀ khác null) phải bắt đầu `https://` — kiểm RIÊNG ở đây (không gộp
   * vào `normalizeSessionLocationInput`), giữ `400 INVALID_LOCATION_MAP_URL` tách biệt khỏi
   * `VALIDATION_FAILED` (đặc tả hơn, cùng lý do `extractYoutubeVideoId` của D4 ở tầng Service, không
   * phải Zod — testable bằng integration gọi thẳng service, xem
   * `cohort-session-location.integration.spec.ts`). CHECK DB `chk_session_location_map_url_https`
   * (migration 016) là lưới an toàn thứ hai, không phải lưới duy nhất.
   *
   * `isAdminBypass` (AA/SA) ghi được MỌI lớp; trainer/mentor CHỈ lớp mình được gán
   * (`trainer_assignments`) — CÙNG predicate D4/`setSessionRecording`.
   *
   * `lockSessionForLocation` dùng `SELECT ... FOR UPDATE` — cùng lý do remediation A-T5-rem áp
   * cho recording: khoá row giữ tới hết transaction để `before_state` audit của một lần ghi đè
   * cạnh tranh không đọc phải giá trị không phải cái nó thực sự vừa thay.
   *
   * Audit + outbox emit `session.location_changed` cùng MỘT transaction với CAS UPDATE — payload
   * ĐÚNG `{ cohort_id, cohort_session_id }` (Control notes plan F: cùng shape `session.rescheduled`
   * dùng cho fanout theo cohort — plan F task 2, worker, dùng lại bộ tìm người nhận đó). Nhánh
   * "clear" đi qua ĐÚNG luồng này — audit + event vẫn ghi, học viên vẫn được báo (Control ruling
   * "so students are told").
   */
  async setSessionLocation(
    sessionId: bigint,
    actorUserId: bigint,
    isAdminBypass: boolean,
    input: SetSessionLocationBodyInput,
    auditContext: AuditContext,
    correlationId?: string,
  ): Promise<SetSessionLocationResponseDto> {
    const normalized = normalizeSessionLocationInput(input);
    if (normalized === null) {
      throw new HncaException({
        code: "VALIDATION_FAILED",
        message:
          "location body must be either all-null (clear) or name+address non-empty (set).",
      });
    }
    if (
      normalized.kind === "set" &&
      normalized.mapUrl !== null &&
      !normalized.mapUrl.startsWith("https://")
    ) {
      throw new HncaException({
        code: "INVALID_LOCATION_MAP_URL",
        message: "map_url must start with https:// (chk_session_location_map_url_https).",
      });
    }
    const toWrite: SetSessionLocationInput =
      normalized.kind === "clear"
        ? { name: null, address: null, mapUrl: null }
        : { name: normalized.name, address: normalized.address, mapUrl: normalized.mapUrl };

    return this.prisma.$transaction(async (tx) => {
      const lookup = await this.cohortsRepo.lockSessionForLocation(sessionId, { tx });
      if (!lookup) {
        throw new HncaException({
          code: "SESSION_NOT_FOUND",
          message: "Cohort session not found.",
        });
      }

      if (!isAdminBypass) {
        const assigned = await this.cohortsRepo.isTrainerAssignedToCohort(
          lookup.cohortId,
          actorUserId,
          { tx },
        );
        if (!assigned) {
          throw new HncaException({
            code: "NOT_ASSIGNED",
            message: "Actor is not assigned to this cohort.",
          });
        }
      }

      const updated = await this.cohortsRepo.setLocationCas(sessionId, toWrite, { tx });
      if (!updated) {
        // Không có DELETE nào được freeze cho `cohort_sessions` — phòng vệ kiểu, không phải
        // nhánh nghiệp vụ thật (cùng cách `rescheduleSession` xử lý `fresh === null`).
        throw new HncaException({
          code: "INTERNAL_SERVER_ERROR",
          message: "Cohort session vanished mid-transaction.",
        });
      }

      await this.audit.write(tx, {
        actorId: auditContext.actorId,
        kenh: auditContext.kenh,
        action: "web.cohort_session.set_location",
        resourceType: "cohort_session",
        resourceId: sessionId,
        beforeState: {
          location_name: lookup.locationName,
          location_address: lookup.locationAddress,
          location_map_url: lookup.locationMapUrl,
        },
        afterState: {
          location_name: updated.locationName,
          location_address: updated.locationAddress,
          location_map_url: updated.locationMapUrl,
        },
        reason: null,
        ipAddress: auditContext.ipAddress,
        userAgent: auditContext.userAgent,
      });

      await this.outbox.emit(tx, {
        eventType: "session.location_changed",
        aggregateId: sessionId,
        payload: {
          cohort_id: updated.cohortId.toString(),
          cohort_session_id: sessionId.toString(),
        },
        correlationId,
      });

      return this.toSetSessionLocationDto(updated);
    });
  }

  // -------------------------------------------------------------------------
  // D17 (DR-web-hoc-vien-v1 §7) — Check-in QR xoay vòng, PLAN-web-hoc-vien-F-offline Task 3.
  // -------------------------------------------------------------------------

  /**
   * `POST /v1/cohort-sessions/:id/check-in/open` — staff mở màn check-in. `isAdminBypass` (AA/SA)
   * ghi được MỌI lớp; trainer/mentor CHỈ lớp mình được gán (`trainer_assignments`) — CÙNG luật
   * D4/D16.
   *
   * Sinh `checkin_secret` bằng `randomBytes(32).toString("hex")` (256 bit, cùng bậc entropy với
   * mọi service key khác trong repo) CHỈ khi cột đang `NULL` — dán lại/mở lại KHÔNG đổi secret
   * (DR §7 D17: "sinh NẾU CHƯA CÓ"), để mã QR staff đang chiếu không đột nhiên hết hạn vì có ai
   * đó bấm "Mở check-in" ở một tab khác. `checkin_opened_at` LUÔN cập nhật lại `now()` (không có
   * điều kiện "nếu chưa có" ở vế này — docstring `openCheckinCas`).
   *
   * `secret` tính TRƯỚC khi mở transaction là AN TOÀN dù lookup nằm trong transaction: giá trị
   * `randomBytes` không phụ thuộc trạng thái DB, và `lockSessionForCheckin` (`FOR UPDATE`, cùng
   * transaction) đảm bảo không ai đọc/ghi `checkin_secret` xen giữa lúc Service quyết định
   * "giữ nguyên hay dùng secret mới sinh" và lúc `openCheckinCas` ghi thật.
   *
   * Audit `before_state`/`after_state` CHỈ mang `checkin_opened_at` — KHÔNG BAO GIỜ đưa
   * `checkin_secret` vào audit log (D17: "không bao giờ rời server" áp cả cho audit trail, thứ có
   * thể lộ qua route đọc audit sau này).
   */
  async openCheckin(
    sessionId: bigint,
    actorUserId: bigint,
    isAdminBypass: boolean,
    auditContext: AuditContext,
  ): Promise<OpenCheckinResponseDto> {
    return this.prisma.$transaction(async (tx) => {
      const lookup = await this.cohortsRepo.lockSessionForCheckin(sessionId, { tx });
      if (!lookup) {
        throw new HncaException({
          code: "SESSION_NOT_FOUND",
          message: "Cohort session not found.",
        });
      }

      if (!isAdminBypass) {
        const assigned = await this.cohortsRepo.isTrainerAssignedToCohort(
          lookup.cohortId,
          actorUserId,
          { tx },
        );
        if (!assigned) {
          throw new HncaException({
            code: "NOT_ASSIGNED",
            message: "Actor is not assigned to this cohort.",
          });
        }
      }

      const secret = lookup.checkinSecret ?? randomBytes(32).toString("hex");
      const updated = await this.cohortsRepo.openCheckinCas(sessionId, secret, { tx });
      if (!updated) {
        throw new HncaException({
          code: "INTERNAL_SERVER_ERROR",
          message: "Cohort session vanished mid-transaction.",
        });
      }

      await this.audit.write(tx, {
        actorId: auditContext.actorId,
        kenh: auditContext.kenh,
        action: "web.cohort_session.open_checkin",
        resourceType: "cohort_session",
        resourceId: sessionId,
        beforeState: { checkin_opened_at: lookup.checkinOpenedAt?.toISOString() ?? null },
        afterState: { checkin_opened_at: updated.checkinOpenedAt.toISOString() },
        reason: null,
        ipAddress: auditContext.ipAddress,
        userAgent: auditContext.userAgent,
      });

      return this.toOpenCheckinDto(updated);
    });
  }

  /**
   * `GET /v1/cohort-sessions/:id/check-in/code` — mã hiện tại + hạn cho staff chiếu QR. READ
   * THUẦN (không transaction, không `FOR UPDATE` — không có gì để CAS ở route đọc). Cùng luật
   * quyền D4/D16/`openCheckin`.
   *
   * `checkin_secret` NULL (chưa từng `open`) ⇒ `409 CHECKIN_NOT_OPENED` — không có mã nào để
   * tính, khác hẳn "mã sai" (`400 INVALID_CHECKIN_CODE`, route học viên).
   *
   * `now` là tham số BẮT BUỘC (không tự `new Date()` bên trong) — Control notes plan F: "inject
   * the clock (service-level `now`) so window tests are deterministic — never sleep". Controller
   * luôn truyền `new Date()` thật; test gọi thẳng Service với `now` cố định để tính TRƯỚC được
   * đúng mã kỳ vọng, không phải đoán/`sleep` qua ranh giới cửa sổ 30s.
   */
  async getCheckinCode(
    sessionId: bigint,
    actorUserId: bigint,
    isAdminBypass: boolean,
    now: Date,
  ): Promise<CheckinCodeResponseDto> {
    const lookup = await this.cohortsRepo.findCheckinCodeLookup(sessionId);
    if (!lookup) {
      throw new HncaException({
        code: "SESSION_NOT_FOUND",
        message: "Cohort session not found.",
      });
    }

    if (!isAdminBypass) {
      const assigned = await this.cohortsRepo.isTrainerAssignedToCohort(
        lookup.cohortId,
        actorUserId,
      );
      if (!assigned) {
        throw new HncaException({
          code: "NOT_ASSIGNED",
          message: "Actor is not assigned to this cohort.",
        });
      }
    }

    if (lookup.checkinSecret === null) {
      throw new HncaException({
        code: "CHECKIN_NOT_OPENED",
        message: "Check-in chưa được mở cho buổi này.",
      });
    }

    const windowIndex = checkinWindowIndex(now);
    const code = computeCheckinCode(lookup.checkinSecret, sessionId, windowIndex);
    return { code, expires_at: checkinWindowEnd(windowIndex).toISOString() };
  }

  /**
   * `GET /v1/cohort-sessions/:id/check-in/attendees` — "số + tên người đã check-in" (DR §7 D17,
   * để staff so với số người trong phòng vì mã QR không chặn được gửi ảnh trực tiếp). Cùng luật
   * quyền D4/D16 (dùng `findSessionById` đã có sẵn — chỉ cần `cohortId` cho authz, không cần
   * `FOR UPDATE` vì route này không ghi gì).
   *
   * **Remediation F-T3 (Control ruling, review độc lập CHANGES_REQUESTED trên `80bc345`):**
   * response ĐÚNG `{ count, names }` — KHÔNG `user_id`/`status`/`checked_in_at` (nội bộ, D17 chỉ
   * xin "số + tên"). `name ?? "Học viên"` là hàng rào phòng thủ: `nguoi_dung.ho_ten` là `NOT NULL`
   * ở DB (migration 001) nên nhánh này không thật sự chạm được qua đường ghi hiện có, nhưng Control
   * ruling xin CỐ Ý — không để một `hoTen` rỗng/null (JOIN đổi kiểu sau này, dữ liệu hỏng) lộ ra
   * response dạng `null`/`undefined` thay vì một chữ hiển thị được.
   */
  async getCheckinAttendees(
    sessionId: bigint,
    actorUserId: bigint,
    isAdminBypass: boolean,
  ): Promise<CheckinAttendeesResponseDto> {
    const session = await this.cohortsRepo.findSessionById(sessionId);
    if (!session) {
      throw new HncaException({
        code: "SESSION_NOT_FOUND",
        message: "Cohort session not found.",
      });
    }

    if (!isAdminBypass) {
      const assigned = await this.cohortsRepo.isTrainerAssignedToCohort(
        session.cohortId,
        actorUserId,
      );
      if (!assigned) {
        throw new HncaException({
          code: "NOT_ASSIGNED",
          message: "Actor is not assigned to this cohort.",
        });
      }
    }

    const rows = await this.cohortsRepo.findCheckinAttendees(sessionId);
    return {
      count: rows.length,
      names: rows.map((r) => r.hoTen ?? "Học viên"),
    };
  }

  /**
   * `POST /v1/me/cohort-sessions/:id/check-in` — DR §7 D17 nguyên văn. Thứ tự kiểm CỐ Ý (mỗi bước
   * là một mã lỗi RIÊNG, đúng bảng Acceptance của PLAN-web-hoc-vien-F-offline Task 3):
   *   1. `findCheckinGate` 0 dòng (session không tồn tại, hoặc actor không có enrollment `active`
   *      trên ĐÚNG cohort của session và cũng không có lịch học bù `da_xep` trỏ buổi này từ ghi
   *      danh gốc `active|completed`) ⇒ `404 NOT_FOUND` — không phân biệt hai lý do (§8b.2
   *      nguyên tắc 2, cùng `findStudentSessionDetail`).
   *   2. Buổi không có địa điểm (`locationName === null`) ⇒ `409 SESSION_NO_LOCATION` — D17:
   *      "buổi có địa điểm" là một điều kiện nhận riêng, tách khỏi khung giờ.
   *   3. `checkinSecret === null` (staff chưa từng `open`) ⇒ `409 CHECKIN_NOT_OPENED`.
   *   4. Ngoài khung `[giờ bắt đầu − 30 phút, giờ kết thúc]` (D17; "kết thúc" = CÙNG công thức
   *      `session_date + duration_minutes` R-40/D4 dùng) ⇒ `409 CHECKIN_WINDOW_CLOSED`.
   *   5. Mã không khớp cửa sổ hiện tại LẪN cửa sổ ngay trước ⇒ `400 INVALID_CHECKIN_CODE`.
   *
   * Bước 4-5 tính bằng `now` — tham số BẮT BUỘC, KHÔNG tự `new Date()` (docstring `getCheckinCode`
   * giải thích lý do: test bảng cần đồng hồ cố định, không `sleep` qua ranh giới cửa sổ).
   * **Khác** các gate `is_released`/`is_ended`/`SESSION_NOT_ENDED` nơi khác trong module này (những
   * gate đó CỐ Ý dùng `now()` của DATABASE) — mã HMAC là hàm THUẦN tính ở tầng ứng dụng
   * (`computeCheckinCode`), hai phía sinh mã (staff `GET code`) và kiểm mã (route này) BẮT BUỘC
   * cùng nguồn đồng hồ để khớp chỉ số cửa sổ; trộn "đồng hồ DB" vào một trong hai phía sẽ làm mã
   * hợp lệ bị từ chối oan mỗi khi hai đồng hồ lệch nhau dù chỉ vài giây.
   *
   * So khớp mã bằng `timingSafeStringEqual` (`common/utils/timing-safe.util`, bọc
   * `crypto.timingSafeEqual`) — CẢ HAI phép so (cửa sổ hiện tại, cửa sổ ngay trước) đều qua hàm
   * này, không có nhánh `===` chuỗi trần nào (D17: "so sánh mã bằng thời gian hằng").
   *
   * Ghi `attendance_records` qua `recordSelfCheckin` — MỘT câu `INSERT ... ON CONFLICT DO
   * NOTHING`, `status` chỉ tính khi ĐANG insert lần đầu (trễ hơn giờ bắt đầu 15 phút ⇒ `late`,
   * không thì `present` — D17); check-in lần hai đọc LẠI dòng đã có, không đổi giờ/trạng thái đã
   * ghi (D17: "check-in lần hai giữ giờ lần đầu").
   *
   * KHÔNG ghi audit (docstring `AUDIT_ACTIONS`: đây là hành động tự thân của học viên, không phải
   * "thao tác quản trị" — cùng luật `POST /v1/assignments/:id/submissions`).
   */
  async selfCheckIn(
    userId: bigint,
    sessionId: bigint,
    token: string,
    now: Date,
  ): Promise<SelfCheckinResponseDto> {
    const gate = await this.cohortsRepo.findCheckinGate(userId, sessionId);
    if (!gate) {
      throw new HncaException({
        code: "NOT_FOUND",
        message: "Không tìm thấy buổi học này trong lớp của anh/chị.",
      });
    }

    if (gate.locationName === null) {
      throw new HncaException({
        code: "SESSION_NO_LOCATION",
        message: "Buổi học này không có địa điểm để check-in.",
      });
    }

    if (gate.checkinSecret === null) {
      throw new HncaException({
        code: "CHECKIN_NOT_OPENED",
        message: "Check-in chưa được mở cho buổi này.",
      });
    }

    const windowStart = new Date(
      gate.sessionDate.getTime() - CHECKIN_OPEN_BEFORE_MINUTES * 60_000,
    );
    const windowEnd = new Date(gate.sessionDate.getTime() + gate.durationMinutes * 60_000);
    if (now.getTime() < windowStart.getTime() || now.getTime() > windowEnd.getTime()) {
      throw new HncaException({
        code: "CHECKIN_WINDOW_CLOSED",
        message: "Ngoài khung giờ nhận check-in của buổi này.",
      });
    }

    const currentWindow = checkinWindowIndex(now);
    const expectedCurrent = computeCheckinCode(gate.checkinSecret, sessionId, currentWindow);
    const expectedPrevious = computeCheckinCode(gate.checkinSecret, sessionId, currentWindow - 1);
    const matches =
      timingSafeStringEqual(token, expectedCurrent) ||
      timingSafeStringEqual(token, expectedPrevious);
    if (!matches) {
      throw new HncaException({
        code: "INVALID_CHECKIN_CODE",
        message: "Mã check-in không hợp lệ hoặc đã hết hạn.",
      });
    }

    const isLate =
      now.getTime() > gate.sessionDate.getTime() + CHECKIN_LATE_THRESHOLD_MINUTES * 60_000;
    const record = await this.prisma.$transaction(async (tx) => {
      const attendance = await this.cohortsRepo.recordSelfCheckin(
        gate.enrollmentId,
        sessionId,
        isLate ? "late" : "present",
        userId,
        { tx },
      );
      // Học bù chỉ ghi điểm danh theo ghi danh gốc; tiến độ bài học thuộc lớp gốc nên không tính lại ở đây.
      if (!gate.viaHocBu) await recomputeLessonProgress(tx, gate.enrollmentId, gate.lessonId);
      return attendance;
    });

    return { status: record.status, checked_in_at: record.updatedAt.toISOString() };
  }

  // -------------------------------------------------------------------
  // POST /v1/cohorts/:id/telegram-contexts (v2.6, Việc 4) — Actor
  // `academic_admin`. 2 hàm public riêng biệt (Panda chốt qua
  // AskUserQuestion 2026-08-30: 1 route, 2 App Service, KHÔNG gộp 1 hàm
  // if/else) dùng chung 1 helper `writeTelegramContext` cho phần logic
  // trùng nhau (conflict check + replace-or-insert). Xem
  // `.ai/PLAN-telegram-contexts-write-path.md §2` cho lý do/thiết kế đầy đủ.
  // -------------------------------------------------------------------

  /**
   * `context_type='cohort_group'` — BẮT BUỘC `message_thread_id=0` (root
   * chat, không phải forum topic). Đồng bộ THÊM `cohorts.telegram_group_id`
   * (Web đọc) — 2 read-model khác mục đích nhưng phải ATOMIC cùng
   * transaction với `telegram_contexts` (§0 PLAN: quên 1 trong 2 sẽ tạo
   * lệch Web/Bot).
   */
  async provisionCohortGroupContext(
    cohortId: bigint,
    input: ProvisionTelegramContextInput,
    auditContext: AuditContext,
    correlationId?: string,
  ): Promise<ProvisionTelegramContextResult> {
    if (input.messageThreadId !== 0n) {
      throw new HncaException({
        code: "INVALID_MESSAGE_THREAD_ID",
        message:
          "context_type='cohort_group' must use message_thread_id=0 (root chat, not a forum topic).",
      });
    }
    return this.prisma.$transaction(async (tx) => {
      const cohort = await this.cohortsRepo.findCohortIdIfExists(cohortId, { tx });
      if (!cohort) {
        throw new HncaException({
          code: "COHORT_NOT_FOUND",
          message: "Cohort not found.",
        });
      }

      const replaced = await this.writeTelegramContext(
        tx,
        cohortId,
        "cohort_group",
        input,
      );
      await this.cohortsRepo.updateCohortTelegramGroupId(
        cohortId,
        input.telegramChatId,
        { tx },
      );

      await this.audit.write(tx, {
        actorId: auditContext.actorId,
        kenh: auditContext.kenh,
        action: "web.cohort.provision_telegram_group_context",
        resourceType: "cohort",
        resourceId: cohortId,
        ...(replaced ? { beforeState: this.toReplacedContextAuditState(replaced) } : {}),
        afterState: {
          context_type: "cohort_group",
          telegram_chat_id: input.telegramChatId.toString(),
          message_thread_id: input.messageThreadId.toString(),
          replace_existing: input.replaceExisting,
        },
        ipAddress: auditContext.ipAddress,
        userAgent: auditContext.userAgent,
      });

      // v2.6 chưa emit outbox event (§2.2 PLAN: cấu hình nội bộ admin,
      // không consumer nào cần phản ứng — thêm event type mới sẽ đụng
      // Event Catalog đã freeze, ngoài scope Việc 4). `correlationId` giữ
      // lại trong chữ ký để nhất quán với các command khác + sẵn sàng nếu
      // sau này cần emit, không dùng tới ở nhánh này — cùng convention
      // `EnrollmentService.refundEnrollment` khi tham số không dùng hết.
      void correlationId;

      return this.toProvisionResultDto(cohortId, "cohort_group", input);
    });
  }

  /** `context_type='staff_operations'` — cho phép `message_thread_id != 0` (forum topic riêng cho staff), KHÔNG đụng bảng `cohorts` (không có cột nào trên `Cohort` cho loại context này). */
  async provisionStaffOperationsContext(
    cohortId: bigint,
    input: ProvisionTelegramContextInput,
    auditContext: AuditContext,
    correlationId?: string,
  ): Promise<ProvisionTelegramContextResult> {
    return this.prisma.$transaction(async (tx) => {
      const cohort = await this.cohortsRepo.findCohortIdIfExists(cohortId, { tx });
      if (!cohort) {
        throw new HncaException({
          code: "COHORT_NOT_FOUND",
          message: "Cohort not found.",
        });
      }

      const replaced = await this.writeTelegramContext(
        tx,
        cohortId,
        "staff_operations",
        input,
      );

      await this.audit.write(tx, {
        actorId: auditContext.actorId,
        kenh: auditContext.kenh,
        action: "web.cohort.provision_staff_operations_context",
        resourceType: "cohort",
        resourceId: cohortId,
        ...(replaced ? { beforeState: this.toReplacedContextAuditState(replaced) } : {}),
        afterState: {
          context_type: "staff_operations",
          telegram_chat_id: input.telegramChatId.toString(),
          message_thread_id: input.messageThreadId.toString(),
          replace_existing: input.replaceExisting,
        },
        ipAddress: auditContext.ipAddress,
        userAgent: auditContext.userAgent,
      });

      void correlationId;

      return this.toProvisionResultDto(cohortId, "staff_operations", input);
    });
  }

  /**
   * Logic dùng chung giữa 2 hàm public trên. Thứ tự kiểm tra BẮT BUỘC:
   * (1) khoá `(chat_id, thread_id)` có bị cohort/loại context KHÁC chiếm
   * không — `409 TELEGRAM_CHAT_ALREADY_BOUND`, KHÔNG áp dụng `replace_existing`
   * (đây là bug thao tác/trùng lặp thật, không phải "khai báo lại" hợp lệ);
   * (2) cohort đã có context active cùng loại chưa — nếu có VÀ khoá khác
   * khoá mới VÀ thiếu `replace_existing:true` → `409 CONTEXT_ALREADY_PROVISIONED`
   * (Panda chốt: reject mặc định, không silent-replace bảng gác cổng
   * authorization). Nếu context cũ trùng ĐÚNG khoá mới (admin khai báo lại
   * y hệt giá trị đang có) → coi là no-op, KHÔNG cần `replace_existing`
   * (không phải "thay thế" gì cả).
   *
   * `upsertTelegramContext` ở cuối dùng UPSERT theo khoá UNIQUE thật —
   * KHÔNG `create` trần — vì UNIQUE(chat_id, thread_id) migration 007
   * KHÔNG phải partial theo `is_active`: một row đã deactivate vẫn chiếm
   * khoá đó vĩnh viễn, insert row mới cùng khoá sẽ ném lỗi UNIQUE nếu dùng
   * `create` (xem docstring `CohortsRepository.upsertTelegramContext`).
   *
   * Trả về context VỪA bị deactivate (nếu nhánh `replace_existing` chạy),
   * hoặc `null` — caller dùng để ghi `beforeState` audit (bug thật phát
   * hiện qua review_diff Việc 4: audit `replace_existing` thiếu
   * `beforeState`, mất thông tin context cũ trên chính bảng gác cổng
   * authorization — `openEnrollment`/`rescheduleSession` cùng Service đều
   * có `beforeState`, telegram-contexts không có ngoại lệ).
   */
  private async writeTelegramContext(
    tx: PrismaTransactionClient,
    cohortId: bigint,
    contextType: ProvisionableTelegramContextType,
    input: ProvisionTelegramContextInput,
  ): Promise<TelegramContextForCohortTypeRecord | null> {
    const conflict = await this.cohortsRepo.findTelegramContextByChatThread(
      input.telegramChatId,
      input.messageThreadId,
      { tx },
    );
    if (
      conflict &&
      !(conflict.cohortId === cohortId && conflict.contextType === contextType)
    ) {
      throw new HncaException({
        code: "TELEGRAM_CHAT_ALREADY_BOUND",
        message:
          "This (telegram_chat_id, message_thread_id) is already bound to a different cohort/context_type.",
      });
    }

    const existing = await this.cohortsRepo.findActiveTelegramContextForCohort(
      cohortId,
      contextType,
      { tx },
    );
    const sameKeyAsExisting =
      existing !== null &&
      existing.telegramChatId === input.telegramChatId &&
      existing.messageThreadId === input.messageThreadId;

    if (existing && !sameKeyAsExisting) {
      if (!input.replaceExisting) {
        throw new HncaException({
          code: "CONTEXT_ALREADY_PROVISIONED",
          message: `Cohort already has an active ${contextType} context — pass replace_existing:true to replace it.`,
        });
      }
      await this.cohortsRepo.deactivateTelegramContext(existing.id, { tx });
    }

    await this.cohortsRepo.upsertTelegramContext(
      {
        telegramChatId: input.telegramChatId,
        messageThreadId: input.messageThreadId,
        contextType,
        cohortId,
        title: input.title,
      },
      { tx },
    );

    return existing && !sameKeyAsExisting ? existing : null;
  }

  /** `beforeState` cho audit khi `replace_existing:true` thay context cũ — bug thật review_diff Việc 4: audit trước đó chỉ có `afterState`, mất thông tin context vừa bị deactivate trên bảng gác cổng authorization. */
  private toReplacedContextAuditState(
    replaced: TelegramContextForCohortTypeRecord,
  ): { telegram_chat_id: string; message_thread_id: string } {
    return {
      telegram_chat_id: replaced.telegramChatId.toString(),
      message_thread_id: replaced.messageThreadId.toString(),
    };
  }

  private toProvisionResultDto(
    cohortId: bigint,
    contextType: ProvisionableTelegramContextType,
    input: ProvisionTelegramContextInput,
  ): ProvisionTelegramContextResult {
    return {
      cohort_id: cohortId.toString(),
      context_type: contextType,
      telegram_chat_id: input.telegramChatId.toString(),
      message_thread_id: input.messageThreadId.toString(),
      title: input.title,
    };
  }

  private toCohortDto(
    cohort: CohortWithCurriculumStatusRecord,
  ): CohortResponseDto {
    return {
      id: cohort.id.toString(),
      code: cohort.code,
      status: cohort.status,
      updatedAt: cohort.updatedAt.toISOString(),
    };
  }

  private toSessionDto(
    session: CohortSessionRecord,
  ): CohortSessionResponseDto {
    return {
      id: session.id.toString(),
      cohortId: session.cohortId.toString(),
      sessionDate: session.sessionDate.toISOString(),
      assignmentDeadline: session.assignmentDeadline?.toISOString() ?? null,
      calendarSequence: session.calendarSequence,
      status: session.status,
      updatedAt: session.updatedAt.toISOString(),
    };
  }

  private toReleasedSessionDto(
    session: ReleasedCohortSessionRecord,
  ): ReleasedCohortSessionResponseDto {
    return {
      id: session.id.toString(),
      cohortId: session.cohortId.toString(),
      sessionDate: session.sessionDate.toISOString(),
      assignmentDeadline: session.assignmentDeadline?.toISOString() ?? null,
      calendarSequence: session.calendarSequence,
      status: session.status,
      releasedAt: session.releasedAt.toISOString(),
      updatedAt: session.updatedAt.toISOString(),
    };
  }

  private toSetSessionRecordingDto(
    session: RecordedCohortSessionRecord,
  ): SetSessionRecordingResponseDto {
    return {
      id: session.id.toString(),
      cohortId: session.cohortId.toString(),
      status: session.status,
      // D3/A-1: cùng hình `{ provider, video_id }` với R-40 `recording` — một component phát
      // cho cả hai nền (docstring `CohortSessionDetailMediaDto`).
      recording: { provider: "youtube", video_id: session.meetingRecordingId },
      updatedAt: session.updatedAt.toISOString(),
    };
  }

  private toSetSessionLocationDto(
    session: UpdatedSessionLocationRecord,
  ): SetSessionLocationResponseDto {
    return {
      id: session.id.toString(),
      cohortId: session.cohortId.toString(),
      // D16 remediation: `location` là `null` sau một lệnh "clear" — dùng chung `toLocationDto`
      // với R-40 (`toSessionDetailDto`), một nguồn duy nhất cho luật "location_name null = null".
      location: this.toLocationDto(session.locationName, session.locationAddress, session.locationMapUrl),
      updatedAt: session.updatedAt.toISOString(),
    };
  }

  /** D16 — dựng nested `location` DTO từ 3 field trần của repository; dùng chung cho R-40
   * (`toSessionDetailDto`) và bất kỳ read-model nào khác cần cùng shape sau này. `location_name`
   * là cổng hiện diện (DR §7 D16: "Có `location_name` = tại chỗ") — `address`/`map_url` đọc thẳng,
   * có thể `null` nếu dữ liệu cũ/sửa tay thiếu một trong hai. */
  private toLocationDto(
    name: string | null,
    address: string | null,
    mapUrl: string | null,
  ): CohortSessionLocationDto | null {
    return name === null ? null : { name, address, map_url: mapUrl };
  }

  /** D17 — response của `POST /v1/cohort-sessions/:id/check-in/open`. */
  private toOpenCheckinDto(session: OpenedCheckinRecord): OpenCheckinResponseDto {
    return {
      id: session.id.toString(),
      cohortId: session.cohortId.toString(),
      checkinOpenedAt: session.checkinOpenedAt.toISOString(),
    };
  }

  /**
   * R-03 `GET /v1/me/cohorts/:id/sessions`.
   *
   * **404 CHỈ khi trang đầu rỗng.** Predicate P-STUDENT nằm trong chính query nên "lớp không
   * tồn tại" và "lớp của người khác" cho cùng kết quả rỗng — phân biệt hai ca đó trong thông
   * báo lỗi là tự tay xây oracle cho phép dò xem lớp nào có thật (§8b.2 nguyên tắc 2).
   *
   * Nhưng khi client đã cầm `cursor` thì trang rỗng nghĩa là **hết dữ liệu**, không phải mất
   * quyền — trả 404 ở đó là báo sai và làm client tưởng lớp biến mất giữa lúc lật trang.
   *
   * Lấy dư 1 row (`limit + 1`) để biết còn trang sau mà không cần `COUNT(*)` — đúng mẫu keyset
   * §8b.1, cùng cách `AuditLogsService` đã làm.
   */
  async listStudentSessions(
    userId: bigint,
    cohortId: bigint,
    limit: number,
    cursor: { sessionDate: Date; id: bigint } | null,
  ): Promise<{
    rows: StudentCohortSessionRecord[];
    nextCursor: { sessionDate: Date; id: bigint } | null;
  }> {
    const rows = await this.cohortsRepo.findStudentSessions(
      userId,
      cohortId,
      limit + 1,
      cursor,
    );

    if (rows.length === 0 && cursor === null) {
      throw new HncaException({
        code: "COHORT_NOT_FOUND",
        message: "Không tìm thấy lớp học này trong danh sách lớp của anh/chị.",
      });
    }

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const lastRow = pageRows[pageRows.length - 1];

    return {
      rows: pageRows,
      nextCursor:
        hasMore && lastRow !== undefined
          ? { sessionDate: lastRow.sessionDate, id: lastRow.id }
          : null,
    };
  }

  /**
   * `GET /v1/me/cohort-sessions/:id` (DR-web-hoc-vien-v1 D2, PLAN-web-hoc-vien-A-api Việc 1) —
   * chi tiết một buổi của lớp mình: shape R-03 + `lesson.description`, `resources[]`,
   * `assignment`, `recording`, `video` theo đúng bảng điều kiện DR D2.
   *
   * `findStudentSessionDetail` đã đóng CẢ hai cổng trong chính câu SQL (docstring repository):
   * enrollment `status IN ('active', 'completed')` của actor trên đúng cohort của session (D11,
   * DR §7 — sửa D2/D3; HẸP HƠN P-STUDENT của R-03 vì vẫn chặn `suspended`, xem docstring
   * repository để biết vì sao khác nhau có chủ đích) VÀ predicate release `SPEC-web §8b.4` B
   * (bao gồm khớp `curriculum_version_id`). 0 row ⇒ `404 NOT_FOUND` — không phân biệt "session
   * không tồn tại" với "session của lớp khác/version khác/actor không active-hoặc-completed"
   * (§8b.2 nguyên tắc 2, cùng cách `listStudentSessions` xử lý trang đầu rỗng).
   *
   * **Remediation (review độc lập codex sol, `34fba98` CHANGES_REQUESTED — blocking finding):**
   * `row` trả về từ `findStudentSessionDetail` đã bị GATE SẴN trong chính câu SQL — mọi field
   * nội dung (`lesson.description`/`video*`, `meeting_*`, `resources`, `assignment`) là `null`/`[]`
   * khi buổi chưa release, KHÔNG phải giá trị thật chờ hàm này che lại. Hàm này (và
   * `toSessionDetailDto` bên dưới) giờ CHỈ còn hai việc thuần map/ký, không còn tự kiểm
   * `isReleased`/`isEnded` để quyết định lộ hay không nữa:
   *  1. Ký presigned URL cho `row.resources` (đã đúng danh sách, có thể rỗng) qua
   *     `CurriculumService.signSessionResources` — hàm thuần, không tự fetch/gate.
   *  2. Map `row.assignment` (đã đúng `null` hay có giá trị) sang shape response, ghép thêm
   *     `assignment_deadline` — KHÔNG bị gate theo release (R-03 vẫn luôn trả `assignment_deadline`
   *     bất kể buổi released hay chưa, học viên cần biết hạn nộp để sắp xếp thời gian). D15 (Plan C
   *     task 3): giá trị này giờ là hạn HIỆU LỰC (`EFFECTIVE_ASSIGNMENT_DEADLINE_SQL`, tính trong
   *     CTE `gate` của repository) — `cs.assignment_deadline` thô cho lớp `live`, tính riêng theo
   *     `enrollments.activated_at` của actor cho lớp `self_paced` — không còn luôn luôn là cột
   *     `cohort_sessions.assignment_deadline` trần.
   */
  async getStudentSessionDetail(
    userId: bigint,
    sessionId: bigint,
  ): Promise<CohortSessionDetailResponseDto> {
    const row = await this.cohortsRepo.findStudentSessionDetail(userId, sessionId);
    if (!row) {
      throw new HncaException({
        code: "NOT_FOUND",
        message: "Không tìm thấy buổi học này trong lớp của anh/chị.",
      });
    }

    const curriculumService = this.curriculumService;
    if (!curriculumService) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "CurriculumService is unavailable.",
      });
    }
    // `row.resources` đã rỗng khi buổi chưa release (gate nằm trong câu SQL) — ký URL cho một
    // mảng rỗng chỉ là `Promise.all([])`, không round-trip R2 thừa.
    const resources = await curriculumService.signSessionResources(row.resources);

    return this.toSessionDetailDto(row, resources);
  }

  private toSessionDetailDto(
    row: StudentSessionDetailRecord,
    resources: CohortSessionDetailResponseDto["resources"],
  ): CohortSessionDetailResponseDto {
    const endTime = new Date(
      row.sessionDate.getTime() + row.durationMinutes * 60_000,
    );

    return {
      id: Number(row.id),
      cohort: {
        id: Number(row.enrollmentCohort.id),
        code: row.enrollmentCohort.code,
        title: row.enrollmentCohort.title,
      },
      session_date: row.sessionDate.toISOString(),
      duration_minutes: row.durationMinutes,
      end_time: endTime.toISOString(),
      status: row.status as CohortSessionStatus,
      is_released: row.isReleased,
      lesson_progress: row.lessonProgress,
      lesson: {
        id: Number(row.lesson.id),
        order_index: row.lesson.orderIndex,
        // Cùng luật R-03 (`listCohortSessions`): tên bài rút gọn khi chưa release, tránh
        // lộ nội dung sắp học. `row.lesson.title` là tên THẬT luôn — KHÁC các field nội dung
        // khác (description/video/meeting_*), field này KHÔNG được gate ở SQL (cùng lý do
        // R-03: order_index không phải bí mật, và bảng "Buổi N" fallback cần chính order_index
        // đó để dựng nhãn).
        title: row.isReleased ? row.lesson.title : `Buổi ${row.lesson.orderIndex}`,
        // Đã gate ở SQL (`CASE WHEN gate.is_released THEN lesson_description END`) — đọc thẳng.
        description: row.lesson.description,
      },
      assignment_deadline: row.assignmentDeadline?.toISOString() ?? null,
      // Bốn field dưới + `resources`/`assignment` đều đã gate SẴN ở SQL — không còn
      // `row.isReleased ? ... : null` ở tầng này (đó chính là điều review độc lập bắt).
      meeting_provider: row.meetingProvider,
      meeting_url: row.meetingUrl,
      meeting_passcode: row.meetingPasscode,
      resources,
      assignment:
        row.assignment === null
          ? null
          : {
              id: Number(row.assignment.id),
              title: row.assignment.title,
              prompt_markdown: row.assignment.promptMarkdown,
              max_attempts: row.assignment.maxAttempts,
              deadline: row.assignmentDeadline?.toISOString() ?? null,
            },
      recording: row.meetingRecordingId
        ? { provider: "youtube", video_id: row.meetingRecordingId }
        : null,
      video: row.lesson.videoId
        ? { provider: row.lesson.videoProvider ?? "youtube", video_id: row.lesson.videoId }
        : null,
      // D16: KHÔNG qua cổng release (khác `recording`/`meeting_*` ngay trên) — repository đã
      // trả field này ungated (docstring `findStudentSessionDetail`).
      location: this.toLocationDto(row.locationName, row.locationAddress, row.locationMapUrl),
    };
  }
}

/** `P2002` = unique constraint violation (Prisma). */
function isUniqueViolation(err: unknown): boolean {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002"
  );
}

/**
 * `DATE` không có giờ và không có timezone. Neo vào UTC midnight để giá trị
 * lưu xuống đúng bằng ngày người dùng gõ — dùng `new Date("2026-03-01")` trần
 * thì runtime hiểu là UTC nhưng `new Date(2026, 2, 1)` lại là giờ local, và
 * một trong hai sẽ lệch một ngày với client ở múi giờ âm. Schema đã kiểm khứ
 * hồi nên tới đây chuỗi chắc chắn là ngày có thật.
 */
function parseDateOnly(value: string): Date {
  return new Date(`${value}T00:00:00.000Z`);
}

/** Ngược của `parseDateOnly` — trả `YYYY-MM-DD`, không kèm giờ giả. */
function formatDateOnly(value: Date): string {
  return value.toISOString().slice(0, 10);
}

/**
 * `cohort_sessions.calendar_event_uid` là `NOT NULL` không DEFAULT, và không
 * SPEC nào freeze định dạng. Chọn dạng tất định theo `(cohort_id, lesson_id)`
 * vì hai lý do:
 *
 *  1. Tính duy nhất KHÔNG phải hy vọng vào bộ sinh ngẫu nhiên — nó tựa thẳng
 *     vào `UNIQUE(cohort_id, lesson_id)` đã có sẵn trong DDL.
 *  2. UID của iCalendar phải BỀN qua các lần sửa: `:id/reschedule` tăng
 *     `calendar_sequence` trên CÙNG một UID để client lịch hiểu là "sự kiện
 *     cũ đổi giờ", chứ không phải một sự kiện mới. UID tất định giữ đúng
 *     ngữ nghĩa đó kể cả khi hàng bị tạo lại.
 *
 * Dạng `<local>@<domain>` theo RFC 5545.
 */
function buildCalendarEventUid(cohortId: bigint, lessonId: bigint): string {
  return `cohort-${cohortId.toString()}-lesson-${lessonId.toString()}@hungnghiepcungai.com`;
}
