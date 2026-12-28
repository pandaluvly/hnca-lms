/**
 * Cách liên hệ trung tâm — NGUỒN DUY NHẤT cho email và số điện thoại hiển thị trên web.
 *
 * Số điện thoại lấy từ `NEXT_PUBLIC_SUPPORT_PHONE`. Next nhúng giá trị vào JS lúc BUILD, nên trên Docker biến này phải
 * là build arg; đổi số thì phải build lại web. Không đặt (hoặc không phải số di động 10 chữ số) ⇒ các hằng dưới là
 * `null` và trang chỉ hiện email.
 */
import { dinhDangHotline } from "@hnca/assistant/copy";

export const EMAIL_LIEN_HE = "support@hungnghiepcungai.com";

/** Dạng đọc được, dùng làm chữ hiển thị. */
export const SDT_LIEN_HE_HIEN_THI = dinhDangHotline(process.env.NEXT_PUBLIC_SUPPORT_PHONE);

/** Dạng liền, dùng cho `tel:`. */
export const SDT_LIEN_HE = SDT_LIEN_HE_HIEN_THI?.replaceAll(" ", "") ?? null;

/** Link mở chat Zalo với số liên hệ. */
export const LINK_ZALO_LIEN_HE = SDT_LIEN_HE === null ? null : `https://zalo.me/${SDT_LIEN_HE}`;
