import Link from "next/link";
import { ArrowRight, Check, Circle } from "lucide-react";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/states";
import { resolveNextLesson } from "@/lib/delivery-mode";
import { cn } from "@/lib/utils";
import type { CohortSession } from "@/lib/schemas";

export type LessonState = "done" | "in_progress" | "todo";

/**
 * Trạng thái từng bài của khoá tự học lấy từ read-model tiến độ THẬT theo từng bài.
 */
function lessonStates(
  sessions: readonly CohortSession[],
): { readonly session: CohortSession; readonly state: LessonState }[] {
  return [...sessions]
    .sort((a, b) => a.lesson.order_index - b.lesson.order_index)
    .map((session) => ({
      session,
      state: session.lesson_progress.status === "completed"
        ? "done"
        : session.lesson_progress.status === "in_progress" ? "in_progress" : "todo",
    }));
}

const ICON = { done: Check, in_progress: ArrowRight, todo: Circle } as const;
const LABEL = { done: "Đã hoàn thành", in_progress: "Đang học", todo: "Chưa học" } as const;

/** Nội dung khoá tự học dạng danh sách trạng thái ✓ / → / ○ (brief §14). Không card hoá từng hàng. */
export function LessonStatusList({
  sessions,
  cohortId,
}: {
  sessions: readonly CohortSession[];
  cohortId: number;
}) {
  if (sessions.length === 0) {
    return (
      <div className="px-5 pb-5">
        <EmptyState title="Chưa có bài học nào trong lớp này." />
      </div>
    );
  }
  const nextLessonId = resolveNextLesson(sessions)?.id;
  return (
    <ol className="list-none divide-y p-0">
      {lessonStates(sessions).map(({ session, state }, index) => {
        const Icon = ICON[state];
        const href = `/lop-cua-toi/${cohortId}/buoi/${session.id}`;
        return (
          <li
            key={session.id}
            data-state={state}
            className={cn("flex items-center gap-3 px-4", session.id === nextLessonId && "border-l-4 border-l-primary bg-primary-fill")}
          >
            <Link href={href} className="flex min-h-11 min-w-0 flex-1 items-center gap-3 py-2.5">
              <Icon
                className={cn("size-4 shrink-0", state === "todo" ? "text-muted-foreground" : "text-primary")}
                aria-hidden="true"
              />
              <span className="w-6 shrink-0 tabular-nums kieu-caption text-text-tertiary">{String(index + 1).padStart(2, "0")}</span>
              <span className="min-w-0">
                <span className="block truncate kieu-than font-medium">{session.lesson.title}</span>
                <span className={cn("block kieu-caption", session.id === nextLessonId ? "font-semibold text-primary" : "text-muted-foreground")}>
                  {LABEL[state]}
                </span>
              </span>
            </Link>
            {session.id === nextLessonId ? (
              <ButtonLink href={href} size="sm" className="shrink-0">
                Tiếp tục
              </ButtonLink>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}
