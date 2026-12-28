import { z } from "zod";

export const linkZaloByPhoneBodySchema = z.object({
  zalo_user_id: z.string().trim().min(1).max(64),
  sdt: z.string().trim().min(1).max(64),
  zalo_display_name: z.string().trim().max(200),
}).strict();

export type LinkZaloByPhoneBody = z.infer<typeof linkZaloByPhoneBodySchema>;
