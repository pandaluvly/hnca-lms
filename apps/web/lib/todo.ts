/**
 * "Việc cần làm tiếp theo" — Home (DR D8, Plan B Task 4; hạng "recording mới" đóng ở Plan C task 6).
 *
 * Hàm THUẦN — CÙNG kỷ luật `jit-engine.ts`: `now` là THAM SỐ, không đọc đồng hồ nội bộ. `now` phục vụ
 * hạng "buổi gần nhất" (`session_date > now`) VÀ hạng "recording mới" (cửa sổ 7 ngày, xem dưới) —
 * review remediation B-T4-rem (finding "Important"): phân hạng BA hạng bài tập (1–3) không dùng `now`
 * nữa, đọc thẳng `is_overdue` server trả (xem `lib/assignment-status.ts`) — server là nguồn sự thật
 * cho "quá hạn", không phải đồng hồ trình duyệt.
 *
 * NĂM HẠNG, ĐÚNG THỨ TỰ Behaviour Task 4 (`.ai/PLAN-web-hoc-vien-B-giao-dien.md:113`): **bài quá hạn
 * → bài hạn gần nhất → cần nộp lại → recording mới → buổi gần nhất**.
 *
 * **"Recording mới" (hạng 4) — ĐÃ ĐÓNG lỗ hổng hợp đồng ghi ở B-T4-rem/SPEC-web-ui §4.2.5 (Control
 * ruling "Blocking").** Lúc Task 4 chạy, R-03 (`sessionsResponseSchema`) không mang field nào báo
 * "buổi có recording mới" — field đó chỉ lộ ở R-40 (`GET /v1/me/cohort-sessions/:id`), MỘT buổi mỗi
 * lần gọi, dựng hạng này cần N+1 (phá chữ ký hàm thuần) hoặc sửa `apps/api/**` (ngoài Forbidden scope
 * Plan B). Plan C task 1–2 (D13) đã thêm `recording_set_at` vào R-03 thật (migration `016` +
 * `CohortsRepository`), Task 6 khai nó ở Zod (`cohortSessionSchema`, `lib/schemas.ts`) — hạng này giờ
 * dựng được thẳng từ `sessions` đã có, không N+1, không field mới ở engine này.
 *
 * `recording_set_at` là mốc STAFF DÁN LINK (D4/D13), KHÔNG phải mốc buổi kết thúc — một buổi kết
 * thúc lâu rồi nhưng staff MỚI dán link tuần này vẫn tính "mới". "Trong 7 ngày" = `now -
 * recording_set_at <= RECORDING_NEW_WINDOW_MS`, so `<=` (KHÔNG `<`) — biên đúng 7 ngày TRÒN vẫn
 * "mới" (test bảng `todo.spec.ts`: 6 ngày 23 giờ ⇒ trong cửa sổ, 7 ngày 1 phút ⇒ ngoài).
 *
 * Hạng 5 ("buổi gần nhất") — GIỮ NGUYÊN, không phải bị Task 6 thay thế: `DR-web-hoc-vien-v1.md §D8`
 * (quyết định ĐÃ DUYỆT khi hạng "recording mới" còn để trống) chốt "quá hạn → hạn gần nhất → buổi gần
 * nhất" làm hạng thứ tư TẠM THỜI; nay "recording mới" chiếm đúng vị trí Behaviour Task 4 gốc định
 * (hạng 4), "buổi gần nhất" lùi xuống hạng 5 — không ai rút lại quyết định D8 giữ nó, và bỏ nó đi là
 * đổi hành vi ngoài Behaviour Task 6 (chỉ nói "THÊM hạng", không nói "thay").
 *
 * "Buổi gần nhất" ở đây là buổi CHƯA bắt đầu gần nhất (`session_date > now`) — bị trùng với buổi mà
 * Dynamic Primary Card đang nói (`SPEC-web-ui §4.2.3`, "Không trùng thông tin với Dynamic Primary
 * Card") CHỈ KHI card đang ở trạng thái `next-session`/`class-starting` cho ĐÚNG buổi đó. Việc loại
 * trùng đó cần biết buổi nào Primary Card đang hiện (`resolveJitState`, một hàm khác, cần
 * `MyEnrollment` mà Direction không đưa vào chữ ký hàm này) — nên làm Ở TRANG GỌI
 * (`app/lop-cua-toi/[cohortId]/page.tsx`), CÙNG cách trang đó đã lọc `sessions` cho khối "Các buổi
 * sắp tới" (`s.id !== jit?.session?.id`), không làm trong engine này.
 */

