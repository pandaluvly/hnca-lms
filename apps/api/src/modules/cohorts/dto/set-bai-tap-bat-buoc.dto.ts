import { z } from "zod";

/** Body của `PATCH /v1/cohort-sessions/:id/bai-tap-bat-buoc` — bật/tắt việc buổi này tính vào điều kiện cấp chứng nhận. */
export const setBaiTapBatBuocBodySchema = z
  .object({
    bat_buoc: z.boolean(),
  })
  .strict();

export type SetBaiTapBatBuocBody = z.infer<typeof setBaiTapBatBuocBodySchema>;
