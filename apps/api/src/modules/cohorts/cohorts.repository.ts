import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../common/database/prisma.service";
import type { RepositoryContext } from "../../common/database/base.repository";
import type {
  AssignmentSummaryRecord,
  CurriculumVersionStatus,
  LessonResourceRecord,
} from "../curriculum/curriculum.types";
import { EFFECTIVE_ASSIGNMENT_DEADLINE_SQL } from "./effective-deadline.sql";
import { ASSIGNMENT_CURRICULUM_VERSION_SQL, ASSIGNMENT_VISIBLE_TO_STUDENT_SQL } from "../submissions/assignment-visibility.sql";
import {
  HOC_BU_ORIGIN_STATUSES,
  LIVE_ENROLLMENT_STATUSES,
  RETURN_TO_DRAFT_FROM_STATUSES,
  toPublicTrainerAssignmentRole,
} from "./cohorts.types";
import { ZOOM_HOST_BUFFER_MINUTES, type ZoomConflictRecord } from "./zoom-host.rules";
import { ACTIVE_ENROLLMENT_STATUS } from "./cohorts.types";
import { ENROLLABLE_COHORT_STATUSES } from "../enrollment/enrollment.types";
import { deriveLessonProgress } from "../lesson-progress/lesson-progress.rules";
import { effectiveSessionStatus } from "@hnca/shared";
import type {
  CohortRecord,
  CohortSessionRecord,
  ReleasedCohortSessionRecord,
  CohortSessionStatus,
  CohortStatus,
  CohortWithCurriculumStatusRecord,
  LockedCohortStatusRecord,
  CreateSessionScheduleChangeInput,
  RecordedCohortSessionRecord,
  SessionLocationLookupRecord,
  SessionRecordingLookupRecord,
  SetSessionLocationInput,
  StaffCohortSummaryRecord,
  TelegramContextByKeyRecord,
  TelegramContextForCohortTypeRecord,
  UpcomingSessionRecord,
  PastSessionRecord,
  SessionRecordingFileRecord,
  UpsertCohortTelegramContextInput,
  StudentCohortSessionRecord,
  StudentSessionDetailRecord,
  CreateCohortInput,
  CreateCohortSessionInput,
  CreatedCohortSessionRecord,
  SessionBaiTapBatBuocLockRecord,
  StudentHocBuRecord,
  SessionDeadlineLockRecord,
  StaffCohortRecord,
  StaffCohortSessionRecord,
  StoredTrainerAssignmentRole,
  UpdatedSessionLocationRecord,
  CheckinSessionLookupRecord,
  OpenedCheckinRecord,
  CheckinCodeLookupRecord,
  CheckinAttendeeRecord,
  CheckinGateRecord,
  AttendanceRecordRow,
  SessionStaffRole,
} from "./cohorts.types";

type UpcomingSessionRow = {
  id: bigint;
  cohort_id: bigint;
  cohort_code: string;
  session_number: number;
  title: string;
  session_date: Date;
  duration_minutes: number;
  meeting_url: string | null;
  is_rescheduled: boolean;
};

type PastSessionRow = {
  id: bigint;
  cohort_id: bigint;
  cohort_code: string;
  session_number: number;
  title: string;
  session_date: Date;
  recording_visible: boolean;
};

function toPastSessionRecord(row: PastSessionRow): PastSessionRecord {
  return {
    cohortSessionId: row.id,
    cohortId: row.cohort_id,
    cohortCode: row.cohort_code,
    sessionNumber: row.session_number,
    title: row.title,
    sessionDate: row.session_date,
    recordingVisible: row.recording_visible,
  };
}

type SessionRecordingFileRow = {
  cohort_session_id: bigint;
  file_id: bigint;
  meeting_uuid: string | null;
  recording_type: string | null;
  recording_start: Date | null;
  status: string;
  r2_key: string | null;
  retriable: boolean;
  video_mo: boolean;
};

function toUpcomingSessionRecord(row: UpcomingSessionRow): UpcomingSessionRecord {
  return {
    cohortSessionId: row.id,
    cohortId: row.cohort_id,
    cohortCode: row.cohort_code,
    sessionNumber: row.session_number,
    title: row.title,
    sessionDate: row.session_date,
    durationMinutes: row.duration_minutes,
    meetingUrl: row.meeting_url,
    isRescheduled: row.is_rescheduled,
  };
}

/**
 * Physical writer của `lop_hoc.cohorts`, `cohort_sessions`,
 * `session_schedule_changes`, `trainer_assignments` là `hnca-api` (§4
 * Ownership Matrix, §12 `CohortsModule`). B8 chỉ chạm 2 bảng đầu (không có
 * command nào cho `trainer_assignments` được freeze ở §14). Field allowlist
 * tường minh ở mọi query — không `SELECT *`.
 *
 * **v2.6 (Việc 4):** thêm 5 method ghi/đọc `he_thong.telegram_contexts` cho
 * `context_type IN ('cohort_group', 'staff_operations')` — Internal
 * Multi-Writer disjoint theo `context_type` với `BotGatewayRepo` (chỉ ghi
 * `dm`), xem `04. SPEC-api-v2.5.md v2.6 §4 ‡` +
 * `.ai/PLAN-telegram-contexts-write-path.md §2`. `telegram_contexts` KHÔNG
 * thuộc Ownership Matrix gốc của `CohortsModule` (bảng vẫn `he_thong`, không
 * phải `lop_hoc`) — class này chỉ được ghi ĐÚNG 2 `context_type` liệt kê
 * trên, KHÔNG BAO GIỜ đụng `context_type='dm'`.
 */