import { computeAssignmentDisplayStatus } from "./assignment-status";
import type { CohortSession, MyAssignment } from "./schemas";

/** Năm hạng DUY NHẤT ĐƯỢC PHÉP. Dùng để canh runtime ở test bảng (`todo.spec.ts`), không chỉ dựa vào
 *  kiểu TypeScript — `TodoItemKind` DẪN XUẤT từ MẢNG này (một nguồn duy nhất), không khai hai lần
 *  song song. */
export const TODO_ITEM_KINDS = [
  "overdue",
  "due-soon",
  "needs-revision",
  "recording-new",
  "next-session",
] as const;
export type TodoItemKind = (typeof TODO_ITEM_KINDS)[number];

/**
 * D13/D8 — cửa sổ "recording mới": `recording_set_at` trong 7 ngày gần nhất, tính từ `now` (tham số
 * hàm, không đọc đồng hồ nội bộ). Hằng số MỘT NGUỒN — `resolveTodoItems` là chỗ DUY NHẤT so cửa sổ
 * này, không chép lại ở component.
 */
const RECORDING_NEW_WINDOW_DAYS = 7;
export const RECORDING_NEW_WINDOW_MS = RECORDING_NEW_WINDOW_DAYS * 24 * 60 * 60 * 1000;

export interface TodoItem {
  readonly kind: TodoItemKind;
  /** Khoá React ổn định — không dùng `assignment_id`/`session.id` trần vì hai nguồn có thể trùng số. */
  readonly key: string;
  /** Buổi mà dòng này dẫn tới — component dựng href `/lop-cua-toi/{cohortId}/buoi/{sessionId}`
   *  (cohortId không có ở đây, cùng lý do `SessionItem` nhận `cohortId` qua prop riêng: `CohortSession`
   *  của R-03 không mang cohort id, và `MyAssignment` của R-05 tuy CÓ `cohort_id` nhưng dùng CHUNG
   *  field `sessionId` cho cả hai nguồn giữ `TodoItem` một hình dạng, không phải hai). */
  readonly sessionId: number;
  readonly title: string;
  /** ISO — CÓ ở ba hạng bài tập, `null` ở hạng `next-session`/`recording-new`. */
  readonly deadline: string | null;
  /** ISO — `next-session` mang `session_date`; `recording-new` TÁI DÙNG field này để mang
   *  `recording_set_at` (cùng ý nghĩa hiển thị: "mốc thời gian của dòng này", không đáng thêm field
   *  thứ ba chỉ để đổi tên) — `null` ở ba hạng bài tập. */
  readonly sessionDate: string | null;
}

/** D13 — buổi có "recording mới" (trong cửa sổ 7 ngày). Không đọc đồng hồ nội bộ — `now` là tham số. */
function isRecordingNew(session: CohortSession, now: Date): boolean {
  if (session.recording_set_at === null) return false;
  const diffMs = now.getTime() - new Date(session.recording_set_at).getTime();
  return diffMs >= 0 && diffMs <= RECORDING_NEW_WINDOW_MS;
}

/** `deadline === null` xếp SAU CÙNG trong hạng của nó (không có mốc để nói "gần" hơn hạng khác). */
function deadlineOrder(a: MyAssignment): number {
  return a.deadline === null ? Number.POSITIVE_INFINITY : new Date(a.deadline).getTime();
}

/**
 * Sắp theo `deadline` TĂNG DẦN (gần nhất trước), tie-break bằng `assignment_id` — TẤT ĐỊNH cho ca
 * "hai bài cùng hạn" (Acceptance Task 4). Không sắp theo `session_date`/thứ tự `sessions` — đúng
 * Counterexample của Acceptance: "Sắp theo `session_date` thay vì `deadline`".
 */
function byDeadlineThenId(a: MyAssignment, b: MyAssignment): number {
  const diff = deadlineOrder(a) - deadlineOrder(b);
  return diff !== 0 ? diff : a.assignment_id - b.assignment_id;
}

/**
 * Sắp một danh sách bài tập theo ĐÚNG luật trên — dùng lại ở trang `/bai-tap` (liệt kê MỌI bài,
 * Behaviour Task 4) để một luật sắp KHÔNG có hai bản (engine Home + trang Bài tập).
 */
