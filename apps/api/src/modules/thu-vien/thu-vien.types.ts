/** Nhóm bài của mục Tài liệu — danh sách đóng, khớp CHECK `chk_bai_viet_nhom` (migration 072, DR §5). */
export const NHOM_BAI_VIET = [
  "lam-viec-voi-ai",
  "noi-dung-thuong-hieu",
  "tai-lieu-tro-ly",
  "khach-hang",
  "giao-viec",
  "van-hanh",
  "ky-thuat",
  "nen-tang",
  "tra-cuu",
  "chia-se",
  "buoi-mentor",
] as const;
export type NhomBaiViet = (typeof NHOM_BAI_VIET)[number];

/** Vai staff được đọc mục Tài liệu mà không cần ghi danh. */
export const THU_VIEN_STAFF_ROLES = ["trainer", "mentor", "academic_admin", "super_admin"] as const;

export const THU_VIEN_PAGE_SIZE = 20;
export const THU_VIEN_SEARCH_LIMIT = 10;
/** Số tác giả ở khối "Tác giả nổi bật" của cột phải danh sách. */
export const THU_VIEN_TAC_GIA_NOI_BAT = 3;
/** Link ảnh và file tải sống 5 phút (DC H7). */
export const THU_VIEN_URL_TTL_SECONDS = 300;

export interface TacGiaDto {
  id: string;
  ho_ten: string;
  avatar_url: string | null;
}

export interface BaiItemDto {
  slug: string;
  /** `bai` (bài viết) hoặc `video`; video có thêm phần `video` ở trang đọc (`ThuVienVideoService.xem`). */
  loai: "bai" | "video";
  tieu_de: string;
  phu_de: string | null;
  nhom: string | null;
  ghim: boolean;
  /** Mã bài đội (`A3`, `F10`, `A8B`) lấy từ tên tệp nguồn; bài người viết là `null`. */
  ma_bai: string | null;
  anh_bia_url: string | null;
  tac_gia: TacGiaDto;
  dang_luc: Date;
  so_thich: number;
  so_binh_luan: number;
}

/** Cột phải của danh sách: số bài đang đăng theo nhóm và các tác giả có nhiều bài đăng nhất. */
export interface TongQuanDto {
  nhom: Array<{ nhom: string; so_bai: number }>;
  /** Mỗi tác giả kèm số người theo dõi họ và cờ người xem đang theo dõi họ (`false` ở chính mình). */
  tac_gia_noi_bat: Array<TacGiaDto & { so_bai: number; so_nguoi_theo_doi: number; dang_theo_doi: boolean }>;
  /** Số tác giả mà người xem đang theo dõi (dòng phụ của tab "Đang theo dõi"). */
  so_dang_theo_doi: number;
}

export interface BaiListDto {
  items: BaiItemDto[];
  next_cursor: string | null;
}

export interface BaiDetailDto extends Omit<BaiItemDto, "tac_gia"> {
  id: string;
  /** Tác giả kèm cờ người xem đang theo dõi họ (`false` ở bài của chính mình, không ai tự theo dõi được). */
  tac_gia: TacGiaDto & { da_theo_doi: boolean };
  noi_dung_md: string;
  da_thich: boolean;
  /** Câu điền sẵn vào ô hỏi Bé Thông ở trang đọc; `null` ⇒ client dùng câu chung. */
  goi_y_hoi_be_thong: string | null;
  /** Ảnh của CHÍNH bài này; markdown trỏ `anh:<id>`, client thay bằng `url` ở đây. */
  anh: Array<{ id: string; url: string }>;
}

export interface TacGiaPageDto {
  tac_gia: TacGiaDto & { gioi_thieu_ngan: string | null };
  so_nguoi_theo_doi: number;
  da_theo_doi: boolean;
  bai: BaiItemDto[];
  next_cursor: string | null;
}

export interface SachItemDto {
  id: string;
  tieu_de: string;
  tac_gia: string;
  anh_bia_url: string | null;
  link_chinh_thuc: string | null;
  co_file_tai: boolean;
}

export interface SachDetailDto extends SachItemDto {
  tom_tat_md: string;
  vi_sao_nen_doc: string | null;
  quyen_phat_hanh: string | null;
}

export interface SachTaiDto {
  url: string;
  het_han_sau_giay: number;
}

/** Zoom giữ bản ghi cloud 30 ngày kể từ ngày ghi, rồi xoá. */
export const ZOOM_RETENTION_DAYS = 30;
/** Còn ≤ bấy nhiêu ngày thì danh sách bản ghi Zoom gắn cờ `con_it_ngay`. */
export const ZOOM_CON_IT_NGAY = 7;

export interface ZoomBanGhiDto {
  meeting_uuid: string;
  tieu_de: string;
  ngay_ghi: string;
  thoi_luong_giay: number | null;
  dung_luong_bytes: number;
  /** Ngày Zoom xoá bản gốc (ngày ghi + 30). */
  het_han_zoom: string;
  con_it_ngay: boolean;
  /** Có file hình (MP4); không có thì không nhập được thành video. */
  co_hinh: boolean;
}

export interface VideoNhapDto {
  id: string;
  slug: string;
  xu_ly: "cho_chep";
}

export interface VideoDangDto {
  id: string;
  slug: string;
  dang_luc: string;
}

/** Phần video của trang đọc bài `loai = video`. `phan` rỗng khi chưa có file hình nào chép xong. */
export interface VideoXemDto {
  trang_thai: "san_sang" | "dang_xu_ly" | "khong_co";
  phan: Array<{ part: number; url: string; expires_at: string }>;
  /** Chương đã duyệt, giây tính từ đầu phần 1. */
  chuong: Array<{ start_sec: number; title: string }>;
  /** Link VTT ký 5 phút; `null` khi chữ chưa xong ("Đang chép chữ"). */
  vtt_url: string | null;
  thoi_luong_giay: number | null;
  anh_bia_giay: number | null;
}
