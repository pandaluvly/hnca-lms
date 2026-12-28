import { z } from "zod";
import { positiveIdString } from "../../../common/utils/pg-bigint-id";

/** Trạng thái quản trị được đặt tay. `unknown` chỉ là kết quả của "Trả về theo Zoom", không đặt trực tiếp. */
export const OVERRIDE_ATTENDANCE_STATUSES = ["present", "late", "absent", "excused"] as const;
export type OverrideAttendanceStatus = (typeof OVERRIDE_ATTENDANCE_STATUSES)[number];

export const OVERRIDE_REASON_MAX_LENGTH = 500;

/** Path params của `PUT /v1/cohort-sessions/:id/attendance/:enrollmentId`. */
export const attendanceOverrideParamSchema = z
  .object({
    id: positiveIdString("id must be a positive integer"),
    enrollmentId: positiveIdString("enrollmentId must be a positive integer"),
  })
  .strict();
export type AttendanceOverrideParam = z.infer<typeof attendanceOverrideParamSchema>;

/**
 * Body của `PUT /v1/cohort-sessions/:id/attendance/:enrollmentId`: đặt trạng thái kèm lý do, hoặc `tra_ve_zoom` (đưa buổi về
 * tính lại; dòng sửa tay thì trả về cho Zoom). Hai hình loại trừ nhau (mỗi hình `.strict()`), nên gửi cả `status` lẫn `tra_ve_zoom` là `400`.
 */
export const attendanceOverrideBodySchema = z.union([
  z
    .object({
      status: z.enum(OVERRIDE_ATTENDANCE_STATUSES),
      ly_do: z.string().trim().min(1).max(OVERRIDE_REASON_MAX_LENGTH),
    })
    .strict(),
  z.object({ tra_ve_zoom: z.literal(true) }).strict(),
]);
export type AttendanceOverrideBody = z.infer<typeof attendanceOverrideBodySchema>;
