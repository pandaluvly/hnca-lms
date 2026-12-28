"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronRight } from "lucide-react";
import { InlineAlert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState, ErrorState, LoadingState, ReadyMain } from "@/components/ui/states";
import { ApiError } from "@/lib/api";
import { formatFullDate, formatTime } from "@/lib/format";
import { getQueueItemsForCohort, getStaffSubmissionQueue, sortQueueItems, type QueueItem, type StaffSubmissionQueueData } from "@/lib/staff-submission-queue";
import { useAsync } from "@/lib/use-async";
import { KHUNG_MOT_COT } from "@/lib/page-width";

export function StaffSubmissionQueue() {
  const router = useRouter();
  const state = useAsync<StaffSubmissionQueueData>("staff-submission-queue", getStaffSubmissionQueue);
  const [recoveredItems, setRecoveredItems] = useState<readonly QueueItem[]>([]);
  const [recoveredCohortIds, setRecoveredCohortIds] = useState<readonly string[]>([]);
  const [retryingCohortIds, setRetryingCohortIds] = useState<readonly string[]>([]);

  useEffect(() => {
    if (state.status === "error" && state.unauthorized) router.replace("/dang-nhap");
  }, [router, state]);

  if (state.status === "loading") return <main className={`${KHUNG_MOT_COT} py-4`}><LoadingState /></main>;
  if (state.status === "error") return <main className={`${KHUNG_MOT_COT} py-4`}><ErrorState message="Không tải được bài cần chấm. Vui lòng thử lại." onRetry={state.reload} /></main>;

  const { items, failedCohorts } = state.data;
  const recoveredIds = new Set(recoveredCohortIds);
  const visibleItems = sortQueueItems([...items, ...recoveredItems]);
  const unresolvedFailedCohorts = failedCohorts.filter((cohort) => !recoveredIds.has(cohort.id));

  async function retryCohort(cohort: (typeof failedCohorts)[number]) {
    setRetryingCohortIds((ids) => [...ids, cohort.id]);
    try {
      const nextItems = await getQueueItemsForCohort(cohort);
      setRecoveredItems((current) => [...current.filter((item) => item.cohort.id !== cohort.id), ...nextItems]);
      setRecoveredCohortIds((ids) => [...ids, cohort.id]);
    } catch (error) {
      if (error instanceof ApiError && error.kind === "unauthorized") router.replace("/dang-nhap");
    } finally {
      setRetryingCohortIds((ids) => ids.filter((id) => id !== cohort.id));
    }
  }

  return (
    <ReadyMain className={`${KHUNG_MOT_COT} flex flex-col gap-5 py-4 pb-10`}>
      <PageHeader eyebrow="Giảng viên" title="Bài cần chấm" />
      {unresolvedFailedCohorts.map((cohort) => <InlineAlert key={cohort.id} tone="danger"><p>Không tải được bài cần chấm của lớp {cohort.code}.</p><Button size="sm" variant="secondary" className="mt-2" onClick={() => void retryCohort(cohort)} loading={retryingCohortIds.includes(cohort.id)} loadingText="Đang tải…">{`Thử lại lớp ${cohort.code}`}</Button></InlineAlert>)}
      {visibleItems.length === 0 ? (
        <Card as="section" className="p-5">
          <EmptyState title="Không có bài nào cần chấm." description="Các bài học viên nộp sẽ hiện ở đây." />
        </Card>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-5 p-0">
          {visibleItems.map(({ cohort, submission }) => (
            <li key={submission.id}>
              <Card>
                <Link href={`/giang-vien/bai-nop/${encodeURIComponent(submission.id)}`} className="flex min-h-11 items-center justify-between gap-3 rounded-[var(--radius-lg)] p-5 focus-visible:ring-2 focus-visible:ring-ring">
                  <div className="min-w-0 flex-1">
                    <p className="kieu-than-strong text-foreground">{submission.student.ho_ten}</p>
                    <p className="kieu-body-admin mt-1 text-muted-foreground">{submission.assignment.title} · {cohort.code} · {cohort.title}</p>
                    <p className="kieu-body-admin mt-1 text-muted-foreground">Nộp lúc {formatTime(submission.submitted_at, cohort.timezone)}, {formatFullDate(submission.submitted_at, cohort.timezone)}</p>
                    {submission.is_late ? <Badge badge={{ label: "Nộp muộn", tone: "warning" }} className="mt-2" /> : null}
                  </div>
                  <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-text-tertiary" />
                </Link>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </ReadyMain>
  );
}
