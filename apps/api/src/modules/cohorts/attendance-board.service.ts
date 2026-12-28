import type { PrismaService } from "../../common/database/prisma.service";
import type { PrismaTransactionClient } from "../../common/database/base.repository";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { danhGiaNguoiDaCap, loadCohortState, type NguoiDaCapDanhGia } from "../chung-nhan/chung-nhan.state";
import type { SessionAttendanceStatus } from "./attendance-override.repository";

export type AttendanceBoardStatus = "present" | "late" | "absent" | "excused" | "unknown";
export type AttendanceBoardSource = "manual" | "zoom_webhook" | "csv_import" | "self_checkin";

export interface AttendanceBoardLearner {
  enrollment_id: string;
  ho_ten: string;
  status: AttendanceBoardStatus | null;
  source: AttendanceBoardSource | null;
  attendance_minutes: number | null;
  vao_luc: string | null;
  checkin_luc: string | null;
  sua_tay: { boi: string; ly_do: string | null; luc: string } | null;
  chung_nhan: NguoiDaCapDanhGia;
}

export interface AttendanceBoard {
  buoi: {
    id: string;
    da_ket_thuc: boolean;
    ket_thuc_luc: string;
    co_zoom: boolean;
    hoc_qua_zoom: boolean;
    attendance_status: SessionAttendanceStatus | null;
  };
  tong_hop: { so_hoc_vien: number; co_mat: number; muon: number; vang: number; co_phep: number; chua_ro: number };
  hoc_vien: AttendanceBoardLearner[];
  khoang_chua_khop: Array<{ id: string; display_name: string | null; join_at: string; leave_at: string | null }>;
  khoang_da_khop: Array<{
    id: string;
    enrollment_id: string;
    ho_ten: string;
    display_name: string | null;
    join_at: string;
    leave_at: string | null;
    gan_tay: { boi: string } | null;
  }>;
}

const UNKNOWN_ACTOR = "Không rõ";

/**
 * Dữ liệu một lần tải của thẻ "Điểm danh" ở trang buổi quản trị — `.ai/DC-sua-tay-diem-danh.md` T3. Chỉ đọc, không ghi DB.
 * Cảnh báo chứng nhận dùng cùng bộ đọc và cùng hàm đánh giá với `GET /v1/cohorts/:id/chung-nhan` (`chung-nhan.state.ts`).
 */
export class AttendanceBoardService {
  constructor(private readonly prisma: PrismaService) {}

  async getBoard(sessionId: bigint): Promise<AttendanceBoard> {
    return this.prisma.$transaction(async (tx) => {
      const session = await this.loadSession(tx, sessionId);
      if (!session) throw new HncaException({ code: "SESSION_NOT_FOUND", message: "Cohort session not found." });

      const state = await loadCohortState(tx, session.cohortId);
      if (!state) throw new HncaException({ code: "COHORT_NOT_FOUND", message: "Cohort not found." });
      const certificate = danhGiaNguoiDaCap(state, sessionId);

      const [records, firstJoins, reasons, intervals] = await Promise.all([
        this.loadRecords(tx, sessionId),
        session.coZoom ? this.loadFirstJoins(tx, sessionId) : Promise.resolve(new Map<string, Date>()),
        this.loadLatestOverrideReasons(tx, sessionId),
        session.coZoom ? this.loadIntervals(tx, sessionId) : Promise.resolve([]),
      ]);

      const learners: AttendanceBoardLearner[] = state.learners
        .filter((learner) => learner.enrollmentStatus === "active" || learner.enrollmentStatus === "completed")
        .map((learner) => {
          const key = learner.enrollmentId.toString();
          const record = records.get(key);
          const firstJoin = firstJoins.get(key);
          return {
            enrollment_id: key,
            ho_ten: learner.hoTen,
            status: record?.status ?? null,
            source: record?.source ?? null,
            attendance_minutes: record?.attendanceMinutes ?? null,
            vao_luc: firstJoin === undefined ? null : firstJoin.toISOString(),
            checkin_luc: record?.source === "self_checkin" ? record.updatedAt.toISOString() : null,
            sua_tay:
              record?.source === "manual"
                ? { boi: record.updatedByName ?? UNKNOWN_ACTOR, ly_do: reasons.get(key) ?? null, luc: record.updatedAt.toISOString() }
                : null,
            chung_nhan: certificate.get(key) ?? { da_cap: false, khong_con_du_dieu_kien: false, mat_dieu_kien_neu: [] },
          };
        });

      const count = (status: AttendanceBoardStatus): number => learners.filter((learner) => learner.status === status).length;
      const decided = count("present") + count("late") + count("absent") + count("excused");

      return {
        buoi: {
          id: sessionId.toString(),
          da_ket_thuc: session.daKetThuc,
          ket_thuc_luc: session.ketThucLuc.toISOString(),
          co_zoom: session.coZoom,
          hoc_qua_zoom: session.hocQuaZoom,
          attendance_status: session.attendanceStatus,
        },
        tong_hop: {
          so_hoc_vien: learners.length,
          co_mat: count("present"),
          muon: count("late"),
          vang: count("absent"),
          co_phep: count("excused"),
          chua_ro: learners.length - decided,
        },
        hoc_vien: learners,
        khoang_chua_khop: intervals
          .filter((interval) => interval.enrollmentId === null)
          .map((interval) => ({
            id: interval.id,
            display_name: interval.displayName,
            join_at: interval.joinAt.toISOString(),
            leave_at: interval.leaveAt === null ? null : interval.leaveAt.toISOString(),
          })),
        khoang_da_khop: intervals.flatMap((interval) =>
          interval.enrollmentId === null
            ? []
            : [
                {
                  id: interval.id,
                  enrollment_id: interval.enrollmentId,
                  ho_ten: interval.hoTen ?? UNKNOWN_ACTOR,
                  display_name: interval.displayName,
                  join_at: interval.joinAt.toISOString(),
                  leave_at: interval.leaveAt === null ? null : interval.leaveAt.toISOString(),
                  gan_tay: interval.assignedByName === null && !interval.assignedByPresent ? null : { boi: interval.assignedByName ?? UNKNOWN_ACTOR },
                },
              ],
        ),
      };
    });
  }