export function sortAssignmentsByDeadline(assignments: readonly MyAssignment[]): MyAssignment[] {
  return [...assignments].sort(byDeadlineThenId);
}

function assignmentTodoItem(kind: "overdue" | "due-soon" | "needs-revision", a: MyAssignment): TodoItem {
  return {
    kind,
    key: `${kind}:${a.assignment_id}`,
    sessionId: a.session_id,
    title: a.title,
    deadline: a.deadline,
    sessionDate: null,
  };
}

export function resolveTodoItems(
  assignments: readonly MyAssignment[],
  sessions: readonly CohortSession[],
  now: Date,
): TodoItem[] {
  const overdue: MyAssignment[] = [];
  const dueSoon: MyAssignment[] = [];
  const needsRevision: MyAssignment[] = [];

  for (const a of assignments) {
    // Đọc `is_overdue` do SERVER tính — KHÔNG so `deadline` với `now` ở đây nữa (review remediation
    // B-T4-rem, finding "Important": server là nguồn sự thật cho "quá hạn", đồng hồ client chỉ còn
    // dùng cho hạng "buổi gần nhất" bên dưới, xem docstring đầu file).
    const status = computeAssignmentDisplayStatus({
      latestStatus: a.latest_submission?.status ?? null,
      isOverdue: a.is_overdue,
    });
    if (status === "overdue") {
      overdue.push(a);
    } else if (status === "open") {
      // "Hạn gần nhất" chỉ nói được khi CÓ hạn — bài không hạn không có "gần" để xếp, và vẫn thấy
      // đủ ở trang Bài tập (không mất thông tin, chỉ không đáng một dòng nhắc trên Home).
      if (a.deadline !== null) dueSoon.push(a);
    } else if (status === "needs_revision") {
      needsRevision.push(a);
    }
    // `status === "submitted"` (đang chờ chấm) và `status === "passed"` (đã đạt) không có việc gì
    // để LÀM TIẾP — không thuộc bất kỳ hạng nào của khối này (Behaviour Task 4 chỉ liệt kê bốn hạng
    // ở trên, cả hai trạng thái này đều không nằm trong đó).
  }

  overdue.sort(byDeadlineThenId);
  dueSoon.sort(byDeadlineThenId);
  needsRevision.sort(byDeadlineThenId);

  // D13 — hạng 4 "recording mới": mọi buổi trong cửa sổ 7 ngày, MỚI NHẤT trước (đúng chữ "mới" của
  // hạng này — khác ba hạng bài tập trên sắp theo `deadline` TĂNG dần).
  const recordingNew = sessions
    .filter((s) => isRecordingNew(s, now))
    .sort((a, b) => new Date(b.recording_set_at as string).getTime() - new Date(a.recording_set_at as string).getTime());

  const items: TodoItem[] = [
    ...overdue.map((a) => assignmentTodoItem("overdue", a)),
    ...dueSoon.map((a) => assignmentTodoItem("due-soon", a)),
    ...needsRevision.map((a) => assignmentTodoItem("needs-revision", a)),
    ...recordingNew.map((s) => ({
      kind: "recording-new" as const,
      key: `recording-new:${s.id}`,
      sessionId: s.id,
      title: s.lesson.title,
      deadline: null,
      sessionDate: s.recording_set_at,
    })),
  ];

  const nextSession = sessions
    .filter((s) => new Date(s.session_date).getTime() > now.getTime())
    .sort((a, b) => new Date(a.session_date).getTime() - new Date(b.session_date).getTime())[0];

  if (nextSession !== undefined) {
    items.push({
      kind: "next-session",
      key: `next-session:${nextSession.id}`,
      sessionId: nextSession.id,
      title: nextSession.lesson.title,
      deadline: null,
      sessionDate: nextSession.session_date,
    });
  }

  return items;
}

/** Removes the exact assignment/session already promoted into Home's hero. */
export function withoutHeroTodo(
  items: readonly TodoItem[],
  hero: { readonly sessionId: number | null; readonly assignmentId: number | null },
): TodoItem[] {
  return items.filter(
    (item) =>
      item.sessionId !== hero.sessionId &&
      (hero.assignmentId === null || !item.key.endsWith(`:${hero.assignmentId}`)),
  );
}
