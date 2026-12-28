import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { LY_DO_KHONG_RO_CHU, laLyDoKhongRo, selectRecordingParts } from "@hnca/shared";
import type { EnvConfig } from "../../common/config/env.schema";
import type { PrismaTransactionClient } from "../../common/database/base.repository";
import { PrismaService } from "../../common/database/prisma.service";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { AuditWriterService } from "../audit/audit-writer.service";
import type { AuditContext } from "../audit/audit.types";
import { StorageService } from "../storage/storage.service";
import { VideoCatRepository, type VideoCatRow } from "./video-cat.repository";
import { RECORDING_URL_TTL_SECONDS } from "./zoom-recording.service";

/** Phần giữ lại sau khi cắt ngắn hơn chừng này giây ⇒ không nhận (mốc gần như chắc chắn sai). */
export const VIDEO_CAT_GIU_LAI_TOI_THIEU_GIAY = 60;

/** Trạng thái nhận lệnh duyệt từ trang quản trị: chờ duyệt, cắt lỗi, hoặc đã mở (sửa mốc). */
const TRANG_THAI_DUYET_WEB: ReadonlySet<string> = new Set(["cho_duyet", "loi_cat", "da_mo"]);

export interface VideoCatDto {
  trang_thai: string;
  so_doan_ghi: number | null;
  thoi_luong_dau_giay: number | null;
  thoi_luong_cuoi_giay: number | null;
  de_xuat: {
    dau_giay: number | null;
    cuoi_giay: number | null;
    chac_chan_dau: string | null;
    chac_chan_cuoi: string | null;
    cau_dau: string | null;
    cau_cuoi: string | null;
  };
  ly_do: { ma: string; chu: string }[];
  duyet: { dau_giay: number | null; cuoi_giay: number | null; tu_dong: boolean; duyet_qua: string | null; duyet_luc: string | null };
  mo_luc: string | null;
  last_error_code: string | null;
  attempts: number;
  khung_da_cat: { part: number; tu_giay: number; den_giay: number | null }[];
  nghe_thu: { dau_url: string | null; cuoi_url: string | null; expires_at: string };
}

export type ZaloVideoCatOkDto =
  | { ket_qua: "khong_ap_dung" }
  | { ket_qua: "nhieu_buoi"; so_buoi: number; link: string }
  | { ket_qua: "da_nhan"; cohort_code: string; so_buoi_hoc: number; link: string };

/** Mốc đã chuẩn hoá: `null` = không cắt đầu / không cắt cuối. */
export interface MocDuyet {
  readonly dauGiay: number | null;
  readonly cuoiGiay: number | null;
}

type ChuanHoa = { ok: true; moc: MocDuyet } | { ok: false; lyDo: string };

/**
 * Kiểm và chuẩn hoá mốc duyệt theo thời lượng file: đầu `0` ⇒ không cắt đầu, cuối từ hết file trở đi ⇒ không cắt cuối; mốc
 * vượt thời lượng ⇒ không nhận. Một đoạn ghi (cùng một file): đầu < cuối và giữ lại ≥ 60 giây. Nhiều đoạn: phần đầu và phần
 * cuối mỗi phần còn ≥ 60 giây sau khi cắt. Thời lượng chưa biết thì chỉ nhận mốc không cần thời lượng để kiểm.
 */
