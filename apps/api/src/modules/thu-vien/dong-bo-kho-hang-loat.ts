import type { PrismaClient } from "@prisma/client";
import type { ThuVienKhoService } from "./thu-vien-kho.service";

export interface KetQuaDongBoKho {
  /** Bài đang đăng, bật Bé Thông, không do repo quản, chưa có dòng kho `nguon='bai_viet'` sống. */
  canNap: string[];
  /** Số bài đã chạy `dongBoKho` (0 khi chạy thử). */
  daNap: number;
}

/**
 * Nạp kho Bé Thông cho mọi bài viết còn thiếu dòng kho, bằng đúng `ThuVienKhoService.dongBoKho` mà luồng duyệt và sửa
 * bài trên web gọi (`.ai/DC-tach-bai-doi-khoi-repo.md`). `chiId` giới hạn vào các bài này (chạy thử một bài trước khi
 * chạy hết). Mỗi bài một transaction riêng. Chạy lại không tạo thêm dòng:
 * bài đã có dòng kho sống không nằm trong danh sách, và `dongBoKho` tự bỏ qua khi nội dung khớp.
 */
export async function dongBoKhoHangLoat(
  prisma: Pick<PrismaClient, "$queryRaw" | "$transaction">,
  kho: Pick<ThuVienKhoService, "dongBoKho">,
  ghi: boolean,
  chiId?: readonly bigint[],
): Promise<KetQuaDongBoKho> {
  const rows = await prisma.$queryRaw<Array<{ id: bigint }>>`
    SELECT b.id FROM lop_hoc.bai_viet b
     WHERE b.loai = 'bai' AND b.trang_thai = 'da_dang' AND b.cho_be_thong AND b.xoa_luc IS NULL AND b.repo_path IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM lop_hoc.knowledge_documents kd
          WHERE kd.nguon = 'bai_viet' AND kd.bai_viet_id = b.id AND kd.deleted_at IS NULL)
       AND (${chiId === undefined} OR b.id = ANY(${[...(chiId ?? [])]}::bigint[]))
     ORDER BY b.id`;
  const canNap = rows.map((row) => row.id.toString());
  if (!ghi) return { canNap, daNap: 0 };
  let daNap = 0;
  for (const { id } of rows) {
    await prisma.$transaction((tx) => kho.dongBoKho(tx, id));
    daNap += 1;
  }
  return { canNap, daNap };
}
