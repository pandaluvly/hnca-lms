import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../common/database/prisma.service";

export interface BaiRow {
  id: bigint;
  slug: string;
  loai: "bai" | "video";
  tieu_de: string;
  phu_de: string | null;
  nhom: string | null;
  anh_bia_key: string | null;
  ghim: boolean;
  /** Cột `bai_viet.ma_bai` (migration 082). */
  ma_bai: string | null;
  dang_luc: Date;
  /** `dang_luc` đủ micro-giây (UTC), để cursor không mất độ chính xác như `Date` của JS. */
  dang_luc_micro: string;
  tac_gia_id: bigint;
  tac_gia_ho_ten: string;
  tac_gia_avatar_url: string | null;
  so_thich: number;
  so_binh_luan: number;
}

export interface BaiDetailRow extends BaiRow {
  noi_dung_md: string;
  goi_y_hoi_be_thong: string | null;
  da_thich: boolean;
  da_theo_doi: boolean;
}

export interface TacGiaRow {
  id: bigint;
  ho_ten: string;
  avatar_url: string | null;
  gioi_thieu_ngan: string | null;
  so_nguoi_theo_doi: number;
  da_theo_doi: boolean;
}

export interface NhomSoBaiRow {
  nhom: string;
  so_bai: number;
}

export interface TacGiaSoBaiRow {
  id: bigint;
  ho_ten: string;
  avatar_url: string | null;
  so_bai: number;
  so_nguoi_theo_doi: number;
  dang_theo_doi: boolean;
}

export interface SachRow {
  id: bigint;
  tieu_de: string;
  tac_gia: string;
  tom_tat_md: string;
  vi_sao_nen_doc: string | null;
  anh_bia_key: string | null;
  link_chinh_thuc: string | null;
  co_file: boolean;
  quyen_phat_hanh: string | null;
}

export interface BaiCursor {
  ghim: boolean;
  dangLucMicro: string;
  id: bigint;
}

/**
 * Điều kiện "người đọc thấy được": chỉ bài `da_dang` chưa xoá mềm. MỌI truy vấn bài của module này đi qua đây, nên bài
 * `nhap`/`cho_duyet`/`tu_choi`/`go` không lọt ra danh sách, tìm kiếm hay trang đọc — kể cả với tác giả và staff
 * (trang xem bài của mình và hàng chờ duyệt là PR sau).
 */
export const HIEN_THI = Prisma.sql`b.trang_thai = 'da_dang' AND b.xoa_luc IS NULL`;

const BAI_COLUMNS = Prisma.sql`
  b.id, b.slug, b.loai, b.tieu_de, b.phu_de, b.nhom, b.anh_bia_key, b.ghim, b.dang_luc,
  b.ma_bai,
  to_char(b.dang_luc AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS dang_luc_micro,
  u.id AS tac_gia_id, u.ho_ten AS tac_gia_ho_ten, u.avatar_url AS tac_gia_avatar_url,
  (SELECT count(*) FROM lop_hoc.bai_viet_thich t WHERE t.bai_viet_id = b.id)::int AS so_thich,
  (SELECT count(*) FROM lop_hoc.binh_luan c WHERE c.bai_viet_id = b.id AND c.xoa_luc IS NULL)::int AS so_binh_luan`;

const BAI_THU_TU = Prisma.sql`ORDER BY b.ghim DESC, b.dang_luc DESC, b.id DESC`;

/** Đọc `lop_hoc.bai_viet*`, `thu_vien_sach` bằng SQL tham số hoá (Prisma chưa có model cho các bảng này). */
@Injectable()
export class ThuVienRepository {
  constructor(private readonly prisma: PrismaService) {}