export function chuanHoaMoc(row: Pick<VideoCatRow, "soDoanGhi" | "thoiLuongDauGiay" | "thoiLuongCuoiGiay">, dau: number | null, cuoi: number | null): ChuanHoa {
  const toiThieu = VIDEO_CAT_GIU_LAI_TOI_THIEU_GIAY;
  const thoiLuongDau = row.thoiLuongDauGiay;
  const thoiLuongCuoi = row.thoiLuongCuoiGiay;
  if (dau !== null && thoiLuongDau !== null && dau > thoiLuongDau) return { ok: false, lyDo: "dau_qua_thoi_luong" };
  if (cuoi !== null && thoiLuongCuoi !== null && cuoi > thoiLuongCuoi) return { ok: false, lyDo: "cuoi_qua_thoi_luong" };
  const dauGiay = dau === null || dau === 0 ? null : dau;
  const cuoiGiay = cuoi === null || (thoiLuongCuoi !== null && cuoi >= thoiLuongCuoi) ? null : cuoi;
  if (cuoiGiay !== null && cuoiGiay <= 0) return { ok: false, lyDo: "cuoi_bang_khong" };
  if (row.soDoanGhi === 1) {
    const thoiLuong = thoiLuongDau ?? thoiLuongCuoi;
    const tu = dauGiay ?? 0;
    const den = cuoiGiay ?? thoiLuong;
    if (den === null) return dauGiay === null ? { ok: true, moc: { dauGiay, cuoiGiay } } : { ok: false, lyDo: "chua_biet_thoi_luong" };
    if (tu >= den) return { ok: false, lyDo: "moc_sai_thu_tu" };
    if (den - tu < toiThieu) return { ok: false, lyDo: "con_lai_qua_ngan" };
    return { ok: true, moc: { dauGiay, cuoiGiay } };
  }
  if (dauGiay !== null) {
    if (thoiLuongDau === null) return { ok: false, lyDo: "chua_biet_thoi_luong" };
    if (thoiLuongDau - dauGiay < toiThieu) return { ok: false, lyDo: "con_lai_qua_ngan" };
  }
  if (cuoiGiay !== null && cuoiGiay < toiThieu) return { ok: false, lyDo: "con_lai_qua_ngan" };
  return { ok: true, moc: { dauGiay, cuoiGiay } };
}

function iso(value: Date | null): string | null {
  return value === null ? null : value.toISOString();
}

function auditState(row: Pick<VideoCatRow, "trangThai" | "duyetDauGiay" | "duyetCuoiGiay" | "duyetQua">) {
  return { trang_thai: row.trangThai, duyet_dau_giay: row.duyetDauGiay, duyet_cuoi_giay: row.duyetCuoiGiay, duyet_qua: row.duyetQua };
}

const ADMIN_ROLES = ["academic_admin", "super_admin"] as const;

/**
 * Trang quản trị và Zalo duyệt việc cắt đầu/cuối video buổi học (`.ai/DR-cat-dau-cuoi-video-buoi-hoc.md` §5.3). Duyệt =
 * MỘT câu UPDATE có điều kiện trạng thái + một dòng audit, cùng transaction. Log chỉ có mã cố định và số.
 */
@Injectable()
export class VideoCatService {
  private readonly logger = new Logger(VideoCatService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly repository: VideoCatRepository,
    private readonly storage: StorageService,
    private readonly audit: AuditWriterService,
    private readonly config: ConfigService<EnvConfig, true>,
  ) {}

