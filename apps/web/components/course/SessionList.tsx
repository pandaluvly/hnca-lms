import { EmptyState } from "@/components/ui/states";
import { SessionItem } from "./SessionItem";
import type { CohortSession } from "@/lib/schemas";
import type { StatusBadge } from "@/lib/status";

/** Chip của buổi mà thẻ "việc tiếp theo" đang nói tới, trong lịch desktop. */
const BUOI_TIEP_THEO: StatusBadge = { label: "Buổi tiếp theo", tone: "primary" };

/**
 * `cohortId` mới ở Task 2 — chuyển thẳng xuống `SessionItem` để dựng link chi tiết buổi.
 *
 * `hideSchedule` mới ở D15 (Plan C task 6) — lớp `self_paced`: TUỲ CHỌN, mặc định `false` (giữ
 * NGUYÊN hành vi lớp `live`), chuyển thẳng xuống `SessionItem`.
 */
export function SessionList({
  sessions,
  timeZone,
  cohortId,
  hideSchedule = false,
  finished = false,
  maxOnMobile,
  emptyText = "Chưa có buổi học nào trong lớp này.",
  now,
  nextSessionId,
}: {
  sessions: readonly CohortSession[];
  timeZone: string;
  cohortId: number;
  hideSchedule?: boolean;
  /** Mọi buổi trong danh sách đã kết thúc — chuyển xuống `SessionItem`. */
  finished?: boolean;
  /** Keep later rows on desktop while hiding them on narrow Home layouts. */
  maxOnMobile?: number;
  emptyText?: string;
  /** Chuyển xuống `SessionItem`. */
  now?: Date;
  /** Buổi mang chip "Buổi tiếp theo" thay chip trạng thái. */
  nextSessionId?: number;
}) {
  if (sessions.length === 0) {
    return <EmptyState title={emptyText} />;
  }
  return (
    <ul className="list-none p-0">
      {sessions.map((s, index) => (
        <SessionItem
          key={s.id}
          session={s}
          timeZone={timeZone}
          cohortId={cohortId}
          hideSchedule={hideSchedule}
          finished={finished}
          now={now}
          badge={s.id === nextSessionId ? BUOI_TIEP_THEO : undefined}
          className={maxOnMobile !== undefined && index >= maxOnMobile ? "hidden lg:list-item" : undefined}
        />
      ))}
    </ul>
  );
}
