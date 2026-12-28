import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { PrismaTransactionClient } from "../../common/database/base.repository";
import { PrismaService } from "../../common/database/prisma.service";
import type { BaiVietRow } from "./thu-vien-viet.repository";

export interface ChoDuyetRow extends BaiVietRow {
  tac_gia_ho_ten: string;
}

const COT_CHO_DUYET = Prisma.sql`
  b.id, b.slug, b.tac_gia_id, b.loai, b.tieu_de, b.phu_de, b.nhom, b.noi_dung_md, b.trang_thai, b.ly_do_tu_choi, b.ly_do_go,
  b.duyet_boi, b.duyet_luc, b.cho_be_thong, b.ghim, b.ban_sua_tieu_de, b.ban_sua_phu_de, b.ban_sua_md, b.dang_luc,
  b.tao_luc, b.sua_luc, b.xoa_luc, b.repo_path, b.goi_y_hoi_be_thong, u.ho_ten AS tac_gia_ho_ten`;

/** Bài đang chờ người duyệt: bài mới `cho_duyet`, hoặc bài đã đăng có bản sửa; bài đội và bài video không bao giờ vào hàng chờ. */
const DANG_CHO = Prisma.sql`
  b.xoa_luc IS NULL AND b.repo_path IS NULL AND b.loai = 'bai'
  AND (b.trang_thai = 'cho_duyet' OR (b.trang_thai = 'da_dang' AND b.ban_sua_md IS NOT NULL))`;

/**
 * Các câu UPDATE của người duyệt. Mỗi câu mang điều kiện trạng thái trong chính `WHERE`: hai người duyệt cùng lúc thì
 * người sau thấy 0 dòng đổi (trả 0) và service trả 409, không ghi đè kết quả của người trước.
 */
@Injectable()
export class ThuVienDuyetRepository {
  constructor(private readonly prisma: PrismaService) {}

  async listChoDuyet(gioiHan: number): Promise<ChoDuyetRow[]> {
    return this.prisma.$queryRaw<ChoDuyetRow[]>`
      SELECT ${COT_CHO_DUYET}
        FROM lop_hoc.bai_viet b JOIN he_thong.nguoi_dung u ON u.id = b.tac_gia_id
       WHERE ${DANG_CHO}
       ORDER BY b.sua_luc ASC, b.id ASC
       LIMIT ${gioiHan}`;
  }

  async layChoDuyet(id: bigint): Promise<ChoDuyetRow | null> {
    const rows = await this.prisma.$queryRaw<ChoDuyetRow[]>`
      SELECT ${COT_CHO_DUYET}
        FROM lop_hoc.bai_viet b JOIN he_thong.nguoi_dung u ON u.id = b.tac_gia_id
       WHERE b.id = ${id} AND ${DANG_CHO}`;
    return rows[0] ?? null;
  }

  async layBai(tx: PrismaTransactionClient, id: bigint): Promise<BaiVietRow | null> {
    const rows = await tx.$queryRaw<BaiVietRow[]>`
      SELECT b.id, b.slug, b.tac_gia_id, b.loai, b.tieu_de, b.phu_de, b.nhom, b.noi_dung_md, b.trang_thai, b.ly_do_tu_choi, b.ly_do_go,
             b.duyet_boi, b.duyet_luc, b.cho_be_thong, b.ghim, b.ban_sua_tieu_de, b.ban_sua_phu_de, b.ban_sua_md, b.dang_luc,
             b.tao_luc, b.sua_luc, b.xoa_luc, b.repo_path, b.goi_y_hoi_be_thong
        FROM lop_hoc.bai_viet b WHERE b.id = ${id}`;
    return rows[0] ?? null;
  }

  /** Duyệt bài mới: `cho_duyet` ⇒ `da_dang`; ghi người duyệt, giờ đăng và slug theo tiêu đề lúc đăng. */
  async duyetBaiMoi(tx: PrismaTransactionClient, id: bigint, nguoiDuyet: bigint, slug: string, nhom: string | null): Promise<number> {
    return tx.$executeRaw`
      UPDATE lop_hoc.bai_viet
         SET trang_thai = 'da_dang', slug = ${slug}, nhom = COALESCE(${nhom}, nhom), ly_do_tu_choi = NULL,
             duyet_boi = ${nguoiDuyet}, duyet_luc = now(), dang_luc = now(), sua_luc = now()
       WHERE id = ${id} AND trang_thai = 'cho_duyet' AND xoa_luc IS NULL AND repo_path IS NULL AND loai = 'bai'`;
  }

