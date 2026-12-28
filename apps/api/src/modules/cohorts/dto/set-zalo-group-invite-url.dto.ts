import { z } from "zod";

export const setZaloGroupInviteUrlBodySchema = z
  .object({
    zalo_group_invite_url: z
      .string()
      .max(300)
      .regex(/^https:\/\/zalo\.me\/g\/.+$/, "Must be a Zalo group invite URL")
      .nullable(),
  })
  .strict();

export type SetZaloGroupInviteUrlBody = z.infer<typeof setZaloGroupInviteUrlBodySchema>;
