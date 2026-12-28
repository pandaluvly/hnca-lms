import { Injectable } from "@nestjs/common";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { PrismaTransactionClient } from "../../common/database/base.repository";
import { PrismaService } from "../../common/database/prisma.service";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { AuditWriterService } from "../audit/audit-writer.service";
import type { AuditContext } from "../audit/audit.types";
import { khongThay, vaiCua } from "./thu-vien-quy-tac";
import { ThuVienAccessService } from "./thu-vien-access.service";
import { ThuVienThongBaoService } from "./thu-vien-thong-bao.service";
import { ThuVienTuongTacRepository, type BinhLuanCursor, type BinhLuanGhiRow, type BinhLuanRow } from "./thu-vien-tuong-tac.repository";
import {
  THU_VIEN_BINH_LUAN_CUA_SO_PHUT,
  THU_VIEN_BINH_LUAN_TOI_DA,
  THU_VIEN_BINH_LUAN_TRANG,
  type BinhLuanDto,
  type BinhLuanGocDto,
  type BinhLuanTrangDto,
  type BinhLuanXoaKetQuaDto,
  type ThichKetQuaDto,
  type TheoDoiKetQuaDto,
} from "./thu-vien-tuong-tac.types";
import type { SuaBinhLuanBody, TaoBinhLuanBody } from "./thu-vien.dto";

const CURSOR_MICRO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

/** Cursor bền theo `(tao_luc, id)`: hai bình luận cùng `tao_luc` vẫn không lặp, không sót giữa hai trang. */
export function encodeBinhLuanCursor(cursor: BinhLuanCursor): string {
  return Buffer.from(JSON.stringify({ t: cursor.taoLucMicro, i: cursor.id.toString() }), "utf8").toString("base64url");
}

export function decodeBinhLuanCursor(raw: string): BinhLuanCursor {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (typeof parsed !== "object" || parsed === null) throw new Error("shape");
    const { t, i } = parsed as { t?: unknown; i?: unknown };
    if (typeof t !== "string" || !CURSOR_MICRO.test(t) || typeof i !== "string" || !/^[1-9][0-9]{0,18}$/.test(i)) throw new Error("shape");
    // Regex chỉ kiểm hình dạng; ngày giờ không có thật (tháng 13, 30/02, năm 0000) phải bị chặn ở đây, không để Postgres ném 500.
    const giay = t.slice(0, 19);
    const thu = new Date(`${giay}Z`);
    if (Number.isNaN(thu.getTime()) || thu.getUTCFullYear() < 1 || thu.toISOString().slice(0, 19) !== giay) throw new Error("date");
    return { taoLucMicro: t, id: BigInt(i) };
  } catch {
    throw new HncaException({ code: "VALIDATION_FAILED", message: "Invalid cursor." });
  }
}

/** Route đã cắt khoảng trắng và kiểm 1–5.000 ký tự (`ZodValidationPipe`); service kiểm lại để người gọi khác không ghi được bình luận trắng. */
function chuanHoaNoiDung(noiDung: string): string {
  const cat = noiDung.trim();
  if (cat === "" || cat.length > 5000) throw new HncaException({ code: "VALIDATION_FAILED", message: "Nội dung bình luận phải từ 1 đến 5.000 ký tự." });
  return cat;
}

function khongThayBinhLuan(): HncaException {
  return new HncaException({ code: "NOT_FOUND", message: "Không tìm thấy bình luận." });
}

/**
 * Thích, bình luận, theo dõi tác giả của mục Tài liệu (`.ai/DC-thu-vien-pr3-tuong-tac.md` phần 3a). Mọi phương thức mở đầu bằng
 * cổng quyền đọc `ThuVienAccessService`, rồi chỉ chạm bài người đó đọc được.
 */
@Injectable()
export class ThuVienTuongTacService {
  constructor(
    private readonly access: ThuVienAccessService,
    private readonly repo: ThuVienTuongTacRepository,
    private readonly prisma: PrismaService,
    private readonly audit: AuditWriterService,
    private readonly thongBao: ThuVienThongBaoService,
  ) {}

  /** Thích bài: lặp và song song an toàn (`ON CONFLICT DO NOTHING`). */
  async thich(user: ResolvedWebUser, baiId: bigint): Promise<ThichKetQuaDto> {
    return this.doiThich(user, baiId, true);
  }

  async boThich(user: ResolvedWebUser, baiId: bigint): Promise<ThichKetQuaDto> {
    return this.doiThich(user, baiId, false);
  }

  private async doiThich(user: ResolvedWebUser, baiId: bigint, thich: boolean): Promise<ThichKetQuaDto> {
    await this.access.assertCoQuyenDoc(user);
    return this.prisma.$transaction(async (tx) => {
      if ((await this.repo.layBaiDocDuoc(tx, baiId, false)) === null) throw khongThay();
      if (thich) await this.repo.chenThich(tx, baiId, BigInt(user.userId));
      else await this.repo.boThich(tx, baiId, BigInt(user.userId));
      return { da_thich: thich, so_thich: await this.repo.demThich(tx, baiId) };
    });
  }

