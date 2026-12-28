import { z } from "zod";
import { positiveIdString } from "../../common/utils/pg-bigint-id";

/** `GET /v1/cohort-sessions/:id/recording/rieng/:fileId/download`. */
export const recordingRiengParamSchema = z
  .object({
    id: positiveIdString("id must be a positive integer"),
    fileId: positiveIdString("fileId must be a positive integer"),
  })
  .strict();

export type RecordingRiengParam = z.infer<typeof recordingRiengParamSchema>;
