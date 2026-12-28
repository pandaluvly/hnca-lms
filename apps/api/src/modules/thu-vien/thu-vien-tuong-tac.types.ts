export interface ThichKetQuaDto {
  da_thich: boolean;
  so_thich: number;
}

export interface TheoDoiKetQuaDto {
  da_theo_doi: boolean;
  so_nguoi_theo_doi: number;
}

/** Số bình luận gốc mỗi trang. */
export const THU_VIEN_BINH_LUAN_TRANG = 50;
/** Trần bình luận mỗi người trong cửa sổ trượt `THU_VIEN_BINH_LUAN_CUA_SO_PHUT` phút (DR §6). */
export const THU_VIEN_BINH_LUAN_TOI_DA = 60;
export const THU_VIEN_BINH_LUAN_CUA_SO_PHUT = 60;

export interface BinhLuanNguoiVietDto {
  id: string;
  ho_ten: string;
  avatar_url: string | null;
  la_tac_gia_bai: boolean;
}

/**
 * Một bình luận. Bình luận đã xoá mà còn trả lời hiện ra làm chỗ giữ chỗ: `da_xoa = true`, `noi_dung` và `nguoi_viet` là `null`.
 * `cha_id` là `null` ở bình luận gốc; trả lời luôn trỏ vào gốc (luồng một tầng).
 */
export interface BinhLuanDto {
  id: string;
  cha_id: string | null;
  nguoi_viet: BinhLuanNguoiVietDto | null;
  noi_dung: string | null;
  tao_luc: Date;
  da_sua: boolean;
  da_xoa: boolean;
  cua_toi: boolean;
  xoa_duoc: boolean;
}

export interface BinhLuanGocDto extends BinhLuanDto {
  tra_loi: BinhLuanDto[];
}

export interface BinhLuanTrangDto {
  items: BinhLuanGocDto[];
  next_cursor: string | null;
}

export interface BinhLuanXoaKetQuaDto {
  id: string;
  da_xoa: true;
}