  /**
   * Theo dõi tác giả: lặp và song song an toàn. Chỉ theo dõi người có ít nhất một bài người gọi đọc được (cùng điều kiện 404 với
   * trang tác giả); tự theo dõi mình ⇒ 400, khớp CHECK của bảng.
   */
  async theoDoi(user: ResolvedWebUser, tacGiaId: bigint): Promise<TheoDoiKetQuaDto> {
    await this.access.assertCoQuyenDoc(user);
    const nguoiTheoDoi = BigInt(user.userId);
    if (tacGiaId === nguoiTheoDoi) throw new HncaException({ code: "VALIDATION_FAILED", message: "Không thể tự theo dõi chính mình." });
    return this.prisma.$transaction(async (tx) => {
      if (!(await this.repo.tacGiaCoBaiDocDuoc(tx, tacGiaId))) throw new HncaException({ code: "NOT_FOUND", message: "Không tìm thấy tác giả." });
      await this.repo.chenTheoDoi(tx, nguoiTheoDoi, tacGiaId);
      return { da_theo_doi: true, so_nguoi_theo_doi: await this.repo.demNguoiTheoDoi(tx, tacGiaId) };
    });
  }

  /** Bỏ theo dõi luôn được, kể cả khi tác giả không còn bài nào đọc được: người theo dõi không bị kẹt ở một lượt theo dõi không gỡ được. */
  async boTheoDoi(user: ResolvedWebUser, tacGiaId: bigint): Promise<TheoDoiKetQuaDto> {
    await this.access.assertCoQuyenDoc(user);
    return this.prisma.$transaction(async (tx) => {
      await this.repo.boTheoDoi(tx, BigInt(user.userId), tacGiaId);
      return { da_theo_doi: false, so_nguoi_theo_doi: await this.repo.demNguoiTheoDoi(tx, tacGiaId) };
    });
  }

  /** Bình luận gốc cũ trước (50 mỗi trang), mỗi gốc kèm toàn bộ trả lời chưa xoá cũ trước. */
  async listBinhLuan(user: ResolvedWebUser, baiId: bigint, cursorRaw: string | undefined): Promise<BinhLuanTrangDto> {
    await this.access.assertCoQuyenDoc(user);
    const cursor = cursorRaw === undefined ? undefined : decodeBinhLuanCursor(cursorRaw);
    if ((await this.repo.layBaiDocDuoc(this.prisma, baiId, false)) === null) throw khongThay();
    const rows = await this.repo.listGoc(baiId, cursor, THU_VIEN_BINH_LUAN_TRANG + 1);
    const trang = rows.slice(0, THU_VIEN_BINH_LUAN_TRANG);
    const cuoi = trang[trang.length - 1];
    const conNua = rows.length > THU_VIEN_BINH_LUAN_TRANG && cuoi !== undefined;
    const traLoi = await this.repo.listTraLoi(baiId, trang.map((r) => r.id));
    const staff = vaiCua(user) === "staff";
    const nguoiXem = BigInt(user.userId);
    const items: BinhLuanGocDto[] = trang.map((goc) => ({
      ...this.toDto(goc, nguoiXem, staff),
      tra_loi: traLoi.filter((r) => r.cha_id === goc.id).map((r) => this.toDto(r, nguoiXem, staff)),
    }));
    return { items, next_cursor: conNua ? encodeBinhLuanCursor({ taoLucMicro: cuoi.tao_luc_micro, id: cuoi.id }) : null };
  }

  /**
   * Viết bình luận hiện ngay, không duyệt. `cha_id` phải là bình luận chưa xoá của CÙNG bài; trả lời một trả lời thì gắn vào gốc
   * của nó (luồng một tầng) và gốc đó cũng phải chưa xoá. Trần 60 bình luận trong 60 phút đếm dưới khoá advisory của người viết:
   * hai yêu cầu cùng lúc ở mốc 59 không lọt cả hai.
   */
  async taoBinhLuan(user: ResolvedWebUser, baiId: bigint, body: TaoBinhLuanBody): Promise<BinhLuanDto> {
    await this.access.assertCoQuyenDoc(user);
    const noiDung = chuanHoaNoiDung(body.noi_dung);
    const nguoiViet = BigInt(user.userId);
    return this.prisma.$transaction(async (tx) => {
      const bai = await this.repo.layBaiDocDuoc(tx, baiId, true);
      if (bai === null) throw khongThay();
      const goc = body.cha_id === undefined ? null : await this.timGoc(tx, baiId, BigInt(body.cha_id));
      await this.repo.khoaBinhLuan(tx, nguoiViet);
      if ((await this.repo.demBinhLuanTrongCuaSo(tx, nguoiViet, THU_VIEN_BINH_LUAN_CUA_SO_PHUT)) >= THU_VIEN_BINH_LUAN_TOI_DA) {
        throw new HncaException({ code: "THU_VIEN_QUA_SO_BINH_LUAN", message: "Anh/chị đã bình luận nhiều trong một giờ. Thử lại sau ít phút." });
      }
      const id = await this.repo.chenBinhLuan(tx, { baiId, chaId: goc === null ? null : goc.id, userId: nguoiViet, noiDung });
      const dong = await this.repo.layDong(tx, id);
      await this.thongBao.binhLuanMoi(tx, {
        bai,
        binhLuanId: id,
        nguoiVietId: nguoiViet,
        tenNguoiViet: dong.ho_ten,
        chuBinhLuanGocId: goc === null ? null : goc.user_id,
      });
      return this.toDto(dong, nguoiViet, vaiCua(user) === "staff");
    });
  }