  async get(sessionId: bigint): Promise<VideoCatDto> {
    const row = await this.repository.findRow(sessionId);
    if (row === null) throw notFound();
    const mp4 = await this.repository.findMp4Rows(sessionId);
    const candidates = mp4.flatMap((file) =>
      file.status === "copied" && file.r2Key !== null && file.fileId !== null && file.meetingUuid !== null
        ? [{ id: file.fileId.toString(), meetingUuid: file.meetingUuid, recordingType: file.recordingType, recordingStart: file.recordingStart, r2Key: file.r2Key, file }]
        : [],
    );
    const parts = selectRecordingParts(candidates);
    const byKey = new Map(candidates.map((candidate) => [candidate.r2Key, candidate.file]));
    const khung = parts.flatMap((part) => {
      const file = byKey.get(part.r2Key);
      return file && file.catTuGiay !== null ? [{ part: part.part, tu_giay: file.catTuGiay, den_giay: file.catDenGiay }] : [];
    });
    const expiresAt = new Date(Date.now() + RECORDING_URL_TTL_SECONDS * 1000).toISOString();
    const sign = (key: string | undefined) =>
      key === undefined
        ? Promise.resolve(null)
        : this.storage.signDownloadUrl(key, RECORDING_URL_TTL_SECONDS, { contentType: "video/mp4", contentDisposition: "inline" });
    const [dauUrl, cuoiUrl] = await Promise.all([sign(parts[0]?.r2Key), sign(parts[parts.length - 1]?.r2Key)]);
    return {
      trang_thai: row.trangThai,
      so_doan_ghi: row.soDoanGhi,
      thoi_luong_dau_giay: row.thoiLuongDauGiay,
      thoi_luong_cuoi_giay: row.thoiLuongCuoiGiay,
      de_xuat: {
        dau_giay: row.deXuatDauGiay,
        cuoi_giay: row.deXuatCuoiGiay,
        chac_chan_dau: row.chacChanDau,
        chac_chan_cuoi: row.chacChanCuoi,
        cau_dau: row.cauDau,
        cau_cuoi: row.cauCuoi,
      },
      ly_do: row.lyDoKhongRo.filter(laLyDoKhongRo).map((ma) => ({ ma, chu: LY_DO_KHONG_RO_CHU[ma] })),
      duyet: { dau_giay: row.duyetDauGiay, cuoi_giay: row.duyetCuoiGiay, tu_dong: row.tuDong, duyet_qua: row.duyetQua, duyet_luc: iso(row.duyetLuc) },
      mo_luc: iso(row.moLuc),
      last_error_code: row.lastErrorCode,
      attempts: row.attempts,
      khung_da_cat: khung,
      nghe_thu: { dau_url: dauUrl, cuoi_url: cuoiUrl, expires_at: expiresAt },
    };
  }

  /** Duyệt từ trang quản trị: kiểm trạng thái và mốc, ghi `cho_cat` + audit. Trả trạng thái sau khi ghi. */
  async duyetWeb(sessionId: bigint, dau: number | null, cuoi: number | null, auditContext: AuditContext): Promise<VideoCatDto> {
    if (auditContext.actorId === null) throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
    const actorId = auditContext.actorId;
    const row = await this.repository.findRow(sessionId);
    if (row === null) throw notFound();
    if (!TRANG_THAI_DUYET_WEB.has(row.trangThai)) {
      this.logger.log(`op=video_cat_duyet kenh=web outcome=sai_trang_thai session=${sessionId}`);
      throw stateConflict();
    }
    const chuan = chuanHoaMoc(row, dau, cuoi);
    if (!chuan.ok) {
      this.logger.log(`op=video_cat_duyet kenh=web outcome=${chuan.lyDo} session=${sessionId}`);
      throw new HncaException({ code: "VALIDATION_FAILED", message: "Mốc cắt không hợp lệ với thời lượng video.", details: { ly_do: chuan.lyDo } });
    }
    await this.prisma.$transaction(async (tx) => {
      const updated = await this.repository.ghiDuyet(tx, {
        sessionId, trangThaiTruoc: row.trangThai, dauGiay: chuan.moc.dauGiay, cuoiGiay: chuan.moc.cuoiGiay, actorId, qua: "web",
      });
      if (updated === null) throw stateConflict();
      await this.writeAudit(tx, sessionId, auditContext, row, updated);
    });
    this.logger.log(`op=video_cat_duyet kenh=web outcome=da_nhan session=${sessionId}`);
    return this.get(sessionId);
  }

