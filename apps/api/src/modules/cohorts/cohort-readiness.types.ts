/** Tập đóng các mục của khung "Sẵn sàng khai giảng", theo thứ tự hiện ra. */
export const READINESS_ITEM_CODES = [
  "mo_ghi_danh",
  "lich_buoi",
  "giang_vien",
  "phu_trach_buoi",
  "zoom",
  "nhom_zalo",
  "bai_tap",
  "khao_sat",
  "tai_lieu_tro_ly",
] as const;

export type ReadinessItemCode = (typeof READINESS_ITEM_CODES)[number];

export type ReadinessStatus = "dat" | "thieu" | "luu_y";

export interface ReadinessItemDto {
  ma: ReadinessItemCode;
  trang_thai: ReadinessStatus;
  /** Chỉ `phu_trach_buoi`: số buổi chưa có người phụ trách. */
  so_luong?: number;
  /** Số thứ tự buổi (từ 1, theo ngày, không tính buổi đã huỷ) mà mục còn thiếu. */
  buoi?: number[];
}

export interface CohortReadinessDto {
  da_bat_dau: boolean;
  muc: ReadinessItemDto[];
}
