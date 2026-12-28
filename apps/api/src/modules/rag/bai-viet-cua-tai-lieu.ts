import type { PrismaClient } from "@prisma/client";

/** Bài viết gắn với một tài liệu kho `nguon = 'bai_viet'`. */
export type BaiVietCuaTaiLieu = {
  /** Đoạn sau `/tai-lieu/` trên web: mã bài viết thường (`n1`) hoặc slug. */
  readonly duongDan: string;
  /** Bài còn đăng, còn cờ Bé Thông và dòng kho chưa xoá mềm. */
  readonly song: boolean;
};

/**
 * Bài viết của các tài liệu kho `nguon = 'bai_viet'`, theo id tài liệu (chuỗi). Tài liệu nguồn khác không có mặt trong kết quả.
 *
 * Đường dẫn là mã bài viết thường khi mã chỉ thuộc một bài và không trùng slug bài nào, để link ngắn; còn lại là slug.
 * `ThuVienRepository.findBaiBySlug` mở được cả hai dạng.
 */
export async function baiVietCuaTaiLieu(
  prisma: Pick<PrismaClient, "$queryRaw">,
  documentIds: readonly bigint[],
): Promise<Map<string, BaiVietCuaTaiLieu>> {
  if (documentIds.length === 0) return new Map();
  const rows = await prisma.$queryRaw<Array<{ id: string; duong_dan: string; song: boolean }>>`
    SELECT kd.id::text AS id,
           CASE WHEN b.ma_bai IS NOT NULL
                 AND NOT EXISTS (SELECT 1 FROM lop_hoc.bai_viet x WHERE x.slug = lower(b.ma_bai))
                 AND NOT EXISTS (SELECT 1 FROM lop_hoc.bai_viet x WHERE x.ma_bai = b.ma_bai AND x.id <> b.id)
                THEN lower(b.ma_bai) ELSE b.slug END AS duong_dan,
           (kd.deleted_at IS NULL AND b.trang_thai = 'da_dang' AND b.xoa_luc IS NULL AND b.cho_be_thong) AS song
      FROM lop_hoc.knowledge_documents kd
      JOIN lop_hoc.bai_viet b ON b.id = kd.bai_viet_id
     WHERE kd.nguon = 'bai_viet' AND kd.id = ANY(${[...documentIds]}::bigint[])`;
  return new Map(rows.map((row) => [row.id, { duongDan: row.duong_dan, song: row.song }]));
}
