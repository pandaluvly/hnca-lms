import { z } from "zod";

/**
 * Body của `POST /v1/cohort-sessions/:id/recording` (DR-web-hoc-vien-v1 D3/A-1, D4).
 *
 * Chỉ nhận `url` thô — hình dạng link (`youtu.be/<id>`, `watch?v=<id>`, `/live/<id>`) và việc
 * tách video id 11 ký tự là logic nghiệp vụ (`extractYoutubeVideoId`, `cohorts.types.ts`), không
 * phải việc của Zod ở đây. Giới hạn 2000 ký tự cùng cỡ với `meetingUrl` của lệnh 6
 * (`create-cohort-sessions.dto.ts`) — link YouTube thật không bao giờ dài tới đó, chặn payload
 * rác ở cửa rẻ hơn để nó rơi xuống service.
 */
export const setSessionRecordingBodySchema = z
  .object({
    url: z.string().trim().min(1).max(2000),
  })
  .strict();

export type SetSessionRecordingBody = z.infer<
  typeof setSessionRecordingBodySchema
>;
