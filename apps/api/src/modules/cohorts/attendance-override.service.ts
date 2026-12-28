import type { PrismaService } from "../../common/database/prisma.service";
import type { PrismaTransactionClient } from "../../common/database/base.repository";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { AuditWriterService } from "../audit/audit-writer.service";
import type { AuditAction } from "../audit/audit-action.types";
import type { AuditContext } from "../audit/audit.types";
import type { Prisma } from "@prisma/client";
import {
  AttendanceOverrideRepository,
  type LockedSession,
  type SessionAttendanceStatus,
} from "./attendance-override.repository";
import type { AttendanceOverrideBody } from "./dto/override-attendance.dto";

export interface AssignZoomIntervalsResult {
  readonly attendance_status: "pending";
}

export interface AttendanceOverrideResult {
  readonly enrollment_id: string;
  /** `null` khi thao tác "tính lại" mà học viên chưa có dòng điểm danh. */
  readonly status: string | null;
  readonly source: string | null;
  readonly attendance_status: SessionAttendanceStatus | null;
}

/** Sắp tăng dần theo giá trị số, trả chuỗi. */
function sortedIdStrings(ids: readonly bigint[]): string[] {
  return [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).map((id) => id.toString());
}

/**
 * Quản trị sửa tay điểm danh — `.ai/DC-sua-tay-diem-danh.md`.
 *
 * Mỗi thao tác ghi mở MỘT transaction, câu đầu là khoá dòng buổi (`FOR UPDATE`, cùng khoá worker `zoom_attendance` dùng).
 * Mọi điều kiện, mọi lần đọc "trạng thái trước" cho audit và mọi câu ghi nằm sau khoá đó; audit nằm trong cùng transaction.
 */
