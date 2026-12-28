import { randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { PrismaTransactionClient } from "../../common/database/base.repository";
import { PrismaService } from "../../common/database/prisma.service";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import type { EnvConfig } from "../../common/config/env.schema";
import { AuditWriterService } from "../audit/audit-writer.service";
import type { AuditContext } from "../audit/audit.types";
import { R2PreconditionFailedError } from "../storage/r2.client";
import { StorageService } from "../storage/storage.service";
import {
  ANH_DOC_DAU_BYTE,
  ANH_DUOI_MIME,
  ANH_MIME_DUOI,
  ANH_TOI_DA_BYTE,
  ANH_PUT_TTL_GIAY,
  anhKhoa,
  khopChuKyAnh,
  laMimeAnhHopLe,
} from "./thu-vien-anh";
import { kiemTraNoiDungMd, taoSlug, type LoiNoiDung } from "./thu-vien-noi-dung";
import { chanBaiDoi, chuyenHoacNem, daDoiTrangThai, khongThay, vaiCua } from "./thu-vien-quy-tac";
import { ThuVienAccessService } from "./thu-vien-access.service";
import { ThuVienKhoService } from "./thu-vien-kho.service";
import { ThuVienThongBaoService } from "./thu-vien-thong-bao.service";
import type { CuaToiQuery, SuaBaiBody, TaoAnhBody, TaoBaiBody } from "./thu-vien-viet.dto";
import { ThuVienVietRepository, type BaiCuaToiRow, type BaiVietRow } from "./thu-vien-viet.repository";
import type { AnhDaTaiDto, AnhUploadUrlDto, BaiCuaToiDetailDto, BaiCuaToiItemDto, BaiCuaToiListItemDto } from "./thu-vien-viet.types";
import { THU_VIEN_URL_TTL_SECONDS } from "./thu-vien.types";

/** Học viên gửi duyệt tối đa chừng này lần mỗi ngày (giờ Việt Nam), tính cả lần gửi bản sửa của bài đã đăng. */
export const THU_VIEN_TOI_DA_LAN_GUI_MOI_NGAY = 10;
const CUA_TOI_GIOI_HAN = 200;
/** Loại ảnh được làm ảnh bìa (GIF và SVG chỉ dùng trong thân bài). */
const MIME_ANH_BIA: ReadonlySet<string> = new Set(["image/jpeg", "image/png", "image/webp"]);

function noiDungKhongHopLe(loi: readonly LoiNoiDung[]): HncaException {
  return new HncaException({ code: "VALIDATION_FAILED", message: "Nội dung bài có chỗ không hợp lệ.", details: { loi } });
}

function thieuTruong(message: string): HncaException {
  return new HncaException({ code: "VALIDATION_FAILED", message });
}

/**
 * Viết bài ở mục Tài liệu: nháp, sửa, gửi, xoá nháp, ảnh (`.ai/DC-thu-vien-pr2-viet-duyet.md` T2). Mọi phương thức mở đầu bằng
 * cổng quyền đọc `ThuVienAccessService`; bài của người khác trả 404 như bài không tồn tại. Luật trạng thái chỉ nằm ở
 * `chuyenTrangThai`.
 */
@Injectable()
export class ThuVienVietService {
  constructor(
    private readonly access: ThuVienAccessService,
    private readonly repo: ThuVienVietRepository,
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditWriterService,
    private readonly config: ConfigService<EnvConfig, true>,
    private readonly kho: ThuVienKhoService,
    private readonly thongBao: ThuVienThongBaoService,
  ) {}

  async taoNhap(user: ResolvedWebUser, body: TaoBaiBody): Promise<BaiCuaToiDetailDto> {
    await this.access.assertCoQuyenDoc(user);
    const noiDung = body.noi_dung_md;
    this.kiemNoiDung(noiDung, 0n, new Set());
    const row = await this.prisma.$transaction(async (tx) => {
      const slug = await this.repo.slugKhaDung(tx, taoSlug(body.tieu_de));
      return this.repo.taoNhap(tx, {
        slug,
        tacGiaId: BigInt(user.userId),
        tieuDe: body.tieu_de,
        phuDe: body.phu_de ?? null,
        nhom: body.nhom ?? null,
        noiDungMd: noiDung,
        goiYHoiBeThong: body.goi_y_hoi_be_thong ?? null,
      });
    });
    return this.toDetail(row, []);
  }

  async sua(user: ResolvedWebUser, idParam: string, body: SuaBaiBody, auditContext: AuditContext): Promise<BaiCuaToiDetailDto> {
    await this.access.assertCoQuyenDoc(user);
    const id = BigInt(idParam);
    const vai = vaiCua(user);
    const row = await this.prisma.$transaction(async (tx) => {
      const bai = await this.layBaiCuaMinh(tx, user, id);
      chanBaiDoi(bai);
      const ketQua = chuyenHoacNem(vai, bai, "sua");
      if (body.noi_dung_md !== undefined) {
        const anh = await this.repo.listAnh(id, tx);
        this.kiemNoiDung(body.noi_dung_md, id, new Set(anh.map((a) => a.id.toString())));
      }

      if (ketQua.cach === "ghi_ban_sua") {
        if (body.nhom !== undefined) throw thieuTruong("Không đổi nhóm của bài đã đăng; nhờ người duyệt đổi.");
        if (body.goi_y_hoi_be_thong !== undefined) {
          throw thieuTruong("Không đổi câu gợi ý hỏi Bé Thông của bài đã đăng; nhờ người duyệt đổi.");
        }
        if (body.anh_bia_id !== undefined) throw thieuTruong("Không đổi ảnh bìa của bài đã đăng; nhờ người duyệt đổi.");
        if (bai.ban_sua_md === null) await this.ghiLanGui(tx, user, id, "gui_ban_sua", auditContext);
        await this.repo.ghiBanSua(tx, id, {
          tieu_de: body.tieu_de ?? bai.ban_sua_tieu_de ?? bai.tieu_de,
          phu_de: body.phu_de !== undefined ? body.phu_de : bai.ban_sua_md !== null ? bai.ban_sua_phu_de : bai.phu_de,
          noi_dung_md: body.noi_dung_md ?? bai.ban_sua_md ?? bai.noi_dung_md,
        });
      } else {
        const { anh_bia_id: anhBiaId, ...truongKhac } = body;
        const anhBiaKey = anhBiaId === undefined ? undefined : await this.khoaAnhBia(tx, id, anhBiaId);
        await this.repo.suaThang(tx, id, anhBiaKey === undefined ? truongKhac : { ...truongKhac, anh_bia_key: anhBiaKey });
        if (bai.trang_thai === "da_dang") await this.kho.dongBoKho(tx, id);
      }
      return (await this.repo.layBaiKhoa(tx, id))!;
    });
    return this.toDetail(row, await this.repo.listAnh(id));
  }

  async gui(user: ResolvedWebUser, idParam: string, auditContext: AuditContext): Promise<BaiCuaToiDetailDto> {
    await this.access.assertCoQuyenDoc(user);
    const id = BigInt(idParam);
    const vai = vaiCua(user);
    const row = await this.prisma.$transaction(async (tx) => {
      const bai = await this.layBaiCuaMinh(tx, user, id);
      chanBaiDoi(bai);
      const ketQua = chuyenHoacNem(vai, bai, "gui");
      if (bai.nhom === null) throw thieuTruong("Chọn nhóm cho bài trước khi gửi.");
      if (bai.noi_dung_md.trim() === "") throw thieuTruong("Bài chưa có nội dung.");

      let doi: number;
      if (ketQua.cach === "gui_duyet") {
        await this.ghiLanGui(tx, user, id, "gui_duyet", auditContext);
        doi = await this.repo.guiDuyet(tx, id);
      } else {
        const slug = await this.repo.slugKhaDung(tx, taoSlug(bai.tieu_de), id);
        doi = await this.repo.dangThang(tx, id, BigInt(user.userId), slug);
      }
      if (doi !== 1) throw daDoiTrangThai();
      if (ketQua.cach === "dang_thang") await this.kho.dongBoKho(tx, id);
      const sau = (await this.repo.layBaiKhoa(tx, id))!;
      if (ketQua.cach === "dang_thang") await this.thongBao.baiMoi(tx, sau);
      return sau;
    });
    return this.toDetail(row, await this.repo.listAnh(id));
  }

  async xoaNhap(user: ResolvedWebUser, idParam: string): Promise<{ id: string }> {
    await this.access.assertCoQuyenDoc(user);
    const id = BigInt(idParam);
    const vai = vaiCua(user);
    await this.prisma.$transaction(async (tx) => {
      const bai = await this.layBaiCuaMinh(tx, user, id);
      chanBaiDoi(bai);
      chuyenHoacNem(vai, bai, "xoa");
      if ((await this.repo.xoaMem(tx, id)) !== 1) {
        throw daDoiTrangThai();
      }
    });
    return { id: id.toString() };
  }

  async cuaToi(user: ResolvedWebUser, query: CuaToiQuery): Promise<BaiCuaToiListItemDto[]> {
    await this.access.assertCoQuyenDoc(user);
    const rows = await this.repo.listCuaToi(BigInt(user.userId), query.trang_thai, CUA_TOI_GIOI_HAN);
    return rows.map((row) => this.toListItem(row));
  }

  /** Tác giả xem bài của mình ở mọi trạng thái, kèm bản sửa và lý do; người khác (kể cả staff) nhận 404. */
  async banCuaToi(user: ResolvedWebUser, idParam: string): Promise<BaiCuaToiDetailDto> {
    await this.access.assertCoQuyenDoc(user);
    const id = BigInt(idParam);
    const bai = await this.repo.layBai(id);
    if (bai === null || bai.xoa_luc !== null || bai.tac_gia_id !== BigInt(user.userId)) throw khongThay();
    return this.toDetail(bai, await this.repo.listAnh(id));
  }

  async xinUrlAnh(user: ResolvedWebUser, idParam: string, body: TaoAnhBody): Promise<AnhUploadUrlDto> {
    await this.access.assertCoQuyenDoc(user);
    const id = BigInt(idParam);
    const vai = vaiCua(user);
    if (!laMimeAnhHopLe(body.mime)) throw new HncaException({ code: "INVALID_MIME_TYPE", message: "Chỉ nhận ảnh JPG, PNG, WEBP, GIF (SVG chỉ giảng viên và quản trị)." });
    if (body.mime === "image/svg+xml" && vai !== "staff") {
      throw new HncaException({ code: "INVALID_MIME_TYPE", message: "Ảnh SVG chỉ giảng viên và quản trị được tải lên." });
    }
    if (body.size_bytes > ANH_TOI_DA_BYTE) throw new HncaException({ code: "FILE_SIZE_EXCEEDS_LIMIT", message: "Ảnh tối đa 5 MB." });

    const bai = await this.repo.layBai(id);
    if (bai === null || bai.xoa_luc !== null || bai.tac_gia_id !== BigInt(user.userId)) throw khongThay();
    chanBaiDoi(bai);
    chuyenHoacNem(vai, bai, "sua");

    const anhId = `${randomUUID()}.${ANH_MIME_DUOI[body.mime]}`;
    const ky = await this.storage.signUploadUrl(anhKhoa(id, anhId), body.mime, ANH_PUT_TTL_GIAY);
    return {
      anh_id: anhId,
      upload_url: ky.url,
      content_type: body.mime,
      expires_at: ky.expiresAt.toISOString(),
      max_size_bytes: ANH_TOI_DA_BYTE,
    };
  }

  /**
   * Xác nhận ảnh đã tải: HEAD kiểm cỡ, đọc phần đầu kiểm chữ ký tệp (cùng ETag của lần HEAD), chép sang khoá cuối rồi mới ghi
   * `bai_viet_anh`. Ảnh sai ⇒ xoá object vừa tải và trả 422. Gọi lại với cùng `anh_id` trả lại ảnh đã ghi.
   */
  async xacNhanAnh(user: ResolvedWebUser, idParam: string, anhId: string): Promise<AnhDaTaiDto> {
    await this.access.assertCoQuyenDoc(user);
    const id = BigInt(idParam);
    const vai = vaiCua(user);
    const mime = ANH_DUOI_MIME[anhId.slice(anhId.lastIndexOf(".") + 1)];
    if (mime === undefined) throw new HncaException({ code: "INVALID_MIME_TYPE", message: "Đuôi ảnh không hợp lệ." });
    if (mime === "image/svg+xml" && vai !== "staff") {
      throw new HncaException({ code: "INVALID_MIME_TYPE", message: "Ảnh SVG chỉ giảng viên và quản trị được tải lên." });
    }

    const bai = await this.repo.layBai(id);
    if (bai === null || bai.xoa_luc !== null || bai.tac_gia_id !== BigInt(user.userId)) throw khongThay();
    chanBaiDoi(bai);
    chuyenHoacNem(vai, bai, "sua");

    const khoa = anhKhoa(id, anhId);
    const daCo = await this.prisma.$transaction((tx) => this.repo.timAnhTheoKhoa(tx, id, khoa));
    if (daCo !== null) return this.toAnhDto(daCo.id, khoa);

    const head = await this.storage.headObject(khoa);
    if (head === null || head.etag === undefined) throw khongCoTrenKho();
    const etag = head.etag;
    if (head.sizeBytes <= 0 || head.sizeBytes > ANH_TOI_DA_BYTE) {
      await this.bo(khoa);
      throw new HncaException({ code: "UNPROCESSABLE_ENTITY", message: "Ảnh phải nặng từ 1 byte đến 5 MB." });
    }
    let dau: Uint8Array | null;
    try {
      dau = await this.storage.readObjectRange(khoa, { start: 0, end: ANH_DOC_DAU_BYTE - 1 }, etag);
    } catch (err) {
      if (err instanceof R2PreconditionFailedError) throw khongCoTrenKho();
      throw err;
    }
    if (dau === null) throw khongCoTrenKho();
    if (!khopChuKyAnh(dau.subarray(0, ANH_DOC_DAU_BYTE), mime)) {
      await this.bo(khoa);
      throw new HncaException({ code: "UNPROCESSABLE_ENTITY", message: "Nội dung tệp không đúng loại ảnh đã khai." });
    }
    // Client PUT thẳng vào khoá cuối nên có thể ghi đè sau lần HEAD đầu: HEAD lại, ETag đổi ⇒ bỏ object, không ghi dòng ảnh.
    const lai = await this.storage.headObject(khoa);
    if (lai === null || lai.etag !== etag) {
      await this.bo(khoa);
      throw khongCoTrenKho();
    }

    const anh = await this.prisma.$transaction(async (tx) => {
      const baiLai = await this.layBaiCuaMinh(tx, user, id);
      chanBaiDoi(baiLai);
      chuyenHoacNem(vai, baiLai, "sua");
      return (await this.repo.timAnhTheoKhoa(tx, id, khoa)) ?? (await this.repo.themAnh(tx, { baiId: id, r2Key: khoa, mime, sizeBytes: head.sizeBytes, taoBoi: BigInt(user.userId) }));
    });
    return this.toAnhDto(anh.id, khoa);
  }

  // ---------------------------------------------------------------------------

  private async layBaiCuaMinh(tx: PrismaTransactionClient, user: ResolvedWebUser, id: bigint): Promise<BaiVietRow> {
    const bai = await this.repo.layBaiKhoa(tx, id);
    if (bai === null || bai.xoa_luc !== null || bai.tac_gia_id !== BigInt(user.userId)) throw khongThay();
    return bai;
  }

  /**
   * Khoá R2 để ghi vào `anh_bia_key` cho `anh_bia_id`: `null` ⇒ bỏ ảnh bìa. Ảnh phải là dòng `bai_viet_anh` của CHÍNH bài `baiId`
   * (ảnh bài khác, id không có, ảnh chưa qua bước `xong` cùng ⇒ 404 như bài không thấy) và là JPG, PNG hoặc WEBP.
   */
  private async khoaAnhBia(tx: PrismaTransactionClient, baiId: bigint, anhBiaId: string | null): Promise<string | null> {
    if (anhBiaId === null) return null;
    const anh = await this.repo.timAnhCuaBai(tx, baiId, BigInt(anhBiaId));
    if (anh === null) throw khongThay();
    if (!MIME_ANH_BIA.has(anh.mime)) throw new HncaException({ code: "INVALID_MIME_TYPE", message: "Ảnh bìa chỉ nhận JPG, PNG, WEBP." });
    return anh.r2_key;
  }

  private kiemNoiDung(noiDungMd: string, baiId: bigint, anhIds: ReadonlySet<string>): void {
    const loi = kiemTraNoiDungMd(noiDungMd, { baiId, anhIds, r2PublicBaseUrl: this.config.get("R2_PUBLIC_BASE_URL", { infer: true }) ?? null });
    if (loi.length > 0) throw noiDungKhongHopLe(loi);
  }

  /**
   * Một lần học viên đưa bài vào hàng chờ duyệt (gửi bài, hoặc lưu bản sửa đầu tiên của bài đã đăng): kiểm trần ngày rồi ghi
   * audit `web.thu_vien.bai_gui` cùng transaction. Staff đăng thẳng không đi qua đây.
   */
  private async ghiLanGui(
    tx: PrismaTransactionClient,
    user: ResolvedWebUser,
    baiId: bigint,
    loai: "gui_duyet" | "gui_ban_sua",
    auditContext: AuditContext,
  ): Promise<void> {
    const userId = BigInt(user.userId);
    await this.repo.khoaLuotGui(tx, userId);
    if ((await this.repo.demLanGuiHomNay(tx, userId)) >= THU_VIEN_TOI_DA_LAN_GUI_MOI_NGAY) {
      throw new HncaException({ code: "THU_VIEN_QUA_SO_LAN_GUI", message: `Mỗi ngày gửi duyệt tối đa ${THU_VIEN_TOI_DA_LAN_GUI_MOI_NGAY} lần. Mai gửi tiếp nhé.` });
    }
    await this.audit.write(tx, {
      actorId: auditContext.actorId,
      kenh: auditContext.kenh,
      action: "web.thu_vien.bai_gui",
      resourceType: "thu_vien_bai",
      resourceId: baiId,
      beforeState: null,
      afterState: { loai },
      reason: null,
      ipAddress: auditContext.ipAddress,
      userAgent: auditContext.userAgent,
    });
  }

  private async bo(khoa: string): Promise<void> {
    await this.storage.deleteObjects([khoa]).catch(() => undefined);
  }

  private async toAnhDto(anhId: bigint, khoa: string): Promise<AnhDaTaiDto> {
    return { id: anhId.toString(), url: await this.storage.signDownloadUrl(khoa, THU_VIEN_URL_TTL_SECONDS) };
  }

  private toItem(row: BaiVietRow): BaiCuaToiItemDto {
    return {
      id: row.id.toString(),
      slug: row.slug,
      tieu_de: row.tieu_de,
      phu_de: row.phu_de,
      nhom: row.nhom,
      trang_thai: row.trang_thai,
      co_ban_sua: row.ban_sua_md !== null,
      ly_do_tu_choi: row.ly_do_tu_choi,
      ly_do_go: row.ly_do_go,
      la_bai_doi: row.repo_path !== null,
      dang_luc: row.dang_luc,
      sua_luc: row.sua_luc,
    };
  }

  private toListItem(row: BaiCuaToiRow): BaiCuaToiListItemDto {
    return { ...this.toItem(row), so_thich: row.so_thich, so_binh_luan: row.so_binh_luan };
  }

  private async toDetail(row: BaiVietRow, anh: Array<{ id: bigint; r2_key: string }>): Promise<BaiCuaToiDetailDto> {
    const anhDto = await Promise.all(anh.map((a) => this.toAnhDto(a.id, a.r2_key)));
    const anhBia = row.anh_bia_key === null ? -1 : anh.findIndex((a) => a.r2_key === row.anh_bia_key);
    return {
      ...this.toItem(row),
      noi_dung_md: row.noi_dung_md,
      goi_y_hoi_be_thong: row.goi_y_hoi_be_thong,
      ban_sua: row.ban_sua_md === null ? null : { tieu_de: row.ban_sua_tieu_de, phu_de: row.ban_sua_phu_de, noi_dung_md: row.ban_sua_md },
      anh: anhDto,
      anh_bia: anhBia === -1 ? null : anhDto[anhBia]!,
    };
  }
}

function khongCoTrenKho(): HncaException {
  return new HncaException({ code: "OBJECT_NOT_FOUND_ON_STORAGE", message: "Chưa thấy ảnh trên kho lưu trữ; tải lại rồi xác nhận." });
}
