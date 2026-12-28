import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { PrismaTransactionClient } from "../../common/database/base.repository";
import { PrismaService } from "../../common/database/prisma.service";

/** Một chương của bản ghi buổi (`lop_hoc.session_video_chapters`). `visible` = `approved_at IS NOT NULL`. */
export interface VideoChapterRow {
  readonly id: bigint;
  readonly startSec: number;
  readonly title: string;
  readonly source: string;
  readonly visible: boolean;
}

/**
 * Chương thuộc về đúng một trong hai: buổi học (`cohort_session_id`) hoặc bài video của mục Tài liệu (`bai_viet_id`) — cùng
 * một bảng, cùng quy tắc, chỉ khác cột chọn dòng. Mọi câu theo đích đi qua `scopeOf`, nên chương của đích này không bao giờ
 * lọt vào câu của đích kia.
 */
export type ChapterTarget = { readonly kind: "session" | "video"; readonly id: bigint };

function scopeOf(target: ChapterTarget): Prisma.Sql {
  return target.kind === "session"
    ? Prisma.sql`cohort_session_id = ${target.id}`
    : Prisma.sql`bai_viet_id = ${target.id}`;
}

function columnOf(target: ChapterTarget): Prisma.Sql {
  return target.kind === "session" ? Prisma.sql`cohort_session_id` : Prisma.sql`bai_viet_id`;
}

type RawChapter = { id: bigint; start_sec: number; title: string; source: string; visible: boolean };

function toChapter(row: RawChapter): VideoChapterRow {
  return { id: row.id, startSec: row.start_sec, title: row.title, source: row.source, visible: row.visible };
}

