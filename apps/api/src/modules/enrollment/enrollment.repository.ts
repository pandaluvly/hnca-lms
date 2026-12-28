import { Injectable } from "@nestjs/common";
import { effectiveCohortStatus } from "@hnca/shared";
import { PrismaService } from "../../common/database/prisma.service";
import type { RepositoryContext } from "../../common/database/base.repository";
import type {
  ActiveEnrollmentCohortRecord,
  ActiveKnowledgeScopeRecord,
  AssignableStudentRecord,
  CreatedEnrollmentRecord,
  CreateEnrollmentDeferralInput,
  CreateEnrollmentRowInput,
  EnrollmentStatus,
  EnrollmentWithContextRecord,
  ManualLessonProgressTargetRecord,
  LessonVideoProgressTargetRecord,
  LockedCohortRecord,
  LockedEnrollmentRecord,
  MyEnrollmentRecord,
  ReopenedEnrollmentRecord,
  StudentProgressRecord,
} from "./enrollment.types";

/**
 * Physical writer của `lop_hoc.enrollments` (chỉ nhánh `hnca-api` — Worker
 * chỉ tạo `pending -> active` sau payment, KHÔNG defer/refund/withdraw, xem
 * comment DDL migration 003 dòng 118-121) và `enrollment_deferrals` là
 * `hnca-api`, logical consumer `EnrollmentModule` (§4, §12). B9 chỉ chạm 2
 * bảng này — không có command nào cho `attendance_records`/`lesson_progress`/
 * `enrollment_credit_mappings` được freeze ở `§14`. Field allowlist tường
 * minh mọi query — không `SELECT *`.
 */
