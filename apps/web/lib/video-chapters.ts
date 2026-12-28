/**
 * Hàm thuần cho chương của bản ghi buổi học (T12): đọc mốc giờ staff gõ, và tìm chương đang phát.
 */

/** Trần giây của một mốc, khớp `MAX_CHAPTER_START_SEC` của API. */
export const MAX_MOC_GIAY = 24 * 60 * 60 - 1;

/**
 * `"24:00"` → 1440, `"1:05:30"` → 3930. Nhận `mm:ss` (phút không giới hạn ở 59, khớp `formatCueTime`) hoặc `h:mm:ss`;
 * giây và phút trong `h:mm:ss` phải dưới 60. Sai dạng hoặc vượt trần ⇒ `null`.
 */
export function parseMocThoiGian(text: string): number | null {
  const m = /^\s*(?:(\d{1,2}):)?(\d{1,4}):(\d{2})\s*$/.exec(text);
  if (m === null) return null;
  const gio = m[1] === undefined ? 0 : Number(m[1]);
  const phut = Number(m[2]);
  const giay = Number(m[3]);
  if (giay >= 60 || (m[1] !== undefined && phut >= 60)) return null;
  const tong = gio * 3600 + phut * 60 + giay;
  return tong > MAX_MOC_GIAY ? null : tong;
}

/** Chỉ số chương cuối cùng đã bắt đầu tại `t` giây; -1 khi chưa tới chương nào. `chapters` đã xếp theo giây. */
export function chuongDangPhat(chapters: readonly { readonly start_sec: number }[], t: number): number {
  let found = -1;
  for (let i = 0; i < chapters.length; i += 1) {
    if (chapters[i]!.start_sec <= t) found = i;
    else break;
  }
  return found;
}
