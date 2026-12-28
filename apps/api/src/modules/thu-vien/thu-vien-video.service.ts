import { randomBytes } from "node:crypto";
import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { selectRecordingParts } from "@hnca/shared";
import { ZoomApiError, type UserRecordingMeeting } from "@hnca/zoom-client";
import type { EnvConfig } from "../../common/config/env.schema";
import { PrismaService } from "../../common/database/prisma.service";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { AuditWriterService } from "../audit/audit-writer.service";
import type { AuditContext } from "../audit/audit.types";
import { pickVttKey } from "../stt/transcripts.service";
import { StorageService } from "../storage/storage.service";
import { VideoChaptersService } from "../zoom-recording/video-chapters.service";
import { ZoomRuntime } from "../zoom-host/zoom-runtime";
import type { NhapVideoBody } from "./thu-vien.dto";
import { ThuVienAccessService } from "./thu-vien-access.service";
import { ThuVienThongBaoService } from "./thu-vien-thong-bao.service";
import { isUniqueViolation, ThuVienVideoRepository } from "./thu-vien-video.repository";
import {
  THU_VIEN_URL_TTL_SECONDS,
  ZOOM_CON_IT_NGAY,
  ZOOM_RETENTION_DAYS,
  type VideoDangDto,
  type VideoNhapDto,
  type VideoXemDto,
  type ZoomBanGhiDto,
} from "./thu-vien.types";

const DAY_MS = 86_400_000;
/** File Zoom đi theo video: hình, tiếng, chữ do Zoom tạo và phụ đề — cùng tập job chép của worker nhận. */
const FILE_TYPES_NHAP = new Set(["MP4", "M4A", "TRANSCRIPT", "CC"]);

function toYmd(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Slug ASCII từ tiêu đề + đuôi ngẫu nhiên (hai video cùng tên không đụng `uq_bai_viet_slug`). */
export function videoSlug(tieuDe: string): string {
  const base = tieuDe
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/g, "");
  return `${base === "" ? "video" : base}-${randomBytes(3).toString("hex")}`;
}

/**
 * Video trong mục Tài liệu (`.ai/DC-thu-vien-pr7-video.md` T4): staff chọn bản ghi Zoom để nhập thành bài `loai = video`,
 * đăng khi job chép đã chép xong, và trang đọc trả link ký cho người "từng học". Mọi đường ĐỌC mở đầu bằng cổng
 * `ThuVienAccessService.assertCoQuyenDoc` — cổng của Tài liệu, KHÔNG phải cổng buổi học.
 */
@Injectable()
export class ThuVienVideoService {
  private readonly logger = new Logger(ThuVienVideoService.name);

  constructor(
    private readonly access: ThuVienAccessService,
    private readonly repository: ThuVienVideoRepository,
    private readonly storage: StorageService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditWriterService,
    private readonly runtime: ZoomRuntime,
    private readonly chapters: VideoChaptersService,
    private readonly configService: ConfigService<EnvConfig, true>,
    private readonly thongBao: ThuVienThongBaoService,
  ) {}

  /** Bản ghi cloud còn trong hạn 30 ngày, bỏ meeting đã gắn buổi học hoặc đã nhập. Mới nhất trước. */
  async listZoomBanGhi(now: Date = new Date()): Promise<ZoomBanGhiDto[]> {
    const meetings = await this.fetchZoomMeetings(now);
    const daDung = await this.repository.findMeetingDaDung(meetings);
    return meetings
      .filter((m) => !daDung.has(m.uuid))
      .map((m) => {
        const ngayGhi = new Date(m.startTime);
        const hetHan = new Date(ngayGhi.getTime() + ZOOM_RETENTION_DAYS * DAY_MS);
        return {
          meeting_uuid: m.uuid,
          tieu_de: m.topic,
          ngay_ghi: ngayGhi.toISOString(),
          thoi_luong_giay: m.durationMinutes === undefined ? null : m.durationMinutes * 60,
          dung_luong_bytes: m.files.reduce((sum, f) => sum + (f.fileSize ?? 0), 0),
          het_han_zoom: hetHan.toISOString(),
          con_it_ngay: hetHan.getTime() - now.getTime() <= ZOOM_CON_IT_NGAY * DAY_MS,
          co_hinh: m.files.some((f) => f.fileType === "MP4"),
        };
      })
      .sort((a, b) => b.ngay_ghi.localeCompare(a.ngay_ghi));
  }

