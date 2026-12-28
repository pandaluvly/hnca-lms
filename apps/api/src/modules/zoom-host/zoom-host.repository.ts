import { Injectable } from "@nestjs/common";
import { PrismaService } from "../../common/database/prisma.service";

export interface ZoomHostSessionRow {
  readonly id: bigint;
  readonly sessionDate: Date;
  readonly durationMinutes: number;
  readonly meetingId: string | null;
  readonly meetingProvider: string | null;
  readonly status: string;
  readonly zoomAuto: boolean;
}

export interface ZoomHostUserRow {
  readonly hoTen: string;
  readonly email: string | null;
}

/** Vai của một người trong `lop_hoc.session_staff` (CHECK ở migration 053). */
export type SessionStaffRole = "lead" | "assistant" | "technician";

export interface ZoomPresenceRow {
  readonly enrollmentId: bigint | null;
  readonly participantKey: string;
  readonly displayName: string | null;
  readonly hoTen: string | null;
  /** Nhân sự (trợ giảng/kỹ thuật viên) vào bằng registrant do LMS tạo cho họ; NULL với mọi người khác. */
  readonly staffName: string | null;
  readonly staffRole: SessionStaffRole | null;
  /** `nguoi_dung.id` của nhân sự khi khoảng này khớp registrant của họ; NULL với mọi người khác. */
  readonly staffUserId: bigint | null;
  readonly joinAt: Date;
  readonly leaveAt: Date | null;
}

/** Số khoảng tối đa đọc cho một buổi; lớp tối đa vài trăm người, mỗi người vào ra vài lần. */
export const ZOOM_PRESENCE_ROW_LIMIT = 5000;

@Injectable()
export class ZoomHostRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findSession(sessionId: bigint): Promise<ZoomHostSessionRow | null> {
    const rows = await this.prisma.$queryRaw<
      Array<{
        id: bigint;
        session_date: Date;
        duration_minutes: number;
        meeting_id: string | null;
        meeting_provider: string | null;
        status: string;
        zoom_auto: boolean;
      }>
    >`
      SELECT s.id, s.session_date, s.duration_minutes, s.meeting_id, s.meeting_provider, s.status, c.zoom_auto
      FROM lop_hoc.cohort_sessions s
      JOIN lop_hoc.cohorts c ON c.id = s.cohort_id
      WHERE s.id = ${sessionId}
    `;
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      sessionDate: row.session_date,
      durationMinutes: row.duration_minutes,
      meetingId: row.meeting_id,
      meetingProvider: row.meeting_provider,
      status: row.status,
      zoomAuto: row.zoom_auto,
    };
  }

  /** Vai của người này trong `session_staff` của đúng buổi này; `null` nếu không có dòng nào. */
  async findSessionStaffRole(sessionId: bigint, userId: bigint): Promise<SessionStaffRole | null> {
    const rows = await this.prisma.$queryRaw<Array<{ role: SessionStaffRole }>>`
      SELECT role FROM lop_hoc.session_staff
      WHERE cohort_session_id = ${sessionId} AND user_id = ${userId}
      LIMIT 1
    `;
    return rows[0]?.role ?? null;
  }

  async findUser(userId: bigint): Promise<ZoomHostUserRow | null> {
    const rows = await this.prisma.$queryRaw<Array<{ ho_ten: string; email: string | null }>>`
      SELECT ho_ten, email FROM he_thong.nguoi_dung WHERE id = ${userId}
    `;
    const row = rows[0];
    return row ? { hoTen: row.ho_ten, email: row.email } : null;
  }

  /** Các khoảng có mặt ghi từ webhook của buổi; `enrollment_id` NULL là người chưa khớp ghi danh. */
  async findWebhookPresence(sessionId: bigint): Promise<ZoomPresenceRow[]> {
    const rows = await this.prisma.$queryRaw<
      Array<{
        enrollment_id: bigint | null;
        participant_key: string;
        display_name: string | null;
        ho_ten: string | null;
        staff_name: string | null;
        staff_role: SessionStaffRole | null;
        staff_user_id: bigint | null;
        join_at: Date;
        leave_at: Date | null;
      }>
    >`
      SELECT zpi.enrollment_id, zpi.participant_key, zpi.display_name, u.ho_ten,
             su.ho_ten AS staff_name, ss.role AS staff_role, zsr.user_id AS staff_user_id, zpi.join_at, zpi.leave_at
      FROM lop_hoc.zoom_participant_intervals zpi
      LEFT JOIN lop_hoc.enrollments e ON e.id = zpi.enrollment_id
      LEFT JOIN he_thong.nguoi_dung u ON u.id = e.user_id
      LEFT JOIN lop_hoc.zoom_staff_registrants zsr
        ON zsr.cohort_session_id = zpi.cohort_session_id AND zsr.registrant_id = zpi.registrant_id
      LEFT JOIN he_thong.nguoi_dung su ON su.id = zsr.user_id
      LEFT JOIN lop_hoc.session_staff ss
        ON ss.cohort_session_id = zpi.cohort_session_id AND ss.user_id = zsr.user_id
      WHERE zpi.cohort_session_id = ${sessionId} AND zpi.source = 'webhook'
      ORDER BY zpi.join_at ASC, zpi.id ASC
      LIMIT ${ZOOM_PRESENCE_ROW_LIMIT}
    `;
    return rows.map((row) => ({
      enrollmentId: row.enrollment_id,
      participantKey: row.participant_key,
      displayName: row.display_name,
      hoTen: row.ho_ten,
      staffName: row.staff_name,
      staffRole: row.staff_role,
      staffUserId: row.staff_user_id,
      joinAt: row.join_at,
      leaveAt: row.leave_at,
    }));
  }
}
