import { z } from "zod";

const hhmmSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export const updateNotificationPreferencesBodySchema = z
  .object({
    notify_reminders: z.boolean().optional(),
    timezone: z.string().optional(),
    quiet_hours_enabled: z.boolean().optional(),
    quiet_hours_start: hhmmSchema.optional(),
    quiet_hours_end: hhmmSchema.optional(),
  })
  .strict();

export type UpdateNotificationPreferencesBody = z.infer<
  typeof updateNotificationPreferencesBodySchema
>;
