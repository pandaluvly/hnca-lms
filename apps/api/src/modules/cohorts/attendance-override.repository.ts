import type { PrismaTransactionClient } from "../../common/database/base.repository";

/**
 * SQL của ba thao tác sửa tay điểm danh (gán / bỏ gán khoảng Zoom, ghi đè trạng thái). Mọi hàm nhận `tx` và chỉ được gọi SAU
 * `lockSession` trong cùng transaction: khoá dòng buổi (`FOR UPDATE`) là khoá worker `zoom_attendance` dùng ở `lockPendingSession`,
 * nên API và worker không cùng ghi một buổi.
 */

export type SessionAttendanceStatus = "pending" | "provisional" | "final";

export interface LockedSession {
  readonly id: bigint;
  readonly cohortId: bigint;
  /** `status <> 'cancelled'` và `session_date + duration_minutes` đã qua theo đồng hồ DB. */
  readonly daKetThuc: boolean;
  /** `actual_ended_at IS NOT NULL`: điều kiện worker dùng để nhận buổi tính lại. */
  readonly coZoom: boolean;
  readonly attendanceStatus: SessionAttendanceStatus | null;
}

export interface LockedInterval {
  readonly id: bigint;
  readonly enrollmentId: bigint | null;
  readonly assignedBy: bigint | null;
}

export interface AttendanceRow {
  readonly status: string;
  readonly source: string;
}