@Injectable()
export class EnrollmentRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Dùng cho cả `refund` và `defer` — cần `cohorts.course_id` (INV-009,
   * refund) và `session3Date` (REF-01 window, defer eligibility) trong MỘT
   * query, join qua quan hệ Prisma. Xem docstring
   * `EnrollmentWithContextRecord` cho lưu ý CONTRA-PENDING về Read-only
   * Dependencies.
   */
  /**
   * INV-006 — ĐIỂM SERIALIZE DUY NHẤT chống tuyển vượt chỗ. `SELECT ... FOR
   * UPDATE` row cohort, và phải gọi TRƯỚC mọi lời đếm sĩ số.
   *
   * Vì sao thứ tự này là bắt buộc (§8 nói thẳng, và migration 003 ghi lại
   * ngay trên cột `capacity`): đếm-rồi-khoá thì hai request đồng thời cùng
   * đọc "còn 1 chỗ" rồi cùng ghi ⇒ lớp vượt sĩ số, và KHÔNG CÓ GÌ ĐỎ vì mỗi
   * INSERT lẻ đều hợp lệ. Khoá trước thì request thứ hai phải CHỜ, và khi
   * chạy tiếp nó đếm lại trên dữ liệu đã có bản ghi của request thứ nhất.
   *
   * Prisma không diễn đạt được `FOR UPDATE` ⇒ `$queryRaw` (cùng tiền lệ
   * `CommercialRepository.lockOrderForUpdate`, `UsersRepository.lockLinkTokenByHash`).
   */
  async lockCohortForUpdate(
    cohortId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<LockedCohortRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<
      Array<{ id: bigint; status: string; capacity: number }>
    >`
      SELECT id, status, capacity
      FROM lop_hoc.cohorts
      WHERE id = ${cohortId}
      FOR UPDATE
    `;
    const row = rows[0];
    if (!row) return null;
    return { id: row.id, status: row.status, capacity: row.capacity };
  }

  async cohortHasZaloGroupInviteUrl(
    cohortId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<boolean> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ has_link: boolean }>>`
      SELECT zalo_group_invite_url IS NOT NULL AS has_link
      FROM lop_hoc.cohorts
      WHERE id = ${cohortId}
    `;
    return rows[0]?.has_link === true;
  }

  /**
   * Vế trái của bất đẳng thức INV-006, MỘT query cho cả hai số hạng:
   *
   *   COUNT(Seat-Consuming Enrollment) + COUNT(Active Reservation) <= capacity
   *
   * với, nguyên văn §4:
   *   Seat-Consuming Enrollment := enrollments WHERE cohort_id = ?
   *                                AND status IN ('active', 'suspended')
   *   Active Reservation        := orders WHERE cohort_id = ?
   *                                AND status IN ('pending_payment','partially_paid')
   *                                AND reserved_until > now()
   *
   * BỎ VẾ `orders` là chỗ hỏng âm thầm nguy hiểm nhất: khi `POST /v1/orders`
   * đi vào hoạt động, người đang giữ chỗ chờ thanh toán sẽ vô hình với đường
   * admin tạo tay, và lớp vượt chỗ đúng vào lúc bán được hàng. `reserved_until
   * > now()` dùng `now()` của DB, không phải `new Date()` của app — hai đồng
   * hồ lệch nhau thì biên "hết hạn giữ chỗ" tính sai.
   */
  async countConsumedSeats(
    cohortId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<number> {
    return (await this.countConsumedSeatsByCohort([cohortId], ctx)).get(cohortId) ?? 0;
  }

  /**
   * Định nghĩa DUY NHẤT của vế trái INV-006 (xem `countConsumedSeats`), cho nhiều lớp trong MỘT
   * query. Lớp không có trong `cohortIds` không có trong Map; lớp có mà chưa ai chiếm chỗ là 0.
   */
  async countConsumedSeatsByCohort(
    cohortIds: bigint[],
    ctx: RepositoryContext = {},
  ): Promise<Map<bigint, number>> {
    if (cohortIds.length === 0) return new Map();
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ cohort_id: bigint; consumed: bigint }>>`
      SELECT c.id AS cohort_id, (
        (SELECT count(*) FROM lop_hoc.enrollments
          WHERE cohort_id = c.id
            AND status IN ('active', 'suspended'))
        +
        (SELECT count(*) FROM dang_ky.orders
          WHERE cohort_id = c.id
            AND status IN ('pending_payment', 'partially_paid')
            AND reserved_until > now())
      ) AS consumed
      FROM unnest(${cohortIds}::bigint[]) AS c(id)
    `;
    return new Map(rows.map((r) => [r.cohort_id, Number(r.consumed)]));
  }

  async createEnrollment(
    input: CreateEnrollmentRowInput,
    ctx: RepositoryContext = {},
  ): Promise<CreatedEnrollmentRecord> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.enrollment.create({
      data: {
        userId: input.userId,
        cohortId: input.cohortId,
        status: input.status,
        dongYNhanTin: input.dongYNhanTin,
        activatedAt: input.activatedAt,
      },
      select: {
        id: true,
        userId: true,
        cohortId: true,
        status: true,
        enrolledAt: true,
        activatedAt: true,
      },
    });
    return { ...row, status: row.status as EnrollmentStatus };
  }

  /**
   * Người dùng có role `student` (đọc `he_thong.nguoi_dung` + `user_roles`, không ghi). Không có
   * dòng hoặc không phải học viên đều trả `null` — người gọi không phân biệt hai ca.
   */
  async findAssignableStudent(
    userId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<AssignableStudentRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ id: bigint; email: string; sdt: string | null }>>`
      SELECT u.id, u.email, u.sdt
        FROM he_thong.nguoi_dung u
       WHERE u.id = ${userId}
         AND EXISTS (SELECT 1 FROM he_thong.user_roles r WHERE r.user_id = u.id AND r.role = 'student')
    `;
    return rows[0] ?? null;
  }

  /** Ghi danh của (user, cohort) nếu có, khoá dòng đó tới hết transaction. */
  async findEnrollmentForUpdate(
    userId: bigint,
    cohortId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<LockedEnrollmentRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ id: bigint; status: string }>>`
      SELECT id, status
        FROM lop_hoc.enrollments
       WHERE user_id = ${userId} AND cohort_id = ${cohortId}
       FOR UPDATE
    `;
    const row = rows[0];
    if (!row) return null;
    return { id: row.id, status: row.status as EnrollmentStatus };
  }

  /**
   * Mở lại một ghi danh về `active`: MỘT `UPDATE ... WHERE id AND status = <trạng thái đã đọc>`,
   * `RETURNING` rỗng (`null`) khi trạng thái đã đổi giữa hai lệnh. Giữ `enrolled_at` và
   * `dong_y_nhan_tin`; đặt `activated_at` mới để CHECK `active ⇒ activated_at NOT NULL` luôn đúng.
   */
  async reopenEnrollmentCas(
    id: bigint,
    fromStatus: EnrollmentStatus,
    ctx: RepositoryContext = {},
  ): Promise<ReopenedEnrollmentRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<
      Array<{ id: bigint; user_id: bigint; cohort_id: bigint; status: string; activated_at: Date }>
    >`
      UPDATE lop_hoc.enrollments
         SET status = 'active', activated_at = now()
       WHERE id = ${id} AND status = ${fromStatus}
      RETURNING id, user_id, cohort_id, status, activated_at
    `;
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      userId: row.user_id,
      cohortId: row.cohort_id,
      status: row.status as EnrollmentStatus,
      activatedAt: row.activated_at,
    };
  }

  async findEnrollmentWithContext(
    id: bigint,
    ctx: RepositoryContext = {},
  ): Promise<EnrollmentWithContextRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.enrollment.findUnique({
      where: { id },
      select: {
        id: true,
        userId: true,
        cohortId: true,
        orderId: true,
        status: true,
        cohort: {
          select: {
            courseId: true,
            sessions: {
              where: { lesson: { orderIndex: 3 } },
              select: { sessionDate: true },
              take: 1,
            },
          },
        },
      },
    });
    if (!row) return null;
    return {
      id: row.id,
      userId: row.userId,
      cohortId: row.cohortId,
      orderId: row.orderId,
      status: row.status as EnrollmentStatus,
      courseId: row.cohort.courseId,
      session3Date: row.cohort.sessions[0]?.sessionDate ?? null,
    };
  }

  /**
   * INV-010 backstop (partial unique `uq_deferral_one_active_per_enrollment`
   * — `WHERE status IN ('active','redeemed')`, migration 003 dòng 191-194).
   * Check chủ động trước INSERT để trả đúng `DEFERRAL_ALREADY_USED` thay vì
   * lộ lỗi constraint thô; unique index vẫn là backstop cuối cho race.
   */
  async findActiveOrRedeemedDeferral(
    enrollmentId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<boolean> {
    const client = ctx.tx ?? this.prisma;
    const existing = await client.enrollmentDeferral.findFirst({
      where: {
        fromEnrollmentId: enrollmentId,
        status: { in: ["active", "redeemed"] },
      },
      select: { id: true },
    });
    return existing !== null;
  }

  async createDeferral(
    input: CreateEnrollmentDeferralInput,
    ctx: RepositoryContext = {},
  ): Promise<{ id: bigint }> {
    const client = ctx.tx ?? this.prisma;
    return client.enrollmentDeferral.create({
      data: {
        fromEnrollmentId: input.fromEnrollmentId,
        reason: input.reason,
        expiresAt: input.expiresAt,
        approvedBy: input.approvedBy,
        status: "active",
      },
      select: { id: true },
    });
  }

  /** CAS `UPDATE enrollments SET status='refunded' WHERE status <> 'refunded'`. */
  async updateStatusRefundedCas(
    id: bigint,
    ctx: RepositoryContext = {},
  ): Promise<number> {
    const client = ctx.tx ?? this.prisma;
    const result = await client.enrollment.updateMany({
      where: { id, status: { not: "refunded" } },
      data: { status: "refunded" },
    });
    return result.count;
  }

  /** CAS `UPDATE enrollments SET status='deferred' WHERE status='active'` (§14: precondition "Enrollment active"). */
  async updateStatusDeferredCas(
    id: bigint,
    ctx: RepositoryContext = {},
  ): Promise<number> {
    const client = ctx.tx ?? this.prisma;
    const result = await client.enrollment.updateMany({
      where: { id, status: "active" },
      data: { status: "deferred" },
    });
    return result.count;
  }

  /**
   * D15 "Khoá có sẵn" — `POST /v1/enrollments/:id/suspend`. MỘT `UPDATE ... WHERE id AND
   * status = 'active'` nguyên tử qua `RETURNING` (cùng pattern `CohortsRepository
   * .releaseSessionCas`), KHÔNG phải read-rồi-ghi hai câu: nguồn sai (đã `suspended`, hay bất kỳ
   * trạng thái nào khác `active`) làm `WHERE` không khớp, `RETURNING` rỗng, `null` — Service phân
   * biệt 404/409 bằng `findEnrollmentStatusById` SAU khi CAS thất bại, không suy đoán từ giá trị
   * đọc trước đó (đã có thể bị request khác đổi giữa hai lần đọc).
   */
  async suspendEnrollmentCas(
    id: bigint,
    ctx: RepositoryContext = {},
  ): Promise<{ id: bigint; status: EnrollmentStatus } | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ id: bigint; status: string }>>`
      UPDATE lop_hoc.enrollments
      SET status = 'suspended'
      WHERE id = ${id} AND status = 'active'
      RETURNING id, status
    `;
    const row = rows[0];
    if (!row) return null;
    return { id: row.id, status: row.status as EnrollmentStatus };
  }

  /** Nghịch đảo `suspendEnrollmentCas` — nguồn PHẢI là `suspended`. */
  async reactivateEnrollmentCas(
    id: bigint,
    ctx: RepositoryContext = {},
  ): Promise<{ id: bigint; status: EnrollmentStatus } | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ id: bigint; status: string }>>`
      UPDATE lop_hoc.enrollments
      SET status = 'active'
      WHERE id = ${id} AND status = 'suspended'
      RETURNING id, status
    `;
    const row = rows[0];
    if (!row) return null;
    return { id: row.id, status: row.status as EnrollmentStatus };
  }

  /**
   * `POST /v1/enrollments/:id/withdraw` — đọc `status`/`user_id`/`cohort_id` và khoá dòng ghi danh
   * (`FOR UPDATE`) để `before_state` của audit và payload outbox khớp đúng dòng sẽ bị CAS.
   * Không lọc `status` trong `WHERE`: dòng phải bị khoá dù đang ở trạng thái nguồn nào.
   */
  async lockEnrollmentForWithdraw(
    id: bigint,
    ctx: RepositoryContext = {},
  ): Promise<{ id: bigint; userId: bigint; cohortId: bigint; status: EnrollmentStatus } | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<
      Array<{ id: bigint; user_id: bigint; cohort_id: bigint; status: string }>
    >`
      SELECT id, user_id, cohort_id, status
      FROM lop_hoc.enrollments
      WHERE id = ${id}
      FOR UPDATE
    `;
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      userId: row.user_id,
      cohortId: row.cohort_id,
      status: row.status as EnrollmentStatus,
    };
  }

  /**
   * `POST /v1/enrollments/:id/withdraw` — nguồn `active` hoặc `suspended`; trạng thái khác làm
   * `WHERE` không khớp và trả `null`.
   */
  async withdrawEnrollmentCas(
    id: bigint,
    ctx: RepositoryContext = {},
  ): Promise<{ id: bigint; status: EnrollmentStatus } | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ id: bigint; status: string }>>`
      UPDATE lop_hoc.enrollments
      SET status = 'withdrawn'
      WHERE id = ${id} AND status IN ('active', 'suspended')
      RETURNING id, status
    `;
    const row = rows[0];
    if (!row) return null;
    return { id: row.id, status: row.status as EnrollmentStatus };
  }

  /**
   * Existence + trạng thái hiện tại — CHỈ dùng để phân loại lỗi (404 "không tồn tại" vs 409
   * "sai trạng thái nguồn") sau khi `suspendEnrollmentCas`/`reactivateEnrollmentCas` thất bại,
   * cùng pattern `CohortsRepository.findSessionById` cho `CohortsService.releaseSession`.
   */
  async findEnrollmentStatusById(
    id: bigint,
    ctx: RepositoryContext = {},
  ): Promise<{ id: bigint; status: EnrollmentStatus } | null> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.enrollment.findUnique({
      where: { id },
      select: { id: true, status: true },
    });
    if (!row) return null;
    return { id: row.id, status: row.status as EnrollmentStatus };
  }

  /**
   * B12 (`BotGatewayModule`, API-BOT-06 join-authorize) — thêm theo cùng
   * pattern "Facade tối thiểu theo nhu cầu" B9/B10 đã dùng cho
   * `CommercialModule`/`StorageModule` (§3.2 Exported Application Facade).
   * `BotGatewayModule` không được đọc trực tiếp `enrollments` (§12
   * "Read-only Dependencies: All Domain Facades").
   *
   * `SELECT ... FOR UPDATE` (KHÔNG `findFirst` thường) — §18 Row-Lock
   * Matrix đóng băng "Telegram Join Authorize" PHẢI lock
   * `lop_hoc.enrollments` (bug thật phát hiện qua review_diff B12 lượt 3:
   * `findFirst` không giữ lock nào, quyết định approve/decline dựa trên
   * snapshot có thể bị một transaction khác đổi status ngay sau đó —
   * refund/defer/withdraw đồng thời — mà transaction này không hề biết,
   * ghi quyết định "approve" đã stale vào `telegram_join_requests`).
   * Refund/Defer trong file này dùng CAS `updateMany` (khóa NGẦM qua chính
   * câu UPDATE) vì chúng CÓ ghi `enrollments`; route này KHÔNG ghi
   * `enrollments` — không có UPDATE nào để khóa ngầm, nên phải tự
   * `FOR UPDATE` tường minh, cùng pattern `CommercialRepository
   * .lockOrderForUpdate`.
   */
  /**
   * `WHERE` KHÔNG lọc `status = 'active'` — bug thật phát hiện qua
   * review_diff B12 lượt 6: lọc theo status trong `WHERE` khiến `FOR UPDATE`
   * chỉ khóa row KHI nó đã active tại thời điểm SELECT; nếu enrollment đang
   * `pending`, row đó KHÔNG khớp `WHERE` nên KHÔNG bị khóa — một transaction
   * khác (vd payment webhook chuyển `pending -> active`) có thể commit xen
   * giữa, khiến quyết định "NO_ACTIVE_ENROLLMENT" của transaction này dựa
   * trên snapshot đã cũ (TOCTOU). `UNIQUE(user_id, cohort_id)` (migration
   * 003 dòng 105, INV-007) đảm bảo TỐI ĐA 1 row cho cặp này — khóa đúng
   * row đó bất kể status hiện tại, rồi mới kiểm `status === 'active'` ở
   * tầng ứng dụng, khớp đúng tinh thần §18 Row-Lock Matrix ("Telegram Join
   * Authorize" phải lock `lop_hoc.enrollments`, không giới hạn trạng thái).
   */
  async hasActiveEnrollment(
    userId: bigint,
    cohortId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<boolean> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ status: string }>>`
      SELECT status
      FROM lop_hoc.enrollments
      WHERE user_id = ${userId} AND cohort_id = ${cohortId}
      FOR UPDATE
    `;
    return rows[0]?.status === "active";
  }

  /**
   * B13 (`BotGatewayModule`, API-BOT-01 `allowed_contexts` assembly) — chỉ
   * đọc để LẮP response, không phải invariant check quyết định ghi gì
   * (khác `hasActiveEnrollment` ở trên) — nên KHÔNG cần `FOR UPDATE`, dùng
   * `findMany` thường qua Prisma relation lấy luôn `cohorts.code`.
   */
  async findActiveEnrollmentCohorts(
    userId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<ActiveEnrollmentCohortRecord[]> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.enrollment.findMany({
      where: { userId, status: "active" },
      select: { cohortId: true, cohort: { select: { code: true } } },
    });
    return rows.map((row) => ({
      cohortId: row.cohortId,
      cohortCode: row.cohort.code,
    }));
  }

  /**
   * Phạm vi tài liệu Bé Thông của học viên: mọi lớp đang ghi danh `active` kèm khoá của lớp
   * (`.ai/DC-be-thong-tai-lieu-khoa-lop.md` H2). Ghi danh ở trạng thái khác không cho phạm vi nào.
   */
  async findActiveKnowledgeScopes(
    userId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<ActiveKnowledgeScopeRecord[]> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.enrollment.findMany({
      where: { userId, status: "active" },
      select: {
        cohortId: true,
        cohort: { select: { code: true, curriculumVersion: { select: { courseId: true } } } },
      },
    });
    return rows.map((row) => ({
      cohortId: row.cohortId,
      cohortCode: row.cohort.code,
      courseId: row.cohort.curriculumVersion.courseId,
    }));
  }

  /**
   * Resolve enrollment web-readable ĐÚNG cohort mà trang học viên đang xem.
   *
   * Tách `isReleased` khỏi predicate entitlement để Service trả đúng hai lỗi contract:
   * lesson không nằm trong version/lớp của actor là 404, còn lesson hợp lệ nhưng chưa mở là 409.
   */
  async findLessonVideoProgressTarget(
    userId: bigint,
    cohortId: bigint,
    lessonId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<LessonVideoProgressTargetRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ enrollment_id: bigint; is_released: boolean }>>`
      SELECT
        e.id AS enrollment_id,
        EXISTS (
          SELECT 1
          FROM lop_hoc.cohort_sessions cs
          WHERE cs.cohort_id = e.cohort_id
            AND cs.lesson_id = l.id
            AND cs.release_policy <> 'locked'
            AND cs.released_at IS NOT NULL
            AND cs.released_at <= now()
        ) AS is_released
      FROM lop_hoc.enrollments e
      JOIN lop_hoc.cohorts c ON c.id = e.cohort_id
      JOIN lop_hoc.lessons l
        ON l.id = ${lessonId}
       AND l.curriculum_version_id = c.curriculum_version_id
      WHERE e.user_id = ${userId}
        AND e.cohort_id = ${cohortId}
        AND e.status IN ('active', 'completed')
      ORDER BY e.id DESC
      LIMIT 1
    `;
    const row = rows[0];
    return row ? { enrollmentId: row.enrollment_id, isReleased: row.is_released } : null;
  }

  /** Resolve an exact enrollment and lesson in its cohort version for staff manual completion. */
  async findManualLessonProgressTarget(
    cohortId: bigint,
    lessonId: bigint,
    enrollmentId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<ManualLessonProgressTargetRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{
      enrollment_id: bigint;
      is_released: boolean;
      completion_policy: string;
    }>>`
      SELECT
        e.id AS enrollment_id,
        l.completion_policy,
        EXISTS (
          SELECT 1
          FROM lop_hoc.cohort_sessions cs
          WHERE cs.cohort_id = e.cohort_id
            AND cs.lesson_id = l.id
            AND cs.release_policy <> 'locked'
            AND cs.released_at IS NOT NULL
            AND cs.released_at <= now()
        ) AS is_released
      FROM lop_hoc.enrollments e
      JOIN lop_hoc.cohorts c ON c.id = e.cohort_id
      JOIN lop_hoc.lessons l
        ON l.id = ${lessonId}
       AND l.curriculum_version_id = c.curriculum_version_id
      WHERE e.id = ${enrollmentId}
        AND e.cohort_id = ${cohortId}
        AND e.status IN ('active', 'completed')
      LIMIT 1
    `;
    const row = rows[0];
    return row
      ? {
          enrollmentId: row.enrollment_id,
          isReleased: row.is_released,
          completionPolicy: row.completion_policy,
        }
      : null;
  }

  /** Direct staff entitlement check kept inside the write transaction as defense in depth. */
  async isTrainerAssignedToCohort(
    cohortId: bigint,
    trainerId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<boolean> {
    const client = ctx.tx ?? this.prisma;
    const count = await client.trainerAssignment.count({
      where: { cohortId, trainerId },
    });
    return count > 0;
  }

  /** Persist the manual completion signal without moving its original completion timestamp. */
  async markManualLessonCompleted(
    enrollmentId: bigint,
    lessonId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<Date> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ completed_at: Date }>>`
      INSERT INTO lop_hoc.lesson_progress (
        enrollment_id,
        lesson_id,
        status,
        completed_at,
        last_accessed_at
      )
      VALUES (${enrollmentId}, ${lessonId}, 'completed', now(), now())
      ON CONFLICT (enrollment_id, lesson_id) DO UPDATE
      SET status = 'completed',
          completed_at = COALESCE(lop_hoc.lesson_progress.completed_at, now()),
          last_accessed_at = now()
      RETURNING completed_at
    `;
    const row = rows[0];
    if (!row) throw new Error("manual lesson progress row missing after upsert");
    return row.completed_at;
  }

  /** Upsert player telemetry monotonically; a seek backward never erases prior progress. */
  async recordLessonVideoProgress(
    enrollmentId: bigint,
    lessonId: bigint,
    videoPositionSec: number,
    videoPercent: number,
    ctx: RepositoryContext = {},
  ): Promise<number> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ video_percent: number }>>`
      INSERT INTO lop_hoc.lesson_progress (
        enrollment_id,
        lesson_id,
        video_position_sec,
        video_percent,
        last_accessed_at
      )
      VALUES (${enrollmentId}, ${lessonId}, ${videoPositionSec}, ${videoPercent}, now())
      ON CONFLICT (enrollment_id, lesson_id) DO UPDATE
      SET video_position_sec = GREATEST(
            lop_hoc.lesson_progress.video_position_sec,
            EXCLUDED.video_position_sec
          ),
          video_percent = GREATEST(
            lop_hoc.lesson_progress.video_percent,
            EXCLUDED.video_percent
          ),
          last_accessed_at = now()
      RETURNING video_percent
    `;
    const row = rows[0];
    if (!row) throw new Error("lesson video progress row missing after upsert");
    return row.video_percent;
  }

  /**
   * R-02 `GET /v1/me/enrollments` — "lớp của tôi" kèm `progress`.
   *
   * Viết bằng SQL thô CÓ CHỦ Ý, không phải vì lười ORM: SPEC bắt buộc `progress` tính bằng
   * **một** query, còn Prisma `findMany` + `_count` theo quan hệ sẽ đẻ ra N+1 (mỗi enrollment
   * một vòng đếm). Học viên học song song 2 khoá là ca thật, nên N+1 nhân theo số lớp.
   *
   * **Viết bằng CTE + `GROUP BY` đúng chữ của SPEC.** Bản đầu dùng subquery vô hướng và tôi
   * đã phản biện rằng "một query là đủ, mục đích luật là cấm N+1" — reviewer đúng, tôi sai:
   * gộp mỗi bảng thành một CTE tổng hợp riêng rồi `LEFT JOIN` vừa bám đúng chữ, vừa TRÁNH được
   * fan-out (mỗi CTE đã gom về một dòng cho mỗi enrollment trước khi join).
   *
   * Quan trọng hơn cái tranh luận đó: bản subquery **đếm dư**. Tử số (`lesson_progress`,
   * `assignment_submissions`) không ràng buộc `curriculum_version_id`, trong khi mẫu số có —
   * học viên có tiến độ trỏ sang bài của phiên bản giáo trình khác sẽ ra `lessons_completed`
   * LỚN HƠN `lessons_total`. Nay cả bốn con số đều lọc theo đúng phiên bản của từng lớp.
   *
   * Cột liệt kê TƯỜNG MINH — không `SELECT *` (§8b.3): cột nhạy cảm thêm vào bảng sau này sẽ
   * tự rò rỉ nếu quét cả bảng.
   *
   * Predicate `e.user_id = $1` nằm trong `WHERE` của chính query (§8b.2 nguyên tắc 1) — KHÔNG
   * fetch rộng rồi lọc ở tầng application: chỉ cần một nhánh code quên lọc là dữ liệu học viên
   * khác đã rời khỏi database.
   *
   * Bốn số của `progress` đếm theo `curriculum_version_id` của chính lớp đó, không theo toàn
   * khoá — hai lớp cùng khoá có thể chạy hai phiên bản giáo trình khác nhau.
   */
  async findMyEnrollments(
    userId: bigint,
    status: string | null,
    ctx: RepositoryContext = {},
  ): Promise<MyEnrollmentRecord[]> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<
      Array<{
        id: bigint;
        status: string;
        enrolled_at: Date;
        activated_at: Date | null;
        cohort_id: bigint;
        cohort_code: string;
        cohort_title: string;
        cohort_status: string;
        delivery_mode: string;
        start_date: Date;
        timezone: string;
        course_id: bigint;
        course_slug: string;
        course_title: string;
        course_thumbnail_key: string | null;
        lessons_total: bigint;
        lessons_completed: bigint;
        sessions_total: bigint;
        sessions_started: bigint;
        sessions_ended: bigint;
        lessons_held: bigint;
        assignments_total: bigint;
        assignments_passed: bigint;
      }>
    >`
      WITH me AS (
        SELECT e.id, e.status, e.enrolled_at, e.activated_at,
               c.id  AS cohort_id, c.code AS cohort_code, c.title AS cohort_title,
               c.status AS cohort_status, c.delivery_mode, c.start_date, c.timezone,
               c.curriculum_version_id,
               co.id AS course_id, co.slug AS course_slug, co.title AS course_title,
               co.thumbnail_key AS course_thumbnail_key
          FROM lop_hoc.enrollments e
          JOIN lop_hoc.cohorts c  ON c.id  = e.cohort_id
          JOIN lop_hoc.courses co ON co.id = c.course_id
         WHERE e.user_id = ${userId}
           AND (${status}::text IS NULL OR e.status = ${status})
      ),
      -- Mẫu số: đếm theo ĐÚNG phiên bản giáo trình của từng lớp.
      lesson_totals AS (
        SELECT me.id AS enrollment_id, count(l.id) AS lessons_total
          FROM me JOIN lop_hoc.lessons l
            ON l.curriculum_version_id = me.curriculum_version_id
         GROUP BY me.id
      ),
      assignment_totals AS (
        SELECT me.id AS enrollment_id, count(a.id) AS assignments_total
          FROM me
          JOIN lop_hoc.lessons l ON l.curriculum_version_id = me.curriculum_version_id
          JOIN lop_hoc.assignments a ON a.lesson_id = l.id
         GROUP BY me.id
      ),
      -- Tử số: PHẢI ràng buộc cùng curriculum_version, nếu không sẽ đếm dư khi học viên có
      -- tiến độ/bài nộp trỏ sang bài của phiên bản giáo trình khác (review độc lập bắt) —
      -- lúc đó lessons_completed có thể VƯỢT lessons_total, hiển thị ra là vô nghĩa.
      lesson_done AS (
        SELECT me.id AS enrollment_id, count(lp.lesson_id) AS lessons_completed
          FROM me
          JOIN lop_hoc.lesson_progress lp ON lp.enrollment_id = me.id AND lp.status = 'completed'
          JOIN lop_hoc.lessons l
            ON l.id = lp.lesson_id AND l.curriculum_version_id = me.curriculum_version_id
         GROUP BY me.id
      ),
      -- Buổi của lớp (không tính buổi đã huỷ) theo thời gian thật: cohort_sessions.status không có tiến trình nào
      -- đổi sang live/completed, nên "đã bắt đầu / đã kết thúc" suy từ giờ (now() của database), không từ cột status
      -- và không từ actual_ended_at (cột đó ghi mỗi lượt Zoom meeting.ended, kể cả giảng viên vào thử trước giờ).
      session_clock AS (
        SELECT me.id AS enrollment_id, cs.lesson_id,
               (cs.session_date + (cs.duration_minutes || ' minutes')::interval <= now()) AS is_ended,
               (cs.session_date <= now()) AS is_started
          FROM me
          JOIN lop_hoc.cohort_sessions cs ON cs.cohort_id = me.cohort_id AND cs.status <> 'cancelled'
          JOIN lop_hoc.lessons l ON l.id = cs.lesson_id AND l.curriculum_version_id = me.curriculum_version_id
      ),
      session_totals AS (
        SELECT enrollment_id,
               count(*) AS sessions_total,
               count(*) FILTER (WHERE is_started) AS sessions_started,
               count(*) FILTER (WHERE is_ended) AS sessions_ended,
               count(DISTINCT lesson_id) FILTER (WHERE is_ended) AS lessons_held
          FROM session_clock
         GROUP BY enrollment_id
      ),
      assignment_done AS (
        SELECT me.id AS enrollment_id, count(DISTINCT s.assignment_id) AS assignments_passed
          FROM me
          JOIN lop_hoc.assignment_submissions s ON s.enrollment_id = me.id AND s.status = 'passed'
          JOIN lop_hoc.assignments a ON a.id = s.assignment_id
          JOIN lop_hoc.lessons l
            ON l.id = a.lesson_id AND l.curriculum_version_id = me.curriculum_version_id
         GROUP BY me.id
      )
      SELECT
        me.id, me.status, me.enrolled_at, me.activated_at,
        me.cohort_id, me.cohort_code, me.cohort_title, me.cohort_status, me.delivery_mode,
        me.start_date, me.timezone,
        me.course_id, me.course_slug, me.course_title, me.course_thumbnail_key,
        COALESCE(lt.lessons_total, 0)         AS lessons_total,
        COALESCE(ld.lessons_completed, 0)     AS lessons_completed,
        COALESCE(st.sessions_total, 0)        AS sessions_total,
        COALESCE(st.sessions_started, 0)      AS sessions_started,
        COALESCE(st.sessions_ended, 0)        AS sessions_ended,
        COALESCE(st.lessons_held, 0)          AS lessons_held,
        COALESCE(at.assignments_total, 0)     AS assignments_total,
        COALESCE(ad.assignments_passed, 0)    AS assignments_passed
      FROM me
      LEFT JOIN lesson_totals     lt ON lt.enrollment_id = me.id
      LEFT JOIN lesson_done       ld ON ld.enrollment_id = me.id
      LEFT JOIN session_totals    st ON st.enrollment_id = me.id
      LEFT JOIN assignment_totals at ON at.enrollment_id = me.id
      LEFT JOIN assignment_done   ad ON ad.enrollment_id = me.id
      ORDER BY me.start_date DESC, me.id DESC
        `;

    return rows.map((r) => ({
      id: r.id,
      status: r.status,
      enrolledAt: r.enrolled_at,
      activatedAt: r.activated_at,
      cohort: {
        id: r.cohort_id,
        code: r.cohort_code,
        title: r.cohort_title,
        // Lớp tự học không có buổi theo lịch (mọi buổi chung một ngày kích hoạt) nên giữ nguyên cột.
        status:
          r.delivery_mode === "live"
            ? effectiveCohortStatus(r.cohort_status, {
                total: Number(r.sessions_total),
                started: Number(r.sessions_started),
                ended: Number(r.sessions_ended),
              })
            : r.cohort_status,
        deliveryMode: r.delivery_mode,
        startDate: r.start_date,
        timezone: r.timezone,
        course: { id: r.course_id, slug: r.course_slug, title: r.course_title, thumbnailKey: r.course_thumbnail_key },
      },
      progress: {
        lessonsTotal: Number(r.lessons_total),
        // Lớp `live`: bài đã học = bài của buổi đã diễn ra theo giờ thật, không dưới số bài đã ghi nhận hoàn thành;
        // lớp tự học giữ đúng tiến độ riêng của học viên.
        lessonsCompleted:
          r.delivery_mode === "live"
            ? Math.min(Math.max(Number(r.lessons_completed), Number(r.lessons_held)), Number(r.lessons_total))
            : Number(r.lessons_completed),
        assignmentsTotal: Number(r.assignments_total),
        assignmentsPassed: Number(r.assignments_passed),
      },
    }));
  }

  async findStudentProgress(
    userId: bigint,
    cohortId: bigint | null,
    ctx: RepositoryContext = {},
  ): Promise<StudentProgressRecord | null> {
    // B16-PANDA-FREEZE (2026-08-21): prompt triển khai đã chốt tường minh
    // total_sessions loại `cancelled`; attended dùng đúng cùng tập mẫu số.
    // §13.1 v2.5 còn chữ UNSPECIFIED là text lag, không phải chỗ để agent
    // tự chọn semantics mới. Test B16 giữ đúng quyết định Panda này.
    const client = ctx.tx ?? this.prisma;
    const enrollments = await client.enrollment.findMany({
      where: {
        userId,
        ...(cohortId !== null
          ? { cohortId, status: { in: ["active", "completed", "suspended"] } }
          : { status: "active" }),
      },
      select: {
        id: true,
        cohortId: true,
        activatedAt: true,
        enrolledAt: true,
        cohort: { select: { code: true, curriculumVersionId: true } },
      },
    });
    const enrollment = enrollments.sort(
      (a, b) =>
        (b.activatedAt ?? b.enrolledAt).getTime() -
        (a.activatedAt ?? a.enrolledAt).getTime(),
    )[0];
    if (!enrollment) return null;

    const [totalSessions, attendedSessions, totalAssignments, passed] =
      await Promise.all([
        client.cohortSession.count({
          where: { cohortId: enrollment.cohortId, status: { not: "cancelled" } },
        }),
        client.attendanceRecord.count({
          where: {
            enrollmentId: enrollment.id,
            status: { in: ["present", "late"] },
            cohortSession: {
              cohortId: enrollment.cohortId,
              status: { not: "cancelled" },
            },
          },
        }),
        client.assignment.count({
          where: {
            lesson: { curriculumVersionId: enrollment.cohort.curriculumVersionId },
          },
        }),
        client.assignmentSubmission.findMany({
          where: {
            enrollmentId: enrollment.id,
            status: "passed",
            assignment: {
              lesson: { curriculumVersionId: enrollment.cohort.curriculumVersionId },
            },
          },
          distinct: ["assignmentId"],
          select: { assignmentId: true },
        }),
      ]);

    return {
      cohortId: enrollment.cohortId,
      cohortCode: enrollment.cohort.code,
      totalSessions,
      attendedSessions,
      totalAssignments,
      passedAssignments: passed.length,
    };
  }
}
