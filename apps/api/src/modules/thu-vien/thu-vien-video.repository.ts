import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { PrismaTransactionClient } from "../../common/database/base.repository";
import { PrismaService } from "../../common/database/prisma.service";

export interface VideoStateRow {
  xu_ly: string;
  thoi_luong_giay: number | null;
  anh_bia_giay: number | null;
}

export interface VideoFileRow {
  file_id: bigint;
  meeting_uuid: string;
  recording_type: string | null;
  recording_start: Date | null;
  status: string;
  r2_key: string | null;
}

export interface VideoDangRow {
  id: bigint;
  slug: string;
  trang_thai: string;
  xu_ly: string;
  da_bao_ghi_hinh: boolean;
}

/**
 * Đọc/ghi phần video của mục Tài liệu. Các câu lấy file và chữ của video đi theo `bai_viet_id` — cột riêng của dòng
 * video — nên một dòng của buổi học (`cohort_session_id` có giá trị, `bai_viet_id` NULL) không bao giờ lọt vào đây, và ngược
 * lại câu của buổi học không thấy dòng video. Cổng quyền nằm ở service (`ThuVienAccessService`), trước mọi lời gọi.
 */
@Injectable()
export class ThuVienVideoRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Trong các cặp `(uuid, số meeting)` của Zoom, những uuid đã được dùng: đã nhập thành bài video, đã có dòng file bản ghi
   * (buổi học hoặc video), hoặc meeting là meeting của một buổi học.
   */
  async findMeetingDaDung(meetings: ReadonlyArray<{ uuid: string; meetingId: string | undefined }>): Promise<Set<string>> {
    if (meetings.length === 0) return new Set();
    const uuids = meetings.map((m) => m.uuid);
    const ids = meetings.map((m) => m.meetingId ?? "");
    const rows = await this.prisma.$queryRaw<Array<{ uuid: string }>>`
      SELECT t.uuid
        FROM unnest(${uuids}::text[], ${ids}::text[]) AS t(uuid, meeting_id)
       WHERE EXISTS (SELECT 1 FROM lop_hoc.bai_viet_video v WHERE v.meeting_uuid = t.uuid)
          OR EXISTS (SELECT 1 FROM lop_hoc.zoom_recording_files f WHERE f.meeting_uuid = t.uuid)
          OR EXISTS (SELECT 1 FROM lop_hoc.cohort_sessions s WHERE s.meeting_uuid = t.uuid)
          OR (t.meeting_id <> '' AND EXISTS (SELECT 1 FROM lop_hoc.cohort_sessions s WHERE s.meeting_id = t.meeting_id))`;
    return new Set(rows.map((row) => row.uuid));
  }

  async insertBaiVideo(
    tx: PrismaTransactionClient,
    input: { slug: string; tacGiaId: bigint; tieuDe: string; nhom: string },
  ): Promise<bigint> {
    const rows = await tx.$queryRaw<Array<{ id: bigint }>>`
      INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, nhom, trang_thai, loai)
      VALUES (${input.slug}, ${input.tacGiaId}, ${input.tieuDe}, '', ${input.nhom}, 'nhap', 'video')
      RETURNING id`;
    return rows[0]!.id;
  }

  async insertVideo(
    tx: PrismaTransactionClient,
    input: { baiId: bigint; meetingUuid: string; ngayGhi: Date; thoiLuongGiay: number | null },
  ): Promise<void> {
    await tx.$executeRaw`
      INSERT INTO lop_hoc.bai_viet_video (bai_viet_id, nguon, meeting_uuid, ngay_ghi, thoi_luong_giay, xu_ly, da_bao_ghi_hinh)
      VALUES (${input.baiId}, 'zoom', ${input.meetingUuid}, ${input.ngayGhi}, ${input.thoiLuongGiay}, 'cho_chep', true)`;
  }

  /** Một dòng `pending` mỗi file Zoom của video; job chép của worker nhặt từ đây. */
  async insertRecordingFiles(
    tx: PrismaTransactionClient,
    input: { baiId: bigint; meetingUuid: string; files: ReadonlyArray<{ id: string; fileType: string }> },
  ): Promise<void> {
    await tx.$executeRaw`
      INSERT INTO lop_hoc.zoom_recording_files (bai_viet_id, meeting_uuid, zoom_file_id, file_type, status)
      SELECT ${input.baiId}, ${input.meetingUuid}, t.zoom_file_id, t.file_type, 'pending'
        FROM unnest(${input.files.map((f) => f.id)}::text[], ${input.files.map((f) => f.fileType)}::text[]) AS t(zoom_file_id, file_type)`;
  }

  /** Khoá dòng bài và dòng video tới hết transaction: hai lần đăng cùng lúc nối tiếp nhau. */
  async lockVideoDeDang(tx: PrismaTransactionClient, baiId: bigint): Promise<VideoDangRow | null> {
    const rows = await tx.$queryRaw<VideoDangRow[]>`
      SELECT b.id, b.slug, b.trang_thai, v.xu_ly, v.da_bao_ghi_hinh
        FROM lop_hoc.bai_viet b
        JOIN lop_hoc.bai_viet_video v ON v.bai_viet_id = b.id
       WHERE b.id = ${baiId} AND b.loai = 'video' AND b.xoa_luc IS NULL
         FOR UPDATE OF b, v`;
    return rows[0] ?? null;
  }

  async danhDauDaDang(tx: PrismaTransactionClient, baiId: bigint, userId: bigint): Promise<Date> {
    const rows = await tx.$queryRaw<Array<{ dang_luc: Date }>>`
      UPDATE lop_hoc.bai_viet
         SET trang_thai = 'da_dang', dang_luc = now(), duyet_boi = ${userId}, duyet_luc = now(), sua_luc = now()
       WHERE id = ${baiId}
      RETURNING dang_luc`;
    await tx.$executeRaw`UPDATE lop_hoc.bai_viet_video SET dang_boi = ${userId} WHERE bai_viet_id = ${baiId}`;
    return rows[0]!.dang_luc;
  }

  async findVideoState(baiId: bigint): Promise<VideoStateRow | null> {
    const rows = await this.prisma.$queryRaw<VideoStateRow[]>`
      SELECT v.xu_ly, v.thoi_luong_giay, v.anh_bia_giay
        FROM lop_hoc.bai_viet_video v
        JOIN lop_hoc.bai_viet b ON b.id = v.bai_viet_id AND b.loai = 'video'
       WHERE v.bai_viet_id = ${baiId}`;
    return rows[0] ?? null;
  }

  /** File hình (MP4) của đúng video này, theo `bai_viet_id`; dòng của buổi học không có cột này nên không lọt vào. */
  async findVideoFiles(baiId: bigint): Promise<VideoFileRow[]> {
    return this.prisma.$queryRaw<VideoFileRow[]>`
      SELECT f.id AS file_id, f.meeting_uuid, f.recording_type, f.recording_start, f.status, f.r2_key
        FROM lop_hoc.zoom_recording_files f
       WHERE f.bai_viet_id = ${baiId} AND f.file_type = 'MP4'
       ORDER BY f.id`;
  }

  async findVideoVttKeys(baiId: bigint): Promise<{ vttR2KeyOpenai: string | null; vttR2KeyGemini: string | null } | null> {
    const rows = await this.prisma.$queryRaw<Array<{ vtt_r2_key_openai: string | null; vtt_r2_key_gemini: string | null }>>`
      SELECT j.vtt_r2_key_openai, j.vtt_r2_key_gemini
        FROM lop_hoc.zoom_transcript_jobs j
       WHERE j.bai_viet_id = ${baiId} AND j.status = 'done'
       ORDER BY j.id
       LIMIT 1`;
    const row = rows[0];
    return row ? { vttR2KeyOpenai: row.vtt_r2_key_openai, vttR2KeyGemini: row.vtt_r2_key_gemini } : null;
  }
}

/** `23505` của Postgres, qua `$queryRaw`/`$executeRaw` (P2010) hoặc qua model (P2002). */
export function isUniqueViolation(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
  if (error.code === "P2002") return true;
  const meta = error.meta as { code?: unknown } | undefined;
  return error.code === "P2010" && meta?.code === "23505";
}
