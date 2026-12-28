import pg from "pg";
import type { IngestionEnvConfig } from "./env.js";

const { Pool } = pg;

export interface PublishedCurriculumVersionRow {
  id: bigint;
  courseId: bigint;
  versionCode: string;
  title: string;
}

export interface LessonRow {
  id: bigint;
  curriculumVersionId: bigint;
  orderIndex: number;
  title: string;
  videoProvider: string;
  videoId: string | null;
}

export type IngestibleResourceType = "slide_pdf" | "template_file";

export interface LessonResourceRow {
  id: bigint;
  lessonId: bigint;
  title: string;
  resourceType: IngestibleResourceType;
  storageKey: string;
}

/** Một ảnh của bài đội gửi cho `thu_vien_repo_dong_bo` (khoá R2 theo nội dung). */
export interface BaiDoiAnh {
  sha256: string;
  r2_key: string;
  mime: "image/svg+xml";
  size_bytes: number;
}

export type BaiDoiKetQua = "tao" | "cap_nhat" | "khong_doi";

export type KnowledgeDocumentSource = "upload" | "repo" | "bai_viet";

export interface KnowledgeDocumentRow {
  id: bigint;
  scope: "course" | "cohort" | "global";
  courseId: bigint | null;
  cohortId: bigint | null;
  title: string;
  /** `nguon='upload'`: key tệp trên R2. `nguon='repo'` hoặc `'bai_viet'`: `null` (toàn văn ở `noiDung`). */
  storageKey: string | null;
  mimeType: string;
  nguon: KnowledgeDocumentSource;
  /** `nguon='repo'` hoặc `'bai_viet'`: toàn văn markdown. `nguon='upload'`: `null`. */
  noiDung: string | null;
}

/** Một dòng `nguon='repo'` còn sống (`deleted_at IS NULL`). */
export interface LiveRepoDocumentRow {
  id: bigint;
  repoPath: string;
  contentSha256: string;
  ingestStatus: "pending" | "ingested" | "failed";
}

/** Tên khoá advisory của bước đồng bộ bài nguồn repo; hash thành bigint bằng `hashtextextended(name, 0)`. */
export const REPO_SYNC_LOCK_NAME = "hnca-kho-repo-sync";

/**
 * Kết nối Postgres cho `apps/ingestion`. Đọc `lop_hoc.curriculum_versions` /
 * `lop_hoc.lessons` / `lop_hoc.lesson_resources` / `lop_hoc.knowledge_documents`
 * để biết ingest cái gì. Lệnh ghi Postgres DUY NHẤT là
 * `markKnowledgeDocumentIngest` (hai cột trạng thái nạp của
 * `knowledge_documents`) — role `hnca_ingestion_user` chỉ được UPDATE đúng hai
 * cột đó (migration 031); nội dung đã nạp chỉ ghi vào Qdrant
 * (`docs/spec/07. SPEC-rag.md` §2: "Ingest ... KHÔNG qua hnca-api runtime").
 * Thêm/gỡ bài nguồn repo chỉ đi qua hai hàm `lop_hoc.kho_repo_them` /
 * `lop_hoc.kho_repo_xoa_mem` (migration 075), role không có INSERT hay
 * UPDATE(deleted_at) trên bảng.
 *
 * DÙNG `pg` thô (không Prisma) có chủ đích — `apps/ingestion` là app riêng
 * trong workspace pnpm, không share `apps/api/prisma/schema.prisma`/generated
 * client (tránh phức tạp resolution `@prisma/client` xuyên package). Query ở
 * đây CHỈ SELECT, không cần ORM richness cho việc quét đơn giản này.
 */
export class IngestionDb {
  private readonly pool: pg.Pool;

