import { Injectable } from "@nestjs/common";
import type { PrismaTransactionClient } from "../../common/database/base.repository";
import { PrismaService } from "../../common/database/prisma.service";

/** Trạng thái lớp được hiện trên trang Khóa học (`.ai/DC-khoa-hoc-danh-muc.md` §2). */
export const CATALOG_COHORT_STATUSES = ["enrollment_open", "upcoming"] as const;
const THUMBNAIL_TRANSACTION_MAX_WAIT_MS = 10_000;
export const THUMBNAIL_LOCK_TIMEOUT_MS = 5_000;
export const THUMBNAIL_TRANSACTION_TIMEOUT_MS = 75_000;

interface PrismaRawError {
  code?: unknown;
  meta?: { code?: unknown };
}

export class ThumbnailRowLockTimeoutError extends Error {
  constructor() {
    super("COURSE_THUMBNAIL_LOCK_TIMEOUT");
    this.name = "ThumbnailRowLockTimeoutError";
  }
}

function isThumbnailRowLockTimeout(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { code, meta } = error as PrismaRawError;
  return code === "P2010" && meta?.code === "55P03";
}

export interface CatalogCohortRow {
  id: bigint;
  courseId: bigint;
  code: string;
  title: string;
  deliveryMode: string;
  startDate: Date;
  timezone: string;
  status: string;
  priceAmount: string | null;
  priceCurrency: string | null;
}

export interface CatalogCourseRow {
  id: bigint;
  slug: string;
  title: string;
  description: string | null;
  thumbnailKey: string | null;
}

/**
 * Đọc cho trang "Khóa học" và công tắc quản trị. SQL tham số hoá; chỉ trả cột trong hợp đồng
 * (không capacity, không dữ liệu học viên khác).
 */
@Injectable()
export class CatalogRepository {
  constructor(private readonly prisma: PrismaService) {}

  async listListedCourses(): Promise<CatalogCourseRow[]> {
    return this.prisma.$queryRaw<CatalogCourseRow[]>`
      SELECT c.id, c.slug, c.title, c.description, c.thumbnail_key AS "thumbnailKey"
        FROM lop_hoc.courses c
       WHERE c.hien_tren_danh_muc = TRUE
       ORDER BY c.id`;
  }

  async listOpenCohorts(courseIds: bigint[]): Promise<CatalogCohortRow[]> {
    if (courseIds.length === 0) return [];
    return this.prisma.$queryRaw<CatalogCohortRow[]>`
      SELECT co.id, co.course_id AS "courseId", co.code, co.title, co.delivery_mode AS "deliveryMode",
             co.start_date AS "startDate", co.timezone, co.status,
             p.price_amount::text AS "priceAmount", p.currency AS "priceCurrency"
        FROM lop_hoc.cohorts co
        LEFT JOIN dang_ky.cohort_prices p ON p.cohort_id = co.id AND p.is_active = TRUE
       WHERE co.course_id = ANY(${courseIds}::bigint[])
         AND co.status = ANY(${[...CATALOG_COHORT_STATUSES]}::text[])
       ORDER BY co.start_date, co.id`;
  }

  /** Lớp đang ghi danh `active` của CHÍNH người hỏi, mỗi course một lớp (lớp mới nhất). */
  async myActiveCohortByCourse(userId: bigint, courseIds: bigint[]): Promise<Map<string, bigint>> {
    if (courseIds.length === 0) return new Map();
    const rows = await this.prisma.$queryRaw<Array<{ courseId: bigint; cohortId: bigint }>>`
      SELECT DISTINCT ON (co.course_id) co.course_id AS "courseId", co.id AS "cohortId"
        FROM lop_hoc.enrollments e
        JOIN lop_hoc.cohorts co ON co.id = e.cohort_id
       WHERE e.user_id = ${userId} AND e.status = 'active'
         AND co.course_id = ANY(${courseIds}::bigint[])
       ORDER BY co.course_id, co.start_date DESC, co.id DESC`;
    return new Map(rows.map((r) => [r.courseId.toString(), r.cohortId]));
  }

  async courseExists(courseId: bigint): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<Array<{ id: bigint }>>`
      SELECT id FROM lop_hoc.courses WHERE id = ${courseId}`;
    return rows.length > 0;
  }

  /** Giữ row lock trong lúc xác minh object, đổi key và dọn object cũ của cùng course. */
  async changeThumbnailKey(
    courseId: bigint,
    nextKey: string | null,
    verifyNextKey: () => Promise<void>,
    deletePreviousKey: (previousKey: string | null) => Promise<void>,
  ): Promise<boolean> {
    try {
      return await this.prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SET LOCAL lock_timeout = '5s'`;
          const previousKey = await this.lockThumbnailKey(courseId, tx);
          if (previousKey === undefined) return false;
          await verifyNextKey();
          await this.updateThumbnailKey(courseId, nextKey, tx);
          await deletePreviousKey(previousKey);
          return true;
        },
        { maxWait: THUMBNAIL_TRANSACTION_MAX_WAIT_MS, timeout: THUMBNAIL_TRANSACTION_TIMEOUT_MS },
      );
    } catch (error) {
      if (isThumbnailRowLockTimeout(error)) throw new ThumbnailRowLockTimeoutError();
      throw error;
    }
  }

  private async lockThumbnailKey(courseId: bigint, tx: PrismaTransactionClient): Promise<string | null | undefined> {
    const rows = await tx.$queryRaw<Array<{ thumbnailKey: string | null }>>`
      SELECT thumbnail_key AS "thumbnailKey"
        FROM lop_hoc.courses
       WHERE id = ${courseId}
       FOR UPDATE`;
    return rows[0]?.thumbnailKey;
  }

  private async updateThumbnailKey(courseId: bigint, key: string | null, tx: PrismaTransactionClient): Promise<void> {
    await tx.$executeRaw`
      UPDATE lop_hoc.courses
         SET thumbnail_key = ${key}, updated_at = now()
       WHERE id = ${courseId}`;
  }

  /** Trả `false` khi course không tồn tại. */
  async setListed(courseId: bigint, listed: boolean): Promise<boolean> {
    const n = await this.prisma.$executeRaw`
      UPDATE lop_hoc.courses SET hien_tren_danh_muc = ${listed}, updated_at = now() WHERE id = ${courseId}`;
    return n > 0;
  }
}