  /** Duyệt bản sửa: áp `ban_sua_*` vào bản đang hiện rồi xoá bản sửa. Slug và giờ đăng giữ nguyên. */
  async apDungBanSua(tx: PrismaTransactionClient, id: bigint, nguoiDuyet: bigint, nhom: string | null): Promise<number> {
    return tx.$executeRaw`
      UPDATE lop_hoc.bai_viet
         SET tieu_de = COALESCE(ban_sua_tieu_de, tieu_de), phu_de = CASE WHEN ban_sua_tieu_de IS NULL THEN phu_de ELSE ban_sua_phu_de END,
             noi_dung_md = ban_sua_md, ban_sua_tieu_de = NULL, ban_sua_phu_de = NULL, ban_sua_md = NULL,
             nhom = COALESCE(${nhom}, nhom), ly_do_tu_choi = NULL, duyet_boi = ${nguoiDuyet}, duyet_luc = now(), sua_luc = now()
       WHERE id = ${id} AND trang_thai = 'da_dang' AND ban_sua_md IS NOT NULL AND xoa_luc IS NULL AND repo_path IS NULL AND loai = 'bai'`;
  }

  async tuChoiBaiMoi(tx: PrismaTransactionClient, id: bigint, lyDo: string): Promise<number> {
    return tx.$executeRaw`
      UPDATE lop_hoc.bai_viet SET trang_thai = 'tu_choi', ly_do_tu_choi = ${lyDo}, sua_luc = now()
       WHERE id = ${id} AND trang_thai = 'cho_duyet' AND xoa_luc IS NULL AND repo_path IS NULL AND loai = 'bai'`;
  }

  /** Từ chối bản sửa của bài đã đăng: bỏ bản sửa, giữ bản đang hiện, lưu lý do cho tác giả. */
  async boBanSua(tx: PrismaTransactionClient, id: bigint, lyDo: string): Promise<number> {
    return tx.$executeRaw`
      UPDATE lop_hoc.bai_viet
         SET ban_sua_tieu_de = NULL, ban_sua_phu_de = NULL, ban_sua_md = NULL, ly_do_tu_choi = ${lyDo}, sua_luc = now()
       WHERE id = ${id} AND trang_thai = 'da_dang' AND ban_sua_md IS NOT NULL AND xoa_luc IS NULL AND repo_path IS NULL AND loai = 'bai'`;
  }

  /** Gỡ bài đã đăng. `cho_be_thong` về false vì CHECK chỉ cho bài `da_dang` bật cờ; bản sửa đang chờ cũng bỏ. */
  async go(tx: PrismaTransactionClient, id: bigint, lyDo: string): Promise<number> {
    return tx.$executeRaw`
      UPDATE lop_hoc.bai_viet
         SET trang_thai = 'go', ly_do_go = ${lyDo}, cho_be_thong = false,
             ban_sua_tieu_de = NULL, ban_sua_phu_de = NULL, ban_sua_md = NULL, sua_luc = now()
       WHERE id = ${id} AND trang_thai = 'da_dang' AND xoa_luc IS NULL AND repo_path IS NULL`;
  }

  async doiCo(
    tx: PrismaTransactionClient,
    id: bigint,
    truong: { cho_be_thong?: boolean; ghim?: boolean; nhom?: string; goi_y_hoi_be_thong?: string | null },
  ): Promise<number> {
    const dat: Prisma.Sql[] = [Prisma.sql`sua_luc = now()`];
    if (truong.cho_be_thong !== undefined) dat.push(Prisma.sql`cho_be_thong = ${truong.cho_be_thong}`);
    if (truong.ghim !== undefined) dat.push(Prisma.sql`ghim = ${truong.ghim}`);
    if (truong.nhom !== undefined) dat.push(Prisma.sql`nhom = ${truong.nhom}`);
    if (truong.goi_y_hoi_be_thong !== undefined) dat.push(Prisma.sql`goi_y_hoi_be_thong = ${truong.goi_y_hoi_be_thong}`);
    const dieuKienCo = truong.cho_be_thong === true ? Prisma.sql`AND trang_thai = 'da_dang'` : Prisma.empty;
    return tx.$executeRaw`UPDATE lop_hoc.bai_viet SET ${Prisma.join(dat, ", ")} WHERE id = ${id} AND xoa_luc IS NULL ${dieuKienCo}`;
  }
}
