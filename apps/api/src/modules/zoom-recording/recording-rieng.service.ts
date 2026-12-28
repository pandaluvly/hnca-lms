import { Injectable } from "@nestjs/common";
import { isRiengLoai, riengContentType, riengExtension, riengFolderOf, type RiengLoai } from "@hnca/shared";
import { PrismaService } from "../../common/database/prisma.service";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { AuditWriterService } from "../audit/audit-writer.service";
import type { AuditContext } from "../audit/audit.types";
import { StorageService } from "../storage/storage.service";
import { ZoomRecordingRepository, type RiengFileRow } from "./zoom-recording.repository";
import { RECORDING_URL_TTL_SECONDS } from "./zoom-recording.service";

/** Một file riêng tải được của buổi. `ten_hien_thi` là dữ liệu cá nhân: chỉ trả cho nhân sự đã qua cổng quyền. */
export interface RecordingRiengFileDto {
  id: string;
  loai: RiengLoai;
  ten_hien_thi: string | null;
  /** Tên hiển thị khớp đúng một nhân sự của buổi (người đứng lớp). */
  la_nhan_su: boolean;
  bat_dau: string | null;
  ket_thuc: string | null;
  dinh_dang: string;
  dung_luong: number | null;
}

export interface RecordingRiengDto {
  files: RecordingRiengFileDto[];
}

export type RecordingRiengDownload = { readonly type: "redirect"; readonly url: string };

/** Chỉ giữ chữ, số, `.`, `_`, `-` để tên file an toàn trong header `Content-Disposition`. */
function safeName(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "lop";
}

/** `<mã lớp>-buoi-<số bài>-<thư mục loại>-<id file>.<đuôi>`: không có tên hiển thị trong tên file. */
export function riengFileName(cohortCode: string, lessonOrder: number, loai: RiengLoai, fileId: string, extension: string): string {
  return `${safeName(cohortCode)}-buoi-${lessonOrder}-${riengFolderOf(loai)}-${fileId}.${extension}`;
}

function usable(row: RiengFileRow): row is RiengFileRow & { fileId: bigint; loai: RiengLoai; r2Key: string } {
  return row.fileId !== null && row.r2Key !== null && row.loai !== null && isRiengLoai(row.loai);
}

/**
 * Admin và giảng viên được gán lớp tải file RIÊNG của bản ghi buổi (tiếng từng người, timeline, chat, tóm tắt AI). Học viên
 * không có đường nào tới đây: route chỉ mở cho staff và câu SQL lấy khoá R2 tự loại họ. Mỗi lần tải ghi một dòng audit TRƯỚC khi
 * trả link; URL R2 ký mới mỗi lần, sống 300 giây, `Content-Disposition: attachment`.
 */
@Injectable()
export class RecordingRiengService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly repository: ZoomRecordingRepository,
    private readonly storage: StorageService,
    private readonly audit: AuditWriterService,
  ) {}

  async list(userId: bigint, sessionId: bigint, isAdmin: boolean): Promise<RecordingRiengDto> {
    const { rows } = await this.load(userId, sessionId, isAdmin);
    return {
      files: rows.filter(usable).map((row) => ({
        id: row.fileId.toString(),
        loai: row.loai,
        ten_hien_thi: row.tenHienThi,
        la_nhan_su: row.nhanSu,
        bat_dau: row.recordingStart?.toISOString() ?? null,
        ket_thuc: row.recordingEnd?.toISOString() ?? null,
        dinh_dang: riengExtension(row.loai, row.fileExtension),
        dung_luong: row.fileSize === null ? null : Number(row.fileSize),
      })),
    };
  }

  async download(userId: bigint, sessionId: bigint, isAdmin: boolean, fileId: bigint, auditContext: AuditContext): Promise<RecordingRiengDownload> {
    const { rows, cohortCode, lessonOrder } = await this.load(userId, sessionId, isAdmin);
    const row = rows.filter(usable).find((candidate) => candidate.fileId === fileId);
    if (row === undefined) {
      throw new HncaException({ code: "RECORDING_FILE_NOT_FOUND", message: "File này chưa có để tải." });
    }
    const extension = riengExtension(row.loai, row.fileExtension);
    const fileName = riengFileName(cohortCode, lessonOrder, row.loai, fileId.toString(), extension);
    const url = await this.storage.signDownloadUrl(row.r2Key, RECORDING_URL_TTL_SECONDS, {
      contentType: riengContentType(extension),
      contentDisposition: `attachment; filename="${fileName}"`,
    });
    await this.prisma.$transaction(async (tx) => {
      await this.audit.write(tx, {
        actorId: auditContext.actorId,
        kenh: auditContext.kenh,
        action: "web.cohort_session.download_recording_rieng",
        resourceType: "cohort_session",
        resourceId: sessionId,
        beforeState: null,
        afterState: { file_id: fileId.toString(), loai: row.loai },
        reason: null,
        ipAddress: auditContext.ipAddress,
        userAgent: auditContext.userAgent,
      });
    });
    return { type: "redirect", url };
  }

  private async load(userId: bigint, sessionId: bigint, isAdmin: boolean) {
    const rows = await this.repository.findRiengRows(userId, sessionId, isAdmin);
    // Không dòng nào = cổng từ chối. Không phân biệt "không được gán lớp" với "buổi không tồn tại".
    const first = rows[0];
    if (first === undefined) {
      throw new HncaException({ code: "NOT_ASSIGNED", message: "Bạn không được tải file của buổi học này." });
    }
    return { rows, cohortCode: first.cohortCode, lessonOrder: first.lessonOrder };
  }
}