  /**
   * Nhập một bản ghi Zoom thành bài video NHÁP: bài + dòng video (`cho_chep`) + một dòng `pending` mỗi file, một transaction.
   * `da_bao_ghi_hinh` khác `true` ⇒ 422 ngay tại đây (nút ở giao diện chỉ là lớp thứ hai).
   */
  async nhap(user: ResolvedWebUser, body: NhapVideoBody, auditContext: AuditContext): Promise<VideoNhapDto> {
    if (body.da_bao_ghi_hinh !== true) {
      throw new HncaException({
        code: "UNPROCESSABLE_ENTITY",
        message: "Cần xác nhận đã báo người tham gia buổi này có ghi hình trước khi đăng video.",
      });
    }
    const meetings = await this.fetchZoomMeetings(new Date());
    const meeting = meetings.find((m) => m.uuid === body.meeting_uuid);
    if (meeting === undefined) {
      throw new HncaException({
        code: "NOT_FOUND",
        message: "Không thấy bản ghi này trong Zoom (đã quá 30 ngày hoặc không thuộc tài khoản host).",
      });
    }
    const files = meeting.files.filter((f) => FILE_TYPES_NHAP.has(f.fileType));
    if (!files.some((f) => f.fileType === "MP4")) {
      throw new HncaException({ code: "UNPROCESSABLE_ENTITY", message: "Bản ghi này chưa có file hình để đăng." });
    }
    const daDung = await this.repository.findMeetingDaDung([meeting]);
    if (daDung.has(meeting.uuid)) throw this.daNhap();

    const userId = BigInt(user.userId);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const slug = videoSlug(body.tieu_de);
        const baiId = await this.repository.insertBaiVideo(tx, { slug, tacGiaId: userId, tieuDe: body.tieu_de, nhom: body.nhom });
        await this.repository.insertVideo(tx, {
          baiId,
          meetingUuid: meeting.uuid,
          ngayGhi: new Date(meeting.startTime),
          thoiLuongGiay: meeting.durationMinutes === undefined ? null : meeting.durationMinutes * 60,
        });
        await this.repository.insertRecordingFiles(tx, { baiId, meetingUuid: meeting.uuid, files });
        await this.audit.write(tx, {
          actorId: auditContext.actorId,
          kenh: auditContext.kenh,
          action: "web.thu_vien.video_nhap",
          resourceType: "thu_vien_video",
          resourceId: baiId,
          beforeState: null,
          afterState: { meeting_uuid: meeting.uuid, nhom: body.nhom, da_bao_ghi_hinh: true, so_file: files.length },
          reason: null,
          ipAddress: auditContext.ipAddress,
          userAgent: auditContext.userAgent,
        });
        return { id: baiId.toString(), slug, xu_ly: "cho_chep" as const };
      });
    } catch (error) {
      // Hai người nhập cùng meeting một lúc: bên thua đụng UNIQUE (meeting_uuid / file Zoom) ở DB.
      if (isUniqueViolation(error)) throw this.daNhap();
      throw error;
    }
  }

  /** Đăng bài video: chỉ khi đã báo ghi hình và job chép đã xong (`da_chep`). Khoá dòng nên hai lần bấm không đăng đôi. */
  async dang(user: ResolvedWebUser, baiId: bigint, auditContext: AuditContext): Promise<VideoDangDto> {
    return this.prisma.$transaction(async (tx) => {
      const row = await this.repository.lockVideoDeDang(tx, baiId);
      if (row === null) throw new HncaException({ code: "NOT_FOUND", message: "Không tìm thấy bài video." });
      if (row.trang_thai !== "nhap") {
        throw new HncaException({ code: "INVALID_STATE_TRANSITION", message: "Bài video này không ở trạng thái nháp." });
      }
      if (!row.da_bao_ghi_hinh) {
        throw new HncaException({
          code: "UNPROCESSABLE_ENTITY",
          message: "Cần xác nhận đã báo người tham gia buổi này có ghi hình trước khi đăng video.",
        });
      }
      if (row.xu_ly !== "da_chep") {
        throw new HncaException({
          code: "INVALID_STATE_TRANSITION",
          message: "Video chưa chép xong về kho lưu trữ, chưa đăng được.",
        });
      }
      const dangLuc = await this.repository.danhDauDaDang(tx, baiId, BigInt(user.userId));
      await this.thongBao.baiMoi(tx, await this.thongBao.layBai(tx, baiId));
      await this.audit.write(tx, {
        actorId: auditContext.actorId,
        kenh: auditContext.kenh,
        action: "web.thu_vien.video_dang",
        resourceType: "thu_vien_video",
        resourceId: baiId,
        beforeState: { trang_thai: "nhap" },
        afterState: { trang_thai: "da_dang" },
        reason: null,
        ipAddress: auditContext.ipAddress,
        userAgent: auditContext.userAgent,
      });
      return { id: baiId.toString(), slug: row.slug, dang_luc: dangLuc.toISOString() };
    });
  }

  /**
   * Phần video của trang đọc: link MP4 ký 5 phút `inline` (mỗi lần mở ký mới, không có link tải), chương đã duyệt, link VTT.
   * Cổng là quyền đọc Tài liệu; khoá R2 lấy bằng câu theo `bai_viet_id`, không đi qua buổi học.
   */
  async xem(user: ResolvedWebUser, baiId: bigint): Promise<VideoXemDto> {
    await this.access.assertCoQuyenDoc(user);
    const state = await this.repository.findVideoState(baiId);
    if (state === null) return { trang_thai: "khong_co", phan: [], chuong: [], vtt_url: null, thoi_luong_giay: null, anh_bia_giay: null };

    const files = await this.repository.findVideoFiles(baiId);
    const copied = files.flatMap((f) =>
      f.status === "copied" && f.r2_key !== null
        ? [{ id: f.file_id.toString(), meetingUuid: f.meeting_uuid, recordingType: f.recording_type, recordingStart: f.recording_start, r2Key: f.r2_key }]
        : [],
    );
    const parts = selectRecordingParts(copied);
    const base = { thoi_luong_giay: state.thoi_luong_giay, anh_bia_giay: state.anh_bia_giay };
    if (parts.length === 0) {
      const dangXuLy = state.xu_ly === "dang_tai_len" || state.xu_ly === "cho_chep" || state.xu_ly === "dang_chep";
      return { trang_thai: dangXuLy ? "dang_xu_ly" : "khong_co", phan: [], chuong: [], vtt_url: null, ...base };
    }

    const expiresAt = new Date(Date.now() + THU_VIEN_URL_TTL_SECONDS * 1000).toISOString();
    const phan = await Promise.all(
      parts.map(async (part) => ({
        part: part.part,
        url: await this.storage.signDownloadUrl(part.r2Key, THU_VIEN_URL_TTL_SECONDS, { contentType: "video/mp4", contentDisposition: "inline" }),
        expires_at: expiresAt,
      })),
    );
    const vttKeys = await this.repository.findVideoVttKeys(baiId);
    const vttKey = vttKeys === null ? null : pickVttKey(vttKeys, this.configService.get("STT_DISPLAY_PROVIDER", { infer: true }));
    const vttUrl =
      vttKey === null
        ? null
        : await this.storage.signDownloadUrl(vttKey, THU_VIEN_URL_TTL_SECONDS, {
            contentType: "text/vtt; charset=utf-8",
            contentDisposition: "inline",
          });
    const chuong = await this.chapters.listVisible({ kind: "video", id: baiId });
    return { trang_thai: "san_sang", phan, chuong, vtt_url: vttUrl, ...base };
  }

  private daNhap(): HncaException {
    return new HncaException({
      code: "THU_VIEN_VIDEO_DA_NHAP",
      message: "Bản ghi này đã gắn với một buổi học hoặc đã được nhập thành video.",
    });
  }

  /** Bản ghi cloud 30 ngày gần nhất của tài khoản host. Thiếu cấu hình ⇒ 503; Zoom lỗi ⇒ 502 (không lộ chi tiết). */
  private async fetchZoomMeetings(now: Date): Promise<UserRecordingMeeting[]> {
    const hostUserId = this.runtime.env("ZOOM_HOST_USER_ID");
    const client = this.runtime.client();
    if (!hostUserId || !client) {
      this.logger.log("op=zoom_ban_ghi outcome=not_configured");
      throw new HncaException({ code: "SERVICE_UNAVAILABLE", message: "Zoom chưa được cấu hình." });
    }
    try {
      return await client.listUserRecordings(hostUserId, toYmd(new Date(now.getTime() - ZOOM_RETENTION_DAYS * DAY_MS)), toYmd(now));
    } catch (error) {
      if (error instanceof ZoomApiError) {
        this.logger.log("op=zoom_ban_ghi outcome=zoom_error");
        throw new HncaException({ code: "UPSTREAM_UNAVAILABLE", message: "Zoom tạm thời không trả lời." });
      }
      throw error;
    }
  }
}
