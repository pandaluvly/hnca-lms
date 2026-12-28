/**
 * `status` DẪN XUẤT của một bài tập (R-05 `GET /v1/me/assignments`, DR-web-hoc-vien-v1 D6) — 5 giá
 * trị, kết hợp `is_overdue` + `latest_submission.status` mà SERVER đã trả.
 *
 * ⚠️ NGUỒN SỰ THẬT LÀ SERVER — review remediation B-T4-rem (finding "Important"). Bản đầu của file
 * này tự tính lại "quá hạn" bằng `now > deadline` Ở CLIENT, đọc đồng hồ TRÌNH DUYỆT truyền qua tham
 * số. Sai CÙNG kiểu mà `jit-engine.ts::canJoin` đã tránh: quyền/trạng thái nghiệp vụ phải đến từ
 * server, đồng hồ client CHỈ được chọn HÌNH DẠNG hiển thị, không được tự QUYẾT ĐỊNH trạng thái.
 *
 * Hai lỗi thật của cách cũ:
 * 1. `is_overdue` server trả ĐÃ đúng ngay trong response R-05 — tự tính lại là một BẢN SAO THỨ HAI
 *    của `computeAssignmentStatus` (server, `assignment-status.util.ts`). Hai bản có thể LỆCH nhau
 *    nếu một bên sửa luật mà bên kia quên — và đồng hồ máy người dùng có thể sai/lệch múi giờ, một
 *    biến số mà server không có.
 * 2. Nơi gọi hàm này (`MyAssignmentList`, trang `/bai-tap`) đọc `now` MỘT LẦN lúc tải trang. Qua khỏi
 *    deadline mà không tải lại trang thì UI vẫn hiện trạng thái CŨ — đúng cái bẫy "đông cứng" mà bản
 *    đầu định tránh (comment cũ ở đây từng nói "is_overdue đông cứng theo đồng hồ SERVER"), chỉ khác
 *    là đông cứng theo đồng hồ CLIENT thay vì server, không khá hơn.
 *
 * Vì vậy hàm này KHÔNG nhận `deadline`/`now` nữa — chỉ nhận `isOverdue` (đã tính sẵn ở server) +
 * `latestStatus`. "Đông cứng cho tới lần tải lại kế" giờ là hành vi CHUNG với mọi field khác của R-05
 * (`deadline`, `attempts_remaining`, …) — không còn là vấn đề RIÊNG của trạng thái quá hạn, và đúng
 * đúng triết lý "F5/reload để lấy sự thật mới" mà cả app đã dùng cho `is_released`/`canJoin`.
 */

export type AssignmentDisplayStatus = "open" | "submitted" | "passed" | "needs_revision" | "overdue";

export interface AssignmentStatusInput {
  /** `latest_submission.status` của R-05 — `null` khi chưa nộp lần nào. */
  readonly latestStatus: string | null;
  /** `is_overdue` của R-05 — ĐÃ tính sẵn ở SERVER. KHÔNG tự so `now > deadline` ở client nữa. */
  readonly isOverdue: boolean;
}

/**
 * Thứ tự ưu tiên — CÙNG thứ tự `computeAssignmentStatus` server, chỉ khác Ở CHỖ ĐỌC: đọc thẳng
 * `isOverdue` thay vì tự so ngày:
 *
 *  1. `latestStatus === "passed"` -> `"passed"`.
 *  2. `latestStatus === "submitted"` -> `"submitted"` — bất kể hạn (nộp muộn đã có `is_late` riêng).
 *  3. `latestStatus === "needs_revision"` -> `"needs_revision"` — bất kể hạn.
 *  4. `isOverdue` -> `"overdue"` (server chỉ bật cờ này cho bài chưa nộp lần nào mà đã qua hạn).
 *  5. còn lại -> `"open"`.
 *
 * Trạng thái của bài đã nộp lấy từ `latestStatus` trước, nên danh sách bài tập và trang chi tiết
 * (đọc `latest_submission.status`) luôn nói cùng một trạng thái.
 */
export function computeAssignmentDisplayStatus(input: AssignmentStatusInput): AssignmentDisplayStatus {
  const { latestStatus, isOverdue } = input;
  if (latestStatus === "passed") return "passed";
  if (latestStatus === "submitted") return "submitted";
  if (latestStatus === "needs_revision") return "needs_revision";
  if (isOverdue) return "overdue";
  return "open";
}
