import { Injectable } from "@nestjs/common";
import { PrismaService } from "../../common/database/prisma.service";

/**
 * Một dòng MP4 của buổi cùng điều kiện đã được cổng quyền chấp nhận. Mảng rỗng nghĩa là KHÔNG có quyền (hoặc buổi
 * không tồn tại): cổng nằm trong chính câu SQL lấy khoá R2, không có đường nào lấy được khoá mà không qua cổng.
 * Buổi có quyền mà chưa có file nào cho ra ĐÚNG một dòng với các cột file là `null`.
 */
export interface RecordingFileRow {
  readonly fileId: bigint | null;
  readonly meetingUuid: string | null;
  readonly recordingType: string | null;
  readonly recordingStart: Date | null;
  readonly status: string | null;
  readonly r2Key: string | null;
  /** Dòng `failed` còn giờ thử lại (job sẽ chép lại) — khác lỗi cuối. */
  readonly retriable: boolean;
}

type RawRow = {
  file_id: bigint | null;
  meeting_uuid: string | null;
  recording_type: string | null;
  recording_start: Date | null;
  status: string | null;
  r2_key: string | null;
  retriable: boolean;
};

/**
 * Trạng thái cắt đầu/cuối của buổi (`lop_hoc.zoom_video_cat`) đi kèm MỖI dòng của cổng học viên, cùng khung bản cắt
 * (`zoom_video_cat_file`) của chính file MP4 đó nếu có.
 */
export interface StudentRecordingFileRow extends RecordingFileRow {
  /** Buổi có dòng `zoom_video_cat` ở `da_mo` hoặc `bo_qua`. `false` ⇒ học viên chưa được xem gì của bản ghi. */
  readonly videoMo: boolean;
  readonly catTrangThai: string | null;
  readonly duyetDauGiay: number | null;
  readonly duyetCuoiGiay: number | null;
  readonly catR2Key: string | null;
  readonly catTuGiay: number | null;
  readonly catDenGiay: number | null;
}

type RawStudentRow = RawRow & {
  video_mo: boolean;
  cat_trang_thai: string | null;
  duyet_dau_giay: number | null;
  duyet_cuoi_giay: number | null;
  cat_r2_key: string | null;
  cat_tu_giay: number | null;
  cat_den_giay: number | null;
};

function toRows(rows: RawRow[]): RecordingFileRow[] {
  return rows.map((row) => ({
    fileId: row.file_id,
    meetingUuid: row.meeting_uuid,
    recordingType: row.recording_type,
    recordingStart: row.recording_start,
    status: row.status,
    r2Key: row.r2_key,
    retriable: row.retriable,
  }));
}

/**
 * Một file MP4/M4A đã chép xong của buổi, kèm khoá VTT của lượt họp đó (việc chuyển chữ `done`, chỉ gắn vào dòng MP4).
 * Mảng rỗng nghĩa là KHÔNG được tải (hoặc buổi không tồn tại). Được tải mà chưa có file nào cho ra ĐÚNG một dòng với
 * các cột file là `null`.
 */
export interface DownloadFileRow {
  readonly cohortCode: string;
  readonly lessonOrder: number;
  readonly fileId: bigint | null;
  readonly fileType: "MP4" | "M4A" | null;
  readonly meetingUuid: string | null;
  readonly recordingType: string | null;
  readonly recordingStart: Date | null;
  readonly r2Key: string | null;
  readonly vttR2KeyOpenai: string | null;
  readonly vttR2KeyGemini: string | null;
}

type RawDownloadRow = {
  cohort_code: string;
  lesson_order: number;
  file_id: bigint | null;
  file_type: "MP4" | "M4A" | null;
  meeting_uuid: string | null;
  recording_type: string | null;
  recording_start: Date | null;
  r2_key: string | null;
  vtt_r2_key_openai: string | null;
  vtt_r2_key_gemini: string | null;
};

/**
 * Một file RIÊNG đã chép xong của buổi (tiếng từng người, timeline, chat, tóm tắt AI), chỉ cho nhân sự. Mảng rỗng nghĩa là
 * KHÔNG được tải (hoặc buổi không tồn tại). Được tải mà chưa có file nào cho ra ĐÚNG một dòng với các cột file là `null`.
 */
export interface RiengFileRow {
  readonly cohortCode: string;
  readonly lessonOrder: number;
  readonly fileId: bigint | null;
  readonly loai: string | null;
  readonly tenHienThi: string | null;
  readonly nhanSu: boolean;
  readonly recordingStart: Date | null;
  readonly recordingEnd: Date | null;
  readonly fileExtension: string | null;
  readonly fileSize: bigint | null;
  readonly r2Key: string | null;
}

type RawRiengRow = {
  cohort_code: string;
  lesson_order: number;
  file_id: bigint | null;
  loai: string | null;
  ten_hien_thi: string | null;
  nhan_su: boolean;
  recording_start: Date | null;
  recording_end: Date | null;
  file_extension: string | null;
  file_size: bigint | null;
  r2_key: string | null;
};

