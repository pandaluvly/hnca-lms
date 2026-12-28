import type { CatalogCohort } from "./schemas";

/** "1.990.000 ₫" cho VND; tiền khác: "49.00 USD". `null` ⇒ "Liên hệ" (chưa đặt giá, không hiện 0). */
export function catalogPriceLabel(price: CatalogCohort["price"]): string {
  if (price === null) return "Liên hệ";
  const n = Number(price.amount);
  if (!Number.isFinite(n)) return "Liên hệ";
  if (price.currency === "VND") return `${Math.round(n).toLocaleString("vi-VN")} ₫`;
  return `${price.amount} ${price.currency}`;
}

/** `start_date` là ngày (YYYY-MM-DD), không có giờ ⇒ đổi định dạng, không đổi múi giờ. */
export function catalogStartLabel(cohort: Pick<CatalogCohort, "delivery_mode" | "start_date">): string {
  if (cohort.delivery_mode === "self_paced") return "Học ngay khi kích hoạt";
  const [y, m, d] = cohort.start_date.split("-");
  return `Khai giảng ${d}/${m}/${y}`;
}
