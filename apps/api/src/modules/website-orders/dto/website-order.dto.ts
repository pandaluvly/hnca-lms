import { z } from "zod";

/**
 * Upper bound of `dang_ky.orders.list_price/discount_amount/final_amount` (`NUMERIC(12,2)`, migration
 * 004): ten integer digits. A larger amount passes `Number.isSafeInteger` but overflows the column,
 * so it is rejected here as 422 instead of failing the insert as 500.
 */
export const MAX_VND = 9_999_999_999;

const vnd = z.number().int().nonnegative().max(MAX_VND);

/**
 * Body of `POST /v1/integrations/website/orders` (`.ai/DR-website-paid-orders.md` §5). Unknown fields
 * pass through: the full body is stored in `website_order_inbox.payload`, only the fields below are
 * interpreted.
 *
 * `email` keeps the value as typed (trimmed) for storage; the `@gmail.com` rule is checked on its
 * lowercase form, and lookups match on `lower(trim(email))` in `UsersRepository`.
 */
export const websiteOrderBodySchema = z
  .object({
    ma_don_hang: z.string().trim().min(1).max(100),
    ma_lop: z.string().trim().min(1).max(100),
    trang_thai: z.literal("da_thanh_toan"),
    gia_niem_yet: vnd,
    giam_gia: vnd.nullish(),
    ma_giam_gia: z.string().trim().min(1).max(100).nullish(),
    so_tien_da_thanh_toan: vnd,
    phuong_thuc_thanh_toan: z.string().trim().min(1).max(50),
    thoi_diem_thanh_toan: z.string().datetime({ offset: true }),
    ho_ten: z.string().trim().min(1).max(200),
    email: z
      .string()
      .trim()
      .max(255)
      .email()
      .refine((value) => value.toLowerCase().endsWith("@gmail.com"), { params: { reason: "not_gmail" } }),
    sdt: z.string().trim().min(1).max(20),
    dong_y_xu_ly_du_lieu: z.literal(true),
    dong_y_nhan_tin: z.boolean().optional(),
    // Keep the original partner value in the inbox payload. The service accepts only the two
    // fixed values before it can affect a student profile; every other value is treated as absent.
    danh_xung: z.unknown().optional(),
  })
  .passthrough()
  .superRefine((body, ctx) => {
    if (body.so_tien_da_thanh_toan !== body.gia_niem_yet - (body.giam_gia ?? 0)) {
      ctx.addIssue({
        code: "custom",
        path: ["so_tien_da_thanh_toan"],
        params: { reason: "amount_mismatch" },
      });
    }
  });

export type WebsiteOrderBody = z.infer<typeof websiteOrderBodySchema>;

export interface WebsiteOrderFieldError {
  field: string;
  code: string;
}

/**
 * The error codes are part of the contract with the partner site, so they are named here instead of
 * following Zod's own names. Every `z.literal` failure is `invalid_literal`; every string format
 * failure (`email`, `datetime`) is `invalid_string`. The other Zod codes are sent as they are.
 */
const PARTNER_CODES: Partial<Record<z.core.$ZodIssue["code"], string>> = {
  invalid_value: "invalid_literal",
  invalid_format: "invalid_string",
};

/**
 * Field path + issue code for each Zod issue. Zod messages are dropped on purpose: some of them quote
 * the received value, and the response must never echo what the partner sent.
 */
export function toFieldErrors(error: z.ZodError): WebsiteOrderFieldError[] {
  return error.issues.map((issue) => {
    const reason =
      issue.code === "custom" && typeof issue.params?.reason === "string"
        ? issue.params.reason
        : (PARTNER_CODES[issue.code] ?? issue.code);
    return { field: issue.path.join(".") || "(root)", code: reason };
  });
}
