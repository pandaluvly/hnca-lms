import { Injectable, Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { PrismaTransactionClient } from "../../common/database/base.repository";
import { PrismaService } from "../../common/database/prisma.service";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { CommercialService } from "../commercial/commercial.service";
import { AuditWriterService } from "../audit/audit-writer.service";
import type { AuditContext } from "../audit/audit.types";
import { OutboxWriterService } from "../events/outbox-writer.service";
import { EnrollmentRepository } from "./enrollment.repository";
import type {
  ActiveEnrollmentCohortRecord,
  ActiveKnowledgeScopeRecord,
  AssignableStudentRecord,
  AssignedExistingUserResponseDto,
  DeferEnrollmentInput,
  EnrollmentStatus,
  LockedCohortRecord,
  EnrollmentActionResponseDto,
  EnrollmentWithContextRecord,
  RefundEnrollmentInput,
  StudentProgressResult,
  MyEnrollmentRecord,
  CreatedEnrollmentRecord,
  CreatedEnrollmentResponseDto,
  LessonVideoProgressResponseDto,
  ManualLessonCompletionResponseDto,
} from "./enrollment.types";
import { ENROLLABLE_COHORT_STATUSES, REOPENABLE_ENROLLMENT_STATUSES } from "./enrollment.types";
import type { CreateEnrollmentBody } from "./dto/create-enrollment.dto";
import { UsersService } from "../users/users.service";
import { recomputeLessonProgress } from "../lesson-progress/lesson-progress.repository";

/**
 * Application Service cho các command đã freeze cho `EnrollmentModule`:
 *   - `POST /v1/enrollments/:id/refund` (Actor `finance_admin`)
 *   - `POST /v1/enrollments/:id/defer`  (Actor `academic_admin`)
 *   - `POST /v1/enrollments`            (SPEC-web §8 v4.11, lệnh khai sinh 7)
 *
 * Cả hai đều Class A theo §7, generic Web idempotency (CONTRA-14) vẫn tắt —
 * chạy như business transaction thường: domain invariant check + business
 * write (kể cả write của `CommercialModule` qua facade) + outbox write cùng
 * MỘT `prisma.$transaction`, giống quy ước B7/B8.
 *
 * KHÁC B7/B8: mỗi command ở đây ghi cả bảng của `EnrollmentModule`
 * (`enrollments`, `enrollment_deferrals`) LẪN bảng của `CommercialModule`
 * (`refunds`, `refund_items`, `orders`, `tuition_credit_*`) trong cùng
 * transaction — §3.2 cấm import `CommercialRepository` trực tiếp, nên gọi
 * qua `CommercialService.createFullRefund`/`grantTuitionCredit`, TRUYỀN
 * CHUNG `tx` để giữ atomic (§18 Row-Lock Matrix). Đây là lần đầu codebase có
 * pattern gọi Facade-trong-transaction — xem `.ai/CHECKPOINT-2026-08-20-b9.md`
 * (viết cuối phiên) để biết quyết định Panda đã duyệt.
 */
@Injectable()
export class EnrollmentService {
  private readonly logger = new Logger(EnrollmentService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly enrollmentRepo: EnrollmentRepository,
    private readonly commercialService: CommercialService,
    private readonly outbox: OutboxWriterService,
    private readonly audit: AuditWriterService,
    private readonly usersService: UsersService,
  ) {}

  /**
   * `POST /v1/enrollments` — Actor `academic_admin`, lệnh khai sinh số 7
   * (SPEC-web §8 v4.11). Khó nhất trong bảy lệnh: khoá row, tạo user, cấp
   * role, tạo enrollment, phát event — TẤT CẢ trong một transaction.
   *
   * THỨ TỰ BƯỚC LÀ MỘT PHẦN CỦA HỢP ĐỒNG, không phải sở thích:
   *
   *  1. `SELECT lop_hoc.cohorts FOR UPDATE` — §8 gọi đây là "điểm serialize
   *     DUY NHẤT chống overbooking" (INV-006). Phải chạy TRƯỚC bước 2.
   *  2. Đếm sĩ số. Đảo hai bước này là lỗi kinh điển: hai request đồng thời
   *     cùng đọc "còn 1 chỗ" rồi cùng ghi ⇒ lớp vượt chỗ, và không có gì đỏ
   *     vì mỗi INSERT lẻ đều hợp lệ.
   *  3. Tìm/tạo `nguoi_dung` theo `lower(email)`, `auth_user_id = NULL`.
   *  4. Cấp role `student`.
   *  5. `INSERT enrollments`.
   *  6. Phát `enrollment.created` qua Outbox, CÙNG transaction.
   *
   * Bước 3-4 đi qua `UsersService.provisionStudent(tx, ...)` chứ không ghi
   * thẳng: `he_thong.nguoi_dung`/`user_roles` thuộc `UsersModule` (§4
   * Ownership). Truyền chung `tx` để giữ nguyên tử — cùng pattern
   * Facade-trong-transaction mà `createFullRefund`/`grantTuitionCredit` đã
   * lập ở B9.
   *
   * KHÔNG ghi `audit_logs`: §7.3 SPEC-security liệt kê đích danh 6 lệnh phải
   * ghi audit, lệnh này không nằm trong đó. CÓ phát domain event — khác 6
   * lệnh khai sinh kia — vì §8 ghi rõ `enrollment.created` ở cột Domain
   * Events cho ĐÚNG dòng này.
   */
  async createEnrollment(
    input: CreateEnrollmentBody,
    correlationId?: string,
  ): Promise<CreatedEnrollmentResponseDto> {
    const cohortId = BigInt(input.cohortId);

    return this.prisma.$transaction(async (tx) => {
      // BƯỚC 1 — khoá row cohort TRƯỚC KHI đếm bất cứ thứ gì (kèm kiểm trạng thái + link nhóm Zalo).
      const cohort = await this.lockEnrollableCohort(tx, cohortId);

      // BƯỚC 2 — đếm SAU khi đã giữ khoá.
      await this.assertSeatAvailable(tx, cohortId, cohort);

      // BƯỚC 3-4 — qua facade của UsersModule, CÙNG `tx`.
      const student = await this.usersService.provisionStudent(tx, {
        email: input.email,
        hoTen: input.hoTen,
        sdt: input.sdt ?? null,
      });

      // BƯỚC 5.
      let enrollment: CreatedEnrollmentRecord;
      try {
        enrollment = await this.enrollmentRepo.createEnrollment(
          {
            userId: student.id,
            cohortId,
            dongYNhanTin: input.dongYNhanTin,
            // `active` chứ không phải mặc định `pending` của DDL, và đây là
            // suy luận từ chính §8 chứ không phải sở thích: INV-006 định
            // nghĩa suất chiếm chỗ là `status IN ('active','suspended')`.
            // Tạo `pending` thì bản ghi vừa tạo KHÔNG chiếm chỗ, nên chính
            // phép đếm sĩ số mà §8 bắt phải khoá row để bảo vệ trở thành vô
            // nghĩa — admin ghi danh bao nhiêu người lớp cũng không bao giờ
            // đầy. Ngoài ra học viên `pending` không vào được giáo trình,
            // trong khi đây là đường ghi danh THẬT (§8a mục 2: đường tạo
            // `nguoi_dung` duy nhất cho tới khi Phase 4 có route thanh toán).
            //
            // ĐÃ CHỐT (v4.12, Panda 06/09/2026) — §8 nay ghi thẳng
            // `status='active'`, `activated_at=now()` cho lệnh này, hết
            // CONTRA-PENDING. Đường thanh toán KHÔNG bị chặn bởi lựa chọn
            // này: chỗ chừa nằm ở PHÉP ĐẾM sĩ số chứ không ở trạng thái —
            // `countConsumedSeats` đã đếm cả `dang_ky.orders`
            // (`pending_payment|partially_paid` còn hạn giữ chỗ), nên ngày
            // `POST /v1/orders` bật lên, admin ghi danh tay không cướp chỗ
            // người đang thanh toán dở.
            status: "active",
            activatedAt: new Date(),
          },
          { tx },
        );
      } catch (err) {
        if (
          err instanceof Prisma.PrismaClientKnownRequestError &&
          err.code === "P2002"
        ) {
          // INV-005 / UNIQUE(user_id, cohort_id).
          throw new HncaException({
            code: "ALREADY_ENROLLED",
            message: "User is already enrolled in this cohort.",
          });
        }
        throw err;
      }

      // BƯỚC 6 — CÙNG transaction với các bước ghi ở trên.
      //
      // Payload MANG `email` + `sdt` (v4.12, Panda chốt 06/09/2026 — đảo
      // ngược lựa chọn trước đó của agent, có ý thức). Ba điều kiện làm nó
      // chấp nhận được, cần đủ CẢ BA:
      //   1. n8n chạy trên chính VPS, không phải SaaS bên thứ ba;
      //   2. `08. SPEC-security.md` §6.1 cho phép truyền Restricted PII sang
      //      n8n qua HTTPS + ký HMAC;
      //   3. ⚠️ ĐIỀU KIỆN NÀY SAI (sửa 06/09, review vòng 17): `REDACT_KEYS`
      //      có `email`/`sdt` thật, nhưng `redactSensitiveFields()` chỉ được
      //      gọi ở `audit-logs.service.ts` (response R-38) — KHÔNG logger nào
      //      dùng. Payload này đi qua đường log nào là rò nguyên văn. Xem
      //      `08. SPEC-security.md` §6.7.
      // Và §4.2 của `SPEC-cross-core-bot` vốn ĐÃ phân loại event này "Restricted
      // PII ... kèm email, sđt học viên" — đây là làm cho code khớp phân loại
      // đó, không phải mở rộng mới.
      //
      // ĐÁNH ĐỔI THẬT, không giấu: `outbox_events` KHÔNG có TTL/purge nào ⇒ PII
      // này nằm vĩnh viễn trong bảng và trong mọi bản backup. Ghi đầy đủ cùng
      // điều kiện xem lại ở `08. SPEC-security.md` §6.7.
      //
      // `sdt` lấy từ `student` (giá trị đã ghi vào DB) chứ KHÔNG từ `input`:
      // với học viên đã tồn tại, `provisionStudent` giữ nguyên số cũ thay vì
      // ghi đè — lấy theo `input` thì payload nói một đằng, DB một nẻo.
      await this.outbox.emit(tx, {
        eventType: "enrollment.created",
        aggregateId: enrollment.id,
        payload: {
          enrollment_id: enrollment.id.toString(),
          user_id: enrollment.userId.toString(),
          cohort_id: enrollment.cohortId.toString(),
          status: enrollment.status,
          email: student.email,
          sdt: student.sdt,
        },
        correlationId,
      });

      return {
        id: enrollment.id.toString(),
        userId: enrollment.userId.toString(),
        cohortId: enrollment.cohortId.toString(),
        status: enrollment.status,
        enrolledAt: enrollment.enrolledAt.toISOString(),
        activatedAt: enrollment.activatedAt
          ? enrollment.activatedAt.toISOString()
          : null,
        userCreated: student.created,
      };
    });
  }

  /**
   * Bước đầu chung của mọi đường ghi danh tay: khoá row cohort `FOR UPDATE`, rồi kiểm theo thứ tự
   * lớp tồn tại → trạng thái nhận ghi danh → có link nhóm Zalo. Phải chạy TRƯỚC mọi lời đếm sĩ số
   * và TRƯỚC mọi lệnh ghi (xem docstring `createEnrollment`).
   */
  private async lockEnrollableCohort(
    tx: PrismaTransactionClient,
    cohortId: bigint,
  ): Promise<LockedCohortRecord> {
    const cohort = await this.enrollmentRepo.lockCohortForUpdate(cohortId, {
      tx,
    });
    if (!cohort) {
      throw new HncaException({
        code: "COHORT_NOT_FOUND",
        message: "Cohort not found.",
      });
    }
    if (
      !ENROLLABLE_COHORT_STATUSES.includes(
        cohort.status as (typeof ENROLLABLE_COHORT_STATUSES)[number],
      )
    ) {
      // Kiểm trạng thái TRƯỚC khi đếm sĩ số: lớp `draft`/`completed` thì
      // "còn bao nhiêu chỗ" là câu hỏi vô nghĩa, và báo COHORT_FULL cho một
      // lớp chưa mở là nói sai lý do từ chối.
      throw new HncaException({
        code: "COHORT_NOT_ACCEPTING",
        message: `Cohort status "${cohort.status}" does not accept enrollments.`,
      });
    }

    // Lớp chưa có link nhóm Zalo thì không ghi danh: email vào học phải có khối "Vào nhóm Zalo
    // lớp". Đọc dưới khoá dòng cohort vừa giữ nên không lệch với lệnh đổi link song song.
    if (!(await this.enrollmentRepo.cohortHasZaloGroupInviteUrl(cohortId, { tx }))) {
      throw new HncaException({
        code: "COHORT_MISSING_ZALO_GROUP",
        message: "Cohort has no Zalo group link; set it before enrolling students.",
      });
    }
    return cohort;
  }

  /** Cần thêm MỘT suất chiếm chỗ: `COHORT_FULL` khi tổng sau khi thêm vượt sĩ số. Gọi dưới khoá cohort. */
  private async assertSeatAvailable(
    tx: PrismaTransactionClient,
    cohortId: bigint,
    cohort: LockedCohortRecord,
  ): Promise<void> {
    const consumed = await this.enrollmentRepo.countConsumedSeats(cohortId, {
      tx,
    });
    // INV-006 là `<= capacity` cho TỔNG SAU KHI thêm suất này, nên so
    // `consumed + 1 > capacity`. Viết `consumed >= capacity` cũng ra cùng
    // kết quả nhưng che mất chỗ "+1 suất đang tạo" — giữ nguyên hình dạng
    // của bất đẳng thức trong SPEC để sau này đọc lại còn đối chiếu được.
    if (consumed + 1 > cohort.capacity) {
      throw new HncaException({
        code: "COHORT_FULL",
        message: `Cohort is full (${consumed}/${cohort.capacity}).`,
      });
    }
  }

  /**
   * `POST /v1/cohorts/:cohortId/enrollments/existing-user` — Actor `academic_admin`/`super_admin`.
   * Gán một học viên CÓ SẴN vào lớp: tạo ghi danh `active` mới, hoặc MỞ LẠI ghi danh cũ của chính
   * lớp này khi nó đang `withdrawn`/`suspended`. Không tạo/sửa `nguoi_dung` (không gọi
   * `provisionStudent`), không nhận tên/email/sđt.
   *
   * Thứ tự trong MỘT transaction (khoá trước, đếm sau, ghi cuối — cùng quy ước `createEnrollment`):
   *  1. `lockEnrollableCohort`: khoá cohort → lớp tồn tại → trạng thái → link nhóm Zalo.
   *  2. Người dùng phải là `student` (không có / không phải student cùng `USER_NOT_FOUND`).
   *  3. Đọc ghi danh (user, cohort) `FOR UPDATE`, rẽ nhánh theo trạng thái:
   *     `pending|active` ⇒ ALREADY_ENROLLED; `completed|refunded|transferred|deferred` ⇒
   *     ENROLLMENT_NOT_REOPENABLE; `withdrawn` cần suất mới nên phải qua
   *     `assertSeatAvailable`; `suspended` ĐÃ chiếm chỗ trong phép đếm nên không cộng thêm.
   *  4. Ghi (UPDATE có điều kiện trạng thái, hoặc INSERT), audit, rồi outbox `enrollment.created`.
   *
   * `deferred` bị chặn vì bảo lưu đã cấp tín dụng học phí; lệnh này không đảo ngược bảo lưu.
   */
  async assignExistingUser(
    cohortId: bigint,
    userId: bigint,
    auditContext: AuditContext,
    correlationId?: string,
  ): Promise<{ created: boolean; data: AssignedExistingUserResponseDto }> {
    return this.prisma.$transaction(async (tx) => {
      const cohort = await this.lockEnrollableCohort(tx, cohortId);

      const student = await this.enrollmentRepo.findAssignableStudent(userId, { tx });
      if (!student) {
        throw new HncaException({
          code: "USER_NOT_FOUND",
          message: "Student not found.",
        });
      }

      const existing = await this.enrollmentRepo.findEnrollmentForUpdate(userId, cohortId, { tx });
      if (existing) {
        if (existing.status === "pending" || existing.status === "active") {
          throw new HncaException({
            code: "ALREADY_ENROLLED",
            message: "User is already enrolled in this cohort.",
          });
        }
        if (!(REOPENABLE_ENROLLMENT_STATUSES as readonly string[]).includes(existing.status)) {
          throw new HncaException({
            code: "ENROLLMENT_NOT_REOPENABLE",
            message: `Enrollment is "${existing.status}" and cannot be reopened.`,
          });
        }
        if (existing.status !== "suspended") {
          await this.assertSeatAvailable(tx, cohortId, cohort);
        }
        const reopened = await this.enrollmentRepo.reopenEnrollmentCas(existing.id, existing.status, { tx });
        if (!reopened) {
          throw new HncaException({
            code: "INVALID_STATE_TRANSITION",
            message: "Enrollment state changed concurrently.",
          });
        }
        return this.finishAssignment(tx, student, {
          enrollmentId: reopened.id,
          cohortId: reopened.cohortId,
          activatedAt: reopened.activatedAt,
          previousStatus: existing.status,
          auditContext,
          correlationId,
        });
      }

      await this.assertSeatAvailable(tx, cohortId, cohort);
      let created: CreatedEnrollmentRecord;
      try {
        created = await this.enrollmentRepo.createEnrollment(
          {
            userId,
            cohortId,
            // Không suy đoán đồng ý nhận tin: người này chưa từng tự khai ở lớp này.
            dongYNhanTin: false,
            status: "active",
            activatedAt: new Date(),
          },
          { tx },
        );
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
          throw new HncaException({
            code: "ALREADY_ENROLLED",
            message: "User is already enrolled in this cohort.",
          });
        }
        throw err;
      }
      return this.finishAssignment(tx, student, {
        enrollmentId: created.id,
        cohortId: created.cohortId,
        activatedAt: created.activatedAt as Date,
        previousStatus: null,
        auditContext,
        correlationId,
      });
    });
  }

  /** Phần cuối chung của `assignExistingUser`: audit + outbox cùng transaction, rồi dựng response. */
  private async finishAssignment(
    tx: PrismaTransactionClient,
    student: AssignableStudentRecord,
    done: {
      enrollmentId: bigint;
      cohortId: bigint;
      activatedAt: Date;
      previousStatus: EnrollmentStatus | null;
      auditContext: AuditContext;
      correlationId?: string;
    },
  ): Promise<{ created: boolean; data: AssignedExistingUserResponseDto }> {
    const reopened = done.previousStatus !== null;
    await this.audit.write(tx, {
      actorId: done.auditContext.actorId,
      kenh: done.auditContext.kenh,
      action: "web.enrollment.assign_existing_user",
      resourceType: "enrollment",
      resourceId: done.enrollmentId,
      beforeState: { status: done.previousStatus },
      afterState: { status: "active", cohort_id: done.cohortId.toString() },
      reason: null,
      ipAddress: done.auditContext.ipAddress,
      userAgent: done.auditContext.userAgent,
    });
    // Payload như `createEnrollment` (email/sđt đọc từ DB, không từ client) cộng `reopened` và
    // `activated_at`: worker dùng chúng để một ghi danh được mở lại vẫn gửi email vào học mới.
    await this.outbox.emit(tx, {
      eventType: "enrollment.created",
      aggregateId: done.enrollmentId,
      payload: {
        enrollment_id: done.enrollmentId.toString(),
        user_id: student.id.toString(),
        cohort_id: done.cohortId.toString(),
        status: "active",
        email: student.email,
        sdt: student.sdt,
        reopened,
        activated_at: done.activatedAt.toISOString(),
      },
      correlationId: done.correlationId,
    });
    return {
      created: !reopened,
      data: {
        id: done.enrollmentId.toString(),
        user_id: student.id.toString(),
        cohort_id: done.cohortId.toString(),
        status: "active",
        activated_at: done.activatedAt.toISOString(),
        reopened,
        previous_status: done.previousStatus,
      },
    };
  }

  /**
   * `POST /v1/enrollments/:id/refund` — Actor `finance_admin`, bỏ qua
   * `CohortResourceGuard` (§12.3: "academic_admin, finance_admin,
   * super_admin bỏ qua check này") — route chỉ role-gate qua `RbacGuard`.
   *
   * Đây CHỈ là nhánh REF-01 (Full Refund Guarantee — hoàn 100%, gửi trước
   * khi Buổi 3 bắt đầu). `refund_type` cố định `full_refund_guarantee` ở
   * tầng `CommercialService`, không nhận từ client — §14 precondition
   * "chưa refund 100% trước đó" + `REF-01` (SPEC-cross-core-bot.md) chỉ mô
   * tả đúng chính sách này, không phải công cụ refund tuỳ ý cho
   * `admin_exception`/`overpayment`/`payment_reversal` (3 loại còn lại của
   * `refund_type` không có route nào được freeze).
   *
   * Ghi `he_thong.audit_logs` bắt buộc — §7.3 (điều kiện 1, 2: chạm tiền).
   * Đã có sẵn `actorUserId` từ trước (§0.4 PLAN) — chỉ thêm `auditContext`
   * (ip/user-agent). `resource_type = "enrollment"` (KHÔNG `"refund"` — tập
   * đóng `AUDIT_RESOURCE_TYPES` đã chốt ở lô 3a chỉ có 6 giá trị, không có
   * `"refund"`; §7.3 ghi "enrollment/refund" ở cột gợi ý nhưng `resourceId`
   * dùng `enrollmentId`, khớp danh sách type đã freeze).
   */
  async refundEnrollment(
    enrollmentId: bigint,
    actorUserId: bigint,
    input: RefundEnrollmentInput,
    auditContext: AuditContext,
    correlationId?: string,
  ): Promise<EnrollmentActionResponseDto> {
    return this.prisma.$transaction(async (tx) => {
      const enrollment = await this.enrollmentRepo.findEnrollmentWithContext(
        enrollmentId,
        { tx },
      );
      if (!enrollment) {
        throw new HncaException({
          code: "NOT_FOUND",
          message: "Enrollment not found.",
        });
      }
      if (!enrollment.orderId) {
        throw new HncaException({
          code: "NOT_ELIGIBLE_FOR_REFUND",
          message: "Enrollment has no linked order.",
        });
      }
      if (enrollment.status === "refunded") {
        throw new HncaException({
          code: "ALREADY_REFUNDED",
          message: "Enrollment has already been refunded.",
        });
      }
      this.assertHasSession3(enrollment);
      if (new Date() >= (enrollment.session3Date as Date)) {
        throw new HncaException({
          code: "NOT_ELIGIBLE_FOR_REFUND",
          message:
            "Full refund guarantee window closed — request made on/after Buổi 3 (REF-01).",
        });
      }

      const refundResult = await this.commercialService.createFullRefund(tx, {
        orderId: enrollment.orderId,
        userId: enrollment.userId,
        courseId: enrollment.courseId,
        reason: input.reason,
        requestedBy: actorUserId,
        approvedBy: actorUserId,
      });

      const affected = await this.enrollmentRepo.updateStatusRefundedCas(
        enrollmentId,
        { tx },
      );
      if (affected !== 1) {
        this.logger.warn(
          `refundEnrollment: CAS UPDATE affected 0 rows for enrollmentId=${enrollmentId} — concurrent state change.`,
        );
        throw new HncaException({
          code: "ALREADY_REFUNDED",
          message: "Enrollment state changed concurrently.",
        });
      }

      // §7.3 audit write — cùng transaction với refund + CAS update.
      await this.audit.write(tx, {
        actorId: auditContext.actorId,
        kenh: auditContext.kenh,
        action: "web.enrollment.refund",
        resourceType: "enrollment",
        resourceId: enrollmentId,
        beforeState: { status: enrollment.status },
        afterState: { status: "refunded" },
        reason: input.reason,
        ipAddress: auditContext.ipAddress,
        userAgent: auditContext.userAgent,
      });

      await this.outbox.emit(tx, {
        eventType: "enrollment.refunded",
        aggregateId: enrollmentId,
        payload: {
          enrollment_id: enrollmentId.toString(),
          order_id: enrollment.orderId.toString(),
          refund_id: refundResult.refundId.toString(),
          total_amount: refundResult.totalAmount.toFixed(2),
          reason: input.reason,
        },
        correlationId,
      });

      return { id: enrollmentId.toString(), status: "refunded" as const };
    });
  }

  /**
   * `POST /v1/enrollments/:id/defer` — Actor `academic_admin`, cùng bypass
   * `CohortResourceGuard` theo `§12.3`. `creditAmount` do caller (DTO) cung
   * cấp nguyên văn — xem docstring `DeferEnrollmentInput` (Panda quyết định
   * B9: academic_admin tự nhập, spec không có công thức tự tính).
   *
   * `DEFERRAL_ALREADY_USED` là error code DUY NHẤT `§14` liệt cho route này
   * — không có code riêng cho "enrollment không active" hay "chưa tới Buổi
   * 3". Theo đúng quy ước B7/B8 ("không tự sáng tác error code mới, tái
   * dùng code đã có trong Error Vocabulary §11.2"), hai nhánh đó dùng
   * `INVALID_STATE_TRANSITION` — cùng cách `CohortsService.openEnrollment`
   * dùng code này cho mọi state-transition-precondition không khớp.
   *
   * Ghi `he_thong.audit_logs` bắt buộc — §7.3 (điều kiện 1, 2: tuition
   * credit). Đã có sẵn `actorUserId` từ trước (§0.4 PLAN) — chỉ thêm
   * `auditContext` (ip/user-agent).
   */
  async deferEnrollment(
    enrollmentId: bigint,
    actorUserId: bigint,
    input: DeferEnrollmentInput,
    auditContext: AuditContext,
    correlationId?: string,
  ): Promise<EnrollmentActionResponseDto> {
    return this.prisma.$transaction(async (tx) => {
      const enrollment = await this.enrollmentRepo.findEnrollmentWithContext(
        enrollmentId,
        { tx },
      );
      if (!enrollment) {
        throw new HncaException({
          code: "NOT_FOUND",
          message: "Enrollment not found.",
        });
      }
      if (enrollment.status !== "active") {
        throw new HncaException({
          code: "INVALID_STATE_TRANSITION",
          message: `Enrollment is "${enrollment.status}", not "active".`,
        });
      }
      this.assertHasSession3(enrollment);
      if (new Date() < (enrollment.session3Date as Date)) {
        throw new HncaException({
          code: "INVALID_STATE_TRANSITION",
          message: "Deferral only allowed from Buổi 3 onward.",
        });
      }

      const alreadyDeferred =
        await this.enrollmentRepo.findActiveOrRedeemedDeferral(
          enrollmentId,
          { tx },
        );
      if (alreadyDeferred) {
        throw new HncaException({
          code: "DEFERRAL_ALREADY_USED",
          message: "Enrollment already has an active or redeemed deferral.",
        });
      }

      await this.enrollmentRepo.createDeferral(
        {
          fromEnrollmentId: enrollmentId,
          reason: input.reason,
          expiresAt: input.expiresAt,
          approvedBy: actorUserId,
        },
        { tx },
      );

      const creditResult = await this.commercialService.grantTuitionCredit(
        tx,
        {
          userId: enrollment.userId,
          amount: input.creditAmount,
          reason: input.reason,
          sourceOrderId: enrollment.orderId,
        },
      );

      const affected = await this.enrollmentRepo.updateStatusDeferredCas(
        enrollmentId,
        { tx },
      );
      if (affected !== 1) {
        this.logger.warn(
          `deferEnrollment: CAS UPDATE affected 0 rows for enrollmentId=${enrollmentId} — concurrent state change.`,
        );
        throw new HncaException({
          code: "INVALID_STATE_TRANSITION",
          message: "Enrollment state changed concurrently.",
        });
      }

      // §7.3 audit write — cùng transaction với deferral + tuition credit +
      // CAS update. `credit_amount` chỉ dùng cho `after_state` (giá trị thật
      // sự set bởi hành động này) — không nhét toàn bộ `creditResult` vào để
      // tránh dump object quan hệ (§2.3 PLAN nguyên tắc "chỉ chụp trường thật
      // sự đổi của resource CHÍNH").
      await this.audit.write(tx, {
        actorId: auditContext.actorId,
        kenh: auditContext.kenh,
        action: "web.enrollment.defer",
        resourceType: "enrollment",
        resourceId: enrollmentId,
        beforeState: { status: enrollment.status },
        afterState: {
          status: "deferred",
          credit_amount: input.creditAmount.toFixed(2),
        },
        reason: input.reason,
        ipAddress: auditContext.ipAddress,
        userAgent: auditContext.userAgent,
      });

      await this.outbox.emit(tx, {
        eventType: "enrollment.deferred",
        aggregateId: enrollmentId,
        payload: {
          enrollment_id: enrollmentId.toString(),
          credit_account_id: creditResult.accountId.toString(),
          credit_amount: input.creditAmount.toFixed(2),
          credit_new_balance: creditResult.newBalance.toFixed(2),
          reason: input.reason,
          expires_at: input.expiresAt.toISOString(),
        },
        correlationId,
      });

      return { id: enrollmentId.toString(), status: "deferred" as const };
    });
  }

  /**
   * `POST /v1/enrollments/:id/suspend` — Actor `academic_admin`/`super_admin` (DR-web-hoc-vien-v1
   * D15, PLAN-web-hoc-vien-C Việc 4). MỘT `UPDATE ... WHERE id AND status = 'active'` nguyên tử
   * (`EnrollmentRepository.suspendEnrollmentCas`) — nguồn phải ĐÚNG `active`; suspend một
   * enrollment không tồn tại hoặc không ở `active` (kể cả đã `suspended` từ trước) ⇒
   * `409 INVALID_STATE_TRANSITION`, tái dùng đúng code `refundEnrollment`/`deferEnrollment` đã
   * dùng cho mọi tiền điều kiện trạng thái không khớp trong module này — không tự sáng tác code
   * mới (§14 quy ước "Error Vocabulary đã có").
   *
   * `suspended` đã bị R-40 (`GET /v1/me/cohort-sessions/:id`, D11) và luồng nộp bài chặn từ
   * trước — route này CHỈ đổi `status`, không cần đụng bảng nào khác, không phát domain event
   * (D15 không liệt Domain Events cho lệnh này, khác `enrollment.created/.refunded/.deferred`).
   */
  async suspendEnrollment(
    enrollmentId: bigint,
    auditContext: AuditContext,
  ): Promise<EnrollmentActionResponseDto> {
    return this.prisma.$transaction(async (tx) => {
      const updated = await this.enrollmentRepo.suspendEnrollmentCas(enrollmentId, { tx });
      if (!updated) {
        const existing = await this.enrollmentRepo.findEnrollmentStatusById(enrollmentId, { tx });
        throw new HncaException({
          code: existing ? "INVALID_STATE_TRANSITION" : "NOT_FOUND",
          message: existing
            ? `Enrollment is "${existing.status}", not "active".`
            : "Enrollment not found.",
        });
      }

      await this.audit.write(tx, {
        actorId: auditContext.actorId,
        kenh: auditContext.kenh,
        action: "web.enrollment.suspend",
        resourceType: "enrollment",
        resourceId: enrollmentId,
        beforeState: { status: "active" },
        afterState: { status: "suspended" },
        reason: null,
        ipAddress: auditContext.ipAddress,
        userAgent: auditContext.userAgent,
      });

      return { id: updated.id.toString(), status: updated.status };
    });
  }

  /**
   * `POST /v1/enrollments/:id/reactivate` — nghịch đảo `suspendEnrollment` (D15): CAS
   * `UPDATE ... WHERE id AND status = 'suspended'`; nguồn sai (chưa từng suspend, hay đã
   * `active` từ trước) ⇒ `409 INVALID_STATE_TRANSITION`, cùng lý do đã ghi ở `suspendEnrollment`.
   */
  async reactivateEnrollment(
    enrollmentId: bigint,
    auditContext: AuditContext,
  ): Promise<EnrollmentActionResponseDto> {
    return this.prisma.$transaction(async (tx) => {
      const updated = await this.enrollmentRepo.reactivateEnrollmentCas(enrollmentId, { tx });
      if (!updated) {
        const existing = await this.enrollmentRepo.findEnrollmentStatusById(enrollmentId, { tx });
        throw new HncaException({
          code: existing ? "INVALID_STATE_TRANSITION" : "NOT_FOUND",
          message: existing
            ? `Enrollment is "${existing.status}", not "suspended".`
            : "Enrollment not found.",
        });
      }

      await this.audit.write(tx, {
        actorId: auditContext.actorId,
        kenh: auditContext.kenh,
        action: "web.enrollment.reactivate",
        resourceType: "enrollment",
        resourceId: enrollmentId,
        beforeState: { status: "suspended" },
        afterState: { status: "active" },
        reason: null,
        ipAddress: auditContext.ipAddress,
        userAgent: auditContext.userAgent,
      });

      return { id: updated.id.toString(), status: updated.status };
    });
  }

  /**
   * `POST /v1/enrollments/:id/withdraw` — Actor `academic_admin`/`super_admin`. Rút học viên khỏi
   * lớp mà không hoàn tiền: nguồn `active` hoặc `suspended` ⇒ `withdrawn`. Dòng ghi danh bị khoá
   * `FOR UPDATE` rồi mới CAS, nên `before_state` của audit và payload outbox khớp đúng dòng bị đổi;
   * hai lệnh song song thì lệnh sau thấy `withdrawn` và nhận `409 INVALID_STATE_TRANSITION`.
   * Không khoá dòng cohort — giảm số chỗ không gây overbooking.
   *
   * `reason` chỉ vào audit; payload `enrollment.withdrawn` chỉ mang khoá vì worker gửi email cho
   * học viên và lý do là nội bộ.
   */
  async withdrawEnrollment(
    enrollmentId: bigint,
    input: { reason: string },
    auditContext: AuditContext,
    correlationId?: string,
  ): Promise<EnrollmentActionResponseDto> {
    return this.prisma.$transaction(async (tx) => {
      const existing = await this.enrollmentRepo.lockEnrollmentForWithdraw(enrollmentId, { tx });
      if (!existing) {
        throw new HncaException({ code: "NOT_FOUND", message: "Enrollment not found." });
      }
      if (existing.status !== "active" && existing.status !== "suspended") {
        throw new HncaException({
          code: "INVALID_STATE_TRANSITION",
          message: `Enrollment is "${existing.status}", not "active" or "suspended".`,
        });
      }

      const updated = await this.enrollmentRepo.withdrawEnrollmentCas(enrollmentId, { tx });
      if (!updated) {
        throw new HncaException({
          code: "INVALID_STATE_TRANSITION",
          message: "Enrollment state changed concurrently.",
        });
      }

      await this.audit.write(tx, {
        actorId: auditContext.actorId,
        kenh: auditContext.kenh,
        action: "web.enrollment.withdraw",
        resourceType: "enrollment",
        resourceId: enrollmentId,
        beforeState: { status: existing.status },
        afterState: { status: "withdrawn" },
        reason: input.reason,
        ipAddress: auditContext.ipAddress,
        userAgent: auditContext.userAgent,
      });

      await this.outbox.emit(tx, {
        eventType: "enrollment.withdrawn",
        aggregateId: enrollmentId,
        payload: {
          enrollment_id: enrollmentId.toString(),
          cohort_id: existing.cohortId.toString(),
          user_id: existing.userId.toString(),
        },
        correlationId,
      });

      return { id: updated.id.toString(), status: updated.status };
    });
  }

  /**
   * Số chỗ đã chiếm theo INV-006 của nhiều lớp, MỘT query — cùng định nghĩa mà `createEnrollment`
   * kiểm sĩ số (`EnrollmentRepository.countConsumedSeatsByCohort`). Chỉ đọc, ngoài transaction:
   * dùng để hiển thị (R-26 `enrolled_count`), không dùng để quyết định nhận thêm học viên.
   */
  async countConsumedSeatsByCohort(cohortIds: bigint[]): Promise<Map<bigint, number>> {
    return this.enrollmentRepo.countConsumedSeatsByCohort(cohortIds);
  }

  /**
   * Exported Application Facade tối thiểu cho `BotGatewayModule` (B12,
   * API-BOT-06 `POST /v1/bot/join-requests/authorize`) — cùng pattern
   * "Facade tối thiểu theo nhu cầu" mà B9 (`CommercialService`) và B10
   * (`StorageService`) đã dùng. `tx: PrismaTransactionClient` BẮT BUỘC
   * (không optional) — cùng lý do `CommercialService.createFullRefund`/
   * `grantTuitionCredit` (§18 Row-Lock Matrix: read này phải nằm chung
   * transaction với write của `BotGatewayModule` gọi nó).
   */
  async hasActiveEnrollment(
    tx: PrismaTransactionClient,
    userId: bigint,
    cohortId: bigint,
  ): Promise<boolean> {
    return this.enrollmentRepo.hasActiveEnrollment(userId, cohortId, { tx });
  }

  /**
   * Exported Application Facade tối thiểu cho `BotGatewayModule` (B13,
   * API-BOT-01 `POST /v1/bot/telegram/link`, lắp `allowed_contexts`) — cùng
   * pattern "Facade tối thiểu theo nhu cầu" B9/B10/B12 đã dùng.
   * `tx: PrismaTransactionClient` BẮT BUỘC (không optional) — read này phải
   * nằm CHUNG transaction với write của `UsersService.linkTelegramAccount`
   * và Idempotency Phase 2 completion (§18 Row-Lock Matrix "Telegram
   * Account Link": `response_body` persist cho replay phải chứa
   * `allowed_contexts` NGUYÊN VẸN, nên phải đọc TRƯỚC COMMIT — cùng lý do
   * `hasActiveEnrollment` ở trên, dù route đó dùng kết quả để QUYẾT ĐỊNH
   * ghi gì còn route này chỉ đọc để lắp response).
   */
  async listActiveEnrollmentCohorts(
    tx: PrismaTransactionClient,
    userId: bigint,
  ): Promise<ActiveEnrollmentCohortRecord[]> {
    return this.enrollmentRepo.findActiveEnrollmentCohorts(userId, { tx });
  }

  /** Phạm vi tài liệu Bé Thông (lớp `active` + khoá của lớp) — chỉ đọc, cho `RagQueryService`. */
  async listActiveKnowledgeScopes(
    tx: PrismaTransactionClient,
    userId: bigint,
  ): Promise<ActiveKnowledgeScopeRecord[]> {
    return this.enrollmentRepo.findActiveKnowledgeScopes(userId, { tx });
  }

  async getStudentProgress(
    actorUserId: bigint,
    cohortId: bigint | null,
  ): Promise<StudentProgressResult> {
    // CONTRA-PENDING B16: khi không truyền cohort_id và actor có nhiều active
    // enrollment, SPEC chưa freeze default. Tạm chọn activated_at mới nhất
    // (fallback enrolled_at) để deterministic; chưa phải product decision.
    const row = await this.enrollmentRepo.findStudentProgress(actorUserId, cohortId);
    if (!row) {
      throw new HncaException({
        code: "NOT_ENROLLED",
        message: "No eligible enrollment found.",
      });
    }
    return {
      progress: {
        cohort_id: Number(row.cohortId),
        cohort_code: row.cohortCode,
        total_sessions: row.totalSessions,
        attended_sessions: row.attendedSessions,
        total_assignments: row.totalAssignments,
        passed_assignments: row.passedAssignments,
        // B16-PANDA-FREEZE (2026-08-21): Panda chốt đúng công thức này;
        // §13.1 còn ghi UNSPECIFIED là lag của bản SPEC-api v2.5.
        pending_assignments: row.totalAssignments - row.passedAssignments,
        // Cùng freeze B16: integer `round(attended / total * 100)`, 0 khi
        // mẫu số bằng 0 — không phải suy luận ngầm của implementation.
        attendance_rate_percent:
          row.totalSessions === 0
            ? 0
            : Math.round((row.attendedSessions / row.totalSessions) * 100),
      },
    };
  }

  /** Record one idempotent player heartbeat and derive lesson status before the transaction commits. */
  async recordLessonVideoProgress(
    actorUserId: bigint,
    cohortId: bigint,
    lessonId: bigint,
    input: { videoPositionSec: number; videoPercent: number },
  ): Promise<LessonVideoProgressResponseDto> {
    return this.prisma.$transaction(async (tx) => {
      const target = await this.enrollmentRepo.findLessonVideoProgressTarget(actorUserId, cohortId, lessonId, { tx });
      if (!target) {
        throw new HncaException({
          code: "LESSON_NOT_FOUND",
          message: "Lesson not found.",
        });
      }
      if (!target.isReleased) {
        throw new HncaException({
          code: "LESSON_NOT_RELEASED",
          message: "Lesson is not released.",
        });
      }

      const videoPercent = await this.enrollmentRepo.recordLessonVideoProgress(
        target.enrollmentId,
        lessonId,
        input.videoPositionSec,
        input.videoPercent,
        { tx },
      );
      const progress = await recomputeLessonProgress(tx, target.enrollmentId, lessonId);
      return {
        status: progress.status,
        video_percent: videoPercent,
        completed_at: progress.completedAt?.toISOString() ?? null,
      };
    });
  }

  /** Staff marks a released manual-policy lesson complete for one enrollment. */
  async completeManualLessonProgress(
    cohortId: bigint,
    lessonId: bigint,
    enrollmentId: bigint,
    actorUserId: bigint,
    isAdminBypass: boolean,
    auditContext: AuditContext,
  ): Promise<ManualLessonCompletionResponseDto> {
    return this.prisma.$transaction(async (tx) => {
      const target = await this.enrollmentRepo.findManualLessonProgressTarget(
        cohortId,
        lessonId,
        enrollmentId,
        { tx },
      );
      if (!target) {
        throw new HncaException({ code: "LESSON_NOT_FOUND", message: "Lesson not found." });
      }
      if (!isAdminBypass && !await this.enrollmentRepo.isTrainerAssignedToCohort(cohortId, actorUserId, { tx })) {
        throw new HncaException({ code: "NOT_ASSIGNED", message: "Trainer is not assigned to this cohort." });
      }
      if (!target.isReleased) {
        throw new HncaException({ code: "LESSON_NOT_RELEASED", message: "Lesson is not released." });
      }
      if (target.completionPolicy !== "manual") {
        throw new HncaException({ code: "LESSON_NOT_MANUAL", message: "Lesson completion is not manual." });
      }

      const completedAt = await this.enrollmentRepo.markManualLessonCompleted(
        target.enrollmentId,
        lessonId,
        { tx },
      );
      const progress = await recomputeLessonProgress(tx, target.enrollmentId, lessonId);
      if (progress.status !== "completed" || !progress.completedAt) {
        throw new Error("manual lesson completion did not produce completed progress");
      }
      await this.audit.write(tx, {
        ...auditContext,
        action: "web.lesson_progress.manual_complete",
        resourceType: "enrollment",
        resourceId: enrollmentId,
        beforeState: null,
        afterState: {
          lesson_id: lessonId.toString(),
          status: progress.status,
          completed_at: completedAt.toISOString(),
        },
      });
      return { status: "completed", completed_at: progress.completedAt.toISOString() };
    });
  }

  /**
   * Phòng vệ chung: cohort chưa có buổi nào ứng với `lessons.order_index = 3`
   * trong lịch (`cohort_sessions`) — không phải nhánh nghiệp vụ thật (mọi
   * cohort của khoá 9 buổi đều phải có Buổi 3), nhưng không được đoán mù nếu
   * dữ liệu thiếu.
   */
  private assertHasSession3(
    enrollment: EnrollmentWithContextRecord,
  ): asserts enrollment is EnrollmentWithContextRecord & {
    session3Date: Date;
  } {
    if (!enrollment.session3Date) {
      throw new HncaException({
        code: "INVALID_STATE_TRANSITION",
        message:
          "Cohort has no Buổi 3 session scheduled — cannot evaluate REF-01/defer window.",
      });
    }
  }

  /**
   * R-02 `GET /v1/me/enrollments` — chỉ chuyển tiếp xuống repository.
   *
   * Không lọc gì thêm ở đây CÓ CHỦ Ý: predicate đã nằm trong `WHERE` của query (§8b.2 nguyên
   * tắc 1). Thêm một tầng lọc ở application chỉ tạo cảm giác an toàn — nếu query sai thì dữ
   * liệu người khác đã rời khỏi database trước khi tầng này chạy.
   *
   * Danh sách rỗng là kết quả HỢP LỆ (học viên chưa vào lớp nào), không phải lỗi — khác với
   * ca "0 row = từ chối" của §8b.2 nguyên tắc 2, vốn nói về truy cập một resource cụ thể.
   */
  async listMyEnrollments(
    userId: bigint,
    status: string | null,
  ): Promise<MyEnrollmentRecord[]> {
    return this.enrollmentRepo.findMyEnrollments(userId, status);
  }
}
