/** `dang_ky.website_order_inbox.ly_do_review` — closed set, the only values logged or stored. */
export const WEBSITE_ORDER_REVIEW_REASONS = [
  "cohort_not_found",
  "cohort_not_enrollable",
  "cohort_full",
  "phone_taken",
  "already_enrolled",
] as const;

export type WebsiteOrderReviewReason = (typeof WEBSITE_ORDER_REVIEW_REASONS)[number];

export const WEBSITE_ORDER_INBOX_STATUSES = ["received", "processed", "needs_review", "resolved"] as const;

/** `resolved` = staff closed the order by hand (migration 045); `ly_do_review` is kept. */
export type WebsiteOrderInboxStatus = (typeof WEBSITE_ORDER_INBOX_STATUSES)[number];

/** Status reported to the partner — only the vocabulary of `.ai/DR-website-paid-orders.md`. */
export type WebsiteOrderPartnerStatus = Exclude<WebsiteOrderInboxStatus, "resolved">;

export interface WebsiteOrderInboxRecord {
  id: bigint;
  maDonHang: string;
  payloadHash: string;
  trangThai: WebsiteOrderInboxStatus;
  lyDoReview: WebsiteOrderReviewReason | null;
}

/**
 * `created` = this request processed the order (201); `parked` = this request stored it as
 * `needs_review` (202); `replayed` = the same payload was already stored, its outcome is returned (200).
 */
export type WebsiteOrderDisposition = "created" | "parked" | "replayed";

export interface WebsiteOrderOutcome {
  disposition: WebsiteOrderDisposition;
  maDonHang: string;
  trangThai: WebsiteOrderPartnerStatus;
  lyDoReview: WebsiteOrderReviewReason | null;
}

/** Outcome of one processing run of an inbox row (first receipt or staff `xu-ly-lai`). */
export type WebsiteOrderProcessResult =
  | { trangThai: "processed"; lyDoReview: null; orderId: bigint }
  | { trangThai: "needs_review"; lyDoReview: WebsiteOrderReviewReason; orderId: null };

/** Inbox row of an order the partner asks to withdraw (`WebsiteOrdersRepository.lockInboxForWithdraw`). */
export interface WebsiteOrderWithdrawTarget {
  trangThai: WebsiteOrderInboxStatus;
  orderId: bigint | null;
  /** `payload.so_tien_da_thanh_toan`; `null` when the stored payload has no number there. */
  soTienDaThanhToan: number | null;
  /** `dang_ky.orders.final_amount = 0` of the order created on receipt; `null` when no order exists. */
  finalAmountIsZero: boolean | null;
}
