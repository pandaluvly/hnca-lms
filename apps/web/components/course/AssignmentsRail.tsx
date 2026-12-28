"use client";

import { useContext } from "react";
import Link from "next/link";
import { AssistantPanel } from "@/components/assistant/AssistantPanel";
import { assignmentGroupOf } from "@/components/course/MyAssignmentList";
import { SectionCard } from "@/components/ui/section-card";
import { EmptyState } from "@/components/ui/states";
import { cachGoiTuMe } from "@/lib/cach-goi";
import { formatFullDate, formatTime } from "@/lib/format";
import { ShellSessionContext } from "@/lib/shell-session";
import { sortAssignmentsByDeadline } from "@/lib/todo";
import type { MyAssignment, MyEnrollment } from "@/lib/schemas";

const UPCOMING_LIMIT = 3;

/**
 * Bài còn phải làm (Cần làm / Cần nộp lại) có hạn nộp còn ở phía trước `now`, sắp theo hạn, tối đa
 * `UPCOMING_LIMIT`. Bài hạn đã qua không vào khung, kể cả bài Cần nộp lại (server không bật
 * `is_overdue` cho bài đã nộp ít nhất một lần, nên phải so `deadline` với đồng hồ client). Bài chưa nộp
 * mà qua hạn đã mang nhãn đỏ ở danh sách chính.
 */
export function upcomingDeadlines(assignments: readonly MyAssignment[], now: Date): MyAssignment[] {
  const nowMs = now.getTime();
  return sortAssignmentsByDeadline(assignments)
    .filter((a) => {
      const group = assignmentGroupOf(a);
      return (
        (group === "todo" || group === "needs_revision") &&
        a.deadline !== null &&
        !a.is_overdue &&
        new Date(a.deadline).getTime() > nowMs
      );
    })
    .slice(0, UPCOMING_LIMIT);
}

/**
 * Cột phụ trang Bài tập, chỉ hiện trên desktop (`lg`): tiến độ khoá, hạn nộp sắp tới, Bé Thông.
 * "Sắp tới" so với đồng hồ client lúc render; trang chỉ render cột này sau khi tải bài tập ở client,
 * nên không có bản SSR nào để lệch hydration.
 */
export function AssignmentsRail({
  enrollment,
  assignments,
}: {
  enrollment: MyEnrollment;
  assignments: readonly MyAssignment[];
}) {
  const cachGoi = cachGoiTuMe(useContext(ShellSessionContext)?.me ?? null);
  const { cohort, progress } = enrollment;
  const unit = cohort.delivery_mode === "self_paced" ? "bài học" : "buổi";
  const upcoming = upcomingDeadlines(assignments, new Date());

  return (
    <aside aria-label="Cột phụ" data-testid="bai-tap-rail" className="hidden lg:flex lg:flex-col lg:gap-5">
      <SectionCard title="Tiến độ khoá học">
        <p className="tabular-nums kieu-body-admin">
          Đã học {progress.lessons_completed}/{progress.lessons_total} {unit}
        </p>
        <p className="mt-1 tabular-nums kieu-body-admin text-muted-foreground">
          Đạt {progress.assignments_passed}/{progress.assignments_total} bài tập
        </p>
      </SectionCard>
      <SectionCard title="Hạn nộp sắp tới">
        {upcoming.length === 0 ? (
          <EmptyState title="Không có hạn nộp nào sắp tới." />
        ) : (
          <ul className="list-none p-0">
            {upcoming.map((a) => (
              <li key={a.assignment_id} className="border-b py-2 last:border-b-0">
                <Link
                  href={`/lop-cua-toi/${cohort.id}/bai-tap/${a.assignment_id}`}
                  className="-mx-2 block rounded-[var(--radius)] px-2 py-1 hover:bg-primary-fill"
                >
                  <span className="block truncate kieu-body-admin font-medium">{a.title}</span>
                  {a.deadline !== null ? (
                    <span className="mt-0.5 block tabular-nums kieu-caption text-text-tertiary">
                      {formatTime(a.deadline, cohort.timezone)} · {formatFullDate(a.deadline, cohort.timezone)}
                    </span>
                  ) : null}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>
      <div className="h-[32rem]">
        <AssistantPanel quickActions={[]} cachGoi={cachGoi} />
      </div>
    </aside>
  );
}