  /**
   * Người duyệt trả lời "ok" trên Zalo. Không phải người quản trị, hoặc không có buổi nào chờ ĐÚNG chat này ⇒ `khong_ap_dung`
   * (tin đi tiếp vào Bé Thông, không lộ tính năng). Nhiều buổi chờ ⇒ không ghi gì, gửi link trang quản trị. Đúng một buổi ⇒
   * duyệt hai mốc đề xuất.
   */
  async zaloOk(actor: { userId: bigint; roles: readonly string[] }, zaloUserId: string): Promise<ZaloVideoCatOkDto> {
    if (!ADMIN_ROLES.some((role) => actor.roles.includes(role))) return { ket_qua: "khong_ap_dung" };
    const pending = await this.repository.findZaloChoDuyet(actor.userId, zaloUserId);
    if (pending.length === 0) return { ket_qua: "khong_ap_dung" };
    if (pending.length > 1) {
      this.logger.log(`op=video_cat_duyet kenh=zalo outcome=nhieu_buoi so_buoi=${pending.length}`);
      return { ket_qua: "nhieu_buoi", so_buoi: pending.length, link: `${this.webBase()}/quan-tri` };
    }
    const buoi = pending[0]!;
    const chuan = chuanHoaMoc(buoi, buoi.deXuatDauGiay, buoi.deXuatCuoiGiay);
    if (!chuan.ok) {
      this.logger.log(`op=video_cat_duyet kenh=zalo outcome=${chuan.lyDo} session=${buoi.cohortSessionId}`);
      return { ket_qua: "khong_ap_dung" };
    }
    const auditContext: AuditContext = { actorId: actor.userId, kenh: "zalo", ipAddress: null, userAgent: null };
    const ghi = await this.prisma.$transaction(async (tx) => {
      const before = await this.repository.findRow(buoi.cohortSessionId, tx);
      const updated = await this.repository.ghiDuyet(tx, {
        sessionId: buoi.cohortSessionId,
        trangThaiTruoc: "cho_duyet",
        dauGiay: chuan.moc.dauGiay,
        cuoiGiay: chuan.moc.cuoiGiay,
        actorId: actor.userId,
        qua: "zalo",
        zalo: { zaloUserId, deXuatDauGiay: buoi.deXuatDauGiay, deXuatCuoiGiay: buoi.deXuatCuoiGiay },
      });
      if (updated === null || before === null) return false;
      await this.writeAudit(tx, buoi.cohortSessionId, auditContext, before, updated);
      return true;
    });
    if (!ghi) {
      this.logger.log(`op=video_cat_duyet kenh=zalo outcome=khong_khop session=${buoi.cohortSessionId}`);
      return { ket_qua: "khong_ap_dung" };
    }
    this.logger.log(`op=video_cat_duyet kenh=zalo outcome=da_nhan session=${buoi.cohortSessionId}`);
    return {
      ket_qua: "da_nhan",
      cohort_code: buoi.cohortCode,
      so_buoi_hoc: buoi.soBuoiHoc,
      link: `${this.webBase()}/quan-tri/${buoi.cohortId}/buoi/${buoi.cohortSessionId}#video`,
    };
  }

  private webBase(): string {
    return this.config.get("HNCA_WEB_BASE_URL", { infer: true }).replace(/\/+$/, "");
  }

  private writeAudit(
    tx: PrismaTransactionClient,
    sessionId: bigint,
    auditContext: AuditContext,
    before: VideoCatRow,
    after: VideoCatRow,
  ): Promise<void> {
    return this.audit.write(tx, {
      actorId: auditContext.actorId,
      kenh: auditContext.kenh,
      action: "web.cohort_session.duyet_video_cat",
      resourceType: "cohort_session",
      resourceId: sessionId,
      beforeState: auditState(before),
      afterState: auditState(after),
      reason: null,
      ipAddress: auditContext.ipAddress,
      userAgent: auditContext.userAgent,
    });
  }
}

function notFound(): HncaException {
  return new HncaException({ code: "NOT_FOUND", message: "Buổi này chưa có hồ sơ cắt video." });
}

function stateConflict(): HncaException {
  return new HncaException({ code: "INVALID_STATE_TRANSITION", message: "Video của buổi này không ở trạng thái nhận duyệt." });
}
