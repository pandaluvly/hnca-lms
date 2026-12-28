import { z } from "zod";

const idString = z.string().regex(/^[1-9][0-9]{0,18}$/);

export const cohortIdParamSchema = z.object({ cohortId: idString }).strict();
export const hocBuIdParamSchema = z.object({ id: idString }).strict();

export const ungVienQuerySchema = z.object({ buoi_goc_id: idString }).strict();
export type UngVienQuery = z.infer<typeof ungVienQuerySchema>;

export const xepHocBuBodySchema = z
  .object({
    enrollment_id: idString,
    buoi_goc_id: idString,
    buoi_bu_id: idString,
  })
  .strict();
export type XepHocBuBody = z.infer<typeof xepHocBuBodySchema>;
