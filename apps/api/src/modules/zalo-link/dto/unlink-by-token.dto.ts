import { z } from "zod";

/** `POST /v1/zalo-links/unlink-by-token` — token mang cả payload lẫn chữ ký, không cận độ dài chặt (base64url + HMAC-SHA256). */
export const unlinkByTokenBodySchema = z
  .object({
    token: z.string().min(1).max(1024),
  })
  .strict();

export type UnlinkByTokenBody = z.infer<typeof unlinkByTokenBodySchema>;
