import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { PrismaTransactionClient } from "../../common/database/base.repository";
import { PrismaService } from "../../common/database/prisma.service";
import type { TrangThaiBai } from "./thu-vien-trang-thai";

export interface BaiVietRow {
  id: bigint;
  slug: string;
  tac_gia_id: bigint;
  loai: "bai" | "video";
  tieu_de: string;
  phu_de: string | null;
  nhom: string | null;
  noi_dung_md: string;
  trang_thai: TrangThaiBai;
  ly_do_tu_choi: string | null;
  ly_do_go: string | null;
  duyet_boi: bigint | null;
  duyet_luc: Date | null;
  cho_be_thong: boolean;
  ghim: boolean;
  ban_sua_tieu_de: string | null;
  ban_sua_phu_de: string | null;
  ban_sua_md: string | null;
  dang_luc: Date | null;
  tao_luc: Date;
  sua_luc: Date;
  xoa_luc: Date | null;
  repo_path: string | null;
  goi_y_hoi_be_thong: string | null;
  anh_bia_key: string | null;
}

export interface BaiCuaToiRow extends BaiVietRow {
  so_thich: number;
  so_binh_luan: number;
}

export interface AnhRow {
  id: bigint;
  r2_key: string;
}

export interface AnhBiaRow extends AnhRow {
  mime: string;
}

const COT_BAI = Prisma.sql`
  b.id, b.slug, b.tac_gia_id, b.loai, b.tieu_de, b.phu_de, b.nhom, b.noi_dung_md, b.trang_thai, b.ly_do_tu_choi, b.ly_do_go,
  b.duyet_boi, b.duyet_luc, b.cho_be_thong, b.ghim, b.ban_sua_tieu_de, b.ban_sua_phu_de, b.ban_sua_md, b.dang_luc,
  b.tao_luc, b.sua_luc, b.xoa_luc, b.repo_path, b.goi_y_hoi_be_thong, b.anh_bia_key`;

const COT_TRA_VE = Prisma.raw(
  "id, slug, tac_gia_id, loai, tieu_de, phu_de, nhom, noi_dung_md, trang_thai, ly_do_tu_choi, ly_do_go, duyet_boi, duyet_luc, " +
    "cho_be_thong, ghim, ban_sua_tieu_de, ban_sua_phu_de, ban_sua_md, dang_luc, tao_luc, sua_luc, xoa_luc, repo_path, goi_y_hoi_be_thong, anh_bia_key",
);

/** Trường sửa thẳng vào bản đang có; trường vắng giữ nguyên. */
export interface TruongSuaThang {
  tieu_de?: string;
  phu_de?: string | null;
  nhom?: string | null;
  noi_dung_md?: string;
  goi_y_hoi_be_thong?: string | null;
  /** `null` bỏ ảnh bìa; chuỗi là `r2_key` của một dòng `bai_viet_anh` thuộc chính bài. */
  anh_bia_key?: string | null;
}

export interface BanSuaGhi {
  tieu_de: string;
  phu_de: string | null;
  noi_dung_md: string;
}

