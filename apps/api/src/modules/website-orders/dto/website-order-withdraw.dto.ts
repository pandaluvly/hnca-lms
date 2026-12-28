import { z } from "zod";

/** `ly_do` of a withdrawal: a closed set, stored in the audit row and never free text. */
export const WEBSITE_ORDER_WITHDRAW_REASONS = ["test_order", "duplicate"] as const;

export type WebsiteOrderWithdrawReason = (typeof WEBSITE_ORDER_WITHDRAW_REASONS)[number];

/**
 * Body of `POST /v1/integrations/website/orders/:ma_don_hang/withdraw`
 * (`.ai/GUI-WEBSITE-dau-noi-don-da-thanh-toan.md` §7). `ma_don_hang` must equal the path segment, so a
 * signed body cannot be replayed against another order's URL.
 */
export const websiteOrderWithdrawBodySchema = z.object({
  ma_don_hang: z.string().trim().min(1).max(100),
  ly_do: z.enum(WEBSITE_ORDER_WITHDRAW_REASONS),
});

export type WebsiteOrderWithdrawBody = z.infer<typeof websiteOrderWithdrawBodySchema>;
