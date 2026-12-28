import { z } from "zod";

const giay = z.number().finite().min(0).nullable();

/**
 * Body `POST /v1/cohort-sessions/:id/video-cat/duyet`: mốc giữ lại, giây trên file MP4 gốc (đầu: phần 1, cuối: phần cuối).
 * `null` = không cắt đầu / không cắt cuối.
 */
export const duyetVideoCatBodySchema = z.object({ dau_giay: giay, cuoi_giay: giay }).strict();

export type DuyetVideoCatBody = z.infer<typeof duyetVideoCatBodySchema>;

/** Body `POST /v1/channels/zalo/video-cat/ok` (zalo-bot gọi bằng khoá dịch vụ). */
export const zaloVideoCatOkBodySchema = z.object({ zalo_user_id: z.string().trim().min(1).max(64) }).strict();

export type ZaloVideoCatOkBody = z.infer<typeof zaloVideoCatOkBodySchema>;
