import { z } from "zod";

/** Body của `PATCH /v1/cohorts/:id/hoi-be-thong` — bật/tắt việc học viên của lớp hỏi Bé Thông. */
export const setHoiBeThongBodySchema = z
  .object({
    cho_phep_hoi_be_thong: z.boolean(),
  })
  .strict();

export type SetHoiBeThongBody = z.infer<typeof setHoiBeThongBodySchema>;
