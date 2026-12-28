import { Injectable } from "@nestjs/common";
import { PrismaService } from "../../common/database/prisma.service";
import type { SessionStaffRole } from "./zoom-host.repository";

/**
 * Một buổi mà học viên được phép vào, cùng link riêng của CHÍNH học viên. Không có dòng nào nghĩa là học viên không
 * có quyền với buổi này (hoặc buổi không tồn tại): hai ca không phân biệt được.
 */
export interface LearnerJoinGateRow {
  readonly sessionId: bigint;
  readonly meetingId: string | null;
  readonly meetingProvider: string | null;
  readonly meetingPasscode: string | null;
  readonly status: string;
  readonly zoomAuto: boolean;
  /** Buổi đã mở theo `now()` của database (cùng công thức `findStudentSessionDetail`). */
  readonly isReleased: boolean;
  /** Buổi đã qua giờ kết thúc cộng thời gian ân hạn, theo `now()` của database. */
  readonly isOver: boolean;
  /** `join_url` của registrant `created` thuộc đúng ghi danh đã mở cổng; `null` khi chưa có. */
  readonly joinUrl: string | null;
  readonly hoTen: string;
  readonly email: string | null;
}

export interface StaffRegistrantRow {
  readonly meetingId: string;
  readonly registrantId: string;
  readonly joinUrl: string;
}

export interface CohostCandidateRow {
  readonly userId: bigint;
  readonly hoTen: string;
  readonly role: Exclude<SessionStaffRole, "lead">;
}

/** Giữ khoá trong lúc gọi Zoom: chờ khoá + một lần gọi Zoom + ghi, không quá mức này. */
const STAFF_REGISTRANT_TX_TIMEOUT_MS = 45_000;

