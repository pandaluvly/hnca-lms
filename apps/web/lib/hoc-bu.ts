import { ApiError, getMyHocBu } from "./api";
import type { MyHocBu } from "./schemas";

/** Một lịch học bù kèm lớp gốc của học viên: chi tiết buổi bù mở qua `/lop-cua-toi/{lớp gốc}/buoi/{buổi bù}`. */
export interface HocBuEntry {
  readonly cohortId: number;
  readonly hocBu: MyHocBu;
}

/**
 * Lịch học bù của một lớp gốc. Lỗi khác 401 ⇒ `[]` để trang chứa nó vẫn hiện; 401 ném lên để về `/dang-nhap`.
 */
export async function loadHocBuCuaLop(cohortId: number): Promise<HocBuEntry[]> {
  try {
    return (await getMyHocBu(cohortId)).map((hocBu) => ({ cohortId, hocBu }));
  } catch (error) {
    if (error instanceof ApiError && error.kind === "unauthorized") throw error;
    return [];
  }
}

/** Giữ buổi bù chưa kết thúc tại `now`, sắp theo giờ bắt đầu buổi bù. */
export function hocBuChuaKetThuc(entries: readonly HocBuEntry[], now: Date): HocBuEntry[] {
  return entries
    .filter((entry) => Date.parse(entry.hocBu.buoi_bu.end_time) > now.getTime())
    .sort((a, b) => Date.parse(a.hocBu.buoi_bu.session_date) - Date.parse(b.hocBu.buoi_bu.session_date));
}
