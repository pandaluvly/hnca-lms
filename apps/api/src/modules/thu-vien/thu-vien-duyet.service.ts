import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import type { PrismaTransactionClient } from "../../common/database/base.repository";
import { PrismaService } from "../../common/database/prisma.service";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { AuditWriterService } from "../audit/audit-writer.service";
import type { AuditAction } from "../audit/audit-action.types";
import type { AuditContext } from "../audit/audit.types";
import { StorageService } from "../storage/storage.service";
import { taoSlug } from "./thu-vien-noi-dung";
import { chanBaiDoi, chuyenHoacNem, daDoiTrangThai, khongThay, vaiCua } from "./thu-vien-quy-tac";
import { ThuVienAccessService } from "./thu-vien-access.service";
import { ThuVienKhoService } from "./thu-vien-kho.service";
import { ThuVienThongBaoService } from "./thu-vien-thong-bao.service";
import type { AdminBaiBody, DuyetBody, LyDoBody } from "./thu-vien-duyet.dto";
import { ThuVienDuyetRepository, type ChoDuyetRow } from "./thu-vien-duyet.repository";
import type { BaiChoDuyetDetailDto, BaiChoDuyetItemDto, BaiDuyetKetQuaDto, BaiQuanTriDto } from "./thu-vien-duyet.types";
import { ThuVienVietRepository, type BaiVietRow } from "./thu-vien-viet.repository";
import { THU_VIEN_URL_TTL_SECONDS } from "./thu-vien.types";

const CHO_DUYET_GIOI_HAN = 200;
const VAI_QUAN_TRI = ["academic_admin", "super_admin"] as const;

function khongCoQuyen(): HncaException {
  return new HncaException({ code: "FORBIDDEN", message: "Bạn không có quyền thực hiện thao tác này." });
}

/** Video không có luồng chờ duyệt (`.ai/DR-thu-vien-tai-lieu.md` §12.1): duyệt và từ chối chỉ nhìn thấy bài `loai = 'bai'`. */
function chanVideo(bai: BaiVietRow): void {
  if (bai.loai === "video") throw khongThay();
}

function laQuanTri(user: ResolvedWebUser): boolean {
  return user.roles.some((role) => (VAI_QUAN_TRI as readonly string[]).includes(role));
}

/**
 * Duyệt, từ chối, gỡ và đổi cờ bài viết (`.ai/DC-thu-vien-pr2-viet-duyet.md` T3). Mỗi thao tác đổi trạng thái chạy trong MỘT
 * transaction cùng dòng audit. Việc chọn ai thắng khi hai người duyệt cùng lúc nằm ở điều kiện trạng thái trong chính câu UPDATE
 * của `ThuVienDuyetRepository`; luật chuyển trạng thái nằm ở `chuyenTrangThai`.
 */
@Injectable()
export class ThuVienDuyetService {
  constructor(
    private readonly access: ThuVienAccessService,
    private readonly repo: ThuVienDuyetRepository,
    private readonly vietRepo: ThuVienVietRepository,
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditWriterService,
    private readonly kho: ThuVienKhoService,
    private readonly thongBao: ThuVienThongBaoService,
  ) {}

  async choDuyet(user: ResolvedWebUser): Promise<BaiChoDuyetItemDto[]> {
    await this.baoDamStaff(user);
    return (await this.repo.listChoDuyet(CHO_DUYET_GIOI_HAN)).map((row) => this.toItem(row));
  }

  /** Người duyệt đọc nguyên bài (và bản sửa) trước khi quyết định; bài không nằm trong hàng chờ trả 404. */
  async chiTietChoDuyet(user: ResolvedWebUser, idParam: string): Promise<BaiChoDuyetDetailDto> {
    await this.baoDamStaff(user);
    const id = BigInt(idParam);
    const row = await this.repo.layChoDuyet(id);
    if (row === null) throw khongThay();
    const anh = await this.vietRepo.listAnh(id);
    return {
      ...this.toItem(row),
      noi_dung_md: row.noi_dung_md,
      goi_y_hoi_be_thong: row.goi_y_hoi_be_thong,
      ban_sua: row.ban_sua_md === null ? null : { tieu_de: row.ban_sua_tieu_de, phu_de: row.ban_sua_phu_de, noi_dung_md: row.ban_sua_md },
      anh: await Promise.all(anh.map(async (a) => ({ id: a.id.toString(), url: await this.storage.signDownloadUrl(a.r2_key, THU_VIEN_URL_TTL_SECONDS) }))),
    };
  }