@Injectable()
export class CohortsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findCohortCurriculumPin(
    cohortId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<{ courseId: bigint; curriculumVersionId: bigint } | null> {
    const client = ctx.tx ?? this.prisma;
    return client.cohort.findUnique({
      where: { id: cohortId },
      select: { courseId: true, curriculumVersionId: true },
    });
  }

  async findCurriculumVersionForAccess(
    curriculumVersionId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<{ courseId: bigint; status: CurriculumVersionStatus } | null> {
    const client = ctx.tx ?? this.prisma;
    const version = await client.curriculumVersion.findUnique({
      where: { id: curriculumVersionId },
      select: { courseId: true, status: true },
    });
    return version
      ? { courseId: version.courseId, status: version.status as CurriculumVersionStatus }
      : null;
  }

  async grantCurriculumAccess(
    cohortId: bigint,
    curriculumVersionId: bigint,
    grantedBy: bigint,
    ctx: RepositoryContext = {},
  ): Promise<boolean> {
    const client = ctx.tx ?? this.prisma;
    const result = await client.cohortCurriculumAccess.createMany({
      data: { cohortId, curriculumVersionId, grantedBy },
      skipDuplicates: true,
    });
    return result.count === 1;
  }

  async revokeCurriculumAccess(
    cohortId: bigint,
    curriculumVersionId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<boolean> {
    const client = ctx.tx ?? this.prisma;
    const result = await client.cohortCurriculumAccess.deleteMany({
      where: { cohortId, curriculumVersionId },
    });
    return result.count === 1;
  }

  /**
   * Học viên `active` của lớp kèm trạng thái liên kết Zalo đang hiệu lực và lần gửi email nhắc
   * liên kết gần nhất. Một câu SQL; `null` khi lớp không tồn tại. Chưa liên kết xếp trước, rồi tên.
   */
  async findCohortZaloLinkStatus(cohortId: bigint): Promise<Array<{
    enrollment_id: bigint;
    user_id: bigint;
    ho_ten: string;
    linked_at: Date | null;
    last_reminder_sent_at: Date | null;
  }> | null> {
    const rows = await this.prisma.$queryRaw<Array<{
      cohort_exists: boolean;
      enrollment_id: bigint | null;
      user_id: bigint | null;
      ho_ten: string | null;
      linked_at: Date | null;
      last_reminder_sent_at: Date | null;
    }>>`
      SELECT true AS cohort_exists, e.id AS enrollment_id, u.id AS user_id, u.ho_ten,
             zl.linked_at, reminder.sent_at AS last_reminder_sent_at
        FROM lop_hoc.cohorts c
        LEFT JOIN lop_hoc.enrollments e ON e.cohort_id = c.id AND e.status = ${ACTIVE_ENROLLMENT_STATUS}
        LEFT JOIN he_thong.nguoi_dung u ON u.id = e.user_id
        LEFT JOIN he_thong.zalo_links zl ON zl.user_id = e.user_id AND zl.unlinked_at IS NULL
        LEFT JOIN LATERAL (
          SELECT max(d.sent_at) AS sent_at
            FROM he_thong.notification_deliveries d
           WHERE d.dedupe_key LIKE 'enrollment:' || e.id::text || ':link-reminder:%'
             AND d.status = 'sent'
        ) reminder ON e.id IS NOT NULL
       WHERE c.id = ${cohortId}
       ORDER BY (zl.linked_at IS NOT NULL), u.ho_ten, e.id
    `;
    if (rows.length === 0) return null;
    return rows
      .filter((row) => row.enrollment_id !== null)
      .map((row) => ({
        enrollment_id: row.enrollment_id!,
        user_id: row.user_id!,
        ho_ten: row.ho_ten!,
        linked_at: row.linked_at,
        last_reminder_sent_at: row.last_reminder_sent_at,
      }));
  }

  /**
   * Khoá dòng cohort cho lượt gửi email nhắc liên kết Zalo. Hai lượt bấm cùng lúc xếp hàng ở đây,
   * nên lượt sau đọc được dòng audit của lượt trước. `reminder_date` là ngày lịch giờ VN.
   */
  async lockCohortForLinkReminders(
    cohortId: bigint,
    ctx: RepositoryContext,
  ): Promise<{ hasZaloGroup: boolean; reminderDate: string } | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ has_zalo_group: boolean; reminder_date: string }>>`
      SELECT zalo_group_invite_url IS NOT NULL AS has_zalo_group,
             to_char((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, 'YYYY-MM-DD') AS reminder_date
        FROM lop_hoc.cohorts
       WHERE id = ${cohortId}
         FOR UPDATE
    `;
    const row = rows[0];
    return row ? { hasZaloGroup: row.has_zalo_group, reminderDate: row.reminder_date } : null;
  }

  async hasLinkReminderAuditWithinHour(cohortId: bigint, ctx: RepositoryContext): Promise<boolean> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ recent: boolean }>>`
      SELECT EXISTS (
        SELECT 1 FROM he_thong.audit_logs
         WHERE action = 'web.cohort.send_zalo_link_reminders'
           AND resource_type = 'cohort'
           AND resource_id = ${cohortId}
           AND created_at > clock_timestamp() - interval '1 hour'
      ) AS recent
    `;
    return rows[0]?.recent === true;
  }

  /**
   * Học viên `active` chưa có liên kết Zalo đang hiệu lực; `recent` = đã có email nhắc trong
   * ngày `reminderDate` (cùng dedupe key worker ghi).
   */
  async findLinkReminderCandidates(
    cohortId: bigint,
    reminderDate: string,
    ctx: RepositoryContext,
  ): Promise<Array<{ enrollmentId: bigint; userId: bigint; recent: boolean }>> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ enrollment_id: bigint; user_id: bigint; recent: boolean }>>`
      SELECT e.id AS enrollment_id, e.user_id,
             EXISTS (
               SELECT 1 FROM he_thong.notification_deliveries d
                WHERE d.dedupe_key = 'enrollment:' || e.id::text || ':link-reminder:' || ${reminderDate}
             ) AS recent
        FROM lop_hoc.enrollments e
       WHERE e.cohort_id = ${cohortId}
         AND e.status = ${ACTIVE_ENROLLMENT_STATUS}
         AND NOT EXISTS (
           SELECT 1 FROM he_thong.zalo_links zl WHERE zl.user_id = e.user_id AND zl.unlinked_at IS NULL
         )
       ORDER BY e.id
    `;
    return rows.map((row) => ({ enrollmentId: row.enrollment_id, userId: row.user_id, recent: row.recent }));
  }

  async findStaffCohortProgress(cohortId: bigint) {
    return this.prisma.cohort.findUnique({
      where: { id: cohortId },
      select: {
        enrollments: {
          select: {
            id: true, status: true, user: { select: { id: true, hoTen: true } },
            _count: { select: { attendanceRecords: { where: { status: { in: ["present", "late"] } } } } },
            submissions: { where: { status: { not: "superseded" } }, orderBy: { attemptNo: "desc" }, select: { assignmentId: true, status: true, attemptNo: true } },
            lessonProgress: { select: { lessonId: true, status: true } },
          },
        },
      },
    });
  }

  /** Released lessons whose policy requires a staff member to mark completion. */
  async findVisibleStaffManualLessons(cohortId: bigint) {
    return this.prisma.$queryRaw<Array<{ lesson_id: bigint; title: string }>>`
      SELECT DISTINCT ON (l.id) l.id AS lesson_id, l.title
      FROM lop_hoc.cohort_sessions cs
      JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id
      JOIN lop_hoc.lessons l
        ON l.id = cs.lesson_id
       AND l.curriculum_version_id = c.curriculum_version_id
      WHERE cs.cohort_id = ${cohortId}
        AND l.completion_policy = 'manual'
        AND cs.release_policy <> 'locked'
        AND cs.released_at IS NOT NULL
        AND cs.released_at <= now()
      ORDER BY l.id, cs.id
    `;
  }

  async findVisibleStaffCohortAssignments(cohortId: bigint) {
    return this.prisma.$queryRaw<Array<{ enrollment_id: bigint; assignment_id: bigint; title: string; session_id: bigint; session_date: Date; deadline: Date | null; is_overdue: boolean; student_is_overdue: boolean }>>`
      SELECT e.id AS enrollment_id, a.id AS assignment_id, a.title, cs.id AS session_id, cs.session_date,
             CASE WHEN c.delivery_mode = 'self_paced' THEN NULL ELSE cs.assignment_deadline END AS deadline,
             CASE WHEN c.delivery_mode = 'self_paced' THEN false ELSE COALESCE(cs.assignment_deadline < now(), false) END AS is_overdue,
             COALESCE(${EFFECTIVE_ASSIGNMENT_DEADLINE_SQL} < now(), false) AS student_is_overdue
      FROM lop_hoc.cohort_sessions cs
      JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id
      JOIN lop_hoc.lessons l ON l.id = cs.lesson_id ${ASSIGNMENT_CURRICULUM_VERSION_SQL}
      JOIN lop_hoc.assignments a ON a.lesson_id = l.id
      JOIN lop_hoc.enrollments e ON e.cohort_id = c.id AND e.status = ${ACTIVE_ENROLLMENT_STATUS}
      WHERE c.id = ${cohortId}
      ${ASSIGNMENT_VISIBLE_TO_STUDENT_SQL}
      ORDER BY cs.session_date ASC, a.id ASC
    `;
  }

  async findStaffCohorts(
    actorUserId: bigint,
    isAdminBypass: boolean,
    status: CohortStatus | null,
    cursor: bigint | null,
    limitPlusOne: number,
  ): Promise<StaffCohortRecord[]> {
    const rows = await this.prisma.cohort.findMany({
      where: {
        ...(status === null ? {} : { status }),
        ...(cursor === null ? {} : { id: { gt: cursor } }),
        ...(!isAdminBypass
          ? { trainerAssignments: { some: { trainerId: actorUserId } } }
          : {}),
      },
      orderBy: { id: "asc" },
      take: limitPlusOne,
      select: {
        id: true,
        code: true,
        title: true,
        status: true,
        startDate: true,
        endDate: true,
        timezone: true,
        capacity: true,
        zaloGroupInviteUrl: true,
        choPhepHoiBeThong: true,
        _count: { select: { enrollments: { where: { status: ACTIVE_ENROLLMENT_STATUS } } } },
        trainerAssignments: {
          where: { trainerId: actorUserId },
          select: { role: true },
        },
      },
    });
    if (rows.length === 0) return [];

    const deliveryRows = await this.prisma.$queryRaw<
      Array<{
        id: bigint;
        delivery_mode: "live" | "self_paced";
        self_paced_pace_days: number | null;
      }>
    >`
      SELECT id, delivery_mode, self_paced_pace_days
      FROM lop_hoc.cohorts
      WHERE id IN (${Prisma.join(rows.map((row) => row.id))})
    `;
    const deliveryByCohortId = new Map(
      deliveryRows.map((row) => [row.id, row]),
    );

    return rows.map((row) => {
      const delivery = deliveryByCohortId.get(row.id);
      if (delivery === undefined) {
        throw new Error(`Missing delivery fields for cohort ${row.id}`);
      }
      return {
        id: row.id,
        code: row.code,
        title: row.title,
        status: row.status as CohortStatus,
        startDate: row.startDate,
        endDate: row.endDate,
        timezone: row.timezone,
        capacity: row.capacity,
        enrolledCount: row._count.enrollments,
        myRole: isAdminBypass
          ? "admin"
          : toPublicTrainerAssignmentRole(row.trainerAssignments[0]?.role),
        deliveryMode: delivery.delivery_mode,
        selfPacedPaceDays: delivery.self_paced_pace_days,
        zaloGroupInviteUrl: row.zaloGroupInviteUrl,
        choPhepHoiBeThong: row.choPhepHoiBeThong,
      };
    });
  }

  /**
   * Đặt link nhóm Zalo lớp. Xoá link (`null`) chỉ được khi lớp KHÔNG ở trạng thái nhận ghi danh:
   * điều kiện nằm ngay trong `WHERE` để không có khe giữa đọc trạng thái và ghi.
   */
  async setZaloGroupInviteUrl(
    cohortId: bigint,
    zaloGroupInviteUrl: string | null,
    ctx: RepositoryContext = {},
  ): Promise<"updated" | "not_found" | "blocked_enrollable"> {
    const client = ctx.tx ?? this.prisma;
    const result = await client.cohort.updateMany({
      where: zaloGroupInviteUrl === null
        ? { id: cohortId, status: { notIn: [...ENROLLABLE_COHORT_STATUSES] } }
        : { id: cohortId },
      data: { zaloGroupInviteUrl },
    });
    if (result.count === 1) return "updated";
    const exists = await client.cohort.findUnique({ where: { id: cohortId }, select: { id: true } });
    return exists === null ? "not_found" : "blocked_enrollable";
  }

  /** Khoá dòng lớp, trả giá trị cờ hiện tại; `null` khi lớp không tồn tại. */
  async lockCohortHoiBeThong(
    cohortId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<boolean | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ cho_phep_hoi_be_thong: boolean }>>`
      SELECT cho_phep_hoi_be_thong FROM lop_hoc.cohorts WHERE id = ${cohortId} FOR UPDATE
    `;
    return rows[0]?.cho_phep_hoi_be_thong ?? null;
  }

  async setCohortHoiBeThong(
    cohortId: bigint,
    choPhepHoiBeThong: boolean,
    ctx: RepositoryContext = {},
  ): Promise<boolean> {
    const client = ctx.tx ?? this.prisma;
    const result = await client.cohort.updateMany({
      where: { id: cohortId },
      data: { choPhepHoiBeThong, updatedAt: new Date() },
    });
    return result.count === 1;
  }

  /** Đọc cờ Zoom của lớp; `null` khi lớp không tồn tại. Caller đã giữ khoá dòng lớp. */
  async readCohortZoomAuto(cohortId: bigint, ctx: RepositoryContext = {}): Promise<boolean | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ zoom_auto: boolean }>>`
      SELECT zoom_auto FROM lop_hoc.cohorts WHERE id = ${cohortId}
    `;
    return rows[0]?.zoom_auto ?? null;
  }

  /** Khoá dòng lớp để bật/tắt cờ Zoom, trả giá trị hiện tại; `null` khi lớp không tồn tại. */
  async lockCohortZoomAutoForUpdate(cohortId: bigint, ctx: RepositoryContext = {}): Promise<boolean | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ zoom_auto: boolean }>>`
      SELECT zoom_auto FROM lop_hoc.cohorts WHERE id = ${cohortId} FOR UPDATE
    `;
    return rows[0]?.zoom_auto ?? null;
  }

  /**
   * Khoá dòng lớp `FOR UPDATE` cho việc dời buổi, trả cờ Zoom và ngày lớp hiện tại (`YYYY-MM-DD`); `null`
   * khi lớp không tồn tại. Khoá ghi (không phải chia sẻ) vì cùng giao dịch sau đó ghi `start_date`/`end_date`
   * của dòng này: hai lần dời buổi cùng lớp mà cùng giữ khoá chia sẻ rồi cùng nâng lên ghi sẽ chết kẹt.
   */
  async lockCohortForReschedule(
    cohortId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<{ zoomAuto: boolean; startDate: string; endDate: string | null } | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<
      Array<{ zoom_auto: boolean; start_date: string; end_date: string | null }>
    >`
      SELECT zoom_auto,
             to_char(start_date, 'YYYY-MM-DD') AS start_date,
             to_char(end_date, 'YYYY-MM-DD') AS end_date
      FROM lop_hoc.cohorts
      WHERE id = ${cohortId}
      FOR UPDATE
    `;
    const row = rows[0];
    if (!row) return null;
    return { zoomAuto: row.zoom_auto, startDate: row.start_date, endDate: row.end_date };
  }

  async setCohortZoomAuto(cohortId: bigint, zoomAuto: boolean, ctx: RepositoryContext = {}): Promise<boolean> {
    const client = ctx.tx ?? this.prisma;
    const result = await client.cohort.updateMany({
      where: { id: cohortId },
      data: { zoomAuto, updatedAt: new Date() },
    });
    return result.count === 1;
  }

  /**
   * Khoá giao dịch của host Zoom duy nhất (hai khoá 32-bit, namespace `zoom_host`). Mọi đường tạo/dời
   * buổi Zoom và bật cờ phải lấy khoá này TRƯỚC khi kiểm trùng giờ; tự nhả khi transaction kết thúc.
   */
  async lockZoomHost(ctx: RepositoryContext = {}): Promise<void> {
    const client = ctx.tx ?? this.prisma;
    await client.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('zoom_host'), 0)`;
  }

  /**
   * Khoá giao dịch theo từng lớp (hai khoá 32-bit, namespace `zoom_cohort`) cho việc ghi cờ `zoom_auto`.
   * Job worker lấy bản chia sẻ cùng khoá này (cùng biểu thức băm) khi ghi meeting mới, nên một lần tắt cờ
   * và một lần ghi meeting không đan xen được. Dùng khoá advisory vì `SELECT … FOR SHARE` trên dòng lớp
   * đòi quyền UPDATE trên `lop_hoc.cohorts`, mà `hnca_worker_user` chỉ có SELECT.
   */
  async lockZoomCohort(cohortId: bigint, ctx: RepositoryContext = {}): Promise<void> {
    const client = ctx.tx ?? this.prisma;
    await client.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('zoom_cohort'), hashtext(${cohortId.toString()}))`;
  }

  async findSessionDurationMinutes(sessionId: bigint, ctx: RepositoryContext = {}): Promise<number | null> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.cohortSession.findUnique({ where: { id: sessionId }, select: { durationMinutes: true } });
    return row?.durationMinutes ?? null;
  }

  /**
   * Buổi Zoom (lớp `zoom_auto`, chưa huỷ) có khoảng [giờ, giờ + thời lượng] chồng khoảng
   * [startAt − buffer, startAt + duration + buffer]. Chạm đúng biên không tính là chồng.
   */
  async findZoomWindowConflict(
    input: { startAt: Date; durationMinutes: number; excludeSessionId?: bigint },
    ctx: RepositoryContext = {},
  ): Promise<ZoomConflictRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const excludeId = input.excludeSessionId ?? null;
    const rows = await client.$queryRaw<Array<{ id: bigint; code: string; session_date: Date }>>`
      SELECT cs.id, c.code, cs.session_date
      FROM lop_hoc.cohort_sessions cs
      JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id
      WHERE c.zoom_auto
        AND cs.status <> 'cancelled'
        AND (${excludeId}::bigint IS NULL OR cs.id <> ${excludeId}::bigint)
        AND cs.session_date < ${input.startAt}::timestamptz
              + (${input.durationMinutes}::int + ${ZOOM_HOST_BUFFER_MINUTES}::int) * interval '1 minute'
        AND cs.session_date + cs.duration_minutes * interval '1 minute'
              > ${input.startAt}::timestamptz - ${ZOOM_HOST_BUFFER_MINUTES}::int * interval '1 minute'
      ORDER BY cs.session_date, cs.id
      LIMIT 1
    `;
    const row = rows[0];
    return row ? { sessionId: row.id, cohortCode: row.code, sessionDate: row.session_date } : null;
  }

  /**
   * Cặp buổi tương lai của MỘT lớp với buổi Zoom khác (lớp `zoom_auto` khác, hoặc buổi khác cùng lớp)
   * chồng nhau theo cùng quy tắc `findZoomWindowConflict`. Dùng khi bật cờ.
   */
  async findZoomConflictForCohortFutureSessions(
    cohortId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<ZoomConflictRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ id: bigint; code: string; session_date: Date }>>`
      SELECT t.id, tc.code, t.session_date
      FROM lop_hoc.cohort_sessions s
      JOIN lop_hoc.cohort_sessions t ON t.id <> s.id AND t.status <> 'cancelled'
      JOIN lop_hoc.cohorts tc ON tc.id = t.cohort_id AND (tc.zoom_auto OR tc.id = s.cohort_id)
      WHERE s.cohort_id = ${cohortId}
        AND s.status <> 'cancelled'
        AND s.session_date > now()
        AND t.session_date < s.session_date
              + (s.duration_minutes + ${ZOOM_HOST_BUFFER_MINUTES}::int) * interval '1 minute'
        AND t.session_date + t.duration_minutes * interval '1 minute'
              > s.session_date - ${ZOOM_HOST_BUFFER_MINUTES}::int * interval '1 minute'
      ORDER BY s.session_date, s.id, t.session_date, t.id
      LIMIT 1
    `;
    const row = rows[0];
    return row ? { sessionId: row.id, cohortCode: row.code, sessionDate: row.session_date } : null;
  }

  /** Khoá dòng buổi để sửa hạn nộp; `null` khi buổi không tồn tại. */
  async lockSessionForDeadline(
    sessionId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<SessionDeadlineLockRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<
      Array<{ id: bigint; cohort_id: bigint; session_date: Date; assignment_deadline: Date | null }>
    >`
      SELECT id, cohort_id, session_date, assignment_deadline
      FROM lop_hoc.cohort_sessions
      WHERE id = ${sessionId}
      FOR UPDATE
    `;
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      cohortId: row.cohort_id,
      sessionDate: row.session_date,
      assignmentDeadline: row.assignment_deadline,
    };
  }

  async lockSessionForBaiTapBatBuoc(
    sessionId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<SessionBaiTapBatBuocLockRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ id: bigint; cohort_id: bigint; bai_tap_bat_buoc: boolean }>>`
      SELECT id, cohort_id, bai_tap_bat_buoc
      FROM lop_hoc.cohort_sessions
      WHERE id = ${sessionId}
      FOR UPDATE
    `;
    const row = rows[0];
    if (!row) return null;
    return { id: row.id, cohortId: row.cohort_id, baiTapBatBuoc: row.bai_tap_bat_buoc };
  }

  async setSessionBaiTapBatBuoc(
    sessionId: bigint,
    batBuoc: boolean,
    ctx: RepositoryContext = {},
  ): Promise<void> {
    const client = ctx.tx ?? this.prisma;
    await client.$executeRaw`
      UPDATE lop_hoc.cohort_sessions
      SET bai_tap_bat_buoc = ${batBuoc}, updated_at = now()
      WHERE id = ${sessionId}
    `;
  }

  async setSessionAssignmentDeadline(
    sessionId: bigint,
    assignmentDeadline: Date | null,
    ctx: RepositoryContext = {},
  ): Promise<boolean> {
    const client = ctx.tx ?? this.prisma;
    const result = await client.cohortSession.updateMany({
      where: { id: sessionId },
      data: { assignmentDeadline, updatedAt: new Date() },
    });
    return result.count === 1;
  }

  async findStaffCohortSessions(
    actorUserId: bigint,
    isAdminBypass: boolean,
    cohortId: bigint,
    limitPlusOne: number,
    cursor: { sessionDate: Date; id: bigint } | null,
  ): Promise<StaffCohortSessionRecord[]> {
    const rows = await this.prisma.cohortSession.findMany({
      where: {
        cohortId,
        ...(cursor === null
          ? {}
          : {
              OR: [
                { sessionDate: { gt: cursor.sessionDate } },
                { sessionDate: cursor.sessionDate, id: { gt: cursor.id } },
              ],
            }),
        ...(!isAdminBypass
          ? {
              cohort: {
                trainerAssignments: { some: { trainerId: actorUserId } },
              },
            }
          : {}),
      },
      orderBy: [{ sessionDate: "asc" }, { id: "asc" }],
      take: limitPlusOne,
      select: {
        id: true,
        sessionDate: true,
        durationMinutes: true,
        status: true,
        releasedAt: true,
        assignmentDeadline: true,
        meetingProvider: true,
        meetingUrl: true,
        meetingPasscode: true,
        meetingRecordingId: true,
        lesson: { select: { id: true, orderIndex: true, title: true } },
        staffAssignments: {
          select: { role: true, user: { select: { id: true, hoTen: true } } },
        },
      },
    });

    if (rows.length === 0) return [];

    // Remediation F-INT-REM2 (D16) — `location_*` (migration 016) chưa có mặt trong
    // `apps/api/prisma/schema.prisma` (cùng lý do `recording_set_at`/`checkin_secret`, xem docstring
    // `cohort-session-location.integration.spec.ts`), nên đọc riêng bằng `$queryRaw`, KHÔNG mở rộng
    // schema Prisma cho việc này. Câu này chỉ đọc trên tập `id` CÂU TRÊN đã gạn theo P-STAFF (admin
    // bypass hoặc `trainerAssignments`) — không tự viết lại điều kiện quyền ở đây, tránh có hai chỗ
    // canh cùng một luật rồi lệch nhau (review bar của run này: gate phải sống Ở MỘT NƠI).
    const ids = rows.map((row) => row.id);
    const locationRows = await this.prisma.$queryRaw<
      Array<{
        id: bigint;
        location_name: string | null;
        location_address: string | null;
        location_map_url: string | null;
        bai_tap_bat_buoc: boolean;
        co_bai_tap: boolean;
      }>
    >`
      SELECT s.id, s.location_name, s.location_address, s.location_map_url, s.bai_tap_bat_buoc,
             EXISTS (SELECT 1 FROM lop_hoc.assignments a WHERE a.lesson_id = s.lesson_id) AS co_bai_tap
      FROM lop_hoc.cohort_sessions s WHERE s.id IN (${Prisma.join(ids)})
    `;
    const locationById = new Map(locationRows.map((r) => [r.id.toString(), r]));

    return rows.map((row) => {
      const loc = locationById.get(row.id.toString());
      return {
        id: row.id,
        sessionDate: row.sessionDate,
        durationMinutes: row.durationMinutes,
        status: row.status as CohortSessionStatus,
        releasedAt: row.releasedAt,
        assignmentDeadline: row.assignmentDeadline,
        meetingProvider: row.meetingProvider,
        meetingUrl: row.meetingUrl,
        meetingPasscode: row.meetingPasscode,
        meetingRecordingId: row.meetingRecordingId,
        lesson: row.lesson,
        staffing: row.staffAssignments.map((assignment) => ({
          role: assignment.role as SessionStaffRole,
          userId: assignment.user.id,
          hoTen: assignment.user.hoTen,
        })),
        locationName: loc?.location_name ?? null,
        locationAddress: loc?.location_address ?? null,
        locationMapUrl: loc?.location_map_url ?? null,
        baiTapBatBuoc: loc?.bai_tap_bat_buoc ?? true,
        coBaiTap: loc?.co_bai_tap ?? false,
      };
    });
  }

  /**
   * `POST /v1/cohorts` (lệnh 5) — `code` duy nhất do UNIQUE index canh, không
   * pre-check SELECT (không có khe race giữa SELECT và INSERT). Service map
   * `P2002` sang `409 COHORT_CODE_TAKEN`.
   *
   * `status` hard-code `'draft'` ở đây, KHÔNG lấy từ input: §8a mục 1 — mở
   * tuyển sinh phải đi qua `:id/open-enrollment` để INV-001 (curriculum phải
   * `published`) được kiểm. Đây là chốt cuối cùng chặn cửa hậu đó.
   */
  async createCohort(
    input: CreateCohortInput,
    ctx: RepositoryContext = {},
  ): Promise<CohortRecord> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.cohort.create({
      data: {
        courseId: input.courseId,
        curriculumVersionId: input.curriculumVersionId,
        code: input.code,
        title: input.title,
        capacity: input.capacity,
        startDate: input.startDate,
        endDate: input.endDate,
        timezone: input.timezone,
        status: "draft",
        ...(input.choPhepHoiBeThong === undefined ? {} : { choPhepHoiBeThong: input.choPhepHoiBeThong }),
      },
      select: {
        id: true,
        courseId: true,
        curriculumVersionId: true,
        code: true,
        title: true,
        capacity: true,
        startDate: true,
        endDate: true,
        timezone: true,
        status: true,
        choPhepHoiBeThong: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    return { ...row, status: row.status as CohortStatus };
  }

  /**
   * Lệnh 5 cần HAI thứ về version đích, lấy trong MỘT query:
   *   - `courseId` để kiểm INV-011 (version phải thuộc đúng course truyền vào)
   *   - `status`   để kiểm INV-001 vế hai (`archived` bị cấm gán cho cohort MỚI)
   *
   * `FOR UPDATE`, không phải SELECT thường — và đây là bài học phải trả giá
   * HAI LẦN trong cùng việc này (review độc lập bắt ở lát A rồi lại ở lát B):
   * `courseId` thì bất biến, nhưng `status` thì KHÔNG. Đọc không khoá là mở
   * khe cho một transaction khác archive version ngay giữa lúc ta thấy nó còn
   * hợp lệ và lúc ta INSERT cohort ⇒ cohort mới vẫn gắn vào version
   * `archived`, đúng thứ INV-001 cấm. Một câu ghi duy nhất KHÔNG có nghĩa là
   * an toàn — cái quyết định là điều kiện có bị request khác lật được không.
   *
   * Trả dữ liệu thô, Service quyết định error code — repository không phán xử
   * nghiệp vụ.
   */
  async lockVersionForCohortBinding(
    curriculumVersionId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<{ courseId: bigint; status: CurriculumVersionStatus } | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<
      Array<{ course_id: bigint; status: string }>
    >`
      SELECT course_id, status FROM lop_hoc.curriculum_versions
      WHERE id = ${curriculumVersionId} FOR UPDATE
    `;
    const row = rows[0];
    if (!row) return null;
    return {
      courseId: row.course_id,
      status: row.status as CurriculumVersionStatus,
    };
  }

  /**
   * Lệnh 6 kiểm INV-002: MỘT query cho CẢ MẢNG lesson (không lặp query theo
   * từng phần tử — đó đúng là N+1 mà §19.6b cấm). Trả tập id thực sự thuộc
   * `curriculumVersionId`; Service so với tập gửi lên để biết id nào lạc.
   */
  async findLessonIdsInVersion(
    curriculumVersionId: bigint,
    lessonIds: bigint[],
    ctx: RepositoryContext = {},
  ): Promise<bigint[]> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.lesson.findMany({
      where: { curriculumVersionId, id: { in: lessonIds } },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  /**
   * Lệnh 6 — MỘT lời gọi ghi cả mảng. Caller BẮT BUỘC truyền `ctx.tx`: ghi
   * nửa vời (một số buổi vào, số còn lại rớt) làm lịch học thiếu buổi và
   * `API-BOT-18` trả sai, mà không có gì đỏ (§8: "1 transaction cho cả mảng").
   *
   * Dùng `createManyAndReturn` (KHÔNG phải `createMany` + đọc lại): trên
   * PostgreSQL nó `INSERT ... RETURNING`, trả thẳng row vừa ghi trong CÙNG một
   * câu — không cần lượt đọc thứ hai, và cũng không có khe race nào giữa ghi
   * và đọc lại. Docstring trước 2026-09-06 còn mô tả phương án cũ "phải đọc
   * lại sau khi ghi" dù code đã đổi từ lâu (review độc lập vòng 8 bắt).
   *
   * KHÔNG truyền `skipDuplicates`: ta CẦN lỗi P2002 nổi lên (đó chính là
   * `409 SESSION_ALREADY_EXISTS`), không được nuốt — bật nó lên là lặng lẽ bỏ
   * bớt buổi rồi vẫn trả 201.
   */
  async createSessions(
    inputs: CreateCohortSessionInput[],
    ctx: RepositoryContext = {},
  ): Promise<CreatedCohortSessionRecord[]> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.cohortSession.createManyAndReturn({
      data: inputs.map((input) => ({
        cohortId: input.cohortId,
        lessonId: input.lessonId,
        sessionDate: input.sessionDate,
        durationMinutes: input.durationMinutes,
        meetingProvider: input.meetingProvider,
        meetingId: input.meetingId,
        meetingUrl: input.meetingUrl,
        meetingPasscode: input.meetingPasscode,
        assignmentDeadline: input.assignmentDeadline,
        calendarEventUid: input.calendarEventUid,
      })),
      select: {
        id: true,
        cohortId: true,
        lessonId: true,
        sessionDate: true,
        durationMinutes: true,
        meetingProvider: true,
        meetingUrl: true,
        assignmentDeadline: true,
        calendarEventUid: true,
        calendarSequence: true,
        releasePolicy: true,
        status: true,
        createdAt: true,
      },
    });
    return rows.map((row) => ({
      ...row,
      status: row.status as CohortSessionStatus,
    }));
  }

  /**
   * Dùng cho `POST /v1/cohorts/:id/open-enrollment` — cần cả `cohorts.status`
   * lẫn `curriculum_versions.status` liên kết (INV-001) trong MỘT query, join
   * qua quan hệ Prisma thay vì hai round-trip riêng.
   */
  async findCohortWithCurriculumStatus(
    id: bigint,
    ctx: RepositoryContext = {},
  ): Promise<CohortWithCurriculumStatusRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.cohort.findUnique({
      where: { id },
      select: {
        id: true,
        code: true,
        status: true,
        courseId: true,
        curriculumVersionId: true,
        zaloGroupInviteUrl: true,
        updatedAt: true,
        curriculumVersion: { select: { status: true } },
      },
    });
    if (!row) return null;
    return {
      id: row.id,
      code: row.code,
      status: row.status as CohortStatus,
      courseId: row.courseId,
      curriculumVersionId: row.curriculumVersionId,
      curriculumVersionStatus: row.curriculumVersion
        .status as CurriculumVersionStatus,
      zaloGroupInviteUrl: row.zaloGroupInviteUrl,
      updatedAt: row.updatedAt,
    };
  }

  /**
   * CAS open-enrollment — UPDATE ... WHERE status = 'draft' nguyên tử, cùng
   * pattern `publishVersionCas` (B7 `CurriculumRepository`). `affected` khác 1
   * nghĩa là state đã đổi giữa lúc Service check và lúc UPDATE.
   *
   * Trả về CHÍNH `updatedAt` vừa ghi (cùng pattern `publishVersionCas`, lô 3a
   * — `updateMany` không trả row, nên tự sinh `Date` MỘT LẦN trước UPDATE rồi
   * dùng lại giá trị đó ở cả `data` lẫn return, thay vì service tự sinh
   * `new Date()` lần hai sẽ lệch vài mili-giây so với hàng thật ⇒
   * `after_state`/response DTO nói sai — bài học lô 3a mục 4.2 PLAN).
   */
  async openEnrollmentCas(
    id: bigint,
    ctx: RepositoryContext = {},
  ): Promise<{ count: number; updatedAt: Date }> {
    const client = ctx.tx ?? this.prisma;
    const updatedAt = new Date();
    const result = await client.cohort.updateMany({
      where: { id, status: "draft", zaloGroupInviteUrl: { not: null } },
      data: { status: "enrollment_open", updatedAt },
    });
    return { count: result.count, updatedAt };
  }

  /**
   * `SELECT … FOR UPDATE` dòng lớp cho `return-to-draft`. Hai đường ghi danh (`EnrollmentService.createEnrollment`,
   * `WebsiteOrdersService`) cũng khoá đúng dòng này rồi mới đọc `status`, nên ghi danh tạo song song phải chờ
   * giao dịch này xong và gặp lớp đã `draft`; còn ghi danh đã commit thì `countLiveEnrollments` bên dưới thấy.
   */
  async lockCohortStatusForUpdate(
    id: bigint,
    ctx: RepositoryContext = {},
  ): Promise<LockedCohortStatusRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<
      Array<{ id: bigint; code: string; status: string; updated_at: Date }>
    >`
      SELECT id, code, status, updated_at
      FROM lop_hoc.cohorts
      WHERE id = ${id}
      FOR UPDATE
    `;
    const row = rows[0];
    if (!row) return null;
    return { id: row.id, code: row.code, status: row.status as CohortStatus, updatedAt: row.updated_at };
  }

  /** Đếm ghi danh còn hiệu lực của lớp (`LIVE_ENROLLMENT_STATUSES`). */
  async countLiveEnrollments(cohortId: bigint, ctx: RepositoryContext = {}): Promise<number> {
    const client = ctx.tx ?? this.prisma;
    return client.enrollment.count({
      where: { cohortId, status: { in: [...LIVE_ENROLLMENT_STATUSES] } },
    });
  }

  /**
   * CAS về nháp — `status` nguồn nằm trong `WHERE` của chính câu UPDATE. Trả CHÍNH `updatedAt` vừa ghi
   * (cùng khuôn `openEnrollmentCas`).
   */
  async returnToDraftCas(
    id: bigint,
    ctx: RepositoryContext = {},
  ): Promise<{ count: number; updatedAt: Date }> {
    const client = ctx.tx ?? this.prisma;
    const updatedAt = new Date();
    const result = await client.cohort.updateMany({
      where: { id, status: { in: [...RETURN_TO_DRAFT_FROM_STATUSES] } },
      data: { status: "draft", updatedAt },
    });
    return { count: result.count, updatedAt };
  }

  async findSessionById(
    id: bigint,
    ctx: RepositoryContext = {},
  ): Promise<CohortSessionRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.cohortSession.findUnique({
      where: { id },
      select: {
        id: true,
        cohortId: true,
        sessionDate: true,
        assignmentDeadline: true,
        calendarSequence: true,
        status: true,
        updatedAt: true,
      },
    });
    if (!row) return null;
    return { ...row, status: row.status as CohortSessionStatus };
  }

  async findCohortStaffDefaults(
    cohortId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<{ leadId: bigint | null; assistantId: bigint | null; technicianId: bigint | null } | null> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.cohort.findUnique({
      where: { id: cohortId },
      select: { defaultLeadId: true, defaultAssistantId: true, defaultTechnicianId: true },
    });
    if (!row) return null;
    return { leadId: row.defaultLeadId, assistantId: row.defaultAssistantId, technicianId: row.defaultTechnicianId };
  }

  async updateCohortStaffDefaults(
    cohortId: bigint,
    defaults: { leadId: bigint | null; assistantId: bigint | null; technicianId: bigint | null },
    ctx: RepositoryContext = {},
  ): Promise<void> {
    const client = ctx.tx ?? this.prisma;
    await client.cohort.update({
      where: { id: cohortId },
      data: {
        defaultLeadId: defaults.leadId,
        defaultAssistantId: defaults.assistantId,
        defaultTechnicianId: defaults.technicianId,
      },
    });
  }

  async lockSessionForStaffing(
    sessionId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<{ id: bigint; cohortId: bigint } | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ id: bigint; cohort_id: bigint }>>`
      SELECT s.id, s.cohort_id
      FROM lop_hoc.cohort_sessions s
      JOIN lop_hoc.cohorts c ON c.id = s.cohort_id
      WHERE s.id = ${sessionId}
      FOR UPDATE OF c, s
    `;
    const row = rows[0];
    return row ? { id: row.id, cohortId: row.cohort_id } : null;
  }

  async findSessionStaffing(
    sessionId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<Array<{ role: SessionStaffRole; userId: bigint }>> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.sessionStaff.findMany({
      where: { cohortSessionId: sessionId },
      select: { role: true, userId: true },
    });
    return rows.map((row) => ({ role: row.role as SessionStaffRole, userId: row.userId }));
  }

  async findCohortStaffRoster(
    cohortId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<Array<{ userId: bigint; hoTen: string; role: string }>> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.trainerAssignment.findMany({
      where: { cohortId },
      select: { trainerId: true, role: true, trainer: { select: { hoTen: true } } },
      orderBy: [{ trainer: { hoTen: "asc" } }, { trainerId: "asc" }],
    });
    return rows.map((row) => ({ userId: row.trainerId, hoTen: row.trainer.hoTen, role: row.role }));
  }

  async lockCohortForStaffRemoval(
    cohortId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<boolean> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ id: bigint }>>`
      SELECT id FROM lop_hoc.cohorts WHERE id = ${cohortId} FOR UPDATE
    `;
    return rows.length === 1;
  }

  async lockTrainerAssignmentForStaffRemoval(
    cohortId: bigint,
    trainerId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<boolean> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ trainerId: bigint }>>`
      SELECT trainer_id AS "trainerId"
      FROM lop_hoc.trainer_assignments
      WHERE cohort_id = ${cohortId}
        AND trainer_id = ${trainerId}
      FOR UPDATE
    `;
    return rows.length === 1;
  }

  async findFutureSessionIdsForStaffRemoval(
    cohortId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<bigint[]> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ id: bigint }>>`
      SELECT id
      FROM lop_hoc.cohort_sessions
      WHERE cohort_id = ${cohortId}
        AND status = 'scheduled'
        AND session_date > now()
      FOR UPDATE
    `;
    return rows.map((row) => row.id);
  }

  async clearCohortDefaultsForStaff(cohortId: bigint, userId: bigint, ctx: RepositoryContext = {}): Promise<void> {
    const client = ctx.tx ?? this.prisma;
    await client.$executeRaw`
      UPDATE lop_hoc.cohorts
      SET default_lead_id = CASE WHEN default_lead_id = ${userId} THEN NULL ELSE default_lead_id END,
          default_assistant_id = CASE WHEN default_assistant_id = ${userId} THEN NULL ELSE default_assistant_id END,
          default_technician_id = CASE WHEN default_technician_id = ${userId} THEN NULL ELSE default_technician_id END
      WHERE id = ${cohortId}
    `;
  }

  async deleteSessionStaffForUser(sessionIds: bigint[], userId: bigint, ctx: RepositoryContext = {}): Promise<void> {
    if (sessionIds.length === 0) return;
    const client = ctx.tx ?? this.prisma;
    await client.sessionStaff.deleteMany({ where: { cohortSessionId: { in: sessionIds }, userId } });
  }

  async deleteTrainerAssignment(cohortId: bigint, trainerId: bigint, ctx: RepositoryContext = {}): Promise<boolean> {
    const client = ctx.tx ?? this.prisma;
    const affected = await client.$executeRaw`
      DELETE FROM lop_hoc.trainer_assignments
      WHERE cohort_id = ${cohortId} AND trainer_id = ${trainerId}
    `;
    return affected === 1;
  }

  async createSessionStaff(
    sessionId: bigint,
    userId: bigint,
    role: SessionStaffRole,
    assignedBy: bigint,
    ctx: RepositoryContext = {},
  ): Promise<void> {
    const client = ctx.tx ?? this.prisma;
    await client.sessionStaff.create({
      data: { cohortSessionId: sessionId, userId, role, assignedBy },
    });
  }

  async clearSessionStaff(
    sessionId: bigint,
    role: SessionStaffRole,
    ctx: RepositoryContext = {},
  ): Promise<void> {
    const client = ctx.tx ?? this.prisma;
    await client.sessionStaff.deleteMany({ where: { cohortSessionId: sessionId, role } });
  }

  async findNonCancelledSessionIds(
    cohortId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<bigint[]> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.cohortSession.findMany({
      where: { cohortId, status: { not: "cancelled" } },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  async insertSessionStaffIfRoleVacant(
    sessionId: bigint,
    userId: bigint,
    role: SessionStaffRole,
    assignedBy: bigint,
    ctx: RepositoryContext = {},
  ): Promise<number> {
    const client = ctx.tx ?? this.prisma;
    return client.$executeRaw`
      INSERT INTO lop_hoc.session_staff (cohort_session_id, user_id, role, assigned_by)
      SELECT ${sessionId}, ${userId}, ${role}, ${assignedBy}
      FROM lop_hoc.cohort_sessions
      WHERE id = ${sessionId} AND status <> 'cancelled'
      ON CONFLICT ON CONSTRAINT uq_session_staff_session_role DO NOTHING
    `;
  }

  /**
   * CAS reschedule — UPDATE ... WHERE status <> 'completed' nguyên tử (§14:
   * "Session `status != 'completed'`"). `calendarSequence: { increment: 1 }`
   * để Postgres tự tính giá trị mới nguyên tử dưới row lock — KHÔNG tính
   * `+ 1` ở tầng application (tránh lost-update nếu có request reschedule
   * khác đang chờ cùng row). Service phải `findSessionById` LẠI sau khi CAS
   * này trả `affected === 1` để lấy `calendarSequence` mới thật, không dùng
   * lại giá trị đã đọc trước CAS (đã stale).
   */
  async rescheduleSessionCas(
    id: bigint,
    newSessionDate: Date,
    ctx: RepositoryContext = {},
  ): Promise<number> {
    const client = ctx.tx ?? this.prisma;
    const result = await client.cohortSession.updateMany({
      where: { id, status: { not: "completed" } },
      data: {
        sessionDate: newSessionDate,
        calendarSequence: { increment: 1 },
        updatedAt: new Date(),
      },
    });
    return result.count;
  }

  /**
   * Buổi `release_policy = 'scheduled'` đã mở mà vừa được dời tới sau `now() + leadMinutes` thì bỏ cờ đã mở
   * để cron mở lại đúng giờ (cùng mốc `session_date <= now() + lead` mà cron dùng để mở). Mọi vị từ nằm
   * trong `WHERE` của chính câu UPDATE, đồng hồ là `now()` của database. Gọi sau `rescheduleSessionCas` trong
   * cùng giao dịch: `session_date` trong `WHERE` đã là giờ mới. Trả `true` khi có bỏ cờ.
   */
  async clearReleasedAtIfBeyondLead(
    id: bigint,
    leadMinutes: number,
    ctx: RepositoryContext = {},
  ): Promise<boolean> {
    const client = ctx.tx ?? this.prisma;
    const affected = await client.$executeRaw`
      UPDATE lop_hoc.cohort_sessions
      SET released_at = NULL
      WHERE id = ${id}
        AND release_policy = 'scheduled'
        AND released_at IS NOT NULL
        AND session_date > now() + make_interval(mins => ${leadMinutes}::int)
    `;
    return affected === 1;
  }

  /**
   * Đặt `start_date` / `end_date` của lớp bằng ngày (giờ `Asia/Ho_Chi_Minh`) của buổi sớm nhất / muộn nhất
   * trong các buổi chưa huỷ. Lớp không còn buổi chưa huỷ, hoặc ngày đã khớp, thì không ghi gì và trả `null`.
   * Trả ngày mới (`YYYY-MM-DD`) khi có ghi.
   */
  async syncCohortDatesFromSessions(
    cohortId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<{ startDate: string; endDate: string } | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ start_date: string; end_date: string }>>`
      UPDATE lop_hoc.cohorts AS c
      SET start_date = span.first_day,
          end_date = span.last_day,
          updated_at = now()
      FROM (
        SELECT min((session_date AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) AS first_day,
               max((session_date AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) AS last_day
        FROM lop_hoc.cohort_sessions
        WHERE cohort_id = ${cohortId} AND status <> 'cancelled'
      ) AS span
      WHERE c.id = ${cohortId}
        AND span.first_day IS NOT NULL
        AND (c.start_date <> span.first_day OR c.end_date IS DISTINCT FROM span.last_day)
      RETURNING to_char(c.start_date, 'YYYY-MM-DD') AS start_date,
                to_char(c.end_date, 'YYYY-MM-DD') AS end_date
    `;
    const row = rows[0];
    return row ? { startDate: row.start_date, endDate: row.end_date } : null;
  }

  /** CAS release dùng DB clock và chỉ thành công khi buổi chưa được release. */
  async releaseSessionCas(
    id: bigint,
    ctx: RepositoryContext = {},
  ): Promise<ReleasedCohortSessionRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<
      Array<{
        id: bigint;
        cohort_id: bigint;
        session_date: Date;
        assignment_deadline: Date | null;
        calendar_sequence: number;
        status: string;
        released_at: Date;
        updated_at: Date;
      }>
    >`
      UPDATE lop_hoc.cohort_sessions
      SET released_at = now(), updated_at = now()
      WHERE id = ${id} AND released_at IS NULL
      RETURNING id, cohort_id, session_date, assignment_deadline,
        calendar_sequence, status, released_at, updated_at
    `;
    const updated = rows[0];
    if (!updated) return null;
    return {
      id: updated.id,
      cohortId: updated.cohort_id,
      sessionDate: updated.session_date,
      assignmentDeadline: updated.assignment_deadline,
      calendarSequence: updated.calendar_sequence,
      status: updated.status as CohortSessionStatus,
      releasedAt: updated.released_at,
      updatedAt: updated.updated_at,
    };
  }

  /**
   * `POST /v1/cohort-sessions/:id/recording` (D4) — lookup tối thiểu Service cần TRƯỚC khi
   * chạm CAS: `cohortId` để kiểm `trainer_assignments` (không admin bypass), `meetingRecordingId`
   * cũ để audit `before_state` khi ghi đè (D4 "Ghi đè được").
   *
   * **`FOR UPDATE`** — remediation A-T5-rem (review độc lập, finding "Important"): bản trước
   * đọc bằng `findUnique` thường (không khoá), nên hai lời ghi đè cạnh tranh có thể cùng đọc
   * thấy MỘT giá trị cũ, rồi audit của lời ghi THỨ HAI mang `before_state` sai (không phải giá
   * trị nó THỰC SỰ vừa thay). Khoá row ở đây, giữ tới hết transaction — `setRecordingCas` phía
   * dưới chạy trong CÙNG transaction (`ctx.tx`), nên chắc chắn không ai ghi xen giữa lúc đọc
   * `meetingRecordingId` cũ ở đây và lúc `UPDATE` thật diễn ra. "Đã kết thúc" (`end_time`) VẪN
   * kiểm trong `WHERE` của chính câu `UPDATE` (không đọc rồi tự so ở đây) — khoá row chỉ đóng
   * race của **before_state**, không thay cho bất biến CAS.
   */
  async lockSessionForRecording(
    id: bigint,
    ctx: RepositoryContext = {},
  ): Promise<SessionRecordingLookupRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<
      Array<{ id: bigint; cohort_id: bigint; meeting_recording_id: string | null }>
    >`
      SELECT id, cohort_id, meeting_recording_id
      FROM lop_hoc.cohort_sessions
      WHERE id = ${id}
      FOR UPDATE
    `;
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      cohortId: row.cohort_id,
      meetingRecordingId: row.meeting_recording_id,
    };
  }

  /** Predicate P-STAFF vế trainer/mentor (cùng `findStaffCohortSessions`/`findStaffCohortSummary`
   * dùng): actor có MỘT row `trainer_assignments` cho đúng cohort này, bất kể role
   * `trainer`/`mentor` — `trainer_assignments` không phân biệt hai role bằng cột riêng cho việc
   * phạm vi, chỉ `assignTrainer` mới cần đọc `role` để trả `my_role`. */
  async isTrainerAssignedToCohort(
    cohortId: bigint,
    trainerId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<boolean> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.trainerAssignment.findFirst({
      where: { cohortId, trainerId },
      select: { id: true },
    });
    return row !== null;
  }

  /**
   * CAS ghi recording — bất biến "chỉ ghi khi buổi ĐÃ kết thúc" nằm NGUYÊN trong `WHERE` của
   * chính câu `UPDATE` (không `SELECT end_time` rồi mới quyết định ghi — memory
   * `mot-cau-ghi-khong-co-nghia-la-an-toan`, cùng bất biến `releaseSessionCas`). `end_time`
   * không phải cột lưu (docstring migration 003: "end_time = session_date + duration_minutes,
   * tính ở tầng API") nên vế đó phải tính lại trong SQL, không đọc từ record đã fetch trước đó.
   * 0 dòng ⇒ Service đọc lại để phân biệt `404 SESSION_NOT_FOUND` (đã kiểm ở lookup phía trên,
   * nhưng session có thể bị đổi `session_date`/`duration_minutes` giữa lookup và CAS này) với
   * `409 SESSION_NOT_ENDED`.
   */
  async setRecordingCas(
    id: bigint,
    videoId: string,
    ctx: RepositoryContext = {},
  ): Promise<RecordedCohortSessionRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<
      Array<{
        id: bigint;
        cohort_id: bigint;
        status: string;
        meeting_recording_id: string;
        recording_set_at: Date;
        updated_at: Date;
      }>
    >`
      UPDATE lop_hoc.cohort_sessions
      -- D13 (DR §7): recording_set_at ghi CÙNG câu UPDATE với meeting_recording_id — dán lại
      -- (ghi đè, D4 "Ghi đè được") thì cập nhật lại now(), không có gate "chỉ ghi lần đầu".
      SET meeting_recording_id = ${videoId}, recording_set_at = now(), updated_at = now()
      WHERE id = ${id}
        AND (session_date + (duration_minutes || ' minutes')::interval) <= now()
      RETURNING id, cohort_id, status, meeting_recording_id, recording_set_at, updated_at
    `;
    const updated = rows[0];
    if (!updated) return null;
    return {
      id: updated.id,
      cohortId: updated.cohort_id,
      status: updated.status as CohortSessionStatus,
      meetingRecordingId: updated.meeting_recording_id,
      recordingSetAt: updated.recording_set_at,
      updatedAt: updated.updated_at,
    };
  }

  /**
   * `PUT /v1/cohort-sessions/:id/location` (DR-web-hoc-vien-v1 D16, PLAN-web-hoc-vien-F-offline
   * Task 1) — lookup tối thiểu Service cần TRƯỚC khi ghi: `cohortId` để kiểm `trainer_assignments`
   * (không admin bypass, CÙNG luật D4/`lockSessionForRecording`), địa điểm cũ cho audit
   * `before_state` khi ghi đè.
   *
   * `FOR UPDATE` — cùng lý do remediation A-T5-rem áp cho `lockSessionForRecording`: khoá row giữ
   * tới hết transaction để `before_state` của một lần ghi đè cạnh tranh không đọc phải giá trị
   * KHÔNG PHẢI cái nó thực sự vừa thay.
   */
  async lockSessionForLocation(
    id: bigint,
    ctx: RepositoryContext = {},
  ): Promise<SessionLocationLookupRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<
      Array<{
        id: bigint;
        cohort_id: bigint;
        location_name: string | null;
        location_address: string | null;
        location_map_url: string | null;
      }>
    >`
      SELECT id, cohort_id, location_name, location_address, location_map_url
      FROM lop_hoc.cohort_sessions
      WHERE id = ${id}
      FOR UPDATE
    `;
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      cohortId: row.cohort_id,
      locationName: row.location_name,
      locationAddress: row.location_address,
      locationMapUrl: row.location_map_url,
    };
  }

  /**
   * Ghi địa điểm (D16) — khác `setRecordingCas`, KHÔNG có bất biến trạng thái nào ngoài "session
   * tồn tại" (đã khoá ở `lockSessionForLocation` CÙNG transaction ngay trước lời gọi này — không
   * ai chen được giữa lock và UPDATE). `WHERE id = :id` trần vẫn AN TOÀN vì lý do đó, không cần
   * thêm điều kiện CAS nào khác. Trả `null` chỉ khi session biến mất giữa transaction (không có
   * DELETE nào được freeze cho `cohort_sessions` — phòng vệ kiểu, cùng cách `rescheduleSession`
   * xử lý `fresh === null`, không phải nhánh nghiệp vụ thật).
   *
   * **Remediation (Control ruling, review độc lập CHANGES_REQUESTED trên `56b070e`)** — `input`
   * giờ nhận CẢ BA field `null` (Service đã chuẩn hoá + kiểm hình dạng qua
   * `normalizeSessionLocationInput` TRƯỚC khi gọi hàm này — repository không tự phán xử, chỉ ghi
   * ĐÚNG giá trị được truyền). Ba tham số bind ĐỘC LẬP nhau trong câu `UPDATE`, nên `null` truyền
   * xuống Postgres bình thường như bất kỳ giá trị nào khác — không cần nhánh SQL riêng cho "clear".
   */
  async setLocationCas(
    id: bigint,
    input: SetSessionLocationInput,
    ctx: RepositoryContext = {},
  ): Promise<UpdatedSessionLocationRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<
      Array<{
        id: bigint;
        cohort_id: bigint;
        location_name: string | null;
        location_address: string | null;
        location_map_url: string | null;
        updated_at: Date;
      }>
    >`
      UPDATE lop_hoc.cohort_sessions
      SET location_name = ${input.name}, location_address = ${input.address},
          location_map_url = ${input.mapUrl}, updated_at = now()
      WHERE id = ${id}
      RETURNING id, cohort_id, location_name, location_address, location_map_url, updated_at
    `;
    const updated = rows[0];
    if (!updated) return null;
    return {
      id: updated.id,
      cohortId: updated.cohort_id,
      locationName: updated.location_name,
      locationAddress: updated.location_address,
      locationMapUrl: updated.location_map_url,
      updatedAt: updated.updated_at,
    };
  }

  // -------------------------------------------------------------------------
  // D17 (DR-web-hoc-vien-v1 §7) — Check-in QR xoay vòng, PLAN-web-hoc-vien-F-offline Task 3.
  // -------------------------------------------------------------------------

  /**
   * `POST /v1/cohort-sessions/:id/check-in/open` — lookup tối thiểu Service cần TRƯỚC khi ghi:
   * `cohortId` để kiểm `trainer_assignments` (cùng luật D4/D16), `checkinSecret`/`checkinOpenedAt`
   * cũ để Service quyết định "sinh mới hay giữ nguyên" và cho audit `before_state`.
   *
   * `FOR UPDATE` — cùng lý do remediation A-T5-rem áp cho `lockSessionForRecording`/
   * `lockSessionForLocation`: khoá row giữ tới hết transaction để giữa lúc đọc `checkinSecret` cũ
   * ở đây và lúc `openCheckinCas` ghi thật, không ai ghi đè secret vào đúng khe hở đó (hai staff
   * cùng bấm "Mở check-in" một lúc sẽ KHÔNG sinh ra hai secret khác nhau ghi đè nhau).
   */
  async lockSessionForCheckin(
    id: bigint,
    ctx: RepositoryContext = {},
  ): Promise<CheckinSessionLookupRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<
      Array<{
        id: bigint;
        cohort_id: bigint;
        checkin_secret: string | null;
        checkin_opened_at: Date | null;
      }>
    >`
      SELECT id, cohort_id, checkin_secret, checkin_opened_at
      FROM lop_hoc.cohort_sessions
      WHERE id = ${id}
      FOR UPDATE
    `;
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      cohortId: row.cohort_id,
      checkinSecret: row.checkin_secret,
      checkinOpenedAt: row.checkin_opened_at,
    };
  }

  /**
   * Ghi `checkin_secret`/`checkin_opened_at` — Service quyết định GIÁ TRỊ `secret` (giữ nguyên cũ
   * hoặc sinh mới bằng `randomBytes`) TRƯỚC khi gọi hàm này (cùng khuôn `setLocationCas`: repository
   * không tự phán xử, chỉ ghi ĐÚNG giá trị được truyền). `checkin_opened_at` LUÔN cập nhật lại
   * `now()` — mỗi lần staff mở lại màn check-in đều tính là "vừa mở" (DR §7 D17: "sinh
   * `checkin_secret` NẾU CHƯA CÓ, ghi `checkin_opened_at`" — vế sau không có điều kiện "nếu chưa
   * có" như vế trước).
   *
   * `WHERE id = :id` trần AN TOÀN vì đã khoá row ở `lockSessionForCheckin` CÙNG transaction ngay
   * trước — không ai chen được. Trả `null` chỉ khi session biến mất giữa transaction (phòng vệ
   * kiểu, cùng cách `setLocationCas` xử lý).
   */
  async openCheckinCas(
    id: bigint,
    secret: string,
    ctx: RepositoryContext = {},
  ): Promise<OpenedCheckinRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<
      Array<{
        id: bigint;
        cohort_id: bigint;
        checkin_opened_at: Date;
        updated_at: Date;
      }>
    >`
      UPDATE lop_hoc.cohort_sessions
      SET checkin_secret = ${secret}, checkin_opened_at = now(), updated_at = now()
      WHERE id = ${id}
      RETURNING id, cohort_id, checkin_opened_at, updated_at
    `;
    const updated = rows[0];
    if (!updated) return null;
    return {
      id: updated.id,
      cohortId: updated.cohort_id,
      checkinOpenedAt: updated.checkin_opened_at,
      updatedAt: updated.updated_at,
    };
  }

  /**
   * `GET /v1/cohort-sessions/:id/check-in/code` — READ THUẦN, KHÔNG `FOR UPDATE` (route này không
   * ghi gì, không có CAS nào để bảo vệ khỏi before_state stale — khác `lockSessionForCheckin`).
   * Trả `checkinSecret` cho Service tính mã (`computeCheckinCode`) — KHÔNG BAO GIỜ đi tiếp vào DTO
   * response (D17: secret không rời server).
   */
  async findCheckinCodeLookup(
    id: bigint,
    ctx: RepositoryContext = {},
  ): Promise<CheckinCodeLookupRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<
      Array<{ id: bigint; cohort_id: bigint; checkin_secret: string | null }>
    >`
      SELECT id, cohort_id, checkin_secret
      FROM lop_hoc.cohort_sessions
      WHERE id = ${id}
    `;
    const row = rows[0];
    if (!row) return null;
    return { id: row.id, cohortId: row.cohort_id, checkinSecret: row.checkin_secret };
  }

  /**
   * `GET /v1/cohort-sessions/:id/check-in/attendees` — "số + tên người đã check-in" (DR §7 D17).
   * KHÔNG lọc theo `source='self_checkin'` — staff so đúng TỔNG số người đã được đánh dấu có mặt
   * cho buổi này (kể cả nếu sau này có nhánh điểm danh tay khác ghi vào cùng bảng), không riêng
   * lượt tự check-in qua QR.
   *
   * **Remediation F-T3 (Control ruling, review độc lập CHANGES_REQUESTED trên `80bc345`):**
   * contract D17/T3 là "số + tên" — CHỈ vậy. Bản trước SELECT thêm `u.id`/`ar.status` để mang
   * xuống Service rồi lộ ra `user_id`/`status`/`checked_in_at` trong response (nội bộ, không phải
   * D17 xin). Sửa: `select` chỉ đúng `ho_ten` — không kéo id/status/timestamp lên khỏi tầng này dù
   * chỉ để "tiện sẵn có", đúng luật review bar của run này ("Authorization/release/ownership gates
   * live in the SQL" áp rộng ra: trường KHÔNG được yêu cầu cũng không nên rời khỏi tầng data).
   * `ar.updated_at` vẫn giữ trong `ORDER BY` (D17: hiện theo thứ tự check-in) nhưng KHÔNG còn ở
   * `SELECT`/kết quả trả về.
   */
  async findCheckinAttendees(
    sessionId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<CheckinAttendeeRecord[]> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ ho_ten: string }>>`
      SELECT u.ho_ten
      FROM lop_hoc.attendance_records ar
      JOIN lop_hoc.enrollments e ON e.id = ar.enrollment_id
      JOIN he_thong.nguoi_dung u ON u.id = e.user_id
      WHERE ar.cohort_session_id = ${sessionId}
      ORDER BY ar.updated_at ASC
    `;
    return rows.map((r) => ({ hoTen: r.ho_ten }));
  }

  /**
   * `POST /v1/me/cohort-sessions/:id/check-in` — gate tối thiểu cho học viên, suy thẳng từ `cs.id`
   * (không nhận `cohortId` từ client, §8b.2 nguyên tắc 3). Buổi thường: enrollment `active` (KHÔNG
   * `completed` — docstring `CheckinGateRecord`) của actor trên ĐÚNG cohort của session. Học bù:
   * lịch `hoc_bu` `da_xep` trỏ buổi này của ghi danh gốc `active|completed`, được ưu tiên hơn ghi
   * danh ở cohort chứa buổi. 0 row ⇒ Service trả `404 NOT_FOUND` — không phân biệt "session không
   * tồn tại" với "session của lớp khác/actor không có ghi danh hợp lệ" (§8b.2 nguyên tắc 2, cùng
   * lý do `findStudentSessionDetail`).
   */
  async findCheckinGate(
    userId: bigint,
    sessionId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<CheckinGateRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<
      Array<{
        enrollment_id: bigint;
        lesson_id: bigint;
        session_date: Date;
        duration_minutes: number;
        checkin_secret: string | null;
        location_name: string | null;
        via_hoc_bu: boolean;
      }>
    >`
      SELECT e.id AS enrollment_id, cs.lesson_id, cs.session_date, cs.duration_minutes,
        cs.checkin_secret, cs.location_name, e.via_hoc_bu
      FROM lop_hoc.cohort_sessions cs
      JOIN LATERAL (
        (SELECT own.id, false AS via_hoc_bu
           FROM lop_hoc.enrollments own
          WHERE own.cohort_id = cs.cohort_id AND own.user_id = ${userId} AND own.status = 'active')
        UNION ALL
        -- Có lịch học bù đang hiệu lực cho buổi này thì điểm danh ghi vào ghi danh gốc (active|completed), kể cả
        -- khi học viên cũng ghi danh lớp chứa buổi.
        (SELECT origin.id, true AS via_hoc_bu
           FROM lop_hoc.hoc_bu hb
           JOIN lop_hoc.enrollments origin ON origin.id = hb.enrollment_id
          WHERE hb.buoi_bu_id = cs.id AND hb.trang_thai = 'da_xep' AND cs.status <> 'cancelled'
            AND origin.user_id = ${userId} AND origin.status IN (${Prisma.join([...HOC_BU_ORIGIN_STATUSES])}))
        ORDER BY via_hoc_bu DESC
        LIMIT 1
      ) e ON true
      WHERE cs.id = ${sessionId}
    `;
    const row = rows[0];
    if (!row) return null;
    return {
      enrollmentId: row.enrollment_id,
      lessonId: row.lesson_id,
      sessionDate: row.session_date,
      durationMinutes: row.duration_minutes,
      checkinSecret: row.checkin_secret,
      locationName: row.location_name,
      viaHocBu: row.via_hoc_bu,
    };
  }

  /**
   * Ghi `attendance_records` cho một lượt tự check-in — `INSERT ... ON CONFLICT
   * (enrollment_id, cohort_session_id) DO NOTHING` (D17 nguyên văn: "check-in lần hai giữ giờ lần
   * đầu"). UNIQUE(enrollment_id, cohort_session_id) (migration 003) là hàng rào idempotent của DB,
   * cùng khuôn `assignTrainerIfAbsent`.
   *
   * 0 dòng RETURNING (đã có dòng từ trước) ⇒ đọc lại bằng một câu SELECT RIÊNG, chạy SAU khi
   * INSERT đã chắc chắn xong (memory `mot-cau-ghi-khong-co-nghia-là-an-toàn` — dưới READ COMMITTED,
   * câu lệnh SAU luôn lấy snapshot MỚI nên chắc chắn thấy dòng đã tồn tại, không phụ thuộc thứ tự
   * bên trong MỘT câu CTE như biến thể `WITH ins AS (...) UNION ALL SELECT ... WHERE NOT EXISTS`
   * — biến thể đó có khe hở lý thuyết dưới xung đột thật (statement giữ snapshot chụp tại lúc bắt
   * đầu, phần SELECT dự phòng có thể không thấy dòng vừa được TRANSACTION KHÁC ghi xong ngay giữa
   * lúc `INSERT` bị chặn rồi tỉnh dậy) — hai câu lệnh tuần tự không có khe hở đó.
   */
  /** Lịch học bù đang hiệu lực của học viên ở một lớp gốc, theo giờ buổi bù. Buổi bù đã huỷ không hiện. */
  async findStudentHocBu(
    userId: bigint,
    cohortId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<StudentHocBuRecord[]> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<
      Array<{
        id: bigint;
        so_thu_tu: number;
        ten_buoi: string;
        buoi_bu_id: bigint;
        session_date: Date;
        duration_minutes: number;
        timezone: string;
      }>
    >`
      SELECT hb.id,
             (SELECT count(*)::int FROM lop_hoc.cohort_sessions p
               WHERE p.cohort_id = goc.cohort_id AND p.status <> 'cancelled'
                 AND (p.session_date, p.id) <= (goc.session_date, goc.id)) AS so_thu_tu,
             gl.title AS ten_buoi, bu.id AS buoi_bu_id, bu.session_date, bu.duration_minutes, bc.timezone
      FROM lop_hoc.hoc_bu hb
      JOIN lop_hoc.enrollments e ON e.id = hb.enrollment_id
      JOIN lop_hoc.cohort_sessions goc ON goc.id = hb.buoi_goc_id
      JOIN lop_hoc.lessons gl ON gl.id = goc.lesson_id
      JOIN lop_hoc.cohort_sessions bu ON bu.id = hb.buoi_bu_id AND bu.status <> 'cancelled'
      JOIN lop_hoc.cohorts bc ON bc.id = bu.cohort_id
      WHERE e.user_id = ${userId} AND e.cohort_id = ${cohortId}
        AND e.status IN ('active', 'completed', 'suspended')
        AND hb.trang_thai = 'da_xep'
      ORDER BY bu.session_date, hb.id
    `;
    return rows.map((r) => ({
      id: r.id,
      buoiGoc: { soThuTu: r.so_thu_tu, tenBuoi: r.ten_buoi },
      buoiBu: { id: r.buoi_bu_id, sessionDate: r.session_date, durationMinutes: r.duration_minutes, timezone: r.timezone },
    }));
  }

  async recordSelfCheckin(
    enrollmentId: bigint,
    sessionId: bigint,
    status: "present" | "late",
    actorUserId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<AttendanceRecordRow> {
    const client = ctx.tx ?? this.prisma;
    const inserted = await client.$queryRaw<Array<{ status: string; updated_at: Date }>>`
      INSERT INTO lop_hoc.attendance_records
        (enrollment_id, cohort_session_id, status, source, updated_by, updated_at)
      VALUES (${enrollmentId}, ${sessionId}, ${status}, 'self_checkin', ${actorUserId}, now())
      ON CONFLICT (enrollment_id, cohort_session_id) DO NOTHING
      RETURNING status, updated_at
    `;
    const row = inserted[0];
    if (row) return { status: row.status, updatedAt: row.updated_at };

    const existing = await client.$queryRaw<Array<{ status: string; updated_at: Date }>>`
      SELECT status, updated_at
      FROM lop_hoc.attendance_records
      WHERE enrollment_id = ${enrollmentId} AND cohort_session_id = ${sessionId}
    `;
    const existingRow = existing[0];
    if (!existingRow) {
      // Không thể xảy ra trong luồng nghiệp vụ thật (UNIQUE vừa từ chối INSERT vì đã có dòng) —
      // phòng vệ kiểu, cùng cách `setLocationCas` xử lý "session biến mất giữa transaction".
      throw new Error(
        "attendance_records row missing after ON CONFLICT DO NOTHING — race outside expected invariants",
      );
    }
    return { status: existingRow.status, updatedAt: existingRow.updated_at };
  }

  async createScheduleChange(
    input: CreateSessionScheduleChangeInput,
    ctx: RepositoryContext = {},
  ): Promise<void> {
    const client = ctx.tx ?? this.prisma;
    await client.sessionScheduleChange.create({
      data: {
        sessionId: input.sessionId,
        oldSessionDate: input.oldSessionDate,
        newSessionDate: input.newSessionDate,
        oldDeadline: input.oldDeadline,
        newDeadline: input.newDeadline,
        reason: input.reason,
        changedBy: input.changedBy,
      },
    });
  }

  /**
   * Buổi sắp tới của học viên (bot Zalo DM, MCP, trợ lý web). Cổng release nằm TRONG câu SQL, cùng
   * công thức `findStudentSessionDetail`: `is_released = release_policy <> 'locked' AND released_at
   * IS NOT NULL AND released_at <= now()` với `now()` của DATABASE. Buổi chưa mở: `meeting_url`
   * không rời DB và tên bài rút gọn `Buổi <order_index>`. Buổi đã mở nhưng enrollment `suspended`:
   * vẫn thấy lịch và tên bài, không có `meeting_url` (khoá là khoá thật).
   *
   * `meeting_url` = `COALESCE(cs.meeting_url, zr.join_url)`: link nhập tay của buổi thắng; buổi Zoom
   * tự động (`cs.meeting_url` NULL) lấy link riêng của registrant `created` thuộc CHÍNH enrollment `e`
   * của học viên này. Không có registrant thì NULL.
   *
   * `UNIQUE(user_id, cohort_id)` đảm bảo mỗi lớp khớp tối đa một enrollment, nên `e.status` là
   * trạng thái của chính ghi danh đó. Trả `null` khi học viên không có enrollment hợp lệ.
   */
  async findUpcomingSessionsForStudent(
    userId: bigint,
    cohortId: bigint | null,
    limit: number,
    now: Date,
    ctx: RepositoryContext = {},
  ): Promise<UpcomingSessionRecord[] | null> {
    const client = ctx.tx ?? this.prisma;
    const eligibleEnrollments = await client.enrollment.findMany({
      where: {
        userId,
        status: { in: ["active", "completed", "suspended"] },
        ...(cohortId !== null ? { cohortId } : {}),
      },
      select: { id: true },
      take: 1,
    });
    if (eligibleEnrollments.length === 0) return null;

    const rows = await client.$queryRaw<UpcomingSessionRow[]>`
      SELECT
        cs.id,
        cs.cohort_id,
        c.code AS cohort_code,
        l.order_index AS session_number,
        CASE
          WHEN cs.release_policy <> 'locked' AND cs.released_at IS NOT NULL AND cs.released_at <= now()
            THEN l.title
          ELSE 'Buổi ' || l.order_index
        END AS title,
        cs.session_date,
        cs.duration_minutes,
        CASE
          WHEN e.status <> 'suspended'
           AND cs.release_policy <> 'locked' AND cs.released_at IS NOT NULL AND cs.released_at <= now()
            THEN COALESCE(cs.meeting_url, zr.join_url)
        END AS meeting_url,
        EXISTS (
          SELECT 1 FROM lop_hoc.session_schedule_changes sc WHERE sc.session_id = cs.id
        ) AS is_rescheduled
      FROM lop_hoc.enrollments e
      JOIN lop_hoc.cohorts c ON c.id = e.cohort_id
      JOIN lop_hoc.cohort_sessions cs ON cs.cohort_id = c.id
      JOIN lop_hoc.lessons l
        ON l.id = cs.lesson_id
       AND l.curriculum_version_id = c.curriculum_version_id
      LEFT JOIN lop_hoc.zoom_registrants zr
        ON zr.cohort_session_id = cs.id
       AND zr.enrollment_id = e.id
       AND zr.status = 'created'
      WHERE e.user_id = ${userId}
        AND e.status IN ('active', 'completed', 'suspended')
        AND (${cohortId}::bigint IS NULL OR e.cohort_id = ${cohortId}::bigint)
        AND cs.session_date >= ${now}
        AND cs.status <> 'cancelled'
      ORDER BY cs.session_date ASC, cs.id ASC
      LIMIT ${limit}
    `;
    return rows.map(toUpcomingSessionRecord);
  }

  /** Read model for an already-authorized class group.  Authorization deliberately lives at the
   * group ingress; this query takes no actor and consequently must never be reused for web/bot
   * actor reads.  Cùng cổng release với `findUpcomingSessionsForStudent`: buổi chưa mở không có
   * `meeting_url` và tên bài là `Buổi <order_index>`. */
  async findUpcomingSessionsForCohort(
    cohortId: bigint,
    limit: number,
    now: Date,
    ctx: RepositoryContext = {},
  ): Promise<UpcomingSessionRecord[]> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<UpcomingSessionRow[]>`
      SELECT
        cs.id,
        cs.cohort_id,
        c.code AS cohort_code,
        l.order_index AS session_number,
        CASE
          WHEN cs.release_policy <> 'locked' AND cs.released_at IS NOT NULL AND cs.released_at <= now()
            THEN l.title
          ELSE 'Buổi ' || l.order_index
        END AS title,
        cs.session_date,
        cs.duration_minutes,
        CASE
          WHEN cs.release_policy <> 'locked' AND cs.released_at IS NOT NULL AND cs.released_at <= now()
            THEN cs.meeting_url
        END AS meeting_url,
        EXISTS (
          SELECT 1 FROM lop_hoc.session_schedule_changes sc WHERE sc.session_id = cs.id
        ) AS is_rescheduled
      FROM lop_hoc.cohort_sessions cs
      JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id
      JOIN lop_hoc.lessons l
        ON l.id = cs.lesson_id
       AND l.curriculum_version_id = c.curriculum_version_id
      WHERE cs.cohort_id = ${cohortId}
        AND cs.session_date >= ${now}
        AND cs.status <> 'cancelled'
      ORDER BY cs.session_date ASC, cs.id ASC
      LIMIT ${limit}
    `;
    return rows.map(toUpcomingSessionRecord);
  }

  /**
   * Buổi ĐÃ DIỄN RA (`session_date < now`, không bị huỷ) của mọi lớp học viên đang ghi danh `active`, buổi gần nhất
   * trước. Cùng cổng release với `findUpcomingSessionsForStudent`: buổi chưa mở có tên bài rút gọn `Buổi <order_index>`.
   * `recording_visible` = đã mở VÀ đã kết thúc theo `now()` của DATABASE, đúng hai vế cổng bản ghi của
   * `ZoomRecordingRepository.findStudentRecordingRows`. Trả `null` khi học viên không có ghi danh `active`.
   */
  async findPastSessionsForStudent(
    userId: bigint,
    limit: number,
    now: Date,
    ctx: RepositoryContext = {},
  ): Promise<PastSessionRecord[] | null> {
    const client = ctx.tx ?? this.prisma;
    const active = await client.enrollment.findMany({
      where: { userId, status: "active" },
      select: { id: true },
      take: 1,
    });
    if (active.length === 0) return null;
    const rows = await client.$queryRaw<PastSessionRow[]>`
      SELECT
        cs.id,
        cs.cohort_id,
        c.code AS cohort_code,
        l.order_index AS session_number,
        CASE
          WHEN cs.release_policy <> 'locked' AND cs.released_at IS NOT NULL AND cs.released_at <= now()
            THEN l.title
          ELSE 'Buổi ' || l.order_index
        END AS title,
        cs.session_date,
        (cs.release_policy <> 'locked' AND cs.released_at IS NOT NULL AND cs.released_at <= now()
          AND cs.session_date + (cs.duration_minutes || ' minutes')::interval <= now()) AS recording_visible
      FROM lop_hoc.enrollments e
      JOIN lop_hoc.cohorts c ON c.id = e.cohort_id
      JOIN lop_hoc.cohort_sessions cs ON cs.cohort_id = c.id
      JOIN lop_hoc.lessons l
        ON l.id = cs.lesson_id
       AND l.curriculum_version_id = c.curriculum_version_id
      WHERE e.user_id = ${userId}
        AND e.status = 'active'
        AND cs.session_date < ${now}
        AND cs.status <> 'cancelled'
      ORDER BY cs.session_date DESC, cs.id DESC
      LIMIT ${limit}
    `;
    return rows.map(toPastSessionRecord);
  }

  /** Như `findPastSessionsForStudent` cho một lớp đã được cổng nhóm Zalo cấp quyền; không nhận actor nên không được
   * dùng lại cho đường web/bot riêng. */
  async findPastSessionsForCohort(
    cohortId: bigint,
    limit: number,
    now: Date,
    ctx: RepositoryContext = {},
  ): Promise<PastSessionRecord[]> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<PastSessionRow[]>`
      SELECT
        cs.id,
        cs.cohort_id,
        c.code AS cohort_code,
        l.order_index AS session_number,
        CASE
          WHEN cs.release_policy <> 'locked' AND cs.released_at IS NOT NULL AND cs.released_at <= now()
            THEN l.title
          ELSE 'Buổi ' || l.order_index
        END AS title,
        cs.session_date,
        (cs.release_policy <> 'locked' AND cs.released_at IS NOT NULL AND cs.released_at <= now()
          AND cs.session_date + (cs.duration_minutes || ' minutes')::interval <= now()) AS recording_visible
      FROM lop_hoc.cohort_sessions cs
      JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id
      JOIN lop_hoc.lessons l
        ON l.id = cs.lesson_id
       AND l.curriculum_version_id = c.curriculum_version_id
      WHERE cs.cohort_id = ${cohortId}
        AND cs.session_date < ${now}
        AND cs.status <> 'cancelled'
      ORDER BY cs.session_date DESC, cs.id DESC
      LIMIT ${limit}
    `;
    return rows.map(toPastSessionRecord);
  }

  /** Các dòng MP4 của những buổi đã cho, cùng cột và cùng điều kiện lọc loại file với
   * `ZoomRecordingRepository.findStudentRecordingRows` (không có cổng quyền: người gọi đã lọc buổi qua `recording_visible`).
   * `video_mo`: buổi đã qua bước cắt đầu/cuối (dòng `zoom_video_cat` ở `da_mo|bo_qua`). */
  async findRecordingFilesForSessions(
    sessionIds: bigint[],
    ctx: RepositoryContext = {},
  ): Promise<SessionRecordingFileRecord[]> {
    if (sessionIds.length === 0) return [];
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<SessionRecordingFileRow[]>`
      SELECT f.cohort_session_id, f.id AS file_id, f.meeting_uuid, f.recording_type, f.recording_start, f.status, f.r2_key,
             COALESCE(f.status = 'failed' AND f.next_attempt_at IS NOT NULL, false) AS retriable,
             COALESCE(vc.trang_thai IN ('da_mo', 'bo_qua'), false) AS video_mo
        FROM lop_hoc.zoom_recording_files f
        LEFT JOIN lop_hoc.zoom_video_cat vc ON vc.cohort_session_id = f.cohort_session_id
       WHERE f.cohort_session_id = ANY(${sessionIds}::bigint[])
         AND f.file_type = 'MP4'
       ORDER BY f.id
    `;
    return rows.map((row) => ({
      cohortSessionId: row.cohort_session_id,
      fileId: row.file_id,
      meetingUuid: row.meeting_uuid,
      recordingType: row.recording_type,
      recordingStart: row.recording_start,
      status: row.status,
      r2Key: row.r2_key,
      retriable: row.retriable,
      videoMo: row.video_mo,
    }));
  }

  async findStaffCohortSummary(
    cohortId: bigint,
    actorUserId: bigint,
    isAdminBypass: boolean,
    now: Date,
    ctx: RepositoryContext = {},
  ): Promise<StaffCohortSummaryRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const cohort = await client.cohort.findFirst({
      where: {
        id: cohortId,
        ...(!isAdminBypass
          ? { trainerAssignments: { some: { trainerId: actorUserId } } }
          : {}),
      },
      select: {
        id: true,
        code: true,
        _count: { select: { enrollments: { where: { status: "active" } } } },
        sessions: {
          // API-BOT-23 B16 literal dùng `session_date > now()`; API-BOT-18
          // cố ý dùng `>= now()`. Hai boundary khác nhau đã được prompt chốt.
          where: { sessionDate: { gt: now }, status: { not: "cancelled" } },
          orderBy: { sessionDate: "asc" },
          take: 1,
          select: { sessionDate: true },
        },
      },
    });
    if (!cohort) return null;

    const submissionsPendingReviewCount = await client.assignmentSubmission.count({
      where: { status: "submitted", enrollment: { cohortId } },
    });
    return {
      cohortId: cohort.id,
      cohortCode: cohort.code,
      activeStudentsCount: cohort._count.enrollments,
      submissionsPendingReviewCount,
      nextSessionTime: cohort.sessions[0]?.sessionDate ?? null,
    };
  }

  // -----------------------------------------------------------------------
  // POST /v1/cohorts/:id/telegram-contexts (v2.6, Việc 4) — xem docstring lớp.
  // -----------------------------------------------------------------------

  /** Existence check tối thiểu — route này không cần join curriculum như `findCohortWithCurriculumStatus`. */
  async findCohortIdIfExists(
    id: bigint,
    ctx: RepositoryContext = {},
  ): Promise<{ id: bigint } | null> {
    const client = ctx.tx ?? this.prisma;
    return client.cohort.findUnique({ where: { id }, select: { id: true } });
  }

  /**
   * Lệnh gán trainer: unique `(trainer_id, cohort_id)` là hàng rào idempotent
   * của DB. Không `SELECT` rồi `INSERT`: hai request đồng thời có thể cùng
   * thấy trống; `ON CONFLICT DO NOTHING` quyết định đúng ngay tại write.
   */
  async assignTrainerIfAbsent(
    trainerId: bigint,
    cohortId: bigint,
    role: StoredTrainerAssignmentRole,
    ctx: RepositoryContext = {},
  ): Promise<boolean> {
    const client = ctx.tx ?? this.prisma;
    const affected = await client.$executeRaw`
      INSERT INTO lop_hoc.trainer_assignments (trainer_id, cohort_id, role)
      VALUES (${trainerId}, ${cohortId}, ${role})
      ON CONFLICT (trainer_id, cohort_id) DO NOTHING
    `;
    return affected === 1;
  }

  /**
   * Tra theo khoá UNIQUE thật của bảng (`telegram_chat_id, message_thread_id`
   * — migration 007, KHÔNG phải partial unique theo `is_active`, nên một row
   * đã `is_active=false` VẪN chiếm khoá này vĩnh viễn cho tới khi bị xoá).
   * Dùng để phát hiện `409 TELEGRAM_CHAT_ALREADY_BOUND` (khoá bị cohort/loại
   * context KHÁC chiếm) TRƯỚC khi quyết định insert hay update-in-place.
   */
  async findTelegramContextByChatThread(
    telegramChatId: bigint,
    messageThreadId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<TelegramContextByKeyRecord | null> {
    const client = ctx.tx ?? this.prisma;
    return client.telegramContext.findUnique({
      where: { telegramChatId_messageThreadId: { telegramChatId, messageThreadId } },
      select: { id: true, cohortId: true, contextType: true, isActive: true },
    });
  }

  /** Context active hiện tại của cohort cho ĐÚNG 1 `context_type` — dùng để quyết định nhánh "đã provision, cần `replace_existing`". */
  async findActiveTelegramContextForCohort(
    cohortId: bigint,
    contextType: "cohort_group" | "staff_operations",
    ctx: RepositoryContext = {},
  ): Promise<TelegramContextForCohortTypeRecord | null> {
    const client = ctx.tx ?? this.prisma;
    return client.telegramContext.findFirst({
      where: { cohortId, contextType, isActive: true },
      select: { id: true, telegramChatId: true, messageThreadId: true },
    });
  }

  /**
   * Tắt 1 context theo `id` — dùng khi `replace_existing:true` và context cũ
   * nằm ở khoá (chat_id, thread_id) KHÁC khoá mới (nếu trùng khoá thì
   * `upsertTelegramContext` bên dưới tự update-in-place, không cần tắt).
   */
  async deactivateTelegramContext(
    id: bigint,
    ctx: RepositoryContext = {},
  ): Promise<void> {
    const client = ctx.tx ?? this.prisma;
    await client.telegramContext.update({
      where: { id },
      data: { isActive: false },
    });
  }

  /**
   * Upsert theo khoá UNIQUE thật `(telegram_chat_id, message_thread_id)` —
   * PHẢI gọi hàm này (không phải `create` trần) vì đây là cách DUY NHẤT an
   * toàn để "khai báo lại cùng khoá cũ" (vd admin gọi lại đúng chat_id đã có
   * — xem docstring lớp về giới hạn UNIQUE không phải partial). Caller (Service)
   * chịu trách nhiệm đã xác nhận khoá này KHÔNG bị cohort/context_type khác
   * chiếm trước khi gọi (`findTelegramContextByChatThread`).
   *
   * Nhánh `update` CHỈ ghi đè `title` khi `input.title !== null` — bug thật
   * phát hiện qua review_diff Việc 4: gọi lại ĐÚNG khoá cũ (nhánh "khai báo
   * lại, no-op" ở `CohortsService.writeTelegramContext`) mà request không
   * gửi `title` (DTO optional -> `null`) sẽ XOÁ TRẮNG title đang có nếu ghi
   * đè vô điều kiện — trái tinh thần "no-op". Hệ quả chấp nhận được (chưa
   * có route xoá title tường minh, CONTRA-PENDING nếu sau này cần): admin
   * muốn xoá hẳn title phải deactivate + tạo lại, không tự làm được qua
   * update-in-place.
   */
  async upsertTelegramContext(
    input: UpsertCohortTelegramContextInput,
    ctx: RepositoryContext = {},
  ): Promise<void> {
    const client = ctx.tx ?? this.prisma;
    await client.telegramContext.upsert({
      where: {
        telegramChatId_messageThreadId: {
          telegramChatId: input.telegramChatId,
          messageThreadId: input.messageThreadId,
        },
      },
      create: {
        telegramChatId: input.telegramChatId,
        messageThreadId: input.messageThreadId,
        contextType: input.contextType,
        cohortId: input.cohortId,
        title: input.title ?? null,
        isActive: true,
      },
      update: {
        contextType: input.contextType,
        cohortId: input.cohortId,
        isActive: true,
        ...(input.title !== null ? { title: input.title } : {}),
      },
    });
  }

  /** `context_type='cohort_group'` đồng bộ thêm `cohorts.telegram_group_id` cho Web đọc (§0 PLAN — 2 read-model khác mục đích, phải ATOMIC cùng transaction với `upsertTelegramContext`). */
  async updateCohortTelegramGroupId(
    cohortId: bigint,
    telegramChatId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<void> {
    const client = ctx.tx ?? this.prisma;
    await client.cohort.update({
      where: { id: cohortId },
      data: { telegramGroupId: telegramChatId },
    });
  }

  /**
   * R-03 `GET /v1/me/cohorts/:id/sessions` — lịch học của học viên trong một lớp.
   *
   * **Ba thứ cố ý làm trong SQL, không làm ở JS:**
   *
   * 1. **P-STUDENT nằm trong `WHERE`** (§8b.2 nguyên tắc 1): `EXISTS(enrollments ...)`. Fetch
   *    rộng rồi lọc ở application nghĩa là buổi học của lớp người khác ĐÃ rời khỏi database —
   *    chỉ cần một nhánh code quên lọc là rò rỉ. Không có enrollment ⇒ 0 row ⇒ tầng trên trả
   *    404, không bao giờ nới sang scope rộng hơn (nguyên tắc 2).
   * 2. **`INV-RAG-001` đủ BA vế**, không phải hai: ngoài `release_policy <> 'locked'` và
   *    `released_at <= now()`, còn phải khớp `l.curriculum_version_id = c.curriculum_version_id`
   *    (`SPEC-web §8b.4` "Gate release"). Thiếu vế thứ ba thì một buổi trỏ vào bài của PHIÊN BẢN
   *    GIÁO TRÌNH KHÁC vẫn lọt qua — lộ tên bài và link Zoom sai version (review độc lập bắt).
   * 3. **`isReleased` tính bằng `now()` của DATABASE**, không phải `new Date()` của tiến trình
   *    API. Hai đồng hồ lệch nhau là buổi mở sớm/muộn mà không ai truy được lý do.
   * 4. **Phân trang keyset** theo `(session_date, id)` chứ không `OFFSET`: buổi học chèn thêm
   *    giữa chừng (reschedule) sẽ làm `OFFSET` nhảy cóc hoặc lặp buổi. Mốc so sánh lấy TRỰC
   *    TIẾP từ cursor (`{k: session_date, id}`), KHÔNG tra lại row cursor trong DB — buổi đó
   *    có thể đã bị dời lịch hoặc xoá giữa hai trang, lúc ấy phép so sánh trả NULL và các buổi
   *    kế tiếp biến mất im lặng (review độc lập bắt 2026-09-05).
   *
   * Buổi **chưa release VẪN trả về** — SPEC nói rõ: ẩn hẳn thì học viên không biết lịch học
   * của chính mình. `meeting_provider`/`meeting_url`/`meeting_passcode` được CHÍNH câu SQL này che
   * (null khi chưa release HOẶC enrollment `suspended`); `is_released` chỉ theo release nên học
   * viên `suspended` vẫn thấy lịch, deadline, địa điểm và tên bài của buổi đã mở. Tên bài rút gọn
   * `Buổi N` cho buổi chưa release là việc của tầng trên.
   *
   * `meeting_url` = `COALESCE(cs.meeting_url, zr.join_url)` với `zr` là registrant `created` của
   * (buổi, enrollment `e` của CHÍNH học viên này): link nhập tay thắng; buổi Zoom tự động lấy link riêng.
   *
   * **`status` trả ra là trạng thái suy từ thời gian thật** (`effectiveSessionStatus`, `@hnca/shared`): không tiến trình
   * nào đổi `cohort_sessions.status` sang `live`/`completed`, nên `scheduled` mà đã qua giờ kết thúc trả `completed`,
   * đã tới giờ bắt đầu trả `live`. Hai cờ `is_started`/`is_ended` dùng đồng hồ của database như `is_released`;
   * `is_ended` (qua `end_time`) cũng là cổng của recording. `actual_ended_at` không tham gia: cột đó ghi mỗi lượt Zoom
   * `meeting.ended`, kể cả lúc giảng viên vào thử trước giờ hoặc mở lại phòng.
   *
   * **`recording_set_at` (D13, DR §7)** — dựng qua CTE `gate` (cùng kỹ thuật `findStudentSessionDetail`
   * dùng cho R-40, "tính MỘT LẦN, tái dùng bằng tên cột thật của CTE" thay vì lặp lại biểu thức
   * predicate nhiều nơi): field này lộ CÙNG cổng với `recording` của R-40 — đã release + đã kết
   * thúc (`is_ended`, cùng công thức `session_date + duration_minutes <= now()` CỦA DATABASE) +
   * `meeting_recording_id` đã có. Gate nằm NGUYÊN trong `CASE WHEN` của chính câu SQL này, không
   * lọc ở tầng Service sau khi fetch (§8b.2 nguyên tắc 1) — thiếu bất kỳ vế nào cũng phải null,
   * không hé "recording mới" (D8, cửa sổ 7 ngày) sớm hơn lúc học viên thật sự xem được recording.
   */
  async findStudentSessions(
    userId: bigint,
    cohortId: bigint,
    limit: number,
    cursor: { sessionDate: Date; id: bigint } | null,
    ctx: RepositoryContext = {},
  ): Promise<StudentCohortSessionRecord[]> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<
      Array<{
        id: bigint;
        session_date: Date;
        duration_minutes: number;
        status: string;
        is_started: boolean;
        is_ended: boolean;
        is_released: boolean;
        assignment_deadline: Date | null;
        meeting_provider: string | null;
        meeting_url: string | null;
        meeting_passcode: string | null;
        recording_set_at: Date | null;
        location_name: string | null;
        location_address: string | null;
        location_map_url: string | null;
        completion_policy: string;
        delivery_mode: string;
        has_video: boolean;
        has_assignment: boolean;
        has_attendance: boolean;
        has_submission: boolean;
        has_passed_submission: boolean;
        progress_status: string | null;
        video_percent: number;
        lesson_id: bigint;
        lesson_order_index: number;
        lesson_title: string;
      }>
    >`
      WITH gate AS (
        SELECT
          cs.id, cs.session_date, cs.duration_minutes, cs.status,
          cs.assignment_deadline, cs.meeting_provider,
          COALESCE(cs.meeting_url, zr.join_url) AS meeting_url, cs.meeting_passcode,
          cs.meeting_recording_id, cs.recording_set_at,
          cs.location_name, cs.location_address, cs.location_map_url,
          e.id AS enrollment_id, e.status AS enrollment_status,
          l.id AS lesson_id, l.order_index AS lesson_order_index, l.title AS lesson_title,
          l.completion_policy, c.delivery_mode, l.video_id IS NOT NULL AS has_video,
          lp.status AS progress_status, COALESCE(lp.video_percent, 0) AS video_percent,
          (cs.release_policy <> 'locked'
            AND cs.released_at IS NOT NULL
            AND cs.released_at <= now()) AS is_released,
          -- D13: recording_set_at chỉ lộ CÙNG cổng với field recording của R-40
          -- (findStudentSessionDetail) — đã release + đã kết thúc — không phải ngay lúc
          -- release. Tính is_ended CÙNG công thức (session_date + duration_minutes <= now()
          -- CỦA DATABASE), không đọc lại từ record đã fetch trước đó. actual_ended_at không tham gia:
          -- cột đó ghi mỗi lượt Zoom meeting.ended (kể cả giảng viên vào thử trước giờ hay mở lại phòng).
          (cs.session_date + (cs.duration_minutes || ' minutes')::interval <= now()) AS is_ended,
          (cs.session_date <= now()) AS is_started
        FROM lop_hoc.cohort_sessions cs
        JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id
        JOIN lop_hoc.lessons l
          ON l.id = cs.lesson_id
         AND l.curriculum_version_id = c.curriculum_version_id
        JOIN lop_hoc.enrollments e
          ON e.user_id = ${userId}
         AND e.cohort_id = cs.cohort_id
         AND e.status IN ('active', 'completed', 'suspended')
        LEFT JOIN lop_hoc.zoom_registrants zr
          ON zr.cohort_session_id = cs.id
         AND zr.enrollment_id = e.id
         AND zr.status = 'created'
        LEFT JOIN lop_hoc.lesson_progress lp
          ON lp.enrollment_id = e.id AND lp.lesson_id = l.id
        WHERE cs.cohort_id = ${cohortId}
          AND (
            ${cursor?.id ?? null}::bigint IS NULL
            OR (cs.session_date, cs.id)
               > (${cursor?.sessionDate ?? null}::timestamptz, ${cursor?.id ?? null}::bigint)
          )
      )
      SELECT
        gate.id, gate.session_date, gate.duration_minutes, gate.status, gate.is_started, gate.is_ended,
        gate.is_released, gate.assignment_deadline,
        -- meeting_*: chỉ lộ khi buổi đã release VÀ enrollment không suspended (khoá là khoá
        -- thật). is_released trả ra vẫn chỉ theo release — tên bài, lịch, deadline, địa điểm
        -- của học viên suspended không đổi.
        CASE WHEN gate.is_released AND gate.enrollment_status <> 'suspended'
             THEN gate.meeting_provider END AS meeting_provider,
        CASE WHEN gate.is_released AND gate.enrollment_status <> 'suspended'
             THEN gate.meeting_url END AS meeting_url,
        CASE WHEN gate.is_released AND gate.enrollment_status <> 'suspended'
             THEN gate.meeting_passcode END AS meeting_passcode,
        -- Gate NGUYÊN VĂN như field recording của R-40: released + ended + đã có recording
        -- thật — thiếu bất kỳ vế nào cũng phải null, không hé "recording mới" sớm hơn lúc học
        -- viên thật sự xem được nó (Acceptance row T2 counterexample: trả recording_set_at hễ
        -- khác null).
        CASE WHEN gate.is_released AND gate.is_ended AND gate.meeting_recording_id IS NOT NULL
             THEN gate.recording_set_at END AS recording_set_at,
        -- D16: location_* KHÔNG qua cổng release (khác meeting_* ở trên) — học viên phải
        -- biết địa điểm TRƯỚC khi buổi mở để còn sắp xếp đi lại (DR §7 D16 "Hiện ngay khi ghi
        -- danh"). Đọc thẳng từ gate, không bọc CASE WHEN gate.is_released.
        gate.location_name, gate.location_address, gate.location_map_url,
        gate.completion_policy, gate.delivery_mode, gate.has_video,
        EXISTS (SELECT 1 FROM lop_hoc.assignments a WHERE a.lesson_id = gate.lesson_id) AS has_assignment,
        EXISTS (
          SELECT 1 FROM lop_hoc.attendance_records ar
          JOIN lop_hoc.cohort_sessions attended ON attended.id = ar.cohort_session_id
          WHERE ar.enrollment_id = gate.enrollment_id AND attended.cohort_id = ${cohortId}
            AND attended.lesson_id = gate.lesson_id AND ar.status IN ('present', 'late')
        ) AS has_attendance,
        EXISTS (
          SELECT 1 FROM lop_hoc.assignment_submissions s
          JOIN lop_hoc.assignments a ON a.id = s.assignment_id
          WHERE s.enrollment_id = gate.enrollment_id AND a.lesson_id = gate.lesson_id AND s.status <> 'draft'
        ) AS has_submission,
        EXISTS (
          SELECT 1 FROM lop_hoc.assignment_submissions s
          JOIN lop_hoc.assignments a ON a.id = s.assignment_id
          WHERE s.enrollment_id = gate.enrollment_id AND a.lesson_id = gate.lesson_id AND s.status = 'passed'
        ) AS has_passed_submission,
        gate.progress_status, gate.video_percent,
        gate.lesson_id, gate.lesson_order_index, gate.lesson_title
      FROM gate
      ORDER BY gate.session_date ASC, gate.id ASC
      LIMIT ${limit}
    `;

    return rows.map((r) => ({
      id: r.id,
      sessionDate: r.session_date,
      durationMinutes: r.duration_minutes,
      status: effectiveSessionStatus(r.status, { started: r.is_started, ended: r.is_ended }),
      isReleased: r.is_released,
      assignmentDeadline: r.assignment_deadline,
      meetingProvider: r.meeting_provider,
      meetingUrl: r.meeting_url,
      meetingPasscode: r.meeting_passcode,
      recordingSetAt: r.recording_set_at,
      locationName: r.location_name,
      locationAddress: r.location_address,
      locationMapUrl: r.location_map_url,
      lessonProgress: deriveLessonProgress({
        completionPolicy: r.completion_policy,
        deliveryMode: r.delivery_mode,
        hasVideo: r.has_video,
        hasAssignment: r.has_assignment,
        hasAttendance: r.has_attendance,
        hasSubmission: r.has_submission,
        hasPassedSubmission: r.has_passed_submission,
        videoPercent: r.video_percent,
        existingStatus: r.progress_status ?? undefined,
      }),
      lesson: {
        id: r.lesson_id,
        orderIndex: r.lesson_order_index,
        title: r.lesson_title,
      },
    }));
  }

  /**
   * `GET /v1/me/cohort-sessions/:id` (DR-web-hoc-vien-v1 D2, PLAN-web-hoc-vien-A-api Việc 1) —
   * chi tiết MỘT buổi của lớp mình.
   *
   * **Remediation (review độc lập codex sol, `34fba98` CHANGES_REQUESTED — blocking finding):**
   * bản đầu SELECT thẳng `lesson.description`/`video_*`/`meeting_*`/resources/assignment kể cả
   * khi buổi CHƯA release, rồi che ở tầng Service. Đó là VI PHẠM §8b.2 nguyên tắc 1 ("predicate
   * nằm trong WHERE của chính query, không lọc ở tầng application sau khi fetch") — nội dung
   * chưa được phép đọc đã RỜI KHỎI DATABASE, chỉ là không bị SERIALIZE ra response; một nhánh
   * code quên che (hoặc log nguyên object, hoặc thêm field mới quên che) là rò rỉ thật, đúng tinh
   * thần cảnh báo ở §8b.2. Sửa: MỌI cột nội dung (description, video, 4 field meeting_*, TOÀN BỘ
   * resources[] và assignment) giờ được chính CÂU SQL này quyết định có trả hay không — không
   * cột nào trong số đó rời khỏi Postgres khi buổi chưa release.
   *
   * Cùng ba điều cố ý của `findStudentSessions` (đọc docstring hàm đó), áp lại NGUYÊN VĂN cho
   * một session đơn, qua CTE `gate` — tính MỘT LẦN, tái dùng bằng tên cột thật của CTE (không lặp
   * lại biểu thức predicate nhiều nơi trong cùng câu, tránh một bản copy gõ sai):
   *
   * 1. **`EXISTS(enrollments)` theo ĐÚNG `cs.cohort_id`** của session đang xét — không nhận
   *    `cohortId` từ client (§8b.2 nguyên tắc 3), suy ra thẳng từ session.
   *    **Sửa theo D11 (DR §7, Panda DUYỆT 11/09/2026) — HẸP HƠN P-STUDENT của R-03 nhưng RỘNG
   *    HƠN bản trước (blocking finding review tích hợp plan A, đã đóng):** `e.status IN
   *    ('active', 'completed')`. D11 sửa thẳng D2/D3: học viên đã học xong (enrollment
   *    `completed`) vẫn xem lại được buổi và recording của lớp mình — chỉ `suspended` (và mọi
   *    trạng thái khác ngoài `active`/`completed`: `pending`, `withdrawn`, `deferred`,
   *    `transferred`, `refunded`) mới bị chặn. Route này vẫn KHÁC P-STUDENT của R-03 (thêm cả
   *    `suspended`) — D11 nói rõ `suspended` **vẫn** phải `404` ở route này (khoá là khoá thật,
   *    không chỉ ẩn khỏi danh sách). Nộp bài vẫn đòi `active` — D11 không đổi cổng nộp bài
   *    (`SubmissionsService`, ngoài task này). `pending`/`suspended`/mọi trạng thái khác ⇒
   *    `EXISTS` false ⇒ 0 row ⇒ `404 NOT_FOUND`, dù buổi đã release.
   * 2. **`INV-RAG-001`/predicate `SPEC-web §8b.4` B đủ BA vế**: `JOIN lessons l ON l.id =
   *    cs.lesson_id AND l.curriculum_version_id = c.curriculum_version_id` là INNER JOIN — một
   *    session trỏ nhầm version (dữ liệu hỏng) sẽ làm CẢ ROW biến mất (0 row ⇒ `null` ⇒ Service
   *    trả 404), không chỉ ẩn nội dung.
   * 3. **`is_released`/`is_ended` tính bằng `now()` của DATABASE**, không phải `new Date()` tiến
   *    trình API.
   * 4. **`enrollmentCohort` là lớp của CHÍNH ghi danh mở cổng** (JOIN `ec` trong CTE `gate`): lớp chứa
   *    buổi khi ghi danh thường, lớp của ghi danh GỐC khi quyền đi theo lịch học bù — khớp `:cohortId`
   *    trong link trang buổi học bù và ghi danh nhận điểm danh của check-in. Khác `cohortId` (lớp chứa
   *    buổi, dùng cho `has_attendance`).
   *
   * **Resources/assignment chung MỘT predicate với session row, không phải bản đọc riêng ở module
   * khác trỏ thẳng vào `lessonId` (finding thứ hai của review):** `LEFT JOIN ... ON
   * lesson_id = gate.lesson_id AND gate.is_released` — điều kiện JOIN chính là `gate.is_released`,
   * tức CHÍNH kết quả của predicate B đã tính ở CTE `gate` phía trên, không phải một cờ boolean
   * do caller tự truyền vào (điều đó vẫn là "tin caller đã kiểm trước") và không phải một câu SQL
   * thứ hai ở `CurriculumRepository` tính LẠI predicate (dễ lệch nhau — đúng thứ finding gọi là
   * "divergent copy"). Buổi chưa release ⇒ điều kiện JOIN sai ⇒ 0 dòng khớp ⇒ NULL bên phía
   * resource/assignment, y hệt LEFT JOIN không tìm thấy gì. `gate` là một session (1 dòng), nên
   * `LEFT JOIN lesson_resources` (N dòng) và `LEFT JOIN assignments` (0-1 dòng) đều join độc lập
   * vào `gate` (không join vào nhau) ⇒ kết quả là N dòng (N = số resource, tối thiểu 1 dòng ngay
   * cả khi N=0), mỗi dòng lặp lại y hệt field assignment/session — không nhân bản chéo.
   *
   * **`meeting_url`** = `COALESCE(cs.meeting_url, zr.join_url)` với `zr` là registrant `created` của
   * (buổi, ghi danh `e` mở cổng): link nhập tay thắng; buổi Zoom tự động lấy link riêng của chính
   * học viên. Học viên vào bằng lịch học bù (`e` là ghi danh gốc ở lớp khác) không có registrant cho
   * buổi này ⇒ NULL. Vẫn đi qua `CASE WHEN gate.is_released` ở SELECT ngoài.
   *
   * Trả `null` khi 0 row — Service map sang `404 NOT_FOUND`, không phân biệt "session không tồn
   * tại" với "session của lớp/version khác" (§8b.2 nguyên tắc 2).
   */
  async findStudentSessionDetail(
    userId: bigint,
    sessionId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<StudentSessionDetailRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<
      Array<{
        id: bigint;
        cohort_id: bigint;
        enrollment_cohort_id: bigint;
        enrollment_cohort_code: string;
        enrollment_cohort_title: string;
        session_date: Date;
        duration_minutes: number;
        status: string;
        is_started: boolean;
        is_released: boolean;
        is_ended: boolean;
        assignment_deadline: Date | null;
        meeting_provider: string | null;
        meeting_url: string | null;
        meeting_passcode: string | null;
        meeting_recording_id: string | null;
        location_name: string | null;
        location_address: string | null;
        location_map_url: string | null;
        completion_policy: string;
        delivery_mode: string;
        has_video: boolean;
        has_assignment: boolean;
        has_attendance: boolean;
        has_submission: boolean;
        has_passed_submission: boolean;
        progress_status: string | null;
        video_percent: number;
        lesson_id: bigint;
        lesson_order_index: number;
        lesson_title: string;
        lesson_description: string | null;
        lesson_video_provider: string | null;
        lesson_video_id: string | null;
        resource_id: bigint | null;
        resource_title: string | null;
        resource_type: string | null;
        resource_storage_key: string | null;
        resource_external_url: string | null;
        resource_file_size_bytes: bigint | null;
        assignment_id: bigint | null;
        assignment_title: string | null;
        assignment_prompt_markdown: string | null;
        assignment_max_attempts: number | null;
      }>
    >`
      WITH gate AS (
        SELECT
          cs.id, cs.cohort_id, cs.session_date, cs.duration_minutes, cs.status,
          ${EFFECTIVE_ASSIGNMENT_DEADLINE_SQL} AS assignment_deadline,
          cs.meeting_provider, COALESCE(cs.meeting_url, zr.join_url) AS meeting_url, cs.meeting_passcode,
          cs.meeting_recording_id,
          cs.location_name, cs.location_address, cs.location_map_url,
          e.id AS enrollment_id, e.via_hoc_bu,
          ec.id AS enrollment_cohort_id, ec.code AS enrollment_cohort_code,
          ec.title AS enrollment_cohort_title,
          l.id AS lesson_id, l.order_index AS lesson_order_index, l.title AS lesson_title,
          l.description AS lesson_description, l.video_provider AS lesson_video_provider,
          l.video_id AS lesson_video_id,
          l.completion_policy, c.delivery_mode, l.video_id IS NOT NULL AS has_video,
          lp.status AS progress_status, COALESCE(lp.video_percent, 0) AS video_percent,
          (cs.release_policy <> 'locked'
            AND cs.released_at IS NOT NULL
            AND cs.released_at <= now()) AS is_released,
          -- end_time là dẫn xuất (session_date + duration_minutes), so với now() CỦA DATABASE
          -- — cùng lý do is_released không dùng đồng hồ tiến trình API (docstring hàm). Một cờ cho cả
          -- status hiển thị lẫn cổng recording; actual_ended_at không tham gia (xem findStudentSessions).
          (cs.session_date + (cs.duration_minutes || ' minutes')::interval <= now()) AS is_ended,
          (cs.session_date <= now()) AS is_started
        FROM lop_hoc.cohort_sessions cs
        JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id
        JOIN lop_hoc.lessons l
          ON l.id = cs.lesson_id
         AND l.curriculum_version_id = c.curriculum_version_id
        -- D15 (Plan C task 3): JOIN THẬT (không còn EXISTS) — cần e.activated_at của CHÍNH
        -- enrollment này để EFFECTIVE_ASSIGNMENT_DEADLINE_SQL tính hạn riêng cho lớp
        -- self_paced. UNIQUE(user_id, cohort_id) (migration 003) đảm bảo JOIN này khớp TỐI
        -- ĐA một dòng — cùng ngữ nghĩa P-STUDENT hẹp của route này (D11: chỉ active/completed,
        -- KHÔNG suspended — khác P-STUDENT của R-03/R-05) như bản EXISTS cũ, không nới quyền.
        JOIN LATERAL (
          (SELECT own.id, own.activated_at, own.cohort_id, false AS via_hoc_bu
             FROM lop_hoc.enrollments own
            WHERE own.cohort_id = cs.cohort_id AND own.user_id = ${userId}
              AND own.status IN ('active', 'completed'))
          UNION ALL
          -- Học bù: một dòng da_xep trỏ đúng buổi này, gắn với ghi danh GỐC của chính học viên.
          -- Có lịch học bù thì quyền đi theo lịch đó, kể cả khi học viên ghi danh lớp chứa buổi sau khi đã xếp.
          (SELECT origin.id, origin.activated_at, origin.cohort_id, true AS via_hoc_bu
             FROM lop_hoc.hoc_bu hb
             JOIN lop_hoc.enrollments origin ON origin.id = hb.enrollment_id
            WHERE hb.buoi_bu_id = cs.id AND hb.trang_thai = 'da_xep' AND cs.status <> 'cancelled'
              AND origin.user_id = ${userId} AND origin.status IN ('active', 'completed'))
          ORDER BY via_hoc_bu DESC
          LIMIT 1
        ) e ON true
        -- Lớp của CHÍNH ghi danh vừa mở cổng: lớp chứa buổi khi ghi danh thường, lớp GỐC khi đi theo
        -- lịch học bù. Lấy ở đây để không phải hỏi thêm câu thứ hai, và không nhận cohort id từ client.
        JOIN lop_hoc.cohorts ec ON ec.id = e.cohort_id
        -- Link riêng của Zoom tự động: registrant của CHÍNH ghi danh e cho buổi này. Ghi danh gốc
        -- của lịch học bù thuộc lớp khác không có registrant của buổi này ⇒ NULL.
        LEFT JOIN lop_hoc.zoom_registrants zr
          ON zr.cohort_session_id = cs.id
         AND zr.enrollment_id = e.id
         AND zr.status = 'created'
        LEFT JOIN lop_hoc.lesson_progress lp
          ON lp.enrollment_id = e.id AND lp.lesson_id = l.id
        WHERE cs.id = ${sessionId}
      )
      SELECT
        gate.id, gate.cohort_id, gate.session_date, gate.duration_minutes, gate.status,
        gate.is_started,
        gate.enrollment_cohort_id, gate.enrollment_cohort_code, gate.enrollment_cohort_title,
        gate.is_released, gate.is_ended, gate.assignment_deadline,
        CASE WHEN gate.is_released THEN gate.meeting_provider END AS meeting_provider,
        CASE WHEN gate.is_released THEN gate.meeting_url END AS meeting_url,
        CASE WHEN gate.is_released THEN gate.meeting_passcode END AS meeting_passcode,
        -- recording đòi thêm vế is_ended (D2: chỉ hiện SAU khi buổi kết thúc) — gate NGAY tại
        -- đây, không để Service tự nhớ kiểm is_ended lần nữa trên một giá trị đã rời DB.
        CASE WHEN gate.is_released AND gate.is_ended THEN gate.meeting_recording_id END
          AS meeting_recording_id,
        -- D16: KHÔNG qua cổng release (khác bốn field meeting_*/recording ngay trên) — học
        -- viên cần biết địa điểm TRƯỚC khi buổi mở để sắp xếp đi lại (DR §7 D16).
        gate.location_name, gate.location_address, gate.location_map_url,
        gate.completion_policy, gate.delivery_mode, gate.has_video,
        EXISTS (SELECT 1 FROM lop_hoc.assignments a_signal WHERE a_signal.lesson_id = gate.lesson_id) AS has_assignment,
        EXISTS (
          SELECT 1 FROM lop_hoc.attendance_records ar
          JOIN lop_hoc.cohort_sessions attended ON attended.id = ar.cohort_session_id
          WHERE ar.enrollment_id = gate.enrollment_id AND attended.cohort_id = gate.cohort_id
            AND attended.lesson_id = gate.lesson_id AND ar.status IN ('present', 'late')
        ) AS has_attendance,
        EXISTS (
          SELECT 1 FROM lop_hoc.assignment_submissions s
          JOIN lop_hoc.assignments a_signal ON a_signal.id = s.assignment_id
          WHERE s.enrollment_id = gate.enrollment_id AND a_signal.lesson_id = gate.lesson_id AND s.status <> 'draft'
        ) AS has_submission,
        EXISTS (
          SELECT 1 FROM lop_hoc.assignment_submissions s
          JOIN lop_hoc.assignments a_signal ON a_signal.id = s.assignment_id
          WHERE s.enrollment_id = gate.enrollment_id AND a_signal.lesson_id = gate.lesson_id AND s.status = 'passed'
        ) AS has_passed_submission,
        gate.progress_status, gate.video_percent,
        gate.lesson_id, gate.lesson_order_index, gate.lesson_title,
        CASE WHEN gate.is_released THEN gate.lesson_description END AS lesson_description,
        CASE WHEN gate.is_released THEN gate.lesson_video_provider END AS lesson_video_provider,
        CASE WHEN gate.is_released THEN gate.lesson_video_id END AS lesson_video_id,
        r.id AS resource_id, r.title AS resource_title, r.resource_type AS resource_type,
        r.storage_key AS resource_storage_key, r.external_url AS resource_external_url,
        r.file_size_bytes AS resource_file_size_bytes,
        a.id AS assignment_id, a.title AS assignment_title,
        a.prompt_markdown AS assignment_prompt_markdown, a.max_attempts AS assignment_max_attempts
      FROM gate
      LEFT JOIN lop_hoc.lesson_resources r ON r.lesson_id = gate.lesson_id AND gate.is_released
      -- Học bù chỉ để điểm danh: bài tập nộp ở lớp gốc, nên không hiện đề của lớp sau.
      LEFT JOIN lop_hoc.assignments a ON a.lesson_id = gate.lesson_id AND gate.is_released AND NOT gate.via_hoc_bu
      ORDER BY r.id ASC NULLS LAST
    `;
    if (rows.length === 0) return null;
    const first = rows[0];
    if (!first) return null;

    const resources: LessonResourceRecord[] = rows
      .filter(
        (
          r,
        ): r is typeof r & {
          resource_id: bigint;
          resource_title: string;
          resource_type: string;
        } => r.resource_id !== null && r.resource_title !== null && r.resource_type !== null,
      )
      .map((r) => ({
        id: r.resource_id,
        title: r.resource_title,
        resourceType: r.resource_type,
        storageKey: r.resource_storage_key,
        externalUrl: r.resource_external_url,
        fileSizeBytes: r.resource_file_size_bytes,
      }));

    const assignment: AssignmentSummaryRecord | null =
      first.assignment_id !== null &&
      first.assignment_title !== null &&
      first.assignment_prompt_markdown !== null &&
      first.assignment_max_attempts !== null
        ? {
            id: first.assignment_id,
            title: first.assignment_title,
            promptMarkdown: first.assignment_prompt_markdown,
            maxAttempts: first.assignment_max_attempts,
          }
        : null;

    return {
      id: first.id,
      cohortId: first.cohort_id,
      enrollmentCohort: {
        id: first.enrollment_cohort_id,
        code: first.enrollment_cohort_code,
        title: first.enrollment_cohort_title,
      },
      sessionDate: first.session_date,
      durationMinutes: first.duration_minutes,
      status: effectiveSessionStatus(first.status, { started: first.is_started, ended: first.is_ended }),
      isReleased: first.is_released,
      isEnded: first.is_ended,
      assignmentDeadline: first.assignment_deadline,
      meetingProvider: first.meeting_provider,
      meetingUrl: first.meeting_url,
      meetingPasscode: first.meeting_passcode,
      meetingRecordingId: first.meeting_recording_id,
      locationName: first.location_name,
      locationAddress: first.location_address,
      locationMapUrl: first.location_map_url,
      lessonProgress: deriveLessonProgress({
        completionPolicy: first.completion_policy,
        deliveryMode: first.delivery_mode,
        hasVideo: first.has_video,
        hasAssignment: first.has_assignment,
        hasAttendance: first.has_attendance,
        hasSubmission: first.has_submission,
        hasPassedSubmission: first.has_passed_submission,
        videoPercent: first.video_percent,
        existingStatus: first.progress_status ?? undefined,
      }),
      lesson: {
        id: first.lesson_id,
        orderIndex: first.lesson_order_index,
        title: first.lesson_title,
        description: first.lesson_description,
        videoProvider: first.lesson_video_provider,
        videoId: first.lesson_video_id,
      },
      resources,
      assignment,
    };
  }
}
