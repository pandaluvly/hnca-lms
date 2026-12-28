import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { PrismaTransactionClient } from "../../common/database/base.repository";
import { PrismaService } from "../../common/database/prisma.service";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { AuditWriterService } from "../audit/audit-writer.service";
import type { AuditContext } from "../audit/audit.types";
import { OutboxWriterService } from "../events/outbox-writer.service";
import { hocBuEventId } from "./hoc-bu.event-id";
import { trangThaiHocBu } from "./hoc-bu.state";

interface OwedRow {
  enrollment_id: bigint;
  ho_ten: string;
  email: string;
  buoi_goc_id: bigint;
  so_thu_tu: number;
  ten_buoi: string;
  ngay_goc: Date;
  hoc_bu_id: bigint | null;
  buoi_bu_id: bigint | null;
  bu_cohort_id: bigint | null;
  bu_ten_lop: string | null;
  bu_timezone: string | null;
  ngay_bu: Date | null;
  bu_huy: boolean | null;
  bu_da_ket_thuc: boolean | null;
  bu_diem_danh: string | null;
}

const ATTENDED = new Set(["present", "late"]);

function notFound(code: "COHORT_NOT_FOUND" | "SESSION_NOT_FOUND" | "NOT_FOUND", message: string): HncaException {
  return new HncaException({ code, message });
}

function invalid(reason: string, message: string): HncaException {
  return new HncaException({ code: "VALIDATION_FAILED", message, details: { reason } });
}

function alreadyScheduled(): HncaException {
  return new HncaException({
    code: "INVALID_STATE_TRANSITION",
    message: "Buổi vắng này đã có lịch học bù đang hiệu lực.",
    details: { reason: "da_xep" },
  });
}

function isUniqueViolation(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
  const text = JSON.stringify(error.meta ?? {});
  return (error.code === "P2002" || error.code === "P2010") && (text.includes("uq_hoc_bu_dang_xep") || text.includes("23505"));
}