@Injectable()
export class VideoChaptersRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Chương học viên được thấy: đã duyệt, xếp theo giây. */
  async findVisibleChapters(target: ChapterTarget): Promise<VideoChapterRow[]> {
    const rows = await this.prisma.$queryRaw<RawChapter[]>`
      SELECT id, start_sec, title, source, true AS visible
        FROM lop_hoc.session_video_chapters
       WHERE ${scopeOf(target)} AND approved_at IS NOT NULL
       ORDER BY start_sec, id
    `;
    return rows.map(toChapter);
  }

  /**
   * Mọi chương của buổi cho màn staff, kèm cổng quyền đọc cùng vế với `findStaffRecordingRows`: admin, `session_staff`
   * của đúng buổi, hoặc `trainer_assignments` của lớp. `null` = không có quyền hoặc buổi không tồn tại.
   */
  async findStaffChapters(userId: bigint, sessionId: bigint, isAdmin: boolean): Promise<VideoChapterRow[] | null> {
    const rows = await this.prisma.$queryRaw<Array<RawChapter | { id: null }>>`
      WITH gate AS (
        SELECT cs.id
          FROM lop_hoc.cohort_sessions cs
         WHERE cs.id = ${sessionId}
           AND (
             ${isAdmin}::boolean
             OR EXISTS (SELECT 1 FROM lop_hoc.session_staff ss WHERE ss.cohort_session_id = cs.id AND ss.user_id = ${userId})
             OR EXISTS (SELECT 1 FROM lop_hoc.trainer_assignments ta WHERE ta.cohort_id = cs.cohort_id AND ta.trainer_id = ${userId})
           )
      )
      SELECT ch.id, ch.start_sec, ch.title, ch.source, ch.approved_at IS NOT NULL AS visible
        FROM gate
        LEFT JOIN lop_hoc.session_video_chapters ch ON ch.cohort_session_id = gate.id
       ORDER BY ch.start_sec, ch.id
    `;
    if (rows.length === 0) return null;
    return rows.flatMap((row) => (row.id === null ? [] : [toChapter(row as RawChapter)]));
  }

  /**
   * Mọi chương của bài video (cả chương chờ duyệt) cho staff. `null` = id không phải bài `loai = video` còn sống. Quyền theo vai
   * đã chặn ở route; video không thuộc lớp nào nên không có vế "được gán lớp".
   */
  async findStaffVideoChapters(baiId: bigint): Promise<VideoChapterRow[] | null> {
    const rows = await this.prisma.$queryRaw<Array<RawChapter | { id: null }>>`
      WITH gate AS (
        SELECT id FROM lop_hoc.bai_viet WHERE id = ${baiId} AND loai = 'video' AND xoa_luc IS NULL
      )
      SELECT ch.id, ch.start_sec, ch.title, ch.source, ch.approved_at IS NOT NULL AS visible
        FROM gate
        LEFT JOIN lop_hoc.session_video_chapters ch ON ch.bai_viet_id = gate.id
       ORDER BY ch.start_sec, ch.id
    `;
    if (rows.length === 0) return null;
    return rows.flatMap((row) => (row.id === null ? [] : [toChapter(row as RawChapter)]));
  }

  /** Khoá dòng bài video tới hết transaction (cùng vai trò `lockSession`). `false` = không phải bài `loai = video` còn sống. */
  async lockVideo(tx: PrismaTransactionClient, baiId: bigint): Promise<boolean> {
    const rows = await tx.$queryRaw<Array<{ id: bigint }>>`
      SELECT id FROM lop_hoc.bai_viet WHERE id = ${baiId} AND loai = 'video' AND xoa_luc IS NULL FOR UPDATE
    `;
    return rows.length > 0;
  }

  /** Khoá dòng buổi tới hết transaction: mọi lệnh ghi chương của một buổi đi qua đây nên chạy nối tiếp nhau. */
  async lockSession(tx: PrismaTransactionClient, sessionId: bigint): Promise<{ cohortId: bigint } | null> {
    const rows = await tx.$queryRaw<Array<{ cohort_id: bigint }>>`
      SELECT cohort_id FROM lop_hoc.cohort_sessions WHERE id = ${sessionId} FOR UPDATE
    `;
    return rows[0] ? { cohortId: rows[0].cohort_id } : null;
  }

  async isAssignedToCohort(tx: PrismaTransactionClient, cohortId: bigint, userId: bigint): Promise<boolean> {
    const rows = await tx.$queryRaw<Array<{ ok: number }>>`
      SELECT 1 AS ok FROM lop_hoc.trainer_assignments WHERE cohort_id = ${cohortId} AND trainer_id = ${userId} LIMIT 1
    `;
    return rows.length > 0;
  }

  async findChapter(tx: PrismaTransactionClient, target: ChapterTarget, chapterId: bigint): Promise<VideoChapterRow | null> {
    const rows = await tx.$queryRaw<RawChapter[]>`
      SELECT id, start_sec, title, source, approved_at IS NOT NULL AS visible
        FROM lop_hoc.session_video_chapters
       WHERE id = ${chapterId} AND ${scopeOf(target)}
    `;
    return rows[0] ? toChapter(rows[0]) : null;
  }

  /** Có chương KHÁC `exceptId` của đích đã đứng ở giây này chưa (UNIQUE `cohort_session_id, start_sec` / `bai_viet_id, start_sec`). */
  async isStartTaken(tx: PrismaTransactionClient, target: ChapterTarget, startSec: number, exceptId: bigint | null): Promise<boolean> {
    const rows = await tx.$queryRaw<Array<{ ok: number }>>`
      SELECT 1 AS ok FROM lop_hoc.session_video_chapters
       WHERE ${scopeOf(target)} AND start_sec = ${startSec}
         AND (${exceptId}::bigint IS NULL OR id <> ${exceptId}::bigint)
       LIMIT 1
    `;
    return rows.length > 0;
  }

  /** Chương staff tạo hiện ngay cho học viên: duyệt bởi chính người tạo. */
  async insertChapter(
    tx: PrismaTransactionClient,
    target: ChapterTarget,
    actorId: bigint,
    startSec: number,
    title: string,
  ): Promise<VideoChapterRow> {
    const rows = await tx.$queryRaw<RawChapter[]>`
      INSERT INTO lop_hoc.session_video_chapters
        (${columnOf(target)}, start_sec, title, source, approved_at, approved_by, created_by)
      VALUES (${target.id}, ${startSec}, ${title}, 'staff', now(), ${actorId}, ${actorId})
      RETURNING id, start_sec, title, source, approved_at IS NOT NULL AS visible
    `;
    return toChapter(rows[0]!);
  }

  /** Ẩn = bỏ duyệt (`approved_at`, `approved_by` về NULL); hiện lại = duyệt bởi người sửa. Không xoá dòng. */
  async updateChapter(
    tx: PrismaTransactionClient,
    chapterId: bigint,
    actorId: bigint,
    next: { readonly startSec: number; readonly title: string; readonly visible: boolean },
  ): Promise<VideoChapterRow> {
    const rows = await tx.$queryRaw<RawChapter[]>`
      UPDATE lop_hoc.session_video_chapters
         SET start_sec = ${next.startSec},
             title = ${next.title},
             approved_at = CASE WHEN ${next.visible}::boolean THEN COALESCE(approved_at, now()) END,
             approved_by = CASE WHEN ${next.visible}::boolean THEN COALESCE(approved_by, ${actorId}) END,
             updated_at = now()
       WHERE id = ${chapterId}
      RETURNING id, start_sec, title, source, approved_at IS NOT NULL AS visible
    `;
    return toChapter(rows[0]!);
  }
}
