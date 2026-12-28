import { z } from "zod";

export const sendZaloAssistantMessageBodySchema = z.object({
  zalo_user_id: z.string().trim().min(1).max(64),
  message: z.string().trim().min(1).max(2000).optional(),
  image_url: z.string().url().max(2048).optional(),
}).strict().refine((value) => Boolean(value.message || value.image_url), { message: "message or image_url is required" });

export const zaloUnsupportedFileBodySchema = z.object({ zalo_user_id: z.string().trim().min(1).max(64) }).strict();

export type SendZaloAssistantMessageBody = z.infer<typeof sendZaloAssistantMessageBodySchema>;
export type ZaloUnsupportedFileBody = z.infer<typeof zaloUnsupportedFileBodySchema>;
