import { Injectable } from "@nestjs/common";
import { PrismaService } from "../../common/database/prisma.service";

/** Thời gian giữ chỗ một lần giành việc; heartbeat gia hạn thêm bằng đúng khoảng này. */
export const STT_LEASE_MINUTES = 30;
/** Số lần thử đã kết thúc không thành công mà việc còn được giành lại (`attempts < STT_MAX_ATTEMPTS`). */
export const STT_MAX_ATTEMPTS = 3;
/** Việc `running` hết lease chỉ được giành lại khi lần bỏ dở này chưa chạm trần: `attempts + 1 < STT_MAX_ATTEMPTS`. */
export const STT_MAX_ATTEMPTS_BEFORE_RECLAIM = STT_MAX_ATTEMPTS - 1;
/** Việc `failed` chỉ được giành lại sau chừng này giờ kể từ lúc hỏng: sự cố tạm của đám mây thường kéo dài hơn vài phút, thử lại ngay chỉ đốt hết lượt. */
export const STT_RETRY_COOLDOWN_HOURS = 6;
/** Chờ file phụ đề của Zoom (`TRANSCRIPT` hoặc `CC`) chép xong tối đa chừng này giờ kể từ lúc M4A chép xong, rồi chạy không có VTT Zoom. */
export const STT_ZOOM_VTT_WAIT_HOURS = 24;

export interface ClaimedJobRow {
  readonly id: bigint;
  readonly leaseToken: string;
  readonly audioR2Key: string;
  readonly zoomVttR2Key: string | null;
  /** Id bài viết khi là việc của video; `null` với việc của buổi học. */
  readonly baiVietId: bigint | null;
}

export type AiChaptersOutcome = "lease_lost" | "not_video" | { inserted: number };

export interface JobForCompleteRow {
  readonly id: bigint;
  readonly status: string;
  readonly leaseToken: string | null;
  readonly audioR2Key: string | null;
  readonly vttR2KeyOpenai: string | null;
  readonly vttR2KeyGemini: string | null;
}

export interface FinishedJobKeys {
  readonly openai: string | null;
  readonly gemini: string | null;
}

