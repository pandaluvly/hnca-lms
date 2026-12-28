import type { SubmissionStatus } from "./submission.types";

/**
 * R-05 `status` — 5 giá trị freeze ở `SPEC-web §8b.4` (`GET /v1/me/assignments`, DR-web-hoc-vien-v1
 * D6): `open | submitted | passed | needs_revision | overdue`. KHÔNG phải cột DB — dẫn xuất từ
 * `latest_submission.status` + `deadline` so với `now`. Đây là nguồn DUY NHẤT của luật này: R-05
 * (`getMyAssignments`) và Bot API-BOT-11 (`getOpenAssignments`) cùng gọi hàm này, và `is_overdue`
 * ở cả hai route bằng đúng `status === "overdue"`.
 */
export const ASSIGNMENT_STATUS_VALUES = [
  "open",
  "submitted",
  "passed",
  "needs_revision",
  "overdue",
] as const;
export type AssignmentStatusFilter = (typeof ASSIGNMENT_STATUS_VALUES)[number];

export interface ComputeAssignmentStatusInput {
  latestStatus: SubmissionStatus | null;
  deadline: Date | null;
  now: Date;
}

/**
 * Hàm THUẦN — `now` là tham số, không phải `new Date()` nội bộ (test bảng được). Thứ tự ưu tiên:
 *
 *  1. `latestStatus === "passed"` -> `"passed"`.
 *  2. `latestStatus === "submitted"` -> `"submitted"` — bất kể hạn: bài đã nộp đang chờ chấm, nộp
 *     muộn hay không đã có `is_late` riêng của lần nộp.
 *  3. `latestStatus === "needs_revision"` -> `"needs_revision"` — bất kể hạn.
 *  4. chưa nộp lần nào (`latestStatus === null`) và `deadline !== null && now > deadline` ->
 *     `"overdue"`.
 *  5. còn lại -> `"open"`.
 *
 * Chỉ bài CHƯA NỘP LẦN NÀO mới có thể `overdue`. So sánh `now > deadline` dùng `>` NGHIÊM NGẶT —
 * `deadline === now` KHÔNG overdue.
 */
export function computeAssignmentStatus(
  input: ComputeAssignmentStatusInput,
): AssignmentStatusFilter {
  const { latestStatus, deadline, now } = input;
  if (latestStatus === "passed") return "passed";
  if (latestStatus === "submitted") return "submitted";
  if (latestStatus === "needs_revision") return "needs_revision";
  if (latestStatus === null && deadline !== null && now > deadline) return "overdue";
  return "open";
}