  async duyet(user: ResolvedWebUser, idParam: string, body: DuyetBody, auditContext: AuditContext): Promise<BaiDuyetKetQuaDto> {
    await this.access.assertCoQuyenDoc(user);
    const id = BigInt(idParam);
    const vai = vaiCua(user);
    return this.prisma.$transaction(async (tx) => {
      const bai = await this.layBai(tx, id);
      chanBaiDoi(bai);
      chanVideo(bai);
      const ketQua = chuyenHoacNem(vai, bai, "duyet");
      const nguoiDuyet = BigInt(user.userId);
      let doi: number;
      if (ketQua.cach === "duyet") {
        const slug = await this.vietRepo.slugKhaDung(tx, taoSlug(bai.tieu_de), id);
        doi = await this.repo.duyetBaiMoi(tx, id, nguoiDuyet, slug, body.nhom ?? null);
      } else {
        doi = await this.repo.apDungBanSua(tx, id, nguoiDuyet, body.nhom ?? null);
      }
      if (doi !== 1) throw daDoiTrangThai();
      await this.kho.dongBoKho(tx, id);
      const sau = await this.layBai(tx, id);
      await this.thongBao.baiDuyet(tx, sau, ketQua.cach === "ap_ban_sua");
      if (ketQua.cach === "duyet") await this.thongBao.baiMoi(tx, sau);
      await this.ghiAudit(tx, "web.thu_vien.bai_duyet", id, auditContext, {
        before: { trang_thai: bai.trang_thai, nhom: bai.nhom, co_ban_sua: bai.ban_sua_md !== null },
        after: { trang_thai: sau.trang_thai, nhom: sau.nhom, ap_ban_sua: ketQua.cach === "ap_ban_sua" },
        reason: null,
      });
      return { id: id.toString(), trang_thai: sau.trang_thai, nhom: sau.nhom };
    });
  }

  async tuChoi(user: ResolvedWebUser, idParam: string, body: LyDoBody, auditContext: AuditContext): Promise<BaiDuyetKetQuaDto> {
    await this.access.assertCoQuyenDoc(user);
    const id = BigInt(idParam);
    const vai = vaiCua(user);
    return this.prisma.$transaction(async (tx) => {
      const bai = await this.layBai(tx, id);
      chanBaiDoi(bai);
      chanVideo(bai);
      const ketQua = chuyenHoacNem(vai, bai, "tu_choi");
      const doi = ketQua.cach === "tu_choi" ? await this.repo.tuChoiBaiMoi(tx, id, body.ly_do) : await this.repo.boBanSua(tx, id, body.ly_do);
      if (doi !== 1) throw daDoiTrangThai();
      const sau = await this.layBai(tx, id);
      await this.thongBao.baiTuChoi(tx, { ...bai, tieu_de: bai.ban_sua_tieu_de ?? bai.tieu_de }, body.ly_do);
      await this.ghiAudit(tx, "web.thu_vien.bai_tu_choi", id, auditContext, {
        before: { trang_thai: bai.trang_thai, co_ban_sua: bai.ban_sua_md !== null },
        after: { trang_thai: sau.trang_thai, bo_ban_sua: ketQua.cach === "bo_ban_sua" },
        reason: body.ly_do,
      });
      return { id: id.toString(), trang_thai: sau.trang_thai, nhom: sau.nhom };
    });
  }

  async go(user: ResolvedWebUser, idParam: string, body: LyDoBody, auditContext: AuditContext): Promise<BaiDuyetKetQuaDto> {
    await this.access.assertCoQuyenDoc(user);
    const id = BigInt(idParam);
    const vai = vaiCua(user);
    return this.prisma.$transaction(async (tx) => {
      const bai = await this.layBai(tx, id);
      chanBaiDoi(bai);
      chuyenHoacNem(vai, bai, "go");
      if (bai.loai === "video" && !laQuanTri(user) && bai.tac_gia_id !== BigInt(user.userId)) throw khongCoQuyen();
      if ((await this.repo.go(tx, id, body.ly_do)) !== 1) throw daDoiTrangThai();
      await this.kho.dongBoKho(tx, id);
      const sau = await this.layBai(tx, id);
      await this.thongBao.baiGo(tx, bai, body.ly_do, BigInt(user.userId));
      await this.ghiAudit(tx, "web.thu_vien.bai_go", id, auditContext, {
        before: { trang_thai: bai.trang_thai, cho_be_thong: bai.cho_be_thong },
        after: { trang_thai: sau.trang_thai, cho_be_thong: sau.cho_be_thong },
        reason: body.ly_do,
      });
      return { id: id.toString(), trang_thai: sau.trang_thai, nhom: sau.nhom };
    });
  }