@Injectable()
export class SttJobsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Tạo dòng việc cho mọi lượt họp có file M4A đã chép xong mà chưa có việc. Chạy lại bao nhiêu lần cũng được:
   * UNIQUE (buổi, lượt họp) cộng `ON CONFLICT DO NOTHING` giữ đúng một dòng dù hai lần `claim` chạy đồng thời.
   */
  async enqueueMissingJobs(): Promise<number> {
    const buoi = await this.prisma.$executeRaw`
      INSERT INTO lop_hoc.zoom_transcript_jobs (cohort_session_id, meeting_uuid)
      SELECT DISTINCT f.cohort_session_id, f.meeting_uuid
        FROM lop_hoc.zoom_recording_files f
       WHERE f.cohort_session_id IS NOT NULL
         AND f.file_type = 'M4A' AND f.status = 'copied' AND f.r2_key IS NOT NULL
         AND NOT EXISTS (
           SELECT 1 FROM lop_hoc.zoom_transcript_jobs j
            WHERE j.cohort_session_id = f.cohort_session_id AND j.meeting_uuid = f.meeting_uuid)
      ON CONFLICT (cohort_session_id, meeting_uuid) DO NOTHING
    `;
    // Bài video: M4A đã chép, hoặc MP4 đã chép khi lượt họp không có dòng M4A nào (ffmpeg đọc được tiếng từ MP4).
    const video = await this.prisma.$executeRaw`
      INSERT INTO lop_hoc.zoom_transcript_jobs (bai_viet_id, meeting_uuid)
      SELECT DISTINCT f.bai_viet_id, f.meeting_uuid
        FROM lop_hoc.zoom_recording_files f
       WHERE f.bai_viet_id IS NOT NULL AND f.status = 'copied' AND f.r2_key IS NOT NULL
         AND (f.file_type = 'M4A'
              OR (f.file_type = 'MP4' AND NOT EXISTS (
                    SELECT 1 FROM lop_hoc.zoom_recording_files m
                     WHERE m.bai_viet_id = f.bai_viet_id AND m.meeting_uuid = f.meeting_uuid AND m.file_type = 'M4A')))
         AND NOT EXISTS (
           SELECT 1 FROM lop_hoc.zoom_transcript_jobs j
            WHERE j.bai_viet_id = f.bai_viet_id AND j.meeting_uuid = f.meeting_uuid)
      ON CONFLICT (bai_viet_id, meeting_uuid) WHERE bai_viet_id IS NOT NULL DO NOTHING
    `;
    return buoi + video;
  }

  /**
   * Việc `running` hết lease mà lần bỏ dở này đã là lần thứ `STT_MAX_ATTEMPTS` ⇒ chuyển `failed` để người vận hành thấy,
   * thay vì để nằm `running` mãi. Điều kiện trạng thái và lease nằm trong chính câu UPDATE.
   */
  async failExhaustedExpiredJobs(): Promise<number> {
    return this.prisma.$executeRaw`
      UPDATE lop_hoc.zoom_transcript_jobs
         SET status = 'failed', attempts = attempts + 1, last_error_code = 'lease_expired',
             lease_until = NULL, finished_at = now(), updated_at = now()
       WHERE status = 'running' AND lease_until < now() AND attempts >= ${STT_MAX_ATTEMPTS_BEFORE_RECLAIM}
    `;
  }

  /**
   * Giành MỘT việc trong một câu SQL: `FOR UPDATE OF j SKIP LOCKED` khoá dòng được chọn, `UPDATE` ngay sau đó kiểm lại
   * đúng các điều kiện giành việc trên dòng đã khoá rồi mới đặt `running`. Hai lời gọi đồng thời không bao giờ nhận
   * cùng một việc: dòng bị khoá thì bên kia bỏ qua.
   *
   * Đủ điều kiện: có M4A `copied`; và (`queued` | `failed` còn lượt và đã qua `STT_RETRY_COOLDOWN_HOURS` giờ | `running` đã hết lease, lần bỏ dở chưa chạm trần);
   * và file phụ đề của Zoom, nếu có dòng, không còn `pending|copying` (trừ khi M4A đã chép quá
   * `STT_ZOOM_VTT_WAIT_HOURS` giờ): `TRANSCRIPT` (có tên người nói) và `CC` (không có tên) được xét riêng, mỗi loại theo
   * đúng luật chờ đó. `zoom_vtt_r2_key` lấy từ `TRANSCRIPT` đã `copied`, không có thì từ `CC` đã `copied`.
   * Việc chưa thử bao giờ đi trước việc thử lại. Giành lại việc `running` hết lease
   * tính lần bỏ dở đó vào `attempts`.
   */
  async claimNextJob(): Promise<ClaimedJobRow | null> {
    const rows = await this.prisma.$queryRaw<
      Array<{ id: bigint; lease_token: string; audio_r2_key: string; zoom_vtt_r2_key: string | null; bai_viet_id: bigint | null }>
    >`
      WITH picked AS (
        SELECT j.id, (j.status = 'running') AS reclaimed, a.r2_key AS audio_r2_key,
               COALESCE(CASE WHEN t.status = 'copied' THEN t.r2_key END,
                        CASE WHEN c.status = 'copied' THEN c.r2_key END) AS zoom_vtt_r2_key
          FROM lop_hoc.zoom_transcript_jobs j
          JOIN LATERAL (
            SELECT f.r2_key, f.copied_at
              FROM lop_hoc.zoom_recording_files f
             WHERE f.cohort_session_id IS NOT DISTINCT FROM j.cohort_session_id AND f.bai_viet_id IS NOT DISTINCT FROM j.bai_viet_id
               AND f.meeting_uuid = j.meeting_uuid
               AND f.file_type IN ('M4A', 'MP4') AND f.status = 'copied'
               AND (f.file_type = 'M4A' OR j.bai_viet_id IS NOT NULL)
               AND f.r2_key IS NOT NULL AND position('/' in f.r2_key) > 0
             ORDER BY (f.file_type = 'M4A') DESC, f.id
             LIMIT 1
          ) a ON true
          LEFT JOIN LATERAL (
            SELECT f.r2_key, f.status
              FROM lop_hoc.zoom_recording_files f
             WHERE f.cohort_session_id IS NOT DISTINCT FROM j.cohort_session_id AND f.bai_viet_id IS NOT DISTINCT FROM j.bai_viet_id
               AND f.meeting_uuid = j.meeting_uuid
               AND f.file_type = 'TRANSCRIPT'
             ORDER BY (f.status = 'copied') DESC, f.id
             LIMIT 1
          ) t ON true
          LEFT JOIN LATERAL (
            SELECT f.r2_key, f.status
              FROM lop_hoc.zoom_recording_files f
             WHERE f.cohort_session_id IS NOT DISTINCT FROM j.cohort_session_id AND f.bai_viet_id IS NOT DISTINCT FROM j.bai_viet_id
               AND f.meeting_uuid = j.meeting_uuid
               AND f.file_type = 'CC'
             ORDER BY (f.status = 'copied') DESC, f.id
             LIMIT 1
          ) c ON true
         WHERE (j.status = 'queued'
                OR (j.status = 'failed' AND j.attempts < ${STT_MAX_ATTEMPTS}
                    AND COALESCE(j.finished_at, j.updated_at) < now() - make_interval(hours => ${STT_RETRY_COOLDOWN_HOURS}::int))
                OR (j.status = 'running' AND j.lease_until < now() AND j.attempts < ${STT_MAX_ATTEMPTS_BEFORE_RECLAIM}))
           AND (t.status IS NULL OR t.status IN ('copied', 'failed')
                OR a.copied_at < now() - make_interval(hours => ${STT_ZOOM_VTT_WAIT_HOURS}::int))
           AND (c.status IS NULL OR c.status IN ('copied', 'failed')
                OR a.copied_at < now() - make_interval(hours => ${STT_ZOOM_VTT_WAIT_HOURS}::int))
         ORDER BY (j.status = 'queued') DESC, j.attempts, j.id
         LIMIT 1
           FOR UPDATE OF j SKIP LOCKED
      )
      UPDATE lop_hoc.zoom_transcript_jobs j
         SET status = 'running',
             lease_until = now() + make_interval(mins => ${STT_LEASE_MINUTES}::int),
             lease_token = gen_random_uuid(),
             attempts = CASE WHEN picked.reclaimed THEN j.attempts + 1 ELSE j.attempts END,
             last_error_code = NULL,
             started_at = COALESCE(j.started_at, now()),
             finished_at = NULL,
             updated_at = now()
        FROM picked
       WHERE j.id = picked.id
         AND (j.status = 'queued'
              OR (j.status = 'failed' AND j.attempts < ${STT_MAX_ATTEMPTS}
                    AND COALESCE(j.finished_at, j.updated_at) < now() - make_interval(hours => ${STT_RETRY_COOLDOWN_HOURS}::int))
              OR (j.status = 'running' AND j.lease_until < now() AND j.attempts < ${STT_MAX_ATTEMPTS_BEFORE_RECLAIM}))
      RETURNING j.id, j.lease_token::text AS lease_token, picked.audio_r2_key, picked.zoom_vtt_r2_key, j.bai_viet_id
    `;
    const row = rows[0];
    return row
      ? { id: row.id, leaseToken: row.lease_token, audioR2Key: row.audio_r2_key, zoomVttR2Key: row.zoom_vtt_r2_key, baiVietId: row.bai_viet_id }
      : null;
  }

  /**
   * Ghi chương AI gợi ý (`source = 'ai'`, chưa duyệt) cho video của việc đang `running` với đúng mã giành việc. Một transaction:
   * khoá dòng việc, rồi chèn CHỈ khi bài chưa có chương nào (chương staff nhập hay lần gợi ý trước giữ nguyên, thử lại không nhân đôi).
   */
  async insertAiChapters(id: bigint, leaseToken: string, chapters: ReadonlyArray<{ startSec: number; title: string }>): Promise<AiChaptersOutcome> {
    return this.prisma.$transaction(async (tx) => {
      const jobs = await tx.$queryRaw<Array<{ bai_viet_id: bigint | null }>>`
        SELECT bai_viet_id FROM lop_hoc.zoom_transcript_jobs
         WHERE id = ${id} AND status = 'running' AND lease_token = ${leaseToken}::uuid
           FOR UPDATE`;
      const job = jobs[0];
      if (!job) return "lease_lost";
      if (job.bai_viet_id === null) return "not_video";
      const inserted = await tx.$executeRaw`
        INSERT INTO lop_hoc.session_video_chapters (bai_viet_id, start_sec, title, source)
        SELECT ${job.bai_viet_id}, t.start_sec, t.title, 'ai'
          FROM unnest(${chapters.map((c) => c.startSec)}::int[], ${chapters.map((c) => c.title)}::text[]) AS t(start_sec, title)
         WHERE NOT EXISTS (SELECT 1 FROM lop_hoc.session_video_chapters x WHERE x.bai_viet_id = ${job.bai_viet_id})
        ON CONFLICT (bai_viet_id, start_sec) WHERE bai_viet_id IS NOT NULL DO NOTHING`;
      return { inserted };
    });
  }

  /** Gia hạn lease của đúng lần giành việc này; `null` khi việc không còn `running` với mã đó. */
  async extendLease(id: bigint, leaseToken: string): Promise<Date | null> {
    const rows = await this.prisma.$queryRaw<Array<{ lease_until: Date }>>`
      UPDATE lop_hoc.zoom_transcript_jobs
         SET lease_until = now() + make_interval(mins => ${STT_LEASE_MINUTES}::int), updated_at = now()
       WHERE id = ${id} AND status = 'running' AND lease_token = ${leaseToken}::uuid
      RETURNING lease_until
    `;
    return rows[0]?.lease_until ?? null;
  }

  async findForComplete(id: bigint): Promise<JobForCompleteRow | null> {
    const rows = await this.prisma.$queryRaw<
      Array<{
        id: bigint;
        status: string;
        lease_token: string | null;
        audio_r2_key: string | null;
        vtt_r2_key_openai: string | null;
        vtt_r2_key_gemini: string | null;
      }>
    >`
      SELECT j.id, j.status, j.lease_token::text AS lease_token,
             (SELECT f.r2_key FROM lop_hoc.zoom_recording_files f
               WHERE f.cohort_session_id IS NOT DISTINCT FROM j.cohort_session_id AND f.bai_viet_id IS NOT DISTINCT FROM j.bai_viet_id
                 AND f.meeting_uuid = j.meeting_uuid
                 AND f.file_type IN ('M4A', 'MP4') AND f.status = 'copied' AND f.r2_key IS NOT NULL
                 AND (f.file_type = 'M4A' OR j.bai_viet_id IS NOT NULL)
               ORDER BY (f.file_type = 'M4A') DESC, f.id LIMIT 1) AS audio_r2_key,
             j.vtt_r2_key_openai, j.vtt_r2_key_gemini
        FROM lop_hoc.zoom_transcript_jobs j
       WHERE j.id = ${id}
    `;
    const row = rows[0];
    return row
      ? {
          id: row.id,
          status: row.status,
          leaseToken: row.lease_token,
          audioR2Key: row.audio_r2_key,
          vttR2KeyOpenai: row.vtt_r2_key_openai,
          vttR2KeyGemini: row.vtt_r2_key_gemini,
        }
      : null;
  }

  /** `running` → `done` cho đúng lần giành việc này; `false` khi việc đã đổi tay (hết lease và bị giành lại, đã xong, đã fail). */
  async markDone(
    id: bigint,
    leaseToken: string,
    keys: FinishedJobKeys,
    statsJson: string,
  ): Promise<boolean> {
    const count = await this.prisma.$executeRaw`
      UPDATE lop_hoc.zoom_transcript_jobs
         SET status = 'done', vtt_r2_key_openai = ${keys.openai}, vtt_r2_key_gemini = ${keys.gemini},
             stats = ${statsJson}::jsonb, last_error_code = NULL, lease_until = NULL,
             finished_at = now(), updated_at = now()
       WHERE id = ${id} AND status = 'running' AND lease_token = ${leaseToken}::uuid
    `;
    return count === 1;
  }

  /** `running` → `failed` (+1 lần thử) cho đúng lần giành việc này; trả số lần thử mới, `null` khi việc đã đổi tay. */
  async markFailed(id: bigint, leaseToken: string, errorCode: string): Promise<number | null> {
    const rows = await this.prisma.$queryRaw<Array<{ attempts: number }>>`
      UPDATE lop_hoc.zoom_transcript_jobs
         SET status = 'failed', attempts = attempts + 1, last_error_code = ${errorCode},
             lease_until = NULL, finished_at = now(), updated_at = now()
       WHERE id = ${id} AND status = 'running' AND lease_token = ${leaseToken}::uuid
      RETURNING attempts
    `;
    return rows[0]?.attempts ?? null;
  }
}
