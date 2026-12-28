import type { TrangThaiBai } from "./thu-vien-trang-thai";

/** Một mục trong hàng chờ duyệt (`.ai/DC-thu-vien-pr2-viet-duyet.md` H11). */
export interface BaiChoDuyetItemDto {
  id: string;
  slug: string;
  tieu_de: string;
  phu_de: string | null;
  nhom: string | null;
  /** `bai_moi`: bài `cho_duyet`. `ban_sua`: bài đã đăng có bản sửa chờ duyệt. */
  loai: "bai_moi" | "ban_sua";
  tac_gia: { id: string; ho_ten: string };
  /** Lần lưu cuối của tác giả; hàng chờ xếp cũ nhất trước theo mốc này. */
  gui_luc: Date;
}

export interface BaiChoDuyetDetailDto extends BaiChoDuyetItemDto {
  noi_dung_md: string;
  /** Câu gợi ý "Hỏi Bé Thông" tác giả đặt; người duyệt xem cùng bài. */
  goi_y_hoi_be_thong: string | null;
  ban_sua: { tieu_de: string | null; phu_de: string | null; noi_dung_md: string | null } | null;
  anh: Array<{ id: string; url: string }>;
}

export interface BaiDuyetKetQuaDto {
  id: string;
  trang_thai: TrangThaiBai;
  nhom: string | null;
}

export interface BaiQuanTriDto {
  id: string;
  trang_thai: TrangThaiBai;
  nhom: string | null;
  cho_be_thong: boolean;
  ghim: boolean;
  goi_y_hoi_be_thong: string | null;
}