  /** Quản trị đổi cờ Bé Thông, ghim, nhóm, câu gợi ý Hỏi Bé Thông. Bài đội: cờ Bé Thông và câu gợi ý do repo quản (409), ghim và nhóm đổi được. */
  async capNhatQuanTri(user: ResolvedWebUser, idParam: string, body: AdminBaiBody, auditContext: AuditContext): Promise<BaiQuanTriDto> {
    await this.access.assertCoQuyenDoc(user);
    if (!laQuanTri(user)) throw khongCoQuyen();
    const id = BigInt(idParam);
    return this.prisma.$transaction(async (tx) => {
      const bai = await this.layBai(tx, id);
      // Bài đội: máy nạp ghi đè cờ Bé Thông và câu gợi ý từ kho tài liệu mỗi lần đồng bộ.
      if (bai.repo_path !== null && (body.cho_be_thong !== undefined || body.goi_y_hoi_be_thong !== undefined)) chanBaiDoi(bai);
      if (bai.loai === "video" && body.cho_be_thong === true) {
        throw new HncaException({ code: "INVALID_STATE_TRANSITION", message: "Video chưa bật được cờ cho Bé Thông." });
      }
      if (body.cho_be_thong === true && bai.trang_thai !== "da_dang") {
        throw new HncaException({ code: "INVALID_STATE_TRANSITION", message: "Chỉ bài đã đăng mới bật được cờ cho Bé Thông." });
      }
      if ((await this.repo.doiCo(tx, id, body)) !== 1) throw daDoiTrangThai();
      await this.kho.dongBoKho(tx, id);
      const sau = await this.layBai(tx, id);
      await this.ghiAudit(tx, "web.thu_vien.bai_doi_co", id, auditContext, {
        before: { cho_be_thong: bai.cho_be_thong, ghim: bai.ghim, nhom: bai.nhom, goi_y_hoi_be_thong: bai.goi_y_hoi_be_thong },
        after: { cho_be_thong: sau.cho_be_thong, ghim: sau.ghim, nhom: sau.nhom, goi_y_hoi_be_thong: sau.goi_y_hoi_be_thong },
        reason: null,
      });
      return {
        id: id.toString(),
        trang_thai: sau.trang_thai,
        nhom: sau.nhom,
        cho_be_thong: sau.cho_be_thong,
        ghim: sau.ghim,
        goi_y_hoi_be_thong: sau.goi_y_hoi_be_thong,
      };
    });
  }

  // ---------------------------------------------------------------------------

  private async baoDamStaff(user: ResolvedWebUser): Promise<void> {
    await this.access.assertCoQuyenDoc(user);
    if (vaiCua(user) !== "staff") throw khongCoQuyen();
  }

  private async layBai(tx: PrismaTransactionClient, id: bigint): Promise<BaiVietRow> {
    const bai = await this.repo.layBai(tx, id);
    if (bai === null || bai.xoa_luc !== null) throw khongThay();
    return bai;
  }

  private async ghiAudit(
    tx: PrismaTransactionClient,
    action: AuditAction,
    baiId: bigint,
    ctx: AuditContext,
    chiTiet: { before: Prisma.InputJsonObject; after: Prisma.InputJsonObject; reason: string | null },
  ): Promise<void> {
    await this.audit.write(tx, {
      actorId: ctx.actorId,
      kenh: ctx.kenh,
      action,
      resourceType: "thu_vien_bai",
      resourceId: baiId,
      beforeState: chiTiet.before,
      afterState: chiTiet.after,
      reason: chiTiet.reason,
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });
  }

  private toItem(row: ChoDuyetRow): BaiChoDuyetItemDto {
    return {
      id: row.id.toString(),
      slug: row.slug,
      tieu_de: row.ban_sua_tieu_de ?? row.tieu_de,
      phu_de: row.ban_sua_md === null ? row.phu_de : row.ban_sua_phu_de,
      nhom: row.nhom,
      loai: row.ban_sua_md === null ? "bai_moi" : "ban_sua",
      tac_gia: { id: row.tac_gia_id.toString(), ho_ten: row.tac_gia_ho_ten },
      gui_luc: row.sua_luc,
    };
  }
}