  constructor(env: Pick<IngestionEnvConfig, "INGESTION_DATABASE_URL">) {
    this.pool = new Pool({ connectionString: env.INGESTION_DATABASE_URL });
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  /** Chỉ quét version `published` — `draft`/`archived` không cần ingest (draft chưa release cho ai, archived không còn cohort active theo INV-002). */
  async findPublishedCurriculumVersions(): Promise<PublishedCurriculumVersionRow[]> {
    const result = await this.pool.query<{
      id: string;
      course_id: string;
      version_code: string;
      title: string;
    }>(
      `SELECT id, course_id, version_code, title
       FROM lop_hoc.curriculum_versions
       WHERE status = 'published'
       ORDER BY id`,
    );
    return result.rows.map((row) => ({
      id: BigInt(row.id),
      courseId: BigInt(row.course_id),
      versionCode: row.version_code,
      title: row.title,
    }));
  }

  async findLessonsForVersion(curriculumVersionId: bigint): Promise<LessonRow[]> {
    const result = await this.pool.query<{
      id: string;
      curriculum_version_id: string;
      order_index: number;
      title: string;
      video_provider: string | null;
      video_id: string | null;
    }>(
      `SELECT id, curriculum_version_id, order_index, title, video_provider, video_id
       FROM lop_hoc.lessons
       WHERE curriculum_version_id = $1
       ORDER BY order_index`,
      [curriculumVersionId.toString()],
    );
    return result.rows.map((row) => ({
      id: BigInt(row.id),
      curriculumVersionId: BigInt(row.curriculum_version_id),
      orderIndex: row.order_index,
      title: row.title,
      videoProvider: row.video_provider ?? "youtube",
      videoId: row.video_id,
    }));
  }

  /**
   * Chỉ trả `slide_pdf`/`template_file` — `external_link` không có nội dung
   * lưu trên R2 để trích xuất (§4 SPEC-rag: 2 nguồn nội dung là slide/tài
   * liệu và video transcript, `external_link` không thuộc loại nào).
   */
  async findIngestibleResourcesForLesson(lessonId: bigint): Promise<LessonResourceRow[]> {
    const result = await this.pool.query<{
      id: string;
      lesson_id: string;
      title: string;
      resource_type: string;
      storage_key: string | null;
    }>(
      `SELECT id, lesson_id, title, resource_type, storage_key
       FROM lop_hoc.lesson_resources
       WHERE lesson_id = $1
         AND resource_type IN ('slide_pdf', 'template_file')
       ORDER BY id`,
      [lessonId.toString()],
    );
    return result.rows
      .filter((row): row is typeof row & { storage_key: string } => row.storage_key !== null)
      .map((row) => ({
        id: BigInt(row.id),
        lessonId: BigInt(row.lesson_id),
        title: row.title,
        resourceType: row.resource_type as IngestibleResourceType,
        storageKey: row.storage_key,
      }));
  }

  /**
   * Toàn bộ `lesson_resources.id` hợp lệ (slide/template) hiện có trong
   * Postgres — dùng để orphan-cleanup LanceDB (§4: "xoá chunk cũ trước khi
   * ingest lại" áp dụng luôn cho trường hợp resource bị xoá hẳn, không chỉ
   * thay đổi).
   */
  async findAllLiveIngestibleResourceIds(): Promise<Set<string>> {
    const result = await this.pool.query<{ id: string }>(
      `SELECT id FROM lop_hoc.lesson_resources
       WHERE resource_type IN ('slide_pdf', 'template_file')`,
    );
    return new Set(result.rows.map((row) => row.id));
  }

  /** Toàn bộ `lessons.id` hiện có — dùng để orphan-cleanup chunk video (§4). */
  async findAllLiveLessonIds(): Promise<Set<string>> {
    const result = await this.pool.query<{ id: string }>(`SELECT id FROM lop_hoc.lessons`);
    return new Set(result.rows.map((row) => row.id));
  }

  /**
   * Tài liệu khoá/lớp chưa nạp (`pending`) hoặc nạp lỗi (`failed`) và chưa bị
   * xoá mềm (`.ai/DC-be-thong-tai-lieu-khoa-lop.md` §3.2). Dòng `nguon='repo'` và
   * `nguon='bai_viet'` mang sẵn toàn văn ở `noi_dung`; dòng `upload` đọc tệp từ R2 theo `storage_key`.
   */
  async findKnowledgeDocumentsToIngest(): Promise<KnowledgeDocumentRow[]> {
    const result = await this.pool.query<{
      id: string;
      scope: "course" | "cohort" | "global";
      course_id: string | null;
      cohort_id: string | null;
      title: string;
      storage_key: string | null;
      mime_type: string;
      nguon: KnowledgeDocumentSource;
      noi_dung: string | null;
    }>(
      `SELECT id, scope, course_id, cohort_id, title, storage_key, mime_type, nguon, noi_dung
       FROM lop_hoc.knowledge_documents
       WHERE deleted_at IS NULL AND ingest_status <> 'ingested'
       ORDER BY id`,
    );
    return result.rows.map((row) => ({
      id: BigInt(row.id),
      scope: row.scope,
      courseId: row.course_id === null ? null : BigInt(row.course_id),
      cohortId: row.cohort_id === null ? null : BigInt(row.cohort_id),
      title: row.title,
      storageKey: row.storage_key,
      mimeType: row.mime_type,
      nguon: row.nguon,
      noiDung: row.noi_dung,
    }));
  }

  /** Mọi dòng `nguon='repo'` còn sống, không đọc `noi_dung`. */
  async findLiveRepoDocuments(): Promise<LiveRepoDocumentRow[]> {
    const result = await this.pool.query<{
      id: string;
      repo_path: string;
      content_sha256: string;
      ingest_status: "pending" | "ingested" | "failed";
    }>(
      `SELECT id, repo_path, content_sha256, ingest_status
       FROM lop_hoc.knowledge_documents
       WHERE nguon = 'repo' AND deleted_at IS NULL
       ORDER BY id`,
    );
    return result.rows.map((row) => ({
      id: BigInt(row.id),
      repoPath: row.repo_path,
      contentSha256: row.content_sha256,
      ingestStatus: row.ingest_status,
    }));
  }

  /** Thêm một bản bài nguồn repo qua `lop_hoc.kho_repo_them`; trả id dòng sống cùng (repo_path, sha256) nếu đã có. */
  async addRepoDocument(repoPath: string, title: string, noiDung: string): Promise<bigint> {
    const result = await this.pool.query<{ id: string }>(`SELECT lop_hoc.kho_repo_them($1, $2, $3) AS id`, [
      repoPath,
      title,
      noiDung,
    ]);
    return BigInt(result.rows[0]!.id);
  }

  /** Xoá mềm một dòng nguồn repo qua `lop_hoc.kho_repo_xoa_mem`; `false` nếu không có dòng nào đổi. */
  async retireRepoDocument(id: bigint): Promise<boolean> {
    const result = await this.pool.query<{ ok: boolean }>(`SELECT lop_hoc.kho_repo_xoa_mem($1) AS ok`, [id.toString()]);
    return result.rows[0]!.ok;
  }

  /** Tạo hoặc cập nhật một bài đội qua `lop_hoc.thu_vien_repo_dong_bo`; ingestion không có quyền bảng trên `bai_viet*`. */
  async dongBoBaiDoi(repoPath: string, tieuDe: string, noiDungMd: string, anh: readonly BaiDoiAnh[], goiYHoiBeThong: string | null): Promise<BaiDoiKetQua> {
    const result = await this.pool.query<{ r: BaiDoiKetQua }>(
      `SELECT lop_hoc.thu_vien_repo_dong_bo($1, $2, $3, $4::jsonb, $5) AS r`,
      [repoPath, tieuDe, noiDungMd, JSON.stringify(anh), goiYHoiBeThong],
    );
    return result.rows[0]!.r;
  }

  /** Gỡ bài đội có tệp đã biến mất qua `lop_hoc.thu_vien_repo_go_vang`; `conLai` là mọi tên tệp còn trong thư mục (không rỗng). */
  async goBaiDoiVang(conLai: readonly string[]): Promise<string[]> {
    const result = await this.pool.query<{ r: string[] }>(`SELECT lop_hoc.thu_vien_repo_go_vang($1::text[]) AS r`, [
      [...conLai],
    ]);
    return result.rows[0]!.r;
  }

  /**
   * Chạy `fn` khi giữ khoá advisory của bước đồng bộ bài nguồn repo. Khoá phiên nằm trên một kết nối riêng
   * giữ suốt `fn`; không lấy được (tiến trình khác đang đồng bộ) ⇒ không chạy `fn`, trả `{ locked: false }`.
   */
  async withRepoSyncLock<T>(fn: () => Promise<T>): Promise<{ locked: true; value: T } | { locked: false }> {
    const client = await this.pool.connect();
    let held = false;
    let unlockFailed = false;
    try {
      const got = await client.query<{ ok: boolean }>(`SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS ok`, [
        REPO_SYNC_LOCK_NAME,
      ]);
      held = got.rows[0]!.ok;
      if (!held) return { locked: false };
      return { locked: true, value: await fn() };
    } finally {
      if (held) {
        await client
          .query(`SELECT pg_advisory_unlock(hashtextextended($1, 0))`, [REPO_SYNC_LOCK_NAME])
          .catch(() => {
            unlockFailed = true;
          });
      }
      // Kết nối không nhả được khoá phải bị đóng hẳn: khoá phiên tự mất khi kết nối chết, không được trả về pool còn giữ khoá.
      client.release(unlockFailed);
    }
  }

  /** `id` của mọi tài liệu khoá/lớp chưa xoá mềm — chunk của tài liệu ngoài tập này là orphan. */
  async findAllLiveKnowledgeDocumentIds(): Promise<Set<string>> {
    const result = await this.pool.query<{ id: string }>(
      `SELECT id FROM lop_hoc.knowledge_documents WHERE deleted_at IS NULL`,
    );
    return new Set(result.rows.map((row) => row.id));
  }

  /** Ghi kết quả nạp. `ingested_at` chỉ đặt khi nạp thành công. */
  async markKnowledgeDocumentIngest(id: bigint, status: "ingested" | "failed"): Promise<void> {
    await this.pool.query(
      `UPDATE lop_hoc.knowledge_documents
       SET ingest_status = $2,
           ingested_at = CASE WHEN $2 = 'ingested' THEN now() ELSE ingested_at END
       WHERE id = $1`,
      [id.toString(), status],
    );
  }
}
