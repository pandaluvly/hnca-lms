import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../common/database/prisma.service";
import type {
  KnowledgeDocumentRecord,
  KnowledgeDocumentScope,
  KnowledgeDocumentSource,
  KnowledgeReadScope,
  KnowledgeTarget,
  ReadableKnowledgeDocument,
} from "./knowledge-documents.types";

interface RawDocumentRow {
  id: bigint;
  title: string;
  mime_type: string;
  file_size_bytes: bigint;
  ingest_status: string;
  ingested_at: Date | null;
  created_at: Date;
  uploaded_by_name: string | null;
  nguon: KnowledgeDocumentSource;
  repo_path: string | null;
}

function toRecord(row: RawDocumentRow): KnowledgeDocumentRecord {
  return {
    id: row.id,
    title: row.title,
    mimeType: row.mime_type,
    fileSizeBytes: row.file_size_bytes,
    ingestStatus: row.ingest_status,
    ingestedAt: row.ingested_at,
    createdAt: row.created_at,
    uploadedByName: row.uploaded_by_name,
    nguon: row.nguon,
    repoPath: row.repo_path,
  };
}

/** Điều kiện "tài liệu thuộc đúng phạm vi này" — dùng chung cho đọc, tải, xoá. */
function targetPredicate(target: KnowledgeTarget): Prisma.Sql {
  if (target.scope === "global") return Prisma.sql`kd.scope = 'global'`;
  return target.scope === "course"
    ? Prisma.sql`kd.scope = 'course' AND kd.course_id = ${target.targetId}`
    : Prisma.sql`kd.scope = 'cohort' AND kd.cohort_id = ${target.targetId}`;
}

/** Điều kiện "tài liệu nằm trong phạm vi đọc này" (chưa gồm `deleted_at`). */
function readScopePredicate(scope: KnowledgeReadScope): Prisma.Sql {
  if (scope.kind === "all") return Prisma.sql`TRUE`;
  if (scope.kind === "trainer") {
    return Prisma.sql`(
      kd.scope = 'global'
      OR (kd.scope = 'cohort' AND EXISTS (
        SELECT 1 FROM lop_hoc.trainer_assignments ta
         WHERE ta.cohort_id = kd.cohort_id AND ta.trainer_id = ${scope.trainerId}))
      OR (kd.scope = 'course' AND EXISTS (
        SELECT 1 FROM lop_hoc.cohorts co2
          JOIN lop_hoc.trainer_assignments ta ON ta.cohort_id = co2.id
         WHERE co2.course_id = kd.course_id AND ta.trainer_id = ${scope.trainerId}))
    )`;
  }
  const inList = (ids: readonly bigint[]): Prisma.Sql => (ids.length === 0 ? Prisma.sql`NULL` : Prisma.join([...ids]));
  return Prisma.sql`(
    kd.scope = 'global'
    OR (kd.scope = 'course' AND kd.course_id IN (${inList(scope.courseIds)}))
    OR (kd.scope = 'cohort' AND kd.cohort_id IN (${inList(scope.cohortIds)}))
  )`;
}

interface RawReadableRow {
  id: bigint;
  title: string;
  scope: string;
  storage_key: string | null;
  mime_type: string;
  nguon: KnowledgeDocumentSource;
  noi_dung: string | null;
  cohort_code: string | null;
}

function toReadable(row: RawReadableRow): ReadableKnowledgeDocument {
  return {
    id: row.id,
    title: row.title,
    scope: row.scope as KnowledgeDocumentScope,
    storageKey: row.storage_key,
    mimeType: row.mime_type,
    nguon: row.nguon,
    noiDung: row.noi_dung,
    cohortCode: row.cohort_code,
  };
}

/** Thoát `%`, `_`, `\` để chuỗi người dùng nhập khớp nguyên văn trong `ILIKE ... ESCAPE '\'`. */
function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * Đọc/ghi `lop_hoc.knowledge_documents` cho phần quản trị. Prisma chưa có model cho bảng này nên
 * dùng SQL tham số hoá. `storage_key` chỉ đọc ra ở `findStorageKey` cho việc ký link tải; `noi_dung` (bài nguồn
 * repo) chỉ đọc ra ở hai hàm `findReadable*`.
 */
