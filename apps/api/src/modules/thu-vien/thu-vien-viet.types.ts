import type { TrangThaiBai } from "./thu-vien-trang-thai";

/** Một bài trong danh sách "Bài của tôi" (`.ai/DC-thu-vien-pr2-viet-duyet.md` H6). */
export interface BaiCuaToiItemDto {
  id: string;
  slug: string;
  tieu_de: string;
  phu_de: string | null;
  nhom: string | null;
  trang_thai: TrangThaiBai;
  /** Bài đã đăng đang có bản sửa chờ duyệt (`ban_sua_md IS NOT NULL`). */
  co_ban_sua: boolean;
  /** Lý do bị từ chối: bài `tu_choi`, hoặc bài đã đăng mà bản sửa vừa bị từ chối. */
  ly_do_tu_choi: string | null;
  ly_do_go: string | null;
  /** Bài đội do kho tài liệu của đội quản lý: tác giả không sửa được. */
  la_bai_doi: boolean;
  dang_luc: Date | null;
  sua_luc: Date;
}

/** Một dòng của `GET /v1/thu-vien/cua-toi`: item kèm số thích và số bình luận chưa xoá (cùng cách đếm với trang tác giả). */
export interface BaiCuaToiListItemDto extends BaiCuaToiItemDto {
  so_thich: number;
  so_binh_luan: number;
}

export interface BaiCuaToiDetailDto extends BaiCuaToiItemDto {
  noi_dung_md: string;
  /** Câu gợi ý "Hỏi Bé Thông" cuối bài; `null` thì trang đọc dùng câu chung. */
  goi_y_hoi_be_thong: string | null;
  ban_sua: { tieu_de: string | null; phu_de: string | null; noi_dung_md: string | null } | null;
  /** Ảnh của CHÍNH bài này; markdown trỏ `anh:<id>`, client thay bằng `url` ở đây. */
  anh: Array<{ id: string; url: string }>;
  /** Ảnh bìa đang đặt (một trong `anh`, khớp theo khoá R2); `null` khi chưa đặt hoặc không còn dòng ảnh khớp. */
  anh_bia: { id: string; url: string } | null;
}

export interface AnhUploadUrlDto {
  /** `<uuid>.<đuôi>`; gửi lại ở bước `xong`. */
  anh_id: string;
  upload_url: string;
  content_type: string;
  expires_at: string;
  max_size_bytes: number;
}

export interface AnhDaTaiDto {
  id: string;
  url: string;
}
