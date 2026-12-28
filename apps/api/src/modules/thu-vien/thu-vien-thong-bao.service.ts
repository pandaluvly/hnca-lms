import { Injectable } from "@nestjs/common";
import type { PrismaTransactionClient } from "../../common/database/base.repository";
import { OutboxWriterService } from "../events/outbox-writer.service";

/** Phần của một bài đủ để dựng thông báo; `tieu_de` là tiêu đề người nhận biết (với bản sửa là tiêu đề bản sửa). */
export interface BaiThongBao {
  id: bigint;
  slug: string;
  tieu_de: string;
  tac_gia_id: bigint;
}

function idList(ids: ReadonlyArray<bigint>): string[] {
  return [...new Set(ids.map((id) => id.toString()))];
}

/**
 * Phát sự kiện outbox cho thông báo trong app của mục Tài liệu (`.ai/DC-thu-vien-pr3-tuong-tac.md` N1, N2). Mọi phương thức nhận
 * `tx` của thao tác nghiệp vụ: sự kiện và thao tác cùng commit hoặc cùng rollback. Người nhận được tính ở đây và nằm sẵn trong
 * payload (`nguoi_nhan_ids`); worker không đọc bảng thư viện. Không có người nhận thì không phát gì.
 */
@Injectable()
export class ThuVienThongBaoService {
  constructor(private readonly outbox: OutboxWriterService) {}

  /** Bài (hoặc bản sửa) được duyệt ⇒ báo tác giả. */
  async baiDuyet(tx: PrismaTransactionClient, bai: BaiThongBao, laBanSua: boolean): Promise<void> {
    await this.outbox.emit(tx, {
      eventType: "thu_vien.bai.duyet",
      aggregateId: bai.id,
      payload: { ...this.baiPayload(bai, [bai.tac_gia_id]), la_ban_sua: laBanSua },
    });
  }

  /** Từ chối bài mới hoặc bản sửa ⇒ báo tác giả "cần sửa" kèm lý do. */
  async baiTuChoi(tx: PrismaTransactionClient, bai: BaiThongBao, lyDo: string): Promise<void> {
    await this.outbox.emit(tx, {
      eventType: "thu_vien.bai.tu_choi",
      aggregateId: bai.id,
      payload: { ...this.baiPayload(bai, [bai.tac_gia_id]), ly_do: lyDo },
    });
  }

  /** Gỡ bài ⇒ báo tác giả kèm lý do, trừ khi chính tác giả gỡ bài của mình. */
  async baiGo(tx: PrismaTransactionClient, bai: BaiThongBao, lyDo: string, nguoiGoId: bigint): Promise<void> {
    if (nguoiGoId === bai.tac_gia_id) return;
    await this.outbox.emit(tx, {
      eventType: "thu_vien.bai.go",
      aggregateId: bai.id,
      payload: { ...this.baiPayload(bai, [bai.tac_gia_id]), ly_do: lyDo },
    });
  }

  /** Bài lên `da_dang` lần đầu ⇒ báo những người đang theo dõi tác giả (danh sách lấy tại lúc đăng). */
  async baiMoi(tx: PrismaTransactionClient, bai: BaiThongBao): Promise<void> {
    const rows = await tx.$queryRaw<Array<{ ten_tac_gia: string; nguoi_nhan: string[] }>>`
      SELECT u.ho_ten AS ten_tac_gia,
             COALESCE(array_agg(f.nguoi_theo_doi_id::text ORDER BY f.nguoi_theo_doi_id) FILTER (WHERE f.nguoi_theo_doi_id IS NOT NULL), '{}') AS nguoi_nhan
        FROM he_thong.nguoi_dung u
        LEFT JOIN lop_hoc.theo_doi_tac_gia f ON f.tac_gia_id = u.id
       WHERE u.id = ${bai.tac_gia_id}
       GROUP BY u.id, u.ho_ten`;
    const dong = rows[0];
    if (dong === undefined || dong.nguoi_nhan.length === 0) return;
    await this.outbox.emit(tx, {
      eventType: "thu_vien.bai.moi",
      aggregateId: bai.id,
      payload: {
        bai_id: bai.id.toString(),
        slug: bai.slug,
        tieu_de: bai.tieu_de,
        nguoi_nhan_ids: dong.nguoi_nhan,
        ten_tac_gia: dong.ten_tac_gia,
      },
    });
  }

  /**
   * Bình luận mới. Gốc ⇒ báo tác giả bài; trả lời ⇒ báo người viết bình luận gốc VÀ tác giả bài. Không bao giờ báo chính người viết.
   * `chuBinhLuanGocId` là `null` khi đây là bình luận gốc.
   */
  async binhLuanMoi(
    tx: PrismaTransactionClient,
    input: { bai: BaiThongBao; binhLuanId: bigint; nguoiVietId: bigint; tenNguoiViet: string; chuBinhLuanGocId: bigint | null },
  ): Promise<void> {
    const nguoiNhan = idList([input.bai.tac_gia_id, ...(input.chuBinhLuanGocId === null ? [] : [input.chuBinhLuanGocId])]).filter(
      (id) => id !== input.nguoiVietId.toString(),
    );
    if (nguoiNhan.length === 0) return;
    await this.outbox.emit(tx, {
      eventType: "thu_vien.binh_luan.moi",
      aggregateId: input.binhLuanId,
      payload: {
        bai_id: input.bai.id.toString(),
        slug: input.bai.slug,
        tieu_de: input.bai.tieu_de,
        nguoi_nhan_ids: nguoiNhan,
        binh_luan_id: input.binhLuanId.toString(),
        ten_nguoi_viet: input.tenNguoiViet,
        chu_binh_luan_goc_id: input.chuBinhLuanGocId === null ? null : input.chuBinhLuanGocId.toString(),
      },
    });
  }

  /** Đọc lại bài trong transaction của thao tác, cho chỗ gọi chưa có sẵn dòng bài. */
  async layBai(tx: PrismaTransactionClient, baiId: bigint): Promise<BaiThongBao> {
    const rows = await tx.$queryRaw<BaiThongBao[]>`SELECT id, slug, tieu_de, tac_gia_id FROM lop_hoc.bai_viet WHERE id = ${baiId}`;
    return rows[0]!;
  }

  private baiPayload(bai: BaiThongBao, nguoiNhan: ReadonlyArray<bigint>) {
    return { bai_id: bai.id.toString(), slug: bai.slug, tieu_de: bai.tieu_de, nguoi_nhan_ids: idList(nguoiNhan) };
  }
}
