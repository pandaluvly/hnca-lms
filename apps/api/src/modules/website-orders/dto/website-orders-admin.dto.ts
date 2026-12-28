import { z } from "zod";

/**
 * `trang_thai` filter of `GET /v1/admin/website-orders` (`.ai/DR-website-orders-needs-review.md` §3, §4).
 * `da_xu_ly` = `processed` or `resolved` (the console tab "Đã xử lý").
 */
export const WEBSITE_ORDER_LIST_FILTERS = ["needs_review", "processed", "resolved", "da_xu_ly", "all"] as const;
export type WebsiteOrderListFilter = (typeof WEBSITE_ORDER_LIST_FILTERS)[number];

export const websiteOrdersListQuerySchema = z
  .object({
    trang_thai: z.enum(WEBSITE_ORDER_LIST_FILTERS).default("needs_review"),
    limit: z.coerce.number().int().positive().max(100).default(20),
    cursor: z.string().min(1).optional(),
  })
  .strict();
export type WebsiteOrdersListQuery = z.infer<typeof websiteOrdersListQuerySchema>;

export const websiteOrderIdParamSchema = z
  .object({ id: z.string().regex(/^[1-9][0-9]{0,17}$/, "id must be a positive integer") })
  .strict();
export type WebsiteOrderIdParam = z.infer<typeof websiteOrderIdParamSchema>;

/** Body of `POST /v1/admin/website-orders/:id/da-xu-ly`: the note is trimmed, 1–1000 characters. */
export const resolveWebsiteOrderBodySchema = z
  .object({ ghi_chu: z.string().trim().min(1).max(1000) })
  .strict();
export type ResolveWebsiteOrderBody = z.infer<typeof resolveWebsiteOrderBodySchema>;
