import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { formatSessionWhen } from "@/lib/format";
import { tieuDeBuoi } from "@/lib/staff-session";
import { sessionBadge, sessionBadgeAt } from "@/lib/status";
import type { StaffCohortSession } from "@/lib/schemas";

/**
 * Một buổi trong danh sách của trang lớp staff: Dòng buổi (`SPEC-giao-dien-phase1 §3.7`).
 *
 * Cả hàng là một `<a>` tới trang buổi (`href`, do màn lớp dựng theo khu `/giang-vien` hoặc `/quan-tri`): trái là
 * tên buổi + ngày giờ `formatSessionWhen`, phải là chip trạng thái + chevron, vùng chạm ≥ 44. Mọi công cụ của buổi
 * (phòng học, nhân sự, địa điểm, check-in, bài tập, ghi hình) nằm ở trang buổi (`StaffSessionPage`), không ở đây.
 *
 * Buổi thiếu nhân sự không có chip riêng: màn lớp gom thành một khối cảnh báo ở đầu thẻ
 * (`StaffSessionsScreen`, `cauThieuNhanSu`).
 *
 * `selfPaced` (bài của lớp tự học ở khu giảng viên): chỉ tên bài, không link — lớp tự học không có trang buổi.
 *
 * `now` là đồng hồ của màn; `null` (chưa mount) ⇒ chip chỉ theo `status`.
 */
export function StaffSessionItem({
  session,
  timeZone,
  href,
  selfPaced = false,
  now = null,
}: {
  session: StaffCohortSession;
  timeZone: string;
  href: string;
  selfPaced?: boolean;
  now?: Date | null;
}) {
  if (selfPaced) {
    return (
      <li className="border-b py-3 last:border-b-0">
        <p className="kieu-than-strong line-clamp-2 break-words">
          {tieuDeBuoi("Bài", session.lesson.order_index, session.lesson.title)}
        </p>
      </li>
    );
  }

  const badge =
    now === null
      ? sessionBadge({ status: session.status, isReleased: session.is_released })
      : sessionBadgeAt(
          { status: session.status, isReleased: session.is_released, startTime: session.session_date, endTime: session.end_time },
          now,
        );

  return (
    <li className="border-b last:border-b-0">
      <Link href={href} className="flex min-h-11 items-center justify-between gap-3 py-3">
        <div className="min-w-0">
          <p className="kieu-than-strong line-clamp-2 break-words">
            {tieuDeBuoi("Buổi", session.lesson.order_index, session.lesson.title)}
          </p>
          <p className="kieu-caption mt-1 tabular-nums text-text-tertiary">
            {formatSessionWhen(session.session_date, session.end_time, timeZone, now ?? new Date())}
          </p>
        </div>
        <span className="flex shrink-0 items-center gap-1">
          <Badge badge={badge} className="shrink-0" />
          <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        </span>
      </Link>
    </li>
  );
}
