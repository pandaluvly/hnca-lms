import { z } from "zod";

const idString = z.string().regex(/^[1-9][0-9]{0,18}$/);

export const cohortIdParamSchema = z.object({ cohortId: idString }).strict();
export const chungNhanIdParamSchema = z.object({ id: idString }).strict();

export const thuHoiBodySchema = z.object({ lyDo: z.string().trim().min(1).max(500) }).strict();
export type ThuHoiBody = z.infer<typeof thuHoiBodySchema>;
