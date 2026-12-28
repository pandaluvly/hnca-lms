import type { MeProfile } from "./schemas";

/**
 * Người này có được hỏi Bé Thông không. Một nguồn cho `AssistantSlot` (vẽ hay không vẽ ô hỏi) và trang chủ
 * lớp (chọn bố cục desktop có/không cột Bé Thông). Cờ tính theo người, không theo lớp. Chưa biết `me`
 * hoặc API cũ không trả cờ ⇒ coi như được hỏi.
 */
export function duocHoiBeThong(me: MeProfile | null): boolean {
  return me?.duoc_hoi_be_thong !== false;
}
