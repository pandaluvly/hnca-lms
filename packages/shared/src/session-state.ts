// Trạng thái buổi học và lớp suy ra từ thời gian thật, dùng chung cho `apps/api` (tính lúc đọc từ DB) và
// `apps/web` (tính lại theo đồng hồ của màn). Không có tiến trình nào đổi `cohort_sessions.status` hay
// `cohorts.status` khi buổi diễn ra / kết thúc, nên hai cột đó đứng yên ở `scheduled` / `enrollment_open`; đọc
// thẳng chúng cho ra buổi đã dạy xong mà vẫn "Sắp diễn ra". Hàm ở đây chỉ nhận cờ thời gian đã tính sẵn để cùng
// một công thức chạy được với đồng hồ của database lẫn đồng hồ của trình duyệt.

/** Cờ thời gian của một buổi: `started` = đã tới giờ bắt đầu, `ended` = đã qua giờ kết thúc. */
export interface SessionTimeFlags {
  readonly started: boolean;
  readonly ended: boolean;
}

/**
 * Trạng thái hiển thị của một buổi, cùng bảng giá trị với cột `cohort_sessions.status`
 * (`scheduled | live | completed | cancelled`).
 *
 * - `cancelled` và `completed` đã ghi trong cột thì giữ nguyên.
 * - `scheduled` / `live` cộng với cờ thời gian: đã kết thúc ⇒ `completed`; đã bắt đầu ⇒ `live`.
 * - Giá trị lạ trả nguyên văn, không đoán.
 */
export function effectiveSessionStatus(status: string, flags: SessionTimeFlags): string {
  if (status !== "scheduled" && status !== "live") return status;
  if (flags.ended) return "completed";
  if (flags.started) return "live";
  return status;
}

/** Cờ thời gian của một buổi theo đồng hồ `now` (đồng hồ của DB hoặc của màn): chỉ xét `sessionDate` và `endTime`. */
export function sessionTimeFlags(
  session: { readonly sessionDate: Date | string; readonly endTime: Date | string },
  now: Date,
): SessionTimeFlags {
  const t = now.getTime();
  const ended = t >= new Date(session.endTime).getTime();
  return { started: ended || t >= new Date(session.sessionDate).getTime(), ended };
}

/**
 * Định nghĩa DUY NHẤT của "buổi đã kết thúc" cho mọi màn học viên: không huỷ VÀ đã qua `endTime`
 * (`session_date + duration_minutes`). `actual_ended_at` không tham gia: cột đó ghi mỗi lượt Zoom `meeting.ended`, kể
 * cả lúc giảng viên vào thử trước giờ hay rớt mạng rồi mở lại phòng, nên không nói buổi đã hết.
 */
export function sessionHasEnded(session: { readonly status: string; readonly endTime: Date | string }, now: Date): boolean {
  if (session.status === "cancelled") return false;
  return now.getTime() >= new Date(session.endTime).getTime();
}

/** Số buổi (không tính buổi đã huỷ) của một lớp, chia theo thời gian thật. `ended` ⊆ `started` ⊆ `total`. */
export interface CohortSessionCounts {
  readonly total: number;
  readonly started: number;
  readonly ended: number;
}

/**
 * Trạng thái hiển thị của lớp. `enrollment_open` / `upcoming` mà đã có buổi bắt đầu ⇒ `in_progress`; mọi buổi
 * (không huỷ) đã kết thúc ⇒ `completed`. `draft`, `completed`, `archived` và giá trị lạ giữ nguyên; lớp chưa có buổi
 * nào giữ nguyên cột.
 */
export function effectiveCohortStatus(status: string, counts: CohortSessionCounts): string {
  if (status !== "enrollment_open" && status !== "upcoming" && status !== "in_progress") return status;
  if (counts.total > 0 && counts.ended >= counts.total) return "completed";
  if (status !== "in_progress" && counts.started > 0) return "in_progress";
  return status;
}
