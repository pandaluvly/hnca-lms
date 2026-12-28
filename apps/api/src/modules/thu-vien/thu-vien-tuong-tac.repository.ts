import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { PrismaTransactionClient } from "../../common/database/base.repository";
import { PrismaService } from "../../common/database/prisma.service";
import { HIEN_THI } from "./thu-vien.repository";

/** Bài người đọc thấy được, đủ để kiểm quyền và dựng thông báo. */
export interface BaiDocDuocRow {
  id: bigint;
  slug: string;
  tieu_de: string;
  tac_gia_id: bigint;
}

/** Một dòng `binh_luan` kèm người viết; `tao_luc_micro` là `tao_luc` đủ micro-giây (UTC) cho cursor. */
export interface BinhLuanRow {
  id: bigint;
  cha_id: bigint | null;
  user_id: bigint;
  noi_dung: string;
  tao_luc: Date;
  tao_luc_micro: string;
  sua_luc: Date | null;
  da_sua: boolean;
  xoa_luc: Date | null;
  ho_ten: string;
  avatar_url: string | null;
  la_tac_gia_bai: boolean;
}

/** Bình luận cùng bài của nó (đã kiểm bài đọc được), đủ để quyết quyền sửa, xoá, trả lời. */
export interface BinhLuanGhiRow {
  id: bigint;
  bai_viet_id: bigint;
  cha_id: bigint | null;
  user_id: bigint;
  xoa_luc: Date | null;
}

export interface BinhLuanCursor {
  taoLucMicro: string;
  id: bigint;
}

const COT_BINH_LUAN = Prisma.sql`
  c.id, c.cha_id, c.user_id, c.noi_dung, c.tao_luc, c.sua_luc, c.xoa_luc,
  to_char(c.tao_luc AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS tao_luc_micro,
  (c.sua_luc IS NOT NULL AND c.sua_luc > c.tao_luc) AS da_sua,
  u.ho_ten, u.avatar_url, (c.user_id = b.tac_gia_id) AS la_tac_gia_bai`;

const TU_BINH_LUAN = Prisma.sql`
  FROM lop_hoc.binh_luan c
  JOIN lop_hoc.bai_viet b ON b.id = c.bai_viet_id
  JOIN he_thong.nguoi_dung u ON u.id = c.user_id`;

/** Ghi và đọc `lop_hoc.bai_viet_thich`, `binh_luan`, `theo_doi_tac_gia`; mọi phương thức chạy trong transaction của service. */
@Injectable()
export class ThuVienTuongTacRepository {
  constructor(private readonly prismaDoc: PrismaService) {}

  /**
   * Bài đã đăng, chưa xoá mềm — cùng điều kiện với mọi truy vấn đọc (`HIEN_THI`). `khoa = true` giữ khoá chia sẻ trên dòng bài tới
   * hết transaction: người gỡ bài (UPDATE) phải chờ, nên bình luận không chen vào bài vừa bị gỡ.
   */
  async layBaiDocDuoc(tx: PrismaTransactionClient, baiId: bigint, khoa: boolean): Promise<BaiDocDuocRow | null> {
    const khoaSql = khoa ? Prisma.sql`FOR SHARE OF b` : Prisma.empty;
    const rows = await tx.$queryRaw<BaiDocDuocRow[]>`
      SELECT b.id, b.slug, b.tieu_de, b.tac_gia_id
        FROM lop_hoc.bai_viet b
       WHERE b.id = ${baiId} AND ${HIEN_THI}
       ${khoaSql}`;
    return rows[0] ?? null;
  }

  async chenThich(tx: PrismaTransactionClient, baiId: bigint, userId: bigint): Promise<void> {
    await tx.$executeRaw`
      INSERT INTO lop_hoc.bai_viet_thich (bai_viet_id, user_id) VALUES (${baiId}, ${userId})
      ON CONFLICT (bai_viet_id, user_id) DO NOTHING`;
  }