export class AttendanceOverrideService {
  private readonly repo = new AttendanceOverrideRepository();

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditWriterService,
  ) {}

  async assignIntervals(
    sessionId: bigint,
    intervalIds: readonly bigint[],
    enrollmentId: bigint,
    actorId: bigint,
    auditContext: AuditContext,
  ): Promise<AssignZoomIntervalsResult> {
    return this.prisma.$transaction(async (tx) => {
      const session = await this.lockEndedSession(tx, sessionId, { canZoom: true });
      await this.assertEnrollmentInCohort(tx, enrollmentId, session.cohortId);

      const changed = await this.repo.assignIntervals(tx, sessionId, intervalIds, enrollmentId, actorId);
      if (changed !== intervalIds.length) throw this.intervalsChanged();

      await this.repo.requeueSession(tx, sessionId);
      const ids = sortedIdStrings(intervalIds);
      await this.writeAudit(tx, auditContext, "web.attendance.assign_intervals", sessionId, {
        beforeState: { interval_ids: ids, enrollment_id: null, attendance_status: session.attendanceStatus },
        afterState: { interval_ids: ids, enrollment_id: enrollmentId.toString(), attendance_status: "pending" },
        reason: null,
      });
      return { attendance_status: "pending" as const };
    });
  }

  async unassignIntervals(
    sessionId: bigint,
    intervalIds: readonly bigint[],
    auditContext: AuditContext,
  ): Promise<AssignZoomIntervalsResult> {
    return this.prisma.$transaction(async (tx) => {
      const session = await this.lockEndedSession(tx, sessionId, { canZoom: true });

      const intervals = await this.repo.lockIntervals(tx, sessionId, intervalIds);
      if (intervals.length !== intervalIds.length) throw this.intervalsChanged();
      if (intervals.some((interval) => interval.assignedBy === null)) {
        throw new HncaException({
          code: "KHOANG_KHONG_BO_GAN_DUOC",
          message: "Only manually assigned Zoom intervals can be unassigned.",
        });
      }

      const changed = await this.repo.unassignIntervals(tx, sessionId, intervalIds);
      if (changed !== intervalIds.length) throw this.intervalsChanged();

      await this.repo.requeueSession(tx, sessionId);
      await this.writeAudit(tx, auditContext, "web.attendance.unassign_intervals", sessionId, {
        beforeState: {
          intervals: intervals.map((interval) => ({
            id: interval.id.toString(),
            enrollment_id: interval.enrollmentId === null ? null : interval.enrollmentId.toString(),
          })),
          attendance_status: session.attendanceStatus,
        },
        afterState: { interval_ids: sortedIdStrings(intervalIds), enrollment_id: null, attendance_status: "pending" },
        reason: null,
      });
      return { attendance_status: "pending" as const };
    });
  }

  async overrideAttendance(
    sessionId: bigint,
    enrollmentId: bigint,
    body: AttendanceOverrideBody,
    actorId: bigint,
    auditContext: AuditContext,
  ): Promise<AttendanceOverrideResult> {
    return this.prisma.$transaction(async (tx) => {
      const traVeZoom = "tra_ve_zoom" in body;
      const session = await this.lockEndedSession(tx, sessionId, { canZoom: traVeZoom });
      await this.assertEnrollmentInCohort(tx, enrollmentId, session.cohortId);

      if ("tra_ve_zoom" in body) {
        const before = await this.repo.lockAttendance(tx, sessionId, enrollmentId);
        // Dòng không còn là kết quả thuần của Zoom (tay, CSV, tự điểm danh, hoặc `excused`) ⇒ trả về cho Zoom.
        // Dòng chưa có, hoặc đã là kết quả của Zoom ⇒ chỉ đưa buổi về tính lại, dòng của học viên giữ nguyên.
        if (before && (before.source !== "zoom_webhook" || before.status === "excused")) {
          const changed = await this.repo.returnAttendanceToZoom(tx, sessionId, enrollmentId, actorId);
          if (changed !== 1) throw this.attendanceRowChanged();
          await this.repo.requeueSession(tx, sessionId);
          await this.writeAudit(tx, auditContext, "web.attendance.override_status", sessionId, {
            beforeState: { enrollment_id: enrollmentId.toString(), status: before.status, source: before.source },
            afterState: { enrollment_id: enrollmentId.toString(), status: "unknown", source: "zoom_webhook" },
            reason: null,
          });
          return {
            enrollment_id: enrollmentId.toString(),
            status: "unknown",
            source: "zoom_webhook",
            attendance_status: "pending",
          };
        }

        const status = before?.status ?? null;
        const source = before?.source ?? null;
        await this.repo.requeueSession(tx, sessionId);
        await this.writeAudit(tx, auditContext, "web.attendance.recompute_session", sessionId, {
          beforeState: { enrollment_id: enrollmentId.toString(), status, source, attendance_status: session.attendanceStatus },
          afterState: { enrollment_id: enrollmentId.toString(), status, source, attendance_status: "pending" },
          reason: null,
        });
        return { enrollment_id: enrollmentId.toString(), status, source, attendance_status: "pending" };
      }

      const inserted = await this.repo.insertManualAttendance(tx, sessionId, enrollmentId, body.status, actorId);
      let beforeStatus: string | null = null;
      let beforeSource: string | null = null;
      if (!inserted) {
        const before = await this.repo.lockAttendance(tx, sessionId, enrollmentId);
        beforeStatus = before?.status ?? null;
        beforeSource = before?.source ?? null;
        await this.repo.overwriteAttendance(tx, sessionId, enrollmentId, body.status, actorId);
      }
      await this.writeAudit(tx, auditContext, "web.attendance.override_status", sessionId, {
        beforeState: { enrollment_id: enrollmentId.toString(), status: beforeStatus, source: beforeSource },
        afterState: { enrollment_id: enrollmentId.toString(), status: body.status, source: "manual" },
        reason: body.ly_do,
      });
      return {
        enrollment_id: enrollmentId.toString(),
        status: body.status,
        source: "manual",
        attendance_status: session.attendanceStatus,
      };
    });
  }

  /**
   * Khoá buổi rồi kiểm theo thứ tự: tồn tại → đã kết thúc → (nếu thao tác cần tính lại) có phòng Zoom.
   * Mọi điều kiện đọc trong cùng câu khoá, không check-then-write ngoài khoá.
   */
  private async lockEndedSession(
    tx: PrismaTransactionClient,
    sessionId: bigint,
    options: { canZoom: boolean },
  ): Promise<LockedSession> {
    const session = await this.repo.lockSession(tx, sessionId);
    if (!session) {
      throw new HncaException({ code: "SESSION_NOT_FOUND", message: "Cohort session not found." });
    }
    if (!session.daKetThuc) {
      throw new HncaException({
        code: "SESSION_NOT_ENDED",
        message: "Attendance cannot be edited before the session has ended.",
      });
    }
    if (options.canZoom && !session.coZoom) {
      throw new HncaException({
        code: "BUOI_KHONG_CO_ZOOM",
        message: "This session has no Zoom meeting whose attendance can be recomputed.",
      });
    }
    return session;
  }

  private async assertEnrollmentInCohort(tx: PrismaTransactionClient, enrollmentId: bigint, cohortId: bigint): Promise<void> {
    if (!(await this.repo.enrollmentBelongsToCohort(tx, enrollmentId, cohortId))) {
      throw new HncaException({
        code: "GHI_DANH_KHONG_THUOC_LOP",
        message: "Enrollment does not belong to this session's cohort or is not active.",
      });
    }
  }

  private attendanceRowChanged(): HncaException {
    return new HncaException({
      code: "INVALID_STATE_TRANSITION",
      message: "Attendance row changed while it was being returned to Zoom.",
    });
  }

  private intervalsChanged(): HncaException {
    return new HncaException({
      code: "KHOANG_DA_DOI",
      message: "Zoom intervals changed since they were listed. Reload and try again.",
    });
  }

  private async writeAudit(
    tx: PrismaTransactionClient,
    auditContext: AuditContext,
    action: AuditAction,
    sessionId: bigint,
    state: { beforeState: Prisma.InputJsonObject; afterState: Prisma.InputJsonObject; reason: string | null },
  ): Promise<void> {
    await this.audit.write(tx, {
      actorId: auditContext.actorId,
      kenh: auditContext.kenh,
      action,
      resourceType: "cohort_session",
      resourceId: sessionId,
      beforeState: state.beforeState,
      afterState: state.afterState,
      reason: state.reason,
      ipAddress: auditContext.ipAddress,
      userAgent: auditContext.userAgent,
    });
  }
}
