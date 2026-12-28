import { z } from "zod";
import { RECORDING_DOWNLOAD_KINDS } from "./recording-downloads.service";

/**
 * `GET /v1/cohort-sessions/:id/recording/download?part=<1..99>&kind=mp4|m4a|vtt|srt[&recording_type=<loại>]`.
 * `recording_type` (chữ thường và `_`, như Zoom khai) chỉ đi với `kind=mp4`: chọn bản MP4 tách khung thay cho bản ưu tiên.
 */
export const recordingDownloadQuerySchema = z
  .object({
    part: z.coerce.number().int().min(1).max(99).default(1),
    kind: z.enum(RECORDING_DOWNLOAD_KINDS),
    recording_type: z
      .string()
      .regex(/^[a-z0-9_]{1,64}$/)
      .optional(),
  })
  .strict()
  .refine((query) => query.recording_type === undefined || query.kind === "mp4", {
    message: "recording_type chỉ đi với kind=mp4",
    path: ["recording_type"],
  });

export type RecordingDownloadQuery = z.infer<typeof recordingDownloadQuerySchema>;
