import { z } from "zod";

/**
 * Body của `PUT /v1/cohort-sessions/:id/location` (DR-web-hoc-vien-v1 D16,
 * PLAN-web-hoc-vien-F-offline Task 1; sửa remediation — Control ruling, review độc lập
 * CHANGES_REQUESTED trên `56b070e`: bản đầu bắt ba field non-empty vô điều kiện, không có đường
 * nào "xoá địa điểm" khi buổi chuyển hẳn sang online — không khớp D16 "đổi được").
 *
 * Zod ở đây CHỈ kiểm KIỂU/độ dài (mọi field bắt buộc hiện diện, `string | null`, `.strict()`) —
 * KHÔNG kiểm "đúng MỘT trong hai hình" (set/clear) hay định dạng `map_url` ở đây. Hai việc đó dồn
 * hết về SERVICE (`CohortsService.setSessionLocation` → `normalizeSessionLocationInput`,
 * `cohorts.types.ts`) vì hai lý do: (1) một nguồn sự thật duy nhất cho luật nghiệp vụ, không lặp
 * lại ở cả Zod lẫn Service rồi lệch nhau; (2) testable bằng integration gọi THẲNG service (không
 * qua HTTP/Zod pipe) — cùng lý do `set-recording.dto.ts` để `extractYoutubeVideoId` ở Service.
 *
 * `.nullable()` (không `.nullish()`): key PHẢI hiện diện trong body — thiếu hẳn một key là lỗi
 * hình dạng khác "cố ý truyền null", và client cần phân biệt hai ca đó khi debug request của
 * chính họ.
 */
export const setSessionLocationBodySchema = z
  .object({
    name: z.string().trim().max(200).nullable(),
    address: z.string().trim().max(500).nullable(),
    map_url: z.string().trim().max(2000).nullable(),
  })
  .strict();

export type SetSessionLocationBody = z.infer<typeof setSessionLocationBodySchema>;