  private async loadSession(tx: PrismaTransactionClient, sessionId: bigint) {
    const rows = await tx.$queryRaw<
      Array<{
        cohort_id: bigint;
        da_ket_thuc: boolean;
        ket_thuc_luc: Date;
        co_zoom: boolean;
        hoc_qua_zoom: boolean;
        attendance_status: SessionAttendanceStatus | null;
      }>
    >`
      SELECT cohort_id,
             (status <> 'cancelled' AND session_date + duration_minutes * interval '1 minute' <= now()) AS da_ket_thuc,
             (session_date + duration_minutes * interval '1 minute') AS ket_thuc_luc,
             (actual_ended_at IS NOT NULL) AS co_zoom,
             (meeting_provider IS NOT DISTINCT FROM 'zoom') AS hoc_qua_zoom,
             attendance_status
        FROM lop_hoc.cohort_sessions
       WHERE id = ${sessionId}
    `;
    const row = rows[0];
    if (!row) return null;
    return {
      cohortId: row.cohort_id,
      daKetThuc: row.da_ket_thuc,
      ketThucLuc: row.ket_thuc_luc,
      coZoom: row.co_zoom,
      hocQuaZoom: row.hoc_qua_zoom,
      attendanceStatus: row.attendance_status,
    };
  }

  private async loadRecords(tx: PrismaTransactionClient, sessionId: bigint) {
    const rows = await tx.$queryRaw<
      Array<{
        enrollment_id: bigint;
        status: AttendanceBoardStatus;
        source: AttendanceBoardSource;
        attendance_minutes: number;
        updated_at: Date;
        updated_by_name: string | null;
      }>
    >`
      SELECT ar.enrollment_id, ar.status, ar.source, ar.attendance_minutes, ar.updated_at, u.ho_ten AS updated_by_name
        FROM lop_hoc.attendance_records ar
        LEFT JOIN he_thong.nguoi_dung u ON u.id = ar.updated_by
       WHERE ar.cohort_session_id = ${sessionId}
    `;
    return new Map(
      rows.map((row) => [
        row.enrollment_id.toString(),
        {
          status: row.status,
          source: row.source,
          attendanceMinutes: row.attendance_minutes,
          updatedAt: row.updated_at,
          updatedByName: row.updated_by_name,
        },
      ]),
    );
  }

  private async loadFirstJoins(tx: PrismaTransactionClient, sessionId: bigint): Promise<Map<string, Date>> {
    const rows = await tx.$queryRaw<Array<{ enrollment_id: bigint; vao_luc: Date }>>`
      SELECT enrollment_id, min(join_at) AS vao_luc
        FROM lop_hoc.zoom_participant_intervals
       WHERE cohort_session_id = ${sessionId} AND enrollment_id IS NOT NULL
       GROUP BY enrollment_id
    `;
    return new Map(rows.map((row) => [row.enrollment_id.toString(), row.vao_luc]));
  }

  /** Lý do của lần ghi đè tay MỚI NHẤT mỗi ghi danh (đọc từ audit). */
  private async loadLatestOverrideReasons(tx: PrismaTransactionClient, sessionId: bigint): Promise<Map<string, string>> {
    const rows = await tx.$queryRaw<Array<{ enrollment_id: string; reason: string | null }>>`
      SELECT DISTINCT ON (after_state->>'enrollment_id') after_state->>'enrollment_id' AS enrollment_id, reason
        FROM he_thong.audit_logs
       WHERE action = 'web.attendance.override_status'
         AND resource_type = 'cohort_session'
         AND resource_id = ${sessionId}
         AND after_state->>'source' = 'manual'
       ORDER BY after_state->>'enrollment_id', id DESC
    `;
    const out = new Map<string, string>();
    for (const row of rows) if (row.reason !== null) out.set(row.enrollment_id, row.reason);
    return out;
  }

  private async loadIntervals(tx: PrismaTransactionClient, sessionId: bigint) {
    const rows = await tx.$queryRaw<
      Array<{
        id: bigint;
        enrollment_id: bigint | null;
        display_name: string | null;
        join_at: Date;
        leave_at: Date | null;
        ho_ten: string | null;
        assigned_by: bigint | null;
        assigned_by_name: string | null;
      }>
    >`
      SELECT zi.id, zi.enrollment_id, zi.display_name, zi.join_at, zi.leave_at, eu.ho_ten, zi.assigned_by, au.ho_ten AS assigned_by_name
        FROM lop_hoc.zoom_participant_intervals zi
        LEFT JOIN lop_hoc.enrollments e ON e.id = zi.enrollment_id
        LEFT JOIN he_thong.nguoi_dung eu ON eu.id = e.user_id
        LEFT JOIN he_thong.nguoi_dung au ON au.id = zi.assigned_by
       WHERE zi.cohort_session_id = ${sessionId}
       ORDER BY zi.join_at, zi.id
    `;
    return rows.map((row) => ({
      id: row.id.toString(),
      enrollmentId: row.enrollment_id === null ? null : row.enrollment_id.toString(),
      displayName: row.display_name,
      joinAt: row.join_at,
      leaveAt: row.leave_at,
      hoTen: row.ho_ten,
      assignedByPresent: row.assigned_by !== null,
      assignedByName: row.assigned_by_name,
    }));
  }
}