  async boThich(tx: PrismaTransactionClient, baiId: bigint, userId: bigint): Promise<void> {
    await tx.$executeRaw`DELETE FROM lop_hoc.bai_viet_thich WHERE bai_viet_id = ${baiId} AND user_id = ${userId}`;
  }

  async demThich(tx: PrismaTransactionClient, baiId: bigint): Promise<number> {
    const rows = await tx.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM lop_hoc.bai_viet_thich WHERE bai_viet_id = ${baiId}`;
    return rows[0]!.n;
  }

  /** Tác giả có ít nhất một bài người đọc thấy được — cùng điều kiện với `ThuVienRepository.findTacGia`. */
  async tacGiaCoBaiDocDuoc(tx: PrismaTransactionClient, tacGiaId: bigint): Promise<boolean> {
    const rows = await tx.$queryRaw<Array<{ ok: number }>>`
      SELECT 1 AS ok FROM lop_hoc.bai_viet b WHERE b.tac_gia_id = ${tacGiaId} AND ${HIEN_THI} LIMIT 1`;
    return rows.length > 0;
  }

  async chenTheoDoi(tx: PrismaTransactionClient, nguoiTheoDoiId: bigint, tacGiaId: bigint): Promise<void> {
    await tx.$executeRaw`
      INSERT INTO lop_hoc.theo_doi_tac_gia (nguoi_theo_doi_id, tac_gia_id) VALUES (${nguoiTheoDoiId}, ${tacGiaId})
      ON CONFLICT (nguoi_theo_doi_id, tac_gia_id) DO NOTHING`;
  }

  async boTheoDoi(tx: PrismaTransactionClient, nguoiTheoDoiId: bigint, tacGiaId: bigint): Promise<void> {
    await tx.$executeRaw`DELETE FROM lop_hoc.theo_doi_tac_gia WHERE nguoi_theo_doi_id = ${nguoiTheoDoiId} AND tac_gia_id = ${tacGiaId}`;
  }

  async demNguoiTheoDoi(tx: PrismaTransactionClient, tacGiaId: bigint): Promise<number> {
    const rows = await tx.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM lop_hoc.theo_doi_tac_gia WHERE tac_gia_id = ${tacGiaId}`;
    return rows[0]!.n;
  }

  /**
   * Bình luận gốc cũ trước, từ sau `cursor`. Gốc đã xoá chỉ có mặt khi còn ít nhất một trả lời chưa xoá (để giữ chỗ);
   * gốc đã xoá mà không còn trả lời chưa xoá thì không trả.
   */
  async listGoc(baiId: bigint, cursor: BinhLuanCursor | undefined, limit: number): Promise<BinhLuanRow[]> {
    const tuCursor =
      cursor === undefined ? Prisma.empty : Prisma.sql`AND (c.tao_luc, c.id) > (${cursor.taoLucMicro}::timestamptz, ${cursor.id})`;
    return this.prismaDoc.$queryRaw<BinhLuanRow[]>`
      SELECT ${COT_BINH_LUAN}
        ${TU_BINH_LUAN}
       WHERE c.bai_viet_id = ${baiId} AND c.cha_id IS NULL
         AND (c.xoa_luc IS NULL OR EXISTS (SELECT 1 FROM lop_hoc.binh_luan r WHERE r.cha_id = c.id AND r.xoa_luc IS NULL))
         ${tuCursor}
       ORDER BY c.tao_luc, c.id
       LIMIT ${limit}`;
  }

  /** Trả lời chưa xoá của các gốc đã cho, cũ trước. */
  async listTraLoi(baiId: bigint, gocIds: bigint[]): Promise<BinhLuanRow[]> {
    if (gocIds.length === 0) return [];
    return this.prismaDoc.$queryRaw<BinhLuanRow[]>`
      SELECT ${COT_BINH_LUAN}
        ${TU_BINH_LUAN}
       WHERE c.bai_viet_id = ${baiId} AND c.cha_id IN (${Prisma.join(gocIds)}) AND c.xoa_luc IS NULL
       ORDER BY c.tao_luc, c.id`;
  }