@Injectable()
export class KnowledgeDocumentsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async courseExists(courseId: bigint): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<Array<{ id: bigint }>>`
      SELECT id FROM lop_hoc.courses WHERE id = ${courseId}`;
    return rows.length > 0;
  }

  async findCohortCourse(cohortId: bigint): Promise<{ courseId: bigint; courseTitle: string } | null> {
    const rows = await this.prisma.$queryRaw<Array<{ course_id: bigint; course_title: string }>>`
      SELECT c.id AS course_id, c.title AS course_title
        FROM lop_hoc.cohorts co
        JOIN lop_hoc.courses c ON c.id = co.course_id
       WHERE co.id = ${cohortId}`;
    const row = rows[0];
    return row ? { courseId: row.course_id, courseTitle: row.course_title } : null;
  }

  async listActive(target: KnowledgeTarget): Promise<KnowledgeDocumentRecord[]> {
    const rows = await this.prisma.$queryRaw<RawDocumentRow[]>`
      SELECT kd.id, kd.title, kd.mime_type, kd.file_size_bytes, kd.ingest_status, kd.ingested_at,
             kd.created_at, u.ho_ten AS uploaded_by_name, kd.nguon, kd.repo_path
        FROM lop_hoc.knowledge_documents kd
        LEFT JOIN he_thong.nguoi_dung u ON u.id = kd.uploaded_by
       WHERE ${targetPredicate(target)} AND kd.deleted_at IS NULL
       ORDER BY kd.created_at DESC, kd.id DESC`;
    return rows.map(toRecord);
  }

  /** `storageKey` là `null` với bài nguồn repo (không có tệp trên R2). */
  async findStorageKey(
    target: KnowledgeTarget,
    documentId: bigint,
  ): Promise<{ storageKey: string | null; mimeType: string; nguon: KnowledgeDocumentSource } | null> {
    const rows = await this.prisma.$queryRaw<
      Array<{ storage_key: string | null; mime_type: string; nguon: KnowledgeDocumentSource }>
    >`
      SELECT kd.storage_key, kd.mime_type, kd.nguon FROM lop_hoc.knowledge_documents kd
       WHERE kd.id = ${documentId} AND ${targetPredicate(target)} AND kd.deleted_at IS NULL`;
    const row = rows[0];
    return row ? { storageKey: row.storage_key, mimeType: row.mime_type, nguon: row.nguon } : null;
  }

  /** Nguồn của một tài liệu CÒN SỐNG thuộc phạm vi này; `null` nếu không có. */
  async findSource(target: KnowledgeTarget, documentId: bigint): Promise<KnowledgeDocumentSource | null> {
    const rows = await this.prisma.$queryRaw<Array<{ nguon: KnowledgeDocumentSource }>>`
      SELECT kd.nguon FROM lop_hoc.knowledge_documents kd
       WHERE kd.id = ${documentId} AND ${targetPredicate(target)} AND kd.deleted_at IS NULL`;
    return rows[0]?.nguon ?? null;
  }

  /**
   * Chèn tài liệu `pending`. Khoá advisory theo `storage_key` trong cùng transaction để hai lượt
   * xác nhận cùng một upload không tạo hai dòng (bảng không có UNIQUE trên cột này).
   * `beforeInsert` (chép tệp sang key chính thức) chạy trong khoá, SAU khi biết key chưa có dòng,
   * nên không bao giờ chép đè tệp của tài liệu đã xác nhận. Trả `null` nếu key đã có dòng.
   */
  async insertPending(input: {
    target: KnowledgeTarget;
    title: string;
    storageKey: string;
    mimeType: string;
    fileSizeBytes: number;
    uploadedBy: bigint;
  }, beforeInsert: () => Promise<void>): Promise<KnowledgeDocumentRecord | null> {
    const { target } = input;
    const courseId = target.scope === "course" ? target.targetId : null;
    const cohortId = target.scope === "cohort" ? target.targetId : null;
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${input.storageKey}, 0))`;
      const existing = await tx.$queryRaw<Array<{ id: bigint }>>`
        SELECT id FROM lop_hoc.knowledge_documents WHERE storage_key = ${input.storageKey}`;
      if (existing.length > 0) return null;
      await beforeInsert();
      const rows = await tx.$queryRaw<RawDocumentRow[]>`
        WITH ins AS (
          INSERT INTO lop_hoc.knowledge_documents
            (scope, course_id, cohort_id, title, storage_key, mime_type, file_size_bytes, uploaded_by)
          VALUES (${input.target.scope}, ${courseId}, ${cohortId}, ${input.title}, ${input.storageKey},
                  ${input.mimeType}, ${BigInt(input.fileSizeBytes)}, ${input.uploadedBy})
          RETURNING id, title, mime_type, file_size_bytes, ingest_status, ingested_at, created_at, uploaded_by
        )
        SELECT ins.id, ins.title, ins.mime_type, ins.file_size_bytes, ins.ingest_status, ins.ingested_at,
               ins.created_at, u.ho_ten AS uploaded_by_name
          FROM ins LEFT JOIN he_thong.nguoi_dung u ON u.id = ins.uploaded_by`;
      return toRecord(rows[0]!);
    }, { timeout: 20_000 });
  }

  /**
   * Xoá mềm tài liệu tải lên; trả số dòng bị đánh dấu (0 = không có tài liệu tải lên còn sống thuộc phạm vi này).
   * Bài nguồn repo không bao giờ bị xoá ở đây: máy nạp mới là bên quản lý chúng.
   */
  async softDelete(target: KnowledgeTarget, documentId: bigint): Promise<number> {
    return this.prisma.$executeRaw`
      UPDATE lop_hoc.knowledge_documents kd SET deleted_at = now()
       WHERE kd.id = ${documentId} AND ${targetPredicate(target)} AND kd.nguon = 'upload' AND kd.deleted_at IS NULL`;
  }

  /** Một tài liệu CÒN SỐNG theo id, chỉ khi nằm trong phạm vi đọc; không thì `null` (không phân biệt "không có"/"ngoài phạm vi"). */
  async findReadableById(documentId: bigint, scope: KnowledgeReadScope): Promise<ReadableKnowledgeDocument | null> {
    const rows = await this.prisma.$queryRaw<RawReadableRow[]>`
      SELECT kd.id, kd.title, kd.scope, kd.storage_key, kd.mime_type, kd.nguon, kd.noi_dung, co.code AS cohort_code
        FROM lop_hoc.knowledge_documents kd
        LEFT JOIN lop_hoc.cohorts co ON co.id = kd.cohort_id
       WHERE kd.id = ${documentId} AND kd.deleted_at IS NULL AND ${readScopePredicate(scope)}`;
    return rows[0] ? toReadable(rows[0]) : null;
  }

  /**
   * Tài liệu CÒN SỐNG trong phạm vi đọc theo tên, không phân biệt hoa thường: `exact` khớp đủ,
   * `contains` khớp chứa chuỗi. Trả tối đa `limit` dòng (người gọi xin `limit + 1` để biết có dư).
   */
  async findReadableByTitle(
    title: string,
    scope: KnowledgeReadScope,
    mode: "exact" | "contains",
    limit: number,
  ): Promise<ReadableKnowledgeDocument[]> {
    const match =
      mode === "exact"
        ? Prisma.sql`lower(kd.title) = lower(${title})`
        : Prisma.sql`kd.title ILIKE ${`%${escapeLike(title)}%`} ESCAPE '\\'`;
    const rows = await this.prisma.$queryRaw<RawReadableRow[]>`
      SELECT kd.id, kd.title, kd.scope, kd.storage_key, kd.mime_type, kd.nguon, kd.noi_dung, co.code AS cohort_code
        FROM lop_hoc.knowledge_documents kd
        LEFT JOIN lop_hoc.cohorts co ON co.id = kd.cohort_id
       WHERE kd.deleted_at IS NULL AND ${readScopePredicate(scope)} AND ${match}
       ORDER BY kd.title, kd.id
       LIMIT ${limit}`;
    return rows.map(toReadable);
  }
}
