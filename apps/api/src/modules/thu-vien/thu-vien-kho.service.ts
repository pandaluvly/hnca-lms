import { Injectable } from "@nestjs/common";
import type { PrismaTransactionClient } from "../../common/database/base.repository";
import { noiDungChoKho } from "./thu-vien-kho";

interface BaiChoKho {
  id: bigint;
  tac_gia_id: bigint;
  loai: string;
  tieu_de: string;
  phu_de: string | null;
  noi_dung_md: string;
  trang_thai: string;
  cho_be_thong: boolean;
  xoa_luc: Date | null;
  repo_path: string | null;
}

interface DongKhoSong {
  id: bigint;
  title: string;
  khop: boolean;
}

/**
 * Giữ `lop_hoc.knowledge_documents` (`nguon = 'bai_viet'`) khớp với bài viết (`.ai/DC-thu-vien-pr2-viet-duyet.md` H14).
 * Gọi trong CÙNG transaction của mọi thay đổi làm bài đổi trạng thái hiện, nội dung hay cờ Bé Thông: lỗi ở đây làm hỏng cả
 * transaction nên không có bài `da_dang` + `cho_be_thong` mà thiếu dòng kho.
 */
@Injectable()
export class ThuVienKhoService {
  async dongBoKho(tx: PrismaTransactionClient, baiId: bigint): Promise<void> {
    const bai = (
      await tx.$queryRaw<BaiChoKho[]>`
        SELECT id, tac_gia_id, loai, tieu_de, phu_de, noi_dung_md, trang_thai, cho_be_thong, xoa_luc, repo_path
          FROM lop_hoc.bai_viet WHERE id = ${baiId} FOR UPDATE`
    )[0];
    // Bài đội do repo quản: kho của nó là dòng `nguon = 'repo'`, không bao giờ đụng tới ở đây.
    if (bai === undefined || bai.repo_path !== null) return;

    // Video: nguồn kho là bản chữ (VTT), không phải mô tả `noi_dung_md`, nên bài `loai = 'video'` không có dòng kho ở đây.
    const canCo = bai.loai === "bai" && bai.trang_thai === "da_dang" && bai.cho_be_thong && bai.xoa_luc === null;
    if (!canCo) {
      await tx.$executeRaw`
        UPDATE lop_hoc.knowledge_documents SET deleted_at = now()
         WHERE nguon = 'bai_viet' AND bai_viet_id = ${baiId} AND deleted_at IS NULL`;
      return;
    }

    const noiDung = noiDungChoKho(bai.tieu_de, bai.phu_de, bai.noi_dung_md);
    const song = (
      await tx.$queryRaw<DongKhoSong[]>`
        SELECT id, title, content_sha256 = encode(sha256(convert_to(${noiDung}, 'UTF8')), 'hex') AS khop
          FROM lop_hoc.knowledge_documents
         WHERE nguon = 'bai_viet' AND bai_viet_id = ${baiId} AND deleted_at IS NULL`
    )[0];
    if (song !== undefined && song.khop && song.title === bai.tieu_de) return;

    if (song !== undefined) {
      await tx.$executeRaw`UPDATE lop_hoc.knowledge_documents SET deleted_at = now() WHERE id = ${song.id}`;
    }
    await tx.$executeRaw`
      INSERT INTO lop_hoc.knowledge_documents
        (scope, title, mime_type, file_size_bytes, uploaded_by, nguon, bai_viet_id, content_sha256, noi_dung, ingest_status)
      VALUES
        ('global', ${bai.tieu_de}, 'text/markdown', octet_length(convert_to(${noiDung}, 'UTF8')), ${bai.tac_gia_id}, 'bai_viet',
         ${baiId}, encode(sha256(convert_to(${noiDung}, 'UTF8')), 'hex'), ${noiDung}, 'pending')`;
  }
}