export class AttendanceOverrideRepository {
  /** Câu ĐẦU TIÊN của mọi route ghi: khoá dòng buổi rồi đọc điều kiện buổi trong cùng khoá. */
  async lockSession(tx: PrismaTransactionClient, sessionId: bigint): Promise<LockedSession | null> {
    const rows = await tx.$queryRaw<
      Array<{
        id: bigint;
        cohort_id: bigint;
        da_ket_thuc: boolean;
        co_zoom: boolean;
        attendance_status: SessionAttendanceStatus | null;
      }>
    >`
      SELECT id,
             cohort_id,
             (status <> 'cancelled' AND session_date + duration_minutes * interval '1 minute' <= now()) AS da_ket_thuc,
             (actual_ended_at IS NOT NULL) AS co_zoom,
             attendance_status
        FROM lop_hoc.cohort_sessions
       WHERE id = ${sessionId}
         FOR UPDATE
    `;
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      cohortId: row.cohort_id,
      daKetThuc: row.da_ket_thuc,
      coZoom: row.co_zoom,
      attendanceStatus: row.attendance_status,
    };
  }

  /** Ghi danh thuộc ĐÚNG lớp của buổi và còn học (`active`/`completed`). */
  async enrollmentBelongsToCohort(tx: PrismaTransactionClient, enrollmentId: bigint, cohortId: bigint): Promise<boolean> {
    const rows = await tx.$queryRaw<Array<{ ok: number }>>`
      SELECT 1 AS ok
        FROM lop_hoc.enrollments
       WHERE id = ${enrollmentId}
         AND cohort_id = ${cohortId}
         AND status IN ('active', 'completed')
    `;
    return rows.length > 0;
  }

  /** Gán các khoảng CHƯA khớp của đúng buổi này cho một ghi danh. Trả số dòng đã đổi. */
  async assignIntervals(
    tx: PrismaTransactionClient,
    sessionId: bigint,
    intervalIds: readonly bigint[],
    enrollmentId: bigint,
    actorId: bigint,
  ): Promise<number> {
    return tx.$executeRaw`
      UPDATE lop_hoc.zoom_participant_intervals
         SET enrollment_id = ${enrollmentId}, assigned_by = ${actorId}
       WHERE id = ANY(${[...intervalIds]}::bigint[])
         AND cohort_session_id = ${sessionId}
         AND enrollment_id IS NULL
    `;
  }

  /** Đọc và khoá các khoảng của buổi theo id, tăng dần. Id không thuộc buổi này không xuất hiện. */
  async lockIntervals(tx: PrismaTransactionClient, sessionId: bigint, intervalIds: readonly bigint[]): Promise<LockedInterval[]> {
    const rows = await tx.$queryRaw<Array<{ id: bigint; enrollment_id: bigint | null; assigned_by: bigint | null }>>`
      SELECT id, enrollment_id, assigned_by
        FROM lop_hoc.zoom_participant_intervals
       WHERE id = ANY(${[...intervalIds]}::bigint[])
         AND cohort_session_id = ${sessionId}
       ORDER BY id
         FOR UPDATE
    `;
    return rows.map((row) => ({ id: row.id, enrollmentId: row.enrollment_id, assignedBy: row.assigned_by }));
  }

  /** Bỏ gán các khoảng gán tay của đúng buổi này. Trả số dòng đã đổi. */
  async unassignIntervals(tx: PrismaTransactionClient, sessionId: bigint, intervalIds: readonly bigint[]): Promise<number> {
    return tx.$executeRaw`
      UPDATE lop_hoc.zoom_participant_intervals
         SET enrollment_id = NULL, assigned_by = NULL
       WHERE id = ANY(${[...intervalIds]}::bigint[])
         AND cohort_session_id = ${sessionId}
         AND assigned_by IS NOT NULL
    `;
  }

  /** Đưa buổi về hàng đợi tính lại của worker. Giữ `attendance_alerted_at`. */
  async requeueSession(tx: PrismaTransactionClient, sessionId: bigint): Promise<void> {
    await tx.$executeRaw`
      UPDATE lop_hoc.cohort_sessions
         SET attendance_status = 'pending',
             attendance_sync_attempts = 0,
             attendance_sync_next_at = now(),
             attendance_finalized_at = NULL,
             attendance_sync_first_failed_at = NULL
       WHERE id = ${sessionId}
    `;
  }

  /**
   * Chèn dòng `manual` cho cặp (ghi danh, buổi). Trả `true` khi dòng chưa tồn tại và vừa được chèn; `false` khi đã có dòng
   * (không đổi gì). Chèn trước rồi mới khoá-đọc dòng cũ, nên "trạng thái trước" của audit luôn là dòng thật bị đè.
   */
  async insertManualAttendance(
    tx: PrismaTransactionClient,
    sessionId: bigint,
    enrollmentId: bigint,
    status: string,
    actorId: bigint,
  ): Promise<boolean> {
    const inserted = await tx.$queryRaw<Array<{ id: bigint }>>`
      INSERT INTO lop_hoc.attendance_records (enrollment_id, cohort_session_id, status, source, updated_by)
      VALUES (${enrollmentId}, ${sessionId}, ${status}, 'manual', ${actorId})
      ON CONFLICT (enrollment_id, cohort_session_id) DO NOTHING
      RETURNING id
    `;
    return inserted.length > 0;
  }

  async lockAttendance(tx: PrismaTransactionClient, sessionId: bigint, enrollmentId: bigint): Promise<AttendanceRow | null> {
    const rows = await tx.$queryRaw<Array<AttendanceRow>>`
      SELECT status, source
        FROM lop_hoc.attendance_records
       WHERE enrollment_id = ${enrollmentId}
         AND cohort_session_id = ${sessionId}
         FOR UPDATE
    `;
    return rows[0] ?? null;
  }

  /** Ghi đè dòng đã có thành `manual`. Giữ nguyên `attendance_minutes`. */
  async overwriteAttendance(
    tx: PrismaTransactionClient,
    sessionId: bigint,
    enrollmentId: bigint,
    status: string,
    actorId: bigint,
  ): Promise<void> {
    await tx.$executeRaw`
      UPDATE lop_hoc.attendance_records
         SET status = ${status}, source = 'manual', updated_by = ${actorId}, updated_at = now()
       WHERE enrollment_id = ${enrollmentId}
         AND cohort_session_id = ${sessionId}
    `;
  }

  /**
   * "Trả về theo Zoom": dòng thành `unknown` + `zoom_webhook` để worker được ghi lại ở lượt tính sau
   * (worker chỉ ghi lại dòng `zoom_webhook` không `excused`). Trả số dòng đã đổi.
   */
  async returnAttendanceToZoom(
    tx: PrismaTransactionClient,
    sessionId: bigint,
    enrollmentId: bigint,
    actorId: bigint,
  ): Promise<number> {
    return tx.$executeRaw`
      UPDATE lop_hoc.attendance_records
         SET status = 'unknown', source = 'zoom_webhook', updated_by = ${actorId}, updated_at = now()
       WHERE enrollment_id = ${enrollmentId}
         AND cohort_session_id = ${sessionId}
         AND (source <> 'zoom_webhook' OR status = 'excused')
    `;
  }
}