@Injectable()
export class HocBuService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditWriterService,
    private readonly outbox: OutboxWriterService,
  ) {}

  private async requireCohort(tx: PrismaTransactionClient, cohortId: bigint): Promise<void> {
    const rows = await tx.$queryRaw<{ id: bigint }[]>`SELECT id FROM lop_hoc.cohorts WHERE id = ${cohortId}`;
    if (rows.length === 0) throw notFound("COHORT_NOT_FOUND", "Cohort not found.");
  }

  /** Nợ buổi của một lớp: mỗi dòng là một học viên × một buổi đã kết thúc mà chính họ chưa có mặt, kèm trạng thái học bù. */
  async listOwed(cohortId: bigint) {
    return this.prisma.$transaction(async (tx) => {
      await this.requireCohort(tx, cohortId);
      const rows = await tx.$queryRaw<OwedRow[]>`
        WITH ord AS (
          SELECT s.id, s.cohort_id, s.lesson_id, s.session_date, s.duration_minutes,
                 row_number() OVER (ORDER BY s.session_date, s.id)::int AS so_thu_tu
          FROM lop_hoc.cohort_sessions s
          WHERE s.cohort_id = ${cohortId} AND s.status <> 'cancelled'
        )
        SELECT e.id AS enrollment_id, u.ho_ten, u.email,
               o.id AS buoi_goc_id, o.so_thu_tu, l.title AS ten_buoi, o.session_date AS ngay_goc,
               hb.id AS hoc_bu_id, hb.buoi_bu_id, bc.id AS bu_cohort_id, bc.title AS bu_ten_lop, bc.timezone AS bu_timezone,
               bs.session_date AS ngay_bu, (bs.status = 'cancelled') AS bu_huy,
               (bs.session_date + make_interval(mins => bs.duration_minutes) <= now()) AS bu_da_ket_thuc,
               bar.status AS bu_diem_danh
        FROM lop_hoc.enrollments e
        JOIN he_thong.nguoi_dung u ON u.id = e.user_id
        JOIN ord o ON o.session_date + make_interval(mins => o.duration_minutes) <= now()
        JOIN lop_hoc.lessons l ON l.id = o.lesson_id
        LEFT JOIN lop_hoc.attendance_records ar ON ar.enrollment_id = e.id AND ar.cohort_session_id = o.id
        LEFT JOIN lop_hoc.hoc_bu hb ON hb.enrollment_id = e.id AND hb.buoi_goc_id = o.id AND hb.trang_thai = 'da_xep'
        LEFT JOIN lop_hoc.cohort_sessions bs ON bs.id = hb.buoi_bu_id
        LEFT JOIN lop_hoc.cohorts bc ON bc.id = bs.cohort_id
        LEFT JOIN lop_hoc.attendance_records bar ON bar.enrollment_id = e.id AND bar.cohort_session_id = hb.buoi_bu_id
        WHERE e.cohort_id = ${cohortId}
          AND e.status IN ('active', 'completed')
          AND (ar.status IS NULL OR ar.status NOT IN ('present', 'late'))
        ORDER BY u.ho_ten, e.id, o.so_thu_tu`;
      return {
        no_buoi: rows.map((row) => ({
          enrollment_id: row.enrollment_id.toString(),
          ho_ten: row.ho_ten,
          email: row.email,
          buoi_goc: {
            id: row.buoi_goc_id.toString(),
            so_thu_tu: row.so_thu_tu,
            ten_buoi: row.ten_buoi,
            ngay: row.ngay_goc.toISOString(),
          },
          trang_thai: trangThaiHocBu(row),
          hoc_bu: row.hoc_bu_id === null
            ? null
            : {
              id: row.hoc_bu_id.toString(),
              buoi_bu_id: row.buoi_bu_id!.toString(),
              lop_id: row.bu_cohort_id!.toString(),
              ten_lop: row.bu_ten_lop!,
              timezone: row.bu_timezone!,
              ngay: row.ngay_bu!.toISOString(),
            },
        })),
      };
    });
  }

  /** Buổi của lớp khác cùng khoá, còn ở tương lai, để chọn học bù; buổi cùng thứ tự và tên bài được đánh dấu gợi ý. */
  async listCandidates(cohortId: bigint, buoiGocId: bigint) {
    return this.prisma.$transaction(async (tx) => {
      await this.requireCohort(tx, cohortId);
      const goc = await tx.$queryRaw<{ order_index: number; title: string }[]>`
        SELECT l.order_index, l.title
        FROM lop_hoc.cohort_sessions s JOIN lop_hoc.lessons l ON l.id = s.lesson_id
        WHERE s.id = ${buoiGocId} AND s.cohort_id = ${cohortId} AND s.status <> 'cancelled'`;
      if (goc.length === 0) throw notFound("SESSION_NOT_FOUND", "Cohort session not found.");
      const { order_index: orderIndex, title } = goc[0]!;
      const rows = await tx.$queryRaw<
        { id: bigint; cohort_id: bigint; ten_lop: string; timezone: string; ngay: Date; duration_minutes: number; ten_buoi: string; so_thu_tu: number; goi_y: boolean }[]
      >`
        SELECT bs.id, bs.cohort_id, bc.title AS ten_lop, bc.timezone, bs.session_date AS ngay, bs.duration_minutes,
               l.title AS ten_buoi,
               (SELECT count(*)::int FROM lop_hoc.cohort_sessions p
                 WHERE p.cohort_id = bs.cohort_id AND p.status <> 'cancelled'
                   AND (p.session_date, p.id) <= (bs.session_date, bs.id)) AS so_thu_tu,
               (l.order_index = ${orderIndex} AND l.title = ${title}) AS goi_y
        FROM lop_hoc.cohorts gc
        JOIN lop_hoc.cohorts bc ON bc.course_id = gc.course_id AND bc.id <> gc.id AND bc.status <> 'archived'
        JOIN lop_hoc.cohort_sessions bs ON bs.cohort_id = bc.id AND bs.status <> 'cancelled' AND bs.session_date > now()
        JOIN lop_hoc.lessons l ON l.id = bs.lesson_id
        WHERE gc.id = ${cohortId}
        ORDER BY goi_y DESC, bs.session_date, bs.id`;
      return {
        buoi: rows.map((row) => ({
          id: row.id.toString(),
          lop_id: row.cohort_id.toString(),
          ten_lop: row.ten_lop,
          timezone: row.timezone,
          ngay: row.ngay.toISOString(),
          thoi_luong_phut: row.duration_minutes,
          so_thu_tu: row.so_thu_tu,
          ten_buoi: row.ten_buoi,
          goi_y: row.goi_y,
        })),
      };
    });
  }

  /** Với mỗi buổi còn ở tương lai của lớp: học viên các lớp khác cùng khoá (kể cả lớp đã lưu trữ) đang nợ buổi cùng thứ tự bài mà chưa có lịch học bù. */
  async listHints(cohortId: bigint) {
    return this.prisma.$transaction(async (tx) => {
      await this.requireCohort(tx, cohortId);
      const rows = await tx.$queryRaw<
        { buoi_id: bigint; so_thu_tu: number; enrollment_id: bigint; ho_ten: string; lop_id: bigint; ten_lop: string; buoi_goc_id: bigint }[]
      >`
        SELECT t.id AS buoi_id,
               (SELECT count(*)::int FROM lop_hoc.cohort_sessions p
                 WHERE p.cohort_id = t.cohort_id AND p.status <> 'cancelled'
                   AND (p.session_date, p.id) <= (t.session_date, t.id)) AS so_thu_tu,
               e.id AS enrollment_id, u.ho_ten, oc.id AS lop_id, oc.title AS ten_lop, o.id AS buoi_goc_id
        FROM lop_hoc.cohort_sessions t
        JOIN lop_hoc.cohorts c ON c.id = t.cohort_id
        JOIN lop_hoc.lessons lt ON lt.id = t.lesson_id
        JOIN lop_hoc.cohorts oc ON oc.course_id = c.course_id AND oc.id <> c.id
        JOIN lop_hoc.enrollments e ON e.cohort_id = oc.id AND e.status IN ('active', 'completed')
        JOIN he_thong.nguoi_dung u ON u.id = e.user_id
        JOIN lop_hoc.cohort_sessions o ON o.cohort_id = oc.id AND o.status <> 'cancelled'
          AND o.session_date + make_interval(mins => o.duration_minutes) <= now()
        JOIN lop_hoc.lessons lo ON lo.id = o.lesson_id AND lo.order_index = lt.order_index
        LEFT JOIN lop_hoc.attendance_records ar ON ar.enrollment_id = e.id AND ar.cohort_session_id = o.id
        WHERE t.cohort_id = ${cohortId} AND t.status <> 'cancelled' AND t.session_date > now()
          AND (ar.status IS NULL OR ar.status NOT IN ('present', 'late'))
          AND NOT EXISTS (
            SELECT 1 FROM lop_hoc.hoc_bu hb
            WHERE hb.enrollment_id = e.id AND hb.buoi_goc_id = o.id AND hb.trang_thai = 'da_xep'
          )
        ORDER BY t.session_date, t.id, u.ho_ten, e.id`;
      const bySession = new Map<string, { buoi_id: string; so_thu_tu: number; hoc_vien: unknown[] }>();
      for (const row of rows) {
        const key = row.buoi_id.toString();
        const entry = bySession.get(key) ?? { buoi_id: key, so_thu_tu: row.so_thu_tu, hoc_vien: [] };
        entry.hoc_vien.push({
          enrollment_id: row.enrollment_id.toString(),
          ho_ten: row.ho_ten,
          lop_id: row.lop_id.toString(),
          ten_lop: row.ten_lop,
          buoi_goc_id: row.buoi_goc_id.toString(),
        });
        bySession.set(key, entry);
      }
      return {
        buoi: [...bySession.values()].map((entry) => ({ ...entry, so_hoc_vien: entry.hoc_vien.length })),
      };
    });
  }

  async assign(
    cohortId: bigint,
    input: { enrollmentId: bigint; buoiGocId: bigint; buoiBuId: bigint },
    actorId: bigint,
    audit: AuditContext,
    correlationId?: string,
  ) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.requireCohort(tx, cohortId);
        const enrollments = await tx.$queryRaw<{ id: bigint; user_id: bigint; status: string }[]>`
          SELECT id, user_id, status FROM lop_hoc.enrollments
          WHERE id = ${input.enrollmentId} AND cohort_id = ${cohortId}
          FOR UPDATE`;
        const enrollment = enrollments[0];
        if (!enrollment) throw notFound("NOT_FOUND", "Enrollment not found in this cohort.");
        if (enrollment.status !== "active" && enrollment.status !== "completed") {
          throw new HncaException({
            code: "INVALID_STATE_TRANSITION",
            message: "Ghi danh này không còn hiệu lực để xếp học bù.",
            details: { reason: "ghi_danh_khong_hop_le" },
          });
        }

        const goc = await tx.$queryRaw<{ da_ket_thuc: boolean; diem_danh: string | null }[]>`
          SELECT (s.session_date + make_interval(mins => s.duration_minutes) <= now()) AS da_ket_thuc,
                 (SELECT ar.status FROM lop_hoc.attendance_records ar
                   WHERE ar.enrollment_id = ${input.enrollmentId} AND ar.cohort_session_id = s.id) AS diem_danh
          FROM lop_hoc.cohort_sessions s
          WHERE s.id = ${input.buoiGocId} AND s.cohort_id = ${cohortId} AND s.status <> 'cancelled'`;
        const missed = goc[0];
        if (!missed) throw notFound("SESSION_NOT_FOUND", "Cohort session not found.");
        if (!missed.da_ket_thuc || (missed.diem_danh !== null && ATTENDED.has(missed.diem_danh))) {
          throw new HncaException({
            code: "INVALID_STATE_TRANSITION",
            message: "Buổi này chưa phải buổi vắng của học viên.",
            details: { reason: "khong_no_buoi" },
          });
        }

        const bu = await tx.$queryRaw<
          { cohort_id: bigint; course_id: bigint; cohort_status: string; status: string; con_tuong_lai: boolean }[]
        >`
          SELECT bs.cohort_id, bc.course_id, bc.status AS cohort_status, bs.status, (bs.session_date > now()) AS con_tuong_lai
          FROM lop_hoc.cohort_sessions bs JOIN lop_hoc.cohorts bc ON bc.id = bs.cohort_id
          WHERE bs.id = ${input.buoiBuId}`;
        const makeUp = bu[0];
        if (!makeUp) throw notFound("SESSION_NOT_FOUND", "Cohort session not found.");
        if (makeUp.cohort_id === cohortId) throw invalid("cung_lop", "Buổi học bù phải thuộc một lớp khác.");
        const own = await tx.$queryRaw<{ course_id: bigint }[]>`SELECT course_id FROM lop_hoc.cohorts WHERE id = ${cohortId}`;
        if (own[0]!.course_id !== makeUp.course_id) throw invalid("khac_khoa", "Buổi học bù phải thuộc cùng khoá học.");
        if (makeUp.cohort_status === "archived") throw invalid("lop_da_luu_tru", "Lớp của buổi học bù đã lưu trữ.");
        if (makeUp.status === "cancelled") throw invalid("buoi_da_huy", "Buổi học bù đã bị huỷ.");
        if (!makeUp.con_tuong_lai) throw invalid("buoi_da_qua", "Buổi học bù phải còn ở tương lai.");

        const enrolledThere = await tx.$queryRaw<{ id: bigint }[]>`
          SELECT id FROM lop_hoc.enrollments
          WHERE cohort_id = ${makeUp.cohort_id} AND user_id = ${enrollment.user_id}
            AND status NOT IN ('withdrawn', 'transferred', 'refunded')`;
        if (enrolledThere.length > 0) {
          throw new HncaException({
            code: "INVALID_STATE_TRANSITION",
            message: "Học viên đã ghi danh lớp này, chọn buổi ở lớp khác",
            details: { reason: "da_ghi_danh_lop_bu" },
          });
        }

        const existing = await tx.$queryRaw<{ id: bigint }[]>`
          SELECT id FROM lop_hoc.hoc_bu
          WHERE enrollment_id = ${input.enrollmentId} AND buoi_goc_id = ${input.buoiGocId} AND trang_thai = 'da_xep'`;
        if (existing.length > 0) throw alreadyScheduled();

        const inserted = await tx.$queryRaw<{ id: bigint }[]>`
          INSERT INTO lop_hoc.hoc_bu (enrollment_id, buoi_goc_id, buoi_bu_id, xep_by)
          VALUES (${input.enrollmentId}, ${input.buoiGocId}, ${input.buoiBuId}, ${actorId})
          RETURNING id`;
        const id = inserted[0]!.id;
        await this.outbox.emit(tx, {
          eventType: "hoc_bu.scheduled",
          aggregateId: id,
          eventId: hocBuEventId(id, "scheduled"),
          payload: { hoc_bu_id: id.toString(), cohort_id: cohortId.toString(), user_id: enrollment.user_id.toString() },
          correlationId,
        });
        await this.audit.write(tx, {
          actorId: audit.actorId,
          kenh: audit.kenh,
          action: "web.hoc_bu.assign",
          resourceType: "hoc_bu",
          resourceId: id,
          beforeState: null,
          afterState: {
            enrollment_id: input.enrollmentId.toString(),
            buoi_goc_id: input.buoiGocId.toString(),
            buoi_bu_id: input.buoiBuId.toString(),
          },
          ipAddress: audit.ipAddress,
          userAgent: audit.userAgent,
        });
        return {
          id: id.toString(),
          enrollment_id: input.enrollmentId.toString(),
          buoi_goc_id: input.buoiGocId.toString(),
          buoi_bu_id: input.buoiBuId.toString(),
          trang_thai: "da_xep" as const,
        };
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw alreadyScheduled();
      throw error;
    }
  }

  async cancel(id: bigint, actorId: bigint, audit: AuditContext, correlationId?: string) {
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.$queryRaw<{ id: bigint; enrollment_id: bigint; buoi_goc_id: bigint; buoi_bu_id: bigint }[]>`
        UPDATE lop_hoc.hoc_bu
        SET trang_thai = 'da_huy', huy_by = ${actorId}, huy_at = now()
        WHERE id = ${id} AND trang_thai = 'da_xep'
        RETURNING id, enrollment_id, buoi_goc_id, buoi_bu_id`;
      const row = updated[0];
      if (!row) {
        const exists = await tx.$queryRaw<{ id: bigint }[]>`SELECT id FROM lop_hoc.hoc_bu WHERE id = ${id}`;
        if (exists.length === 0) throw notFound("NOT_FOUND", "Make-up not found.");
        throw new HncaException({
          code: "INVALID_STATE_TRANSITION",
          message: "Lịch học bù này đã được huỷ.",
          details: { reason: "da_huy" },
        });
      }
      const owner = await tx.$queryRaw<{ user_id: bigint; cohort_id: bigint }[]>`
        SELECT user_id, cohort_id FROM lop_hoc.enrollments WHERE id = ${row.enrollment_id}`;
      await this.outbox.emit(tx, {
        eventType: "hoc_bu.cancelled",
        aggregateId: row.id,
        eventId: hocBuEventId(row.id, "cancelled"),
        payload: { hoc_bu_id: row.id.toString(), cohort_id: owner[0]!.cohort_id.toString(), user_id: owner[0]!.user_id.toString() },
        correlationId,
      });
      await this.audit.write(tx, {
        actorId: audit.actorId,
        kenh: audit.kenh,
        action: "web.hoc_bu.cancel",
        resourceType: "hoc_bu",
        resourceId: row.id,
        beforeState: { trang_thai: "da_xep" },
        afterState: { trang_thai: "da_huy" },
        ipAddress: audit.ipAddress,
        userAgent: audit.userAgent,
      });
      return { id: row.id.toString(), trang_thai: "da_huy" as const };
    });
  }
}
