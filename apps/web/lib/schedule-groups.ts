import type { CohortSession } from "@/lib/schemas";

/** Số buổi SẮP TỚI hiện mặc định trên trang Lịch học (brief §15). */
export const UPCOMING_VISIBLE = 3;

export type ScheduleGroups = {
  readonly next: CohortSession | null;
  readonly upcoming: readonly CohortSession[];
  readonly past: readonly CohortSession[];
};

/**
 * Chia lịch lớp `live` thành TIẾP THEO / SẮP TỚI / ĐÃ HỌC (brief §15). Một buổi đã qua khi
 * `end_time <= now` (cùng luật Home). TIẾP THEO là buổi chưa qua sớm nhất mà không bị huỷ; các buổi
 * chưa qua còn lại vào SẮP TỚI. Giữ thứ tự server trả (đã theo lịch).
 */
export function groupLiveSchedule(sessions: readonly CohortSession[], now: Date): ScheduleGroups {
  const nowMs = now.getTime();
  const past = sessions.filter((s) => new Date(s.end_time).getTime() <= nowMs);
  const future = sessions.filter((s) => new Date(s.end_time).getTime() > nowMs);
  const next = future.find((s) => s.status !== "cancelled") ?? null;
  return { next, upcoming: future.filter((s) => s !== next), past };
}