  async listBai(
    filter: { nhom?: string; tacGiaId?: bigint; cursor?: BaiCursor; dangTheoDoiBoi?: bigint },
    limit: number,
  ): Promise<BaiRow[]> {
    const nhom = filter.nhom === undefined ? Prisma.empty : Prisma.sql`AND b.nhom = ${filter.nhom}`;
    const tacGia = filter.tacGiaId === undefined ? Prisma.empty : Prisma.sql`AND b.tac_gia_id = ${filter.tacGiaId}`;
    const dangTheoDoi =
      filter.dangTheoDoiBoi === undefined
        ? Prisma.empty
        : Prisma.sql`AND EXISTS (SELECT 1 FROM lop_hoc.theo_doi_tac_gia f WHERE f.tac_gia_id = b.tac_gia_id AND f.nguoi_theo_doi_id = ${filter.dangTheoDoiBoi})`;
    const cursor =
      filter.cursor === undefined
        ? Prisma.empty
        : Prisma.sql`AND (b.ghim::int, b.dang_luc, b.id) < (${filter.cursor.ghim ? 1 : 0}::int, ${filter.cursor.dangLucMicro}::timestamptz, ${filter.cursor.id})`;
    return this.prisma.$queryRaw<BaiRow[]>`
      SELECT ${BAI_COLUMNS}
        FROM lop_hoc.bai_viet b
        JOIN he_thong.nguoi_dung u ON u.id = b.tac_gia_id
       WHERE ${HIEN_THI} ${nhom} ${tacGia} ${dangTheoDoi} ${cursor}
       ${BAI_THU_TU}
       LIMIT ${limit}`;
  }

  /** Số bài người đọc thấy được theo từng nhóm (bài không có nhóm không tính), nhiều bài trước. */
  async soBaiTheoNhom(): Promise<NhomSoBaiRow[]> {
    return this.prisma.$queryRaw<NhomSoBaiRow[]>`
      SELECT b.nhom, count(*)::int AS so_bai
        FROM lop_hoc.bai_viet b
       WHERE ${HIEN_THI} AND b.nhom IS NOT NULL
       GROUP BY b.nhom
       ORDER BY so_bai DESC, b.nhom`;
  }

  /**
   * Tác giả có nhiều bài người đọc thấy được nhất; bằng số bài thì theo tên rồi id để thứ tự ổn định.
   * Kèm số người theo dõi và cờ `nguoiXemId` đang theo dõi (người xem không tự theo dõi mình nên cờ luôn `false` ở chính họ).
   */
  async tacGiaNhieuBaiNhat(limit: number, nguoiXemId: bigint): Promise<TacGiaSoBaiRow[]> {
    return this.prisma.$queryRaw<TacGiaSoBaiRow[]>`
      SELECT u.id, u.ho_ten, u.avatar_url, count(*)::int AS so_bai,
             (SELECT count(*) FROM lop_hoc.theo_doi_tac_gia f WHERE f.tac_gia_id = u.id)::int AS so_nguoi_theo_doi,
             EXISTS (SELECT 1 FROM lop_hoc.theo_doi_tac_gia f WHERE f.tac_gia_id = u.id AND f.nguoi_theo_doi_id = ${nguoiXemId}) AS dang_theo_doi
        FROM lop_hoc.bai_viet b
        JOIN he_thong.nguoi_dung u ON u.id = b.tac_gia_id
       WHERE ${HIEN_THI}
       GROUP BY u.id, u.ho_ten, u.avatar_url
       ORDER BY so_bai DESC, u.ho_ten, u.id
       LIMIT ${limit}`;
  }

  /** Số tác giả mà `nguoiXemId` đang theo dõi. */
  async demDangTheoDoi(nguoiXemId: bigint): Promise<number> {
    const rows = await this.prisma.$queryRaw<Array<{ so: number }>>`
      SELECT count(*)::int AS so FROM lop_hoc.theo_doi_tac_gia f WHERE f.nguoi_theo_doi_id = ${nguoiXemId}`;
    return rows[0]?.so ?? 0;
  }

  /** `likePattern` đã escape bằng `!` (xem `escapeLike`). */
  async tim(likePattern: string, limit: number): Promise<BaiRow[]> {
    return this.prisma.$queryRaw<BaiRow[]>`
      SELECT ${BAI_COLUMNS}
        FROM lop_hoc.bai_viet b
        JOIN he_thong.nguoi_dung u ON u.id = b.tac_gia_id
       WHERE ${HIEN_THI}
         AND (b.tieu_de ILIKE ${likePattern} ESCAPE '!'
              OR b.phu_de ILIKE ${likePattern} ESCAPE '!'
              OR b.noi_dung_md ILIKE ${likePattern} ESCAPE '!')
       ORDER BY (b.tieu_de ILIKE ${likePattern} ESCAPE '!') DESC, b.dang_luc DESC, b.id DESC
       LIMIT ${limit}`;
  }

