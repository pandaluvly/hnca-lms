import { z } from "zod";

export const sendZaloGroupAssistantMessageBodySchema = z.object({
  zalo_user_id: z.string().trim().min(1).max(64),
  zalo_chat_id: z.string().trim().min(1).max(128),
  message: z.string().trim().min(1).max(2000).optional(),
  image_url: z.string().url().max(2048).optional(),
}).strict().refine((value) => Boolean(value.message || value.image_url), { message: "message or image_url is required" });

export type SendZaloGroupAssistantMessageBody = z.infer<typeof sendZaloGroupAssistantMessageBodySchema>;