  async layDong(tx: PrismaTransactionClient, id: bigint): Promise<BinhLuanRow> {
    const rows = await tx.$queryRaw<BinhLuanRow[]>`SELECT ${COT_BINH_LUAN} ${TU_BINH_LUAN} WHERE c.id = ${id}`;
    return rows[0]!;
  }

  /** Bình luận thuộc đúng bài `baiId`; `khoa` giữ khoá chia sẻ để người xoá nó phải chờ tới hết transaction. */
  async layBinhLuanCuaBai(tx: PrismaTransactionClient, id: bigint, baiId: bigint, khoa: boolean): Promise<BinhLuanGhiRow | null> {
    const khoaSql = khoa ? Prisma.sql`FOR SHARE` : Prisma.empty;
    const rows = await tx.$queryRaw<BinhLuanGhiRow[]>`
      SELECT id, bai_viet_id, cha_id, user_id, xoa_luc
        FROM lop_hoc.binh_luan
       WHERE id = ${id} AND bai_viet_id = ${baiId}
       ${khoaSql}`;
    return rows[0] ?? null;
  }

  /** Bình luận theo id mà bài của nó người đọc thấy được, khoá dòng để sửa/xoá nối tiếp nhau. */
  async layBinhLuanDeGhi(tx: PrismaTransactionClient, id: bigint): Promise<BinhLuanGhiRow | null> {
    const rows = await tx.$queryRaw<BinhLuanGhiRow[]>`
      SELECT c.id, c.bai_viet_id, c.cha_id, c.user_id, c.xoa_luc
        FROM lop_hoc.binh_luan c
        JOIN lop_hoc.bai_viet b ON b.id = c.bai_viet_id
       WHERE c.id = ${id} AND ${HIEN_THI}
         FOR UPDATE OF c FOR SHARE OF b`;
    return rows[0] ?? null;
  }

  /** Nối tiếp mọi lần bình luận của cùng một người tới hết transaction (như `khoaLuotGui` của bài viết). */
  async khoaBinhLuan(tx: PrismaTransactionClient, userId: bigint): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('thu_vien_binh_luan'), hashtext(${userId.toString()}))`;
  }

  /** Số bình luận (kể cả đã xoá) người này viết trong cửa sổ trượt; đếm cả bình luận đã xoá để xoá rồi viết lại không né được trần. */
  async demBinhLuanTrongCuaSo(tx: PrismaTransactionClient, userId: bigint, phut: number): Promise<number> {
    const rows = await tx.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM lop_hoc.binh_luan
       WHERE user_id = ${userId} AND tao_luc > clock_timestamp() - make_interval(mins => ${phut}::int)`;
    return rows[0]!.n;
  }

  async chenBinhLuan(tx: PrismaTransactionClient, input: { baiId: bigint; chaId: bigint | null; userId: bigint; noiDung: string }): Promise<bigint> {
    const rows = await tx.$queryRaw<Array<{ id: bigint }>>`
      INSERT INTO lop_hoc.binh_luan (bai_viet_id, cha_id, user_id, noi_dung)
      VALUES (${input.baiId}, ${input.chaId}, ${input.userId}, ${input.noiDung})
      RETURNING id`;
    return rows[0]!.id;
  }

  async suaBinhLuan(tx: PrismaTransactionClient, id: bigint, noiDung: string): Promise<number> {
    return tx.$executeRaw`UPDATE lop_hoc.binh_luan SET noi_dung = ${noiDung}, sua_luc = now() WHERE id = ${id} AND xoa_luc IS NULL`;
  }

  async xoaMemBinhLuan(tx: PrismaTransactionClient, id: bigint, nguoiXoaId: bigint): Promise<number> {
    return tx.$executeRaw`UPDATE lop_hoc.binh_luan SET xoa_luc = now(), xoa_boi = ${nguoiXoaId} WHERE id = ${id} AND xoa_luc IS NULL`;
  }
}
