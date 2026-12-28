/** Utilities for self-paced cohort behavior. */

import type { CohortSession } from "./schemas";

export function isSelfPaced(cohort: { delivery_mode: string }): boolean {
  return cohort.delivery_mode === "self_paced";
}

/**
 * Bài tiếp theo là bài đã release đầu tiên theo `lesson.order_index` có `lesson_progress` chưa
 * `completed`. `null` chỉ có nghĩa là chưa có bài đã release để tiếp tục; kiểm tra hoàn tất lớp
 * phải đọc trạng thái của mọi bài.
 */
export function resolveNextLesson(
  sessions: readonly CohortSession[],
): CohortSession | null {
  return [...sessions]
    .sort((a, b) => a.lesson.order_index - b.lesson.order_index)
    .find((session) => session.is_released && session.lesson_progress.status !== "completed") ?? null;
}