  /** Chỉ người viết sửa được, và chỉ bình luận chưa xoá; người khác (kể cả staff) thấy 404. */
  async suaBinhLuan(user: ResolvedWebUser, id: bigint, body: SuaBinhLuanBody): Promise<BinhLuanDto> {
    await this.access.assertCoQuyenDoc(user);
    const noiDung = chuanHoaNoiDung(body.noi_dung);
    const nguoiSua = BigInt(user.userId);
    return this.prisma.$transaction(async (tx) => {
      const dong = await this.repo.layBinhLuanDeGhi(tx, id);
      if (dong === null || dong.user_id !== nguoiSua || dong.xoa_luc !== null) throw khongThayBinhLuan();
      if ((await this.repo.suaBinhLuan(tx, id, noiDung)) !== 1) throw khongThayBinhLuan();
      return this.toDto(await this.repo.layDong(tx, id), nguoiSua, vaiCua(user) === "staff");
    });
  }

  /**
   * Xoá mềm: người viết xoá của mình; staff xoá của bất kỳ ai và để lại dòng audit (không chép nội dung). Gọi lặp trên bình
   * luận đã xoá vẫn 200. Học viên khác thấy 404, kể cả khi bình luận đã xoá.
   */
  async xoaBinhLuan(user: ResolvedWebUser, id: bigint, auditContext: AuditContext): Promise<BinhLuanXoaKetQuaDto> {
    await this.access.assertCoQuyenDoc(user);
    const nguoiXoa = BigInt(user.userId);
    const staff = vaiCua(user) === "staff";
    return this.prisma.$transaction(async (tx) => {
      const dong = await this.repo.layBinhLuanDeGhi(tx, id);
      if (dong === null) throw khongThayBinhLuan();
      const cuaMinh = dong.user_id === nguoiXoa;
      if (!cuaMinh && !staff) throw khongThayBinhLuan();
      if (dong.xoa_luc !== null) return { id: id.toString(), da_xoa: true as const };
      if ((await this.repo.xoaMemBinhLuan(tx, id, nguoiXoa)) !== 1) throw khongThayBinhLuan();
      if (!cuaMinh) {
        await this.audit.write(tx, {
          actorId: auditContext.actorId,
          kenh: auditContext.kenh,
          action: "web.thu_vien.binh_luan_xoa",
          resourceType: "thu_vien_binh_luan",
          resourceId: id,
          beforeState: null,
          afterState: { bai_viet_id: dong.bai_viet_id.toString(), binh_luan_id: id.toString() },
          reason: null,
          ipAddress: auditContext.ipAddress,
          userAgent: auditContext.userAgent,
        });
      }
      return { id: id.toString(), da_xoa: true as const };
    });
  }

  /** Gốc mà một lượt trả lời sẽ gắn vào: chính bình luận được chọn nếu nó là gốc, hoặc gốc của nó nếu nó là trả lời. Cả hai phải chưa xoá. */
  private async timGoc(tx: PrismaTransactionClient, baiId: bigint, chonId: bigint): Promise<BinhLuanGhiRow> {
    const chon = await this.repo.layBinhLuanCuaBai(tx, chonId, baiId, true);
    if (chon === null || chon.xoa_luc !== null) throw khongThayBinhLuan();
    if (chon.cha_id === null) return chon;
    const goc = await this.repo.layBinhLuanCuaBai(tx, chon.cha_id, baiId, true);
    if (goc === null || goc.xoa_luc !== null) throw khongThayBinhLuan();
    return goc;
  }

  private toDto(row: BinhLuanRow, nguoiXem: bigint, staff: boolean): BinhLuanDto {
    const daXoa = row.xoa_luc !== null;
    const cuaToi = !daXoa && row.user_id === nguoiXem;
    return {
      id: row.id.toString(),
      cha_id: row.cha_id === null ? null : row.cha_id.toString(),
      nguoi_viet: daXoa ? null : { id: row.user_id.toString(), ho_ten: row.ho_ten, avatar_url: row.avatar_url, la_tac_gia_bai: row.la_tac_gia_bai },
      noi_dung: daXoa ? null : row.noi_dung,
      tao_luc: row.tao_luc,
      da_sua: row.da_sua,
      da_xoa: daXoa,
      cua_toi: cuaToi,
      xoa_duoc: !daXoa && (cuaToi || staff),
    };
  }
}
