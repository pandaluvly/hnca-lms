import { z } from "zod";

/** Body của `PATCH /v1/cohorts/:id/zoom-auto` — bật/tắt Zoom tự động của lớp. */
export const setZoomAutoBodySchema = z
  .object({
    zoom_auto: z.boolean(),
  })
  .strict();

export type SetZoomAutoBody = z.infer<typeof setZoomAutoBodySchema>;
