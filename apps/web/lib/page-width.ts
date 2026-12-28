/**
 * Bề rộng NỘI DUNG của khung trang trong shell, một nguồn cho mọi màn (`app/(shell)/**`, `components/staff/**`,
 * `components/shell/MeFailed.tsx`).
 *
 * `max-w-*` tính cả hai bên đệm ngang của khung; lề ngang do `AppShell` đặt một lần (`data-page-content`),
 * khung trang không mang `px-*`/`p-*`. Nên số ở đây là bề rộng thẻ thật: 592 = 640 − 48, 720 = 768 − 48,
 * 1052 = 1100 − 48, 1152 = 1200 − 48. Mobile (`max-w-[var(--hnca-khung-dt)]`) giữ nguyên.
 *
 * Tailwind cần chuỗi lớp đầy đủ trong mã nguồn, nên mỗi hằng viết nguyên văn; chỗ dùng nối thêm lớp dọc/flex
 * bằng template literal (`${KHUNG_HEP} py-4`).
 */

/** Trang một cột hẹp: 430 ⇒ 592 (`sm`) ⇒ 720 (`lg`). */
export const KHUNG_HEP = "mx-auto max-w-[var(--hnca-khung-dt)] sm:max-w-[var(--hnca-khung-tablet)] lg:max-w-[var(--size-content-text)]";

/** Trang cần bề ngang (lưới hai cột, bảng): 430 ⇒ 592 (`sm`) ⇒ 1052 (`lg`). */
export const KHUNG_RONG = "mx-auto max-w-[var(--hnca-khung-dt)] sm:max-w-[var(--hnca-khung-tablet)] lg:max-w-[var(--hnca-khung-rong)]";

/** Trang một cột, cùng bề rộng từ `sm` trở lên (hàng đợi chấm, chấm bài). Trang quản trị dùng `KHUNG_HEP` cho mọi trạng thái. */
export const KHUNG_MOT_COT = "mx-auto max-w-[var(--size-content-text)]";

/** Trang khảo sát. */
export const KHUNG_KHAO_SAT = "mx-auto max-w-[672px]";

/** Mở rộng thêm từ `xl` cho màn chấm bài có khung chấm cạnh bài nộp. */
export const KHUNG_MOT_COT_XL = "xl:max-w-[1152px]";

/** Mục Tài liệu: một cột 720 từ `sm`, thêm cột phụ ở `lg` nên mở tới 1052 (frame 531:7677). */
export const KHUNG_TAI_LIEU = "mx-auto max-w-[var(--size-content-text)] lg:max-w-[var(--hnca-khung-rong)]";

/** Trang đọc một bài: thân bài 720 và mục lục đứng cạnh từ `xl`, cả hai gói trong khung 1052 (frame 494:5077). */
export const KHUNG_TAI_LIEU_DOC = "mx-auto flex w-full max-w-[var(--hnca-khung-rong)] items-start justify-center gap-16";
