export type TrangThaiHocBu = "chua_xep" | "da_xep" | "da_hoc" | "vang_buoi_bu" | "buoi_bu_bi_huy";

const ATTENDED = new Set(["present", "late"]);

export interface HocBuStateInput {
  hoc_bu_id: bigint | null;
  bu_huy: boolean | null;
  bu_da_ket_thuc: boolean | null;
  bu_diem_danh: string | null;
}

/** Trạng thái học bù của một buổi vắng: `da_hoc` khi đã có mặt/trễ ở buổi bù chưa bị huỷ, các trạng thái còn lại theo lịch. */
export function trangThaiHocBu(row: HocBuStateInput): TrangThaiHocBu {
  if (row.hoc_bu_id === null) return "chua_xep";
  if (row.bu_huy === true) return "buoi_bu_bi_huy";
  if (row.bu_diem_danh !== null && ATTENDED.has(row.bu_diem_danh)) return "da_hoc";
  if (row.bu_da_ket_thuc === true) return "vang_buoi_bu";
  return "da_xep";
}
