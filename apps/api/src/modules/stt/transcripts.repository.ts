import { Injectable } from "@nestjs/common";
import { PrismaService } from "../../common/database/prisma.service";
import type { DongMp4CoCat } from "../zoom-recording/video-cat-hoc-vien";
import { findMp4CoCat } from "../zoom-recording/video-cat.repository";

export interface TranscriptKeysRow {
  /** Người gọi được xem buổi này. `false` ⇒ hai khoá dưới luôn `null`, kể cả khi buổi có transcript. */
  readonly allowed: boolean;
  readonly vttR2KeyOpenai: string | null;
  readonly vttR2KeyGemini: string | null;
}

/** Khoá VTT của học viên kèm cổng cắt đầu/cuối của buổi. */
export interface StudentTranscriptKeysRow extends TranscriptKeysRow {
  /** Buổi có dòng `zoom_video_cat` ở `da_mo|bo_qua`. `false` ⇒ hai khoá luôn `null`. */
  readonly videoMo: boolean;
  readonly catTrangThai: string | null;
  /** Lượt họp của phần được hỏi (`null` khi phần không có). */
  readonly meetingUuid: string | null;
}

/**
 * Phần SQL chọn "phần thứ N" của buổi: mỗi `meeting_uuid` có file M4A đã chép xong là một phần, xếp theo id dòng M4A
 * đầu tiên của lượt họp. Việc chuyển chữ của phần đó phải `done`.
 */