@Injectable()
export class ZoomRecordingRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Học viên: ghi danh `active|completed` ĐÚNG lớp của buổi, hoặc lịch học bù `da_xep` của ghi danh gốc `active|completed`
   * (cùng vế với `CohortsRepository.findStudentSessionDetail`), bài học của buổi thuộc đúng phiên bản giáo trình của
   * lớp, buổi đã mở (`released`) VÀ đã kết thúc theo `now()` của database (cùng cổng với trường `recording` của trang
   * chi tiết buổi).
   *
   * Cột `video_mo` là cổng cắt đầu/cuối: chỉ `true` khi buổi có dòng `zoom_video_cat` ở `da_mo|bo_qua` (không có dòng ⇒
   * `false`). Mỗi dòng MP4 kèm khoá + khung bản cắt của chính file đó (`zoom_video_cat_file`), chỉ khi `video_mo`.
   */
  async findStudentRecordingRows(userId: bigint, sessionId: bigint): Promise<StudentRecordingFileRow[]> {
    const rows = await this.prisma.$queryRaw<RawStudentRow[]>`
      WITH gate AS (
        SELECT cs.id
          FROM lop_hoc.cohort_sessions cs
          JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id
          JOIN lop_hoc.lessons l ON l.id = cs.lesson_id AND l.curriculum_version_id = c.curriculum_version_id
         WHERE cs.id = ${sessionId}
           AND cs.release_policy <> 'locked'
           AND cs.released_at IS NOT NULL
           AND cs.released_at <= now()
           AND cs.session_date + (cs.duration_minutes || ' minutes')::interval <= now()
           AND (
             EXISTS (
               SELECT 1 FROM lop_hoc.enrollments own
                WHERE own.cohort_id = cs.cohort_id AND own.user_id = ${userId}
                  AND own.status IN ('active', 'completed')
             )
             OR EXISTS (
               SELECT 1 FROM lop_hoc.hoc_bu hb
                 JOIN lop_hoc.enrollments origin ON origin.id = hb.enrollment_id
                WHERE hb.buoi_bu_id = cs.id AND hb.trang_thai = 'da_xep' AND cs.status <> 'cancelled'
                  AND origin.user_id = ${userId} AND origin.status IN ('active', 'completed')
             )
           )
      )
      SELECT f.id AS file_id, f.meeting_uuid, f.recording_type, f.recording_start, f.status, f.r2_key,
             COALESCE(f.status = 'failed' AND f.next_attempt_at IS NOT NULL, false) AS retriable,
             COALESCE(vc.trang_thai IN ('da_mo', 'bo_qua'), false) AS video_mo,
             vc.trang_thai AS cat_trang_thai,
             vc.duyet_dau_giay::float8 AS duyet_dau_giay,
             vc.duyet_cuoi_giay::float8 AS duyet_cuoi_giay,
             vf.r2_key AS cat_r2_key,
             vf.tu_giay::float8 AS cat_tu_giay,
             vf.den_giay::float8 AS cat_den_giay
        FROM gate
        LEFT JOIN lop_hoc.zoom_video_cat vc ON vc.cohort_session_id = gate.id
        LEFT JOIN lop_hoc.zoom_recording_files f
          ON f.cohort_session_id = gate.id AND f.file_type = 'MP4'
        LEFT JOIN lop_hoc.zoom_video_cat_file vf
          ON vf.recording_file_id = f.id AND vf.cohort_session_id = gate.id AND vc.trang_thai IN ('da_mo', 'bo_qua')
       ORDER BY f.id
    `;
    return rows.map((row) => ({
      ...toRows([row])[0]!,
      videoMo: row.video_mo,
      catTrangThai: row.cat_trang_thai,
      duyetDauGiay: row.duyet_dau_giay,
      duyetCuoiGiay: row.duyet_cuoi_giay,
      catR2Key: row.cat_r2_key,
      catTuGiay: row.cat_tu_giay,
      catDenGiay: row.cat_den_giay,
    }));
  }

  /**
   * Staff: admin, người có dòng `session_staff` của ĐÚNG buổi, hoặc giảng viên được gán cho lớp của buổi. Staff xem được
   * cả khi buổi chưa kết thúc (xem trước), nên không có vế `released`/`ended`.
   */
  async findStaffRecordingRows(userId: bigint, sessionId: bigint, isAdmin: boolean): Promise<RecordingFileRow[]> {
    const rows = await this.prisma.$queryRaw<RawRow[]>`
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
      SELECT f.id AS file_id, f.meeting_uuid, f.recording_type, f.recording_start, f.status, f.r2_key,
             COALESCE(f.status = 'failed' AND f.next_attempt_at IS NOT NULL, false) AS retriable
        FROM gate
        LEFT JOIN lop_hoc.zoom_recording_files f
          ON f.cohort_session_id = gate.id AND f.file_type = 'MP4'
       ORDER BY f.id
    `;
    return toRows(rows);
  }

  /**
   * Tải file bản ghi (luật D4): admin mọi lớp, giảng viên chỉ lớp mình được gán (`trainer_assignments`). Người chỉ có
   * dòng `session_staff` của buổi xem được (`findStaffRecordingRows`) nhưng KHÔNG tải được. Cổng nằm trong chính câu
   * SQL lấy khoá R2.
   */
  async findDownloadRows(userId: bigint, sessionId: bigint, isAdmin: boolean): Promise<DownloadFileRow[]> {
    const rows = await this.prisma.$queryRaw<RawDownloadRow[]>`
      WITH gate AS (
        SELECT cs.id, c.code AS cohort_code, l.order_index AS lesson_order
          FROM lop_hoc.cohort_sessions cs
          JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id
          JOIN lop_hoc.lessons l ON l.id = cs.lesson_id
         WHERE cs.id = ${sessionId}
           AND (
             ${isAdmin}::boolean
             OR EXISTS (SELECT 1 FROM lop_hoc.trainer_assignments ta WHERE ta.cohort_id = cs.cohort_id AND ta.trainer_id = ${userId})
           )
      )
      SELECT gate.cohort_code, gate.lesson_order,
             f.id AS file_id, f.file_type, f.meeting_uuid, f.recording_type, f.recording_start, f.r2_key,
             j.vtt_r2_key_openai, j.vtt_r2_key_gemini
        FROM gate
        LEFT JOIN lop_hoc.zoom_recording_files f
          ON f.cohort_session_id = gate.id AND f.file_type IN ('MP4', 'M4A') AND f.status = 'copied' AND f.r2_key IS NOT NULL
        LEFT JOIN lop_hoc.zoom_transcript_jobs j
          ON j.cohort_session_id = gate.id AND j.meeting_uuid = f.meeting_uuid AND j.status = 'done' AND f.file_type = 'MP4'
       ORDER BY f.id
    `;
    return rows.map((row) => ({
      cohortCode: row.cohort_code,
      lessonOrder: row.lesson_order,
      fileId: row.file_id,
      fileType: row.file_type,
      meetingUuid: row.meeting_uuid,
      recordingType: row.recording_type,
      recordingStart: row.recording_start,
      r2Key: row.r2_key,
      vttR2KeyOpenai: row.vtt_r2_key_openai,
      vttR2KeyGemini: row.vtt_r2_key_gemini,
    }));
  }

  /**
   * File riêng của buổi (`zoom_recording_rieng`) cho nhân sự: cùng cổng với `findDownloadRows` — admin mọi lớp, giảng viên chỉ lớp
   * mình được gán; người chỉ có dòng `session_staff` và học viên (kể cả học viên đang học đúng lớp này) nhận mảng rỗng. Cổng nằm
   * trong chính câu SQL lấy khoá R2, không có đường nào lấy được khoá mà không qua cổng. Không đọc `zoom_recording_files`.
   */
  async findRiengRows(userId: bigint, sessionId: bigint, isAdmin: boolean): Promise<RiengFileRow[]> {
    const rows = await this.prisma.$queryRaw<RawRiengRow[]>`
      WITH gate AS (
        SELECT cs.id, c.code AS cohort_code, l.order_index AS lesson_order
          FROM lop_hoc.cohort_sessions cs
          JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id
          JOIN lop_hoc.lessons l ON l.id = cs.lesson_id
         WHERE cs.id = ${sessionId}
           AND (
             ${isAdmin}::boolean
             OR EXISTS (SELECT 1 FROM lop_hoc.trainer_assignments ta WHERE ta.cohort_id = cs.cohort_id AND ta.trainer_id = ${userId})
           )
      )
      SELECT gate.cohort_code, gate.lesson_order,
             r.id AS file_id, r.loai, r.ten_hien_thi, (r.nhan_su_user_id IS NOT NULL) AS nhan_su,
             r.recording_start, r.recording_end, r.file_extension, r.file_size, r.r2_key
        FROM gate
        LEFT JOIN lop_hoc.zoom_recording_rieng r
          ON r.cohort_session_id = gate.id AND r.status = 'copied' AND r.r2_key IS NOT NULL
       ORDER BY r.loai, r.recording_start NULLS LAST, r.id
    `;
    return rows.map((row) => ({
      cohortCode: row.cohort_code,
      lessonOrder: row.lesson_order,
      fileId: row.file_id,
      loai: row.loai,
      tenHienThi: row.ten_hien_thi,
      nhanSu: row.nhan_su,
      recordingStart: row.recording_start,
      recordingEnd: row.recording_end,
      fileExtension: row.file_extension,
      fileSize: row.file_size,
      r2Key: row.r2_key,
    }));
  }
}
