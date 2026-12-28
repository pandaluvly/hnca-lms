import { z } from "zod";
import { positiveBigintId } from "../../common/utils/pg-bigint-id";

/** Mã lỗi dịch vụ báo khi `fail`: cùng dạng với CHECK `chk_zoom_transcript_jobs_error_code` của migration 065. */
const ERROR_CODE = /^[A-Za-z0-9_.:-]{1,64}$/;
const STATS_KEY = /^[a-z0-9_]{1,40}$/;
const MAX_STATS_KEYS = 50;
const MAX_KEY_LENGTH = 1024;

export const sttJobIdParamSchema = z.object({ id: positiveBigintId() }).strict();
export type SttJobIdParam = z.infer<typeof sttJobIdParamSchema>;

const leaseTokenSchema = z.string().uuid();

export const heartbeatBodySchema = z.object({ lease_token: leaseTokenSchema }).strict();
export type HeartbeatBody = z.infer<typeof heartbeatBodySchema>;

export const failBodySchema = z
  .object({ lease_token: leaseTokenSchema, error_code: z.string().regex(ERROR_CODE) })
  .strict();
export type FailBody = z.infer<typeof failBodySchema>;

/** `stats` chỉ nhận số đếm: không có đường nào cho chữ chuyển được đi vào DB hay log. */
export const completeBodySchema = z
  .object({
    lease_token: leaseTokenSchema,
    vtt: z
      .object({
        openai: z.string().min(1).max(MAX_KEY_LENGTH).optional(),
        gemini: z.string().min(1).max(MAX_KEY_LENGTH).optional(),
      })
      .strict(),
    stats: z
      .record(z.string().regex(STATS_KEY), z.number().finite())
      .refine((stats) => Object.keys(stats).length <= MAX_STATS_KEYS, `stats has more than ${MAX_STATS_KEYS} keys`)
      .default({}),
  })
  .strict();
export type CompleteBody = z.infer<typeof completeBodySchema>;

const MAX_CHAPTERS = 40;
const MAX_CHAPTER_SECONDS = 86_400;

/**
 * Chương AI gợi ý cho video. Tiêu đề là chữ do mô hình viết từ bản chữ: chỉ nhận một dòng, 1–120 ký tự, không ký tự điều
 * khiển/định dạng; vào DB ở trạng thái chưa duyệt và KHÔNG bao giờ được ghi log. Giây không trùng nhau.
 */
export const chaptersBodySchema = z
  .object({
    lease_token: leaseTokenSchema,
    chapters: z
      .array(
        z
          .object({
            start_sec: z.number().int().min(0).max(MAX_CHAPTER_SECONDS),
            title: z
              .string()
              .trim()
              .min(1)
              .max(120)
              .regex(/^[^\p{C}]+$/u),
          })
          .strict(),
      )
      .min(1)
      .max(MAX_CHAPTERS)
      .refine((items) => new Set(items.map((item) => item.start_sec)).size === items.length, "chapter start_sec must be unique"),
  })
  .strict();
export type ChaptersBody = z.infer<typeof chaptersBodySchema>;

export const transcriptQuerySchema = z
  .object({ part: z.coerce.number().int().min(1).max(99).default(1) })
  .strict();
export type TranscriptQuery = z.infer<typeof transcriptQuerySchema>;

export type VttProvider = "openai" | "gemini";