@Injectable()
export class ZoomJoinRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Cổng của học viên, MỘT câu SQL, cùng vế quyền với `CohortsRepository.findStudentSessionDetail`: ghi danh
   * `active|completed` ĐÚNG lớp của buổi, hoặc lịch học bù `da_xep` của ghi danh gốc `active|completed`; bài học thuộc
   * đúng phiên bản giáo trình của lớp. `suspended` không có dòng nào. Khi học viên đủ điều kiện bằng cả hai đường, lấy
   * đường có registrant `created` của buổi này (ghi danh chính trước, học bù sau); quyền vào buổi không đổi. Registrant
   * nối bằng `zr.enrollment_id = e.id` (ghi danh mà cổng đang dùng) nên không bao giờ trả link của người khác; học bù
   * không có registrant của buổi bù thì `join_url` là NULL.
   */
  async findLearnerJoinGate(userId: bigint, sessionId: bigint, graceAfterEndMinutes: number): Promise<LearnerJoinGateRow | null> {
    const rows = await this.prisma.$queryRaw<
      Array<{
        id: bigint;
        meeting_id: string | null;
        meeting_provider: string | null;
        meeting_passcode: string | null;
        status: string;
        zoom_auto: boolean;
        is_released: boolean;
        is_over: boolean;
        join_url: string | null;
        ho_ten: string;
        email: string | null;
      }>
    >`
      SELECT
        cs.id, cs.meeting_id, cs.meeting_provider, cs.meeting_passcode, cs.status, c.zoom_auto,
        (cs.release_policy <> 'locked' AND cs.released_at IS NOT NULL AND cs.released_at <= now()) AS is_released,
        (cs.session_date + (cs.duration_minutes + ${graceAfterEndMinutes}::int) * interval '1 minute' < now()) AS is_over,
        zr.join_url, u.ho_ten, u.email
      FROM lop_hoc.cohort_sessions cs
      JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id
      JOIN lop_hoc.lessons l
        ON l.id = cs.lesson_id
       AND l.curriculum_version_id = c.curriculum_version_id
      JOIN LATERAL (
        (SELECT own.id, false AS via_hoc_bu,
                EXISTS (SELECT 1 FROM lop_hoc.zoom_registrants z
                         WHERE z.cohort_session_id = cs.id AND z.enrollment_id = own.id AND z.status = 'created') AS has_registrant
           FROM lop_hoc.enrollments own
          WHERE own.cohort_id = cs.cohort_id AND own.user_id = ${userId}
            AND own.status IN ('active', 'completed'))
        UNION ALL
        (SELECT origin.id, true AS via_hoc_bu,
                EXISTS (SELECT 1 FROM lop_hoc.zoom_registrants z
                         WHERE z.cohort_session_id = cs.id AND z.enrollment_id = origin.id AND z.status = 'created') AS has_registrant
           FROM lop_hoc.hoc_bu hb
           JOIN lop_hoc.enrollments origin ON origin.id = hb.enrollment_id
          WHERE hb.buoi_bu_id = cs.id AND hb.trang_thai = 'da_xep' AND cs.status <> 'cancelled'
            AND origin.user_id = ${userId} AND origin.status IN ('active', 'completed'))
        ORDER BY has_registrant DESC, via_hoc_bu ASC
        LIMIT 1
      ) e ON true
      LEFT JOIN lop_hoc.zoom_registrants zr
        ON zr.cohort_session_id = cs.id
       AND zr.enrollment_id = e.id
       AND zr.status = 'created'
      JOIN he_thong.nguoi_dung u ON u.id = ${userId}
      WHERE cs.id = ${sessionId}
    `;
    const row = rows[0];
    if (!row) return null;
    return {
      sessionId: row.id,
      meetingId: row.meeting_id,
      meetingProvider: row.meeting_provider,
      meetingPasscode: row.meeting_passcode,
      status: row.status,
      zoomAuto: row.zoom_auto,
      isReleased: row.is_released,
      isOver: row.is_over,
      joinUrl: row.join_url,
      hoTen: row.ho_ten,
      email: row.email,
    };
  }

  /** Registrant đã tạo cho nhân sự trong buổi này; `null` nếu chưa có. */
  async findStaffRegistrant(sessionId: bigint, userId: bigint): Promise<StaffRegistrantRow | null> {
    const rows = await this.prisma.$queryRaw<Array<{ meeting_id: string; registrant_id: string; join_url: string }>>`
      SELECT meeting_id, registrant_id, join_url
      FROM lop_hoc.zoom_staff_registrants
      WHERE cohort_session_id = ${sessionId} AND user_id = ${userId}
    `;
    const row = rows[0];
    return row ? { meetingId: row.meeting_id, registrantId: row.registrant_id, joinUrl: row.join_url } : null;
  }

  /**
   * Registrant của (buổi, nhân sự) cho đúng phòng `meetingId`, tạo ở Zoom khi chưa có. Giữ `pg_advisory_xact_lock`
   * theo (buổi, người) trong suốt lời gọi `create` và lần ghi, rồi đọc lại sau khi có khoá: mọi lời gọi cùng lúc cho
   * một cặp nhận đúng MỘT registrant lưu trong DB và Zoom chỉ nhận một lần tạo.
   */
  async ensureStaffRegistrant(
    sessionId: bigint,
    userId: bigint,
    meetingId: string,
    create: () => Promise<StaffRegistrantRow>,
  ): Promise<StaffRegistrantRow> {
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('zoom_staff_registrants'), hashtext(${`${sessionId}:${userId}`}))`;
        const rows = await tx.$queryRaw<Array<{ meeting_id: string; registrant_id: string; join_url: string }>>`
          SELECT meeting_id, registrant_id, join_url
          FROM lop_hoc.zoom_staff_registrants
          WHERE cohort_session_id = ${sessionId} AND user_id = ${userId}
        `;
        const existing = rows[0];
        if (existing && existing.meeting_id === meetingId) {
          return { meetingId: existing.meeting_id, registrantId: existing.registrant_id, joinUrl: existing.join_url };
        }
        const registrant = await create();
        const saved = await tx.$queryRaw<Array<{ meeting_id: string; registrant_id: string; join_url: string }>>`
          INSERT INTO lop_hoc.zoom_staff_registrants (cohort_session_id, user_id, meeting_id, registrant_id, join_url)
          VALUES (${sessionId}, ${userId}, ${registrant.meetingId}, ${registrant.registrantId}, ${registrant.joinUrl})
          ON CONFLICT (cohort_session_id, user_id) DO UPDATE
            SET meeting_id = EXCLUDED.meeting_id,
                registrant_id = EXCLUDED.registrant_id,
                join_url = EXCLUDED.join_url,
                updated_at = now()
          RETURNING meeting_id, registrant_id, join_url
        `;
        const row = saved[0];
        if (!row) throw new Error("zoom_staff_registrants upsert returned no row");
        return { meetingId: row.meeting_id, registrantId: row.registrant_id, joinUrl: row.join_url };
      },
      { timeout: STAFF_REGISTRANT_TX_TIMEOUT_MS, maxWait: STAFF_REGISTRANT_TX_TIMEOUT_MS },
    );
  }

  /** Trợ giảng và kỹ thuật viên của buổi: những người trang dạy được phép nâng đồng chủ trì. */
  async findCohostCandidates(sessionId: bigint): Promise<CohostCandidateRow[]> {
    const rows = await this.prisma.$queryRaw<Array<{ user_id: bigint; ho_ten: string; role: Exclude<SessionStaffRole, "lead"> }>>`
      SELECT ss.user_id, u.ho_ten, ss.role
      FROM lop_hoc.session_staff ss
      JOIN he_thong.nguoi_dung u ON u.id = ss.user_id
      WHERE ss.cohort_session_id = ${sessionId} AND ss.role IN ('assistant', 'technician')
      ORDER BY ss.role ASC, ss.user_id ASC
    `;
    return rows.map((row) => ({ userId: row.user_id, hoTen: row.ho_ten, role: row.role }));
  }
}