  /**
   * Bài theo slug, hoặc theo mã bài viết thường (`n1` ⇒ bài `ma_bai = 'N1'`) cho link ngắn Bé Thông trích. Slug khớp thắng mã;
   * hai bài cùng mã ⇒ lấy bài `id` nhỏ nhất.
   */
  async findBaiBySlug(slug: string, userId: bigint): Promise<BaiDetailRow | null> {
    const rows = await this.prisma.$queryRaw<BaiDetailRow[]>`
      SELECT ${BAI_COLUMNS}, b.noi_dung_md, b.goi_y_hoi_be_thong,
             EXISTS (SELECT 1 FROM lop_hoc.bai_viet_thich m WHERE m.bai_viet_id = b.id AND m.user_id = ${userId}) AS da_thich,
             EXISTS (SELECT 1 FROM lop_hoc.theo_doi_tac_gia f WHERE f.tac_gia_id = b.tac_gia_id AND f.nguoi_theo_doi_id = ${userId}) AS da_theo_doi
        FROM lop_hoc.bai_viet b
        JOIN he_thong.nguoi_dung u ON u.id = b.tac_gia_id
       WHERE ${HIEN_THI} AND (b.slug = ${slug} OR b.ma_bai = upper(${slug}))
       ORDER BY (b.slug = ${slug}) DESC, b.id
       LIMIT 1`;
    return rows[0] ?? null;
  }

  /** Ảnh của đúng bài này — ảnh `anh:<id>` thuộc bài khác không bao giờ có trong kết quả. */
  async listAnhCuaBai(baiId: bigint): Promise<Array<{ id: bigint; r2_key: string }>> {
    return this.prisma.$queryRaw<Array<{ id: bigint; r2_key: string }>>`
      SELECT id, r2_key FROM lop_hoc.bai_viet_anh WHERE bai_viet_id = ${baiId} ORDER BY id`;
  }

  /** Chỉ người đã có ít nhất một bài `da_dang` mới có trang tác giả (không lộ tên/ảnh của người chưa đăng gì). */
  async findTacGia(tacGiaId: bigint, nguoiXemId: bigint): Promise<TacGiaRow | null> {
    const rows = await this.prisma.$queryRaw<TacGiaRow[]>`
      SELECT u.id, u.ho_ten, u.avatar_url, u.gioi_thieu_ngan,
             (SELECT count(*) FROM lop_hoc.theo_doi_tac_gia f WHERE f.tac_gia_id = u.id)::int AS so_nguoi_theo_doi,
             EXISTS (SELECT 1 FROM lop_hoc.theo_doi_tac_gia f WHERE f.tac_gia_id = u.id AND f.nguoi_theo_doi_id = ${nguoiXemId}) AS da_theo_doi
        FROM he_thong.nguoi_dung u
       WHERE u.id = ${tacGiaId}
         AND EXISTS (SELECT 1 FROM lop_hoc.bai_viet b WHERE b.tac_gia_id = u.id AND ${HIEN_THI})`;
    return rows[0] ?? null;
  }

  async listSach(): Promise<SachRow[]> {
    return this.prisma.$queryRaw<SachRow[]>`
      SELECT s.id, s.tieu_de, s.tac_gia, s.tom_tat_md, s.vi_sao_nen_doc, s.anh_bia_key, s.link_chinh_thuc,
             (s.file_key IS NOT NULL) AS co_file, s.quyen_phat_hanh
        FROM lop_hoc.thu_vien_sach s
       WHERE s.hien AND s.xoa_luc IS NULL
       ORDER BY s.thu_tu, s.id`;
  }

  async findSach(id: bigint): Promise<SachRow | null> {
    const rows = await this.prisma.$queryRaw<SachRow[]>`
      SELECT s.id, s.tieu_de, s.tac_gia, s.tom_tat_md, s.vi_sao_nen_doc, s.anh_bia_key, s.link_chinh_thuc,
             (s.file_key IS NOT NULL) AS co_file, s.quyen_phat_hanh
        FROM lop_hoc.thu_vien_sach s
       WHERE s.id = ${id} AND s.hien AND s.xoa_luc IS NULL`;
    return rows[0] ?? null;
  }

  /** `file_key` chỉ đọc ra ở đây, cho việc ký link tải. */
  async findSachFile(id: bigint): Promise<{ file_key: string; file_mime: string } | null> {
    const rows = await this.prisma.$queryRaw<Array<{ file_key: string; file_mime: string }>>`
      SELECT s.file_key, s.file_mime
        FROM lop_hoc.thu_vien_sach s
       WHERE s.id = ${id} AND s.hien AND s.xoa_luc IS NULL AND s.file_key IS NOT NULL`;
    return rows[0] ?? null;
  }
}