@Injectable()
export class TranscriptsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Phần đánh số như trình phát: mỗi đoạn ghi (lượt họp + `recording_start`) một phần, xếp theo mốc bắt đầu. Việc
   * phụ đề chạy theo lượt họp nên chỉ đoạn ĐẦU của mỗi lượt có khoá VTT; đoạn sau trả rỗng (chưa có phụ đề).
   *
   * Khoá VTT của phần `part` cho HỌC VIÊN. Điều kiện xem nằm TRONG câu SQL (cột `allowed`), không ở tầng gọi:
   * cùng cổng với `CohortsRepository.findStudentSessionDetail` — ghi danh `active|completed` đúng lớp của buổi, hoặc
   * lịch học bù `da_xep` của ghi danh gốc `active|completed`, lesson thuộc đúng phiên bản giáo trình của lớp — cộng
   * buổi đã phát hành (`release_policy <> 'locked'`, `released_at <= now()`) và đã kết thúc. Buổi không tồn tại cho
   * 0 dòng, người gọi xử lý cùng nhánh với `allowed = false`.
   *
   * Cổng cắt đầu/cuối (`video_mo`) cũng nằm trong câu này: buổi chưa có dòng `zoom_video_cat` ở `da_mo|bo_qua` ⇒ khoá
   * `null` dù học viên đủ điều kiện.
   */
  async findStudentTranscriptKeys(userId: bigint, sessionId: bigint, part: number): Promise<StudentTranscriptKeysRow | null> {
    const rows = await this.prisma.$queryRaw<StudentTranscriptKeysSqlRow[]>`
      WITH s AS (
        SELECT cs.id,
               (cs.release_policy <> 'locked'
                AND cs.released_at IS NOT NULL
                AND cs.released_at <= now()
                AND cs.session_date + (cs.duration_minutes || ' minutes')::interval <= now()
                AND (
                  EXISTS (
                    SELECT 1 FROM lop_hoc.enrollments own
                     WHERE own.cohort_id = cs.cohort_id AND own.user_id = ${userId}
                       AND own.status IN ('active', 'completed'))
                  OR EXISTS (
                    SELECT 1 FROM lop_hoc.hoc_bu hb
                      JOIN lop_hoc.enrollments origin ON origin.id = hb.enrollment_id
                     WHERE hb.buoi_bu_id = cs.id AND hb.trang_thai = 'da_xep' AND cs.status <> 'cancelled'
                       AND origin.user_id = ${userId} AND origin.status IN ('active', 'completed'))
                )) AS allowed
          FROM lop_hoc.cohort_sessions cs
          JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id
          JOIN lop_hoc.lessons l ON l.id = cs.lesson_id AND l.curriculum_version_id = c.curriculum_version_id
         WHERE cs.id = ${sessionId}
      )
      SELECT s.allowed,
             COALESCE(vc.trang_thai IN ('da_mo', 'bo_qua'), false) AS video_mo,
             CASE WHEN s.allowed THEN vc.trang_thai END AS cat_trang_thai,
             CASE WHEN s.allowed AND vc.trang_thai IN ('da_mo', 'bo_qua') THEN pu.meeting_uuid END AS meeting_uuid,
             CASE WHEN s.allowed AND vc.trang_thai IN ('da_mo', 'bo_qua') THEN j.vtt_r2_key_openai END AS vtt_r2_key_openai,
             CASE WHEN s.allowed AND vc.trang_thai IN ('da_mo', 'bo_qua') THEN j.vtt_r2_key_gemini END AS vtt_r2_key_gemini
        FROM s
        LEFT JOIN lop_hoc.zoom_video_cat vc ON vc.cohort_session_id = s.id
        LEFT JOIN LATERAL (
          SELECT p.meeting_uuid
            FROM (SELECT f.meeting_uuid,
                         row_number() OVER (ORDER BY f.recording_start NULLS LAST, MIN(f.id)) AS part,
                         row_number() OVER (PARTITION BY f.meeting_uuid ORDER BY f.recording_start NULLS LAST, MIN(f.id)) AS doan
                    FROM lop_hoc.zoom_recording_files f
                   WHERE f.cohort_session_id = s.id AND f.file_type = 'M4A' AND f.status = 'copied'
                   GROUP BY f.meeting_uuid, f.recording_start) p
           WHERE p.part = ${part} AND p.doan = 1
        ) pu ON s.allowed
        LEFT JOIN lop_hoc.zoom_transcript_jobs j
          ON j.cohort_session_id = s.id AND j.meeting_uuid = pu.meeting_uuid AND j.status = 'done'
    `;
    const row = rows[0];
    if (!row) return null;
    return { ...toKeys(row)!, videoMo: row.video_mo, catTrangThai: row.cat_trang_thai, meetingUuid: row.meeting_uuid };
  }

  /**
   * Các dòng MP4 của buổi kèm trạng thái cắt và khung bản cắt, để dời phụ đề của học viên theo đúng phần. CHỈ gọi sau khi
   * `findStudentTranscriptKeys` đã cho qua (`allowed` và `videoMo`); câu này không có cổng quyền và không trả gì ra ngoài.
   */
  async findCutMp4Rows(sessionId: bigint): Promise<DongMp4CoCat[]> {
    return findMp4CoCat(this.prisma, sessionId);
  }

  /**
   * Khoá VTT của phần `part` cho STAFF: admin (`isAdmin`), staff được gán đúng buổi (`session_staff`), hoặc giảng
   * viên được gán lớp của buổi (`trainer_assignments`). Staff xem được bất kể buổi đã phát hành hay chưa.
   */
  async findStaffTranscriptKeys(
    userId: bigint,
    isAdmin: boolean,
    sessionId: bigint,
    part: number,
  ): Promise<TranscriptKeysRow | null> {
    const rows = await this.prisma.$queryRaw<TranscriptKeysSqlRow[]>`
      WITH s AS (
        SELECT cs.id,
               (${isAdmin}::boolean
                OR EXISTS (
                  SELECT 1 FROM lop_hoc.session_staff ss
                   WHERE ss.cohort_session_id = cs.id AND ss.user_id = ${userId})
                OR EXISTS (
                  SELECT 1 FROM lop_hoc.trainer_assignments ta
                   WHERE ta.cohort_id = cs.cohort_id AND ta.trainer_id = ${userId})) AS allowed
          FROM lop_hoc.cohort_sessions cs
         WHERE cs.id = ${sessionId}
      )
      SELECT s.allowed,
             CASE WHEN s.allowed THEN j.vtt_r2_key_openai END AS vtt_r2_key_openai,
             CASE WHEN s.allowed THEN j.vtt_r2_key_gemini END AS vtt_r2_key_gemini
        FROM s
        LEFT JOIN LATERAL (
          SELECT p.meeting_uuid
            FROM (SELECT f.meeting_uuid,
                         row_number() OVER (ORDER BY f.recording_start NULLS LAST, MIN(f.id)) AS part,
                         row_number() OVER (PARTITION BY f.meeting_uuid ORDER BY f.recording_start NULLS LAST, MIN(f.id)) AS doan
                    FROM lop_hoc.zoom_recording_files f
                   WHERE f.cohort_session_id = s.id AND f.file_type = 'M4A' AND f.status = 'copied'
                   GROUP BY f.meeting_uuid, f.recording_start) p
           WHERE p.part = ${part} AND p.doan = 1
        ) pu ON s.allowed
        LEFT JOIN lop_hoc.zoom_transcript_jobs j
          ON j.cohort_session_id = s.id AND j.meeting_uuid = pu.meeting_uuid AND j.status = 'done'
    `;
    return toKeys(rows[0]);
  }
}

interface TranscriptKeysSqlRow {
  allowed: boolean;
  vtt_r2_key_openai: string | null;
  vtt_r2_key_gemini: string | null;
}

interface StudentTranscriptKeysSqlRow extends TranscriptKeysSqlRow {
  video_mo: boolean;
  cat_trang_thai: string | null;
  meeting_uuid: string | null;
}

function toKeys(row: TranscriptKeysSqlRow | undefined): TranscriptKeysRow | null {
  return row
    ? { allowed: row.allowed, vttR2KeyOpenai: row.vtt_r2_key_openai, vttR2KeyGemini: row.vtt_r2_key_gemini }
    : null;
}