/** Ghi `lop_hoc.bai_viet` và `bai_viet_anh` cho phần viết bài (SQL tham số hoá; Prisma chưa có model cho các bảng này). */
@Injectable()
export class ThuVienVietRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Khoá dòng bài tới hết transaction: hai thao tác trên cùng bài không chạy chồng nhau. Chỉ bài người viết (`loai = 'bai'`):
   * video đi qua route riêng của nó (`.ai/DR-thu-vien-tai-lieu.md` §12.1, không có luồng chờ duyệt), nên ở đây là "không thấy".
   */
  async layBaiKhoa(tx: PrismaTransactionClient, id: bigint): Promise<BaiVietRow | null> {
    const rows = await tx.$queryRaw<BaiVietRow[]>`
      SELECT ${COT_BAI} FROM lop_hoc.bai_viet b WHERE b.id = ${id} AND b.loai = 'bai' FOR UPDATE`;
    return rows[0] ?? null;
  }

  async layBai(id: bigint): Promise<BaiVietRow | null> {
    const rows = await this.prisma.$queryRaw<BaiVietRow[]>`
      SELECT ${COT_BAI} FROM lop_hoc.bai_viet b WHERE b.id = ${id} AND b.loai = 'bai'`;
    return rows[0] ?? null;
  }

  /** Số thích và số bình luận (chưa xoá) đếm ngay trong câu SQL của danh sách, cùng cách đếm với trang tác giả. */
  async listCuaToi(tacGiaId: bigint, trangThai: TrangThaiBai | undefined, gioiHan: number): Promise<BaiCuaToiRow[]> {
    const loc = trangThai === undefined ? Prisma.empty : Prisma.sql`AND b.trang_thai = ${trangThai}`;
    return this.prisma.$queryRaw<BaiCuaToiRow[]>`
      SELECT ${COT_BAI},
             (SELECT count(*) FROM lop_hoc.bai_viet_thich t WHERE t.bai_viet_id = b.id)::int AS so_thich,
             (SELECT count(*) FROM lop_hoc.binh_luan c WHERE c.bai_viet_id = b.id AND c.xoa_luc IS NULL)::int AS so_binh_luan
        FROM lop_hoc.bai_viet b
       WHERE b.tac_gia_id = ${tacGiaId} AND b.loai = 'bai' AND b.xoa_luc IS NULL ${loc}
       ORDER BY b.sua_luc DESC, b.id DESC
       LIMIT ${gioiHan}`;
  }

  async listAnh(baiId: bigint, tx?: PrismaTransactionClient): Promise<AnhRow[]> {
    const db = tx ?? this.prisma;
    return db.$queryRaw<AnhRow[]>`SELECT id, r2_key FROM lop_hoc.bai_viet_anh WHERE bai_viet_id = ${baiId} ORDER BY id`;
  }

  /** Ảnh có id `anhId` VÀ thuộc bài `baiId`; ảnh của bài khác hay id không có cùng trả `null`. */
  async timAnhCuaBai(tx: PrismaTransactionClient, baiId: bigint, anhId: bigint): Promise<AnhBiaRow | null> {
    const rows = await tx.$queryRaw<AnhBiaRow[]>`
      SELECT id, r2_key, mime FROM lop_hoc.bai_viet_anh WHERE bai_viet_id = ${baiId} AND id = ${anhId}`;
    return rows[0] ?? null;
  }

  async timAnhTheoKhoa(tx: PrismaTransactionClient, baiId: bigint, r2Key: string): Promise<AnhRow | null> {
    const rows = await tx.$queryRaw<AnhRow[]>`
      SELECT id, r2_key FROM lop_hoc.bai_viet_anh WHERE bai_viet_id = ${baiId} AND r2_key = ${r2Key}`;
    return rows[0] ?? null;
  }

  async themAnh(
    tx: PrismaTransactionClient,
    input: { baiId: bigint; r2Key: string; mime: string; sizeBytes: number; taoBoi: bigint },
  ): Promise<AnhRow> {
    const rows = await tx.$queryRaw<AnhRow[]>`
      INSERT INTO lop_hoc.bai_viet_anh (bai_viet_id, r2_key, mime, size_bytes, tao_boi)
      VALUES (${input.baiId}, ${input.r2Key}, ${input.mime}, ${input.sizeBytes}, ${input.taoBoi})
      RETURNING id, r2_key`;
    return rows[0]!;
  }

  /**
   * Slug chưa ai dùng, bắt đầu từ `goc`; trùng thì thêm `-2`, `-3`… `boQuaId` là bài đang đổi slug của chính nó.
   * Hai người tạo cùng lúc vẫn có thể chạm `uq_bai_viet_slug`: ràng buộc đó là chốt cuối, lỗi trả 500 và người dùng thử lại.
   */
  async slugKhaDung(tx: PrismaTransactionClient, goc: string, boQuaId?: bigint): Promise<string> {
    const mau = `${goc.replace(/[\\%_]/g, "\\$&")}-%`;
    const boQua = boQuaId === undefined ? Prisma.empty : Prisma.sql`AND id <> ${boQuaId}`;
    const rows = await tx.$queryRaw<Array<{ slug: string }>>`
      SELECT slug FROM lop_hoc.bai_viet WHERE (slug = ${goc} OR slug LIKE ${mau}) ${boQua}`;
    const dung = new Set(rows.map((r) => r.slug));
    if (!dung.has(goc)) return goc;
    for (let i = 2; ; i += 1) {
      const ung = `${goc}-${i}`;
      if (!dung.has(ung)) return ung;
    }
  }

  async taoNhap(
    tx: PrismaTransactionClient,
    input: {
      slug: string;
      tacGiaId: bigint;
      tieuDe: string;
      phuDe: string | null;
      nhom: string | null;
      noiDungMd: string;
      goiYHoiBeThong: string | null;
    },
  ): Promise<BaiVietRow> {
    const rows = await tx.$queryRaw<BaiVietRow[]>`
      INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, phu_de, nhom, noi_dung_md, goi_y_hoi_be_thong)
      VALUES (${input.slug}, ${input.tacGiaId}, ${input.tieuDe}, ${input.phuDe}, ${input.nhom}, ${input.noiDungMd}, ${input.goiYHoiBeThong})
      RETURNING ${COT_TRA_VE}`;
    return rows[0]!;
  }

  /** Sửa thẳng vào bản đang có (nháp, bài cần sửa, bài đã đăng của staff). */
  async suaThang(tx: PrismaTransactionClient, id: bigint, truong: TruongSuaThang): Promise<void> {
    const dat: Prisma.Sql[] = [Prisma.sql`sua_luc = now()`];
    if (truong.tieu_de !== undefined) dat.push(Prisma.sql`tieu_de = ${truong.tieu_de}`);
    if (truong.phu_de !== undefined) dat.push(Prisma.sql`phu_de = ${truong.phu_de}`);
    if (truong.nhom !== undefined) dat.push(Prisma.sql`nhom = ${truong.nhom}`);
    if (truong.noi_dung_md !== undefined) dat.push(Prisma.sql`noi_dung_md = ${truong.noi_dung_md}`);
    if (truong.goi_y_hoi_be_thong !== undefined) dat.push(Prisma.sql`goi_y_hoi_be_thong = ${truong.goi_y_hoi_be_thong}`);
    if (truong.anh_bia_key !== undefined) dat.push(Prisma.sql`anh_bia_key = ${truong.anh_bia_key}`);
    await tx.$executeRaw`UPDATE lop_hoc.bai_viet SET ${Prisma.join(dat, ", ")} WHERE id = ${id}`;
  }

  /** Ghi bản sửa của bài đã đăng; bản đang hiện (`tieu_de`, `phu_de`, `noi_dung_md`) giữ nguyên. Xoá lý do của lần từ chối trước. */
  async ghiBanSua(tx: PrismaTransactionClient, id: bigint, ban: BanSuaGhi): Promise<void> {
    await tx.$executeRaw`
      UPDATE lop_hoc.bai_viet
         SET ban_sua_tieu_de = ${ban.tieu_de}, ban_sua_phu_de = ${ban.phu_de}, ban_sua_md = ${ban.noi_dung_md},
             ly_do_tu_choi = NULL, sua_luc = now()
       WHERE id = ${id}`;
  }

  /** Học viên gửi duyệt: `nhap`/`tu_choi` ⇒ `cho_duyet`. Trả số dòng đổi (0 ⇒ trạng thái đã đổi giữa chừng). */
  async guiDuyet(tx: PrismaTransactionClient, id: bigint): Promise<number> {
    return tx.$executeRaw`
      UPDATE lop_hoc.bai_viet
         SET trang_thai = 'cho_duyet', ly_do_tu_choi = NULL, sua_luc = now()
       WHERE id = ${id} AND trang_thai IN ('nhap', 'tu_choi')`;
  }

  /** Staff đăng thẳng: `nhap`/`tu_choi` ⇒ `da_dang`, người duyệt là chính họ. */
  async dangThang(tx: PrismaTransactionClient, id: bigint, nguoiDang: bigint, slug: string): Promise<number> {
    return tx.$executeRaw`
      UPDATE lop_hoc.bai_viet
         SET trang_thai = 'da_dang', slug = ${slug}, ly_do_tu_choi = NULL, duyet_boi = ${nguoiDang},
             duyet_luc = now(), dang_luc = now(), sua_luc = now()
       WHERE id = ${id} AND trang_thai IN ('nhap', 'tu_choi')`;
  }

  async xoaMem(tx: PrismaTransactionClient, id: bigint): Promise<number> {
    return tx.$executeRaw`
      UPDATE lop_hoc.bai_viet SET xoa_luc = now(), sua_luc = now()
       WHERE id = ${id} AND trang_thai = 'nhap' AND xoa_luc IS NULL`;
  }

  /** Số lần học viên đã gửi duyệt trong ngày hiện tại theo giờ Việt Nam (dòng audit `web.thu_vien.bai_gui`). */
  async demLanGuiHomNay(tx: PrismaTransactionClient, userId: bigint): Promise<number> {
    const rows = await tx.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n
        FROM he_thong.audit_logs
       WHERE actor_id = ${userId}
         AND action = 'web.thu_vien.bai_gui'
         AND created_at >= date_trunc('day', now() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh'`;
    return rows[0]?.n ?? 0;
  }

  /** Khoá theo người tới hết transaction: hai lượt gửi cùng lúc đếm và ghi lần lượt, không cùng thấy "còn chỗ". */
  async khoaLuotGui(tx: PrismaTransactionClient, userId: bigint): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('thu_vien_gui'), hashtext(${userId.toString()}))`;
  }
}
