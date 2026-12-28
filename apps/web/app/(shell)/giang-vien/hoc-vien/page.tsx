"use client";

import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState, ErrorState, ForbiddenState, LoadingState, ReadyMain } from "@/components/ui/states";
import { StaffCohortStudentsScreen } from "@/components/staff/StaffCohortStudentsScreen";
import { getStaffCohortProgress, getStaffCohorts } from "@/lib/api";
import { FORBIDDEN_STAFF_DANH_SACH } from "@/lib/messages";
import { useAsync } from "@/lib/use-async";
import { KHUNG_HEP } from "@/lib/page-width";

/** Số học viên chưa nộp bài của lớp (R-22). Tải riêng từng lớp: lỗi hay đang tải thì dòng này vắng, không ảnh hưởng dòng khác. */
function SoChuaNop({ cohortId }: { cohortId: string }) {
  const state = useAsync(`staff-student-directory-missing:${cohortId}`, () => getStaffCohortProgress(cohortId));
  if (state.status !== "ready") return null;
  return <span className="kieu-caption mt-0.5 block font-normal tabular-nums text-text-tertiary">{state.data.students_missing_count} học viên chưa nộp</span>;
}

export default function HocVienPage() {
  const state = useAsync("staff-student-directory", getStaffCohorts);
  if (state.status === "loading") return <main className={`${KHUNG_HEP} py-4`}><LoadingState /></main>;
  if (state.status === "error") return <main className={`${KHUNG_HEP} py-4`}>{state.forbidden ? <ForbiddenState message={FORBIDDEN_STAFF_DANH_SACH} /> : <ErrorState message="Không tải được danh sách lớp. Vui lòng thử lại." onRetry={state.reload} />}</main>;
  if (state.data.length === 1) return <StaffCohortStudentsScreen cohortId={state.data[0]!.id} cohortLabel={`${state.data[0]!.code} · ${state.data[0]!.title}`} />;

  return <ReadyMain className={`${KHUNG_HEP} flex flex-col gap-5 py-4 pb-10`}>
    <PageHeader title="Học viên" subtitle={state.data.length === 0 ? undefined : "Chọn lớp để xem học viên và bài chưa nộp."} />
    {state.data.length === 0 ? <Card as="section" className="p-5"><EmptyState title="Anh/chị chưa được phân công lớp nào." /></Card> : <Card as="section"><ul className="m-0 list-none p-0">{state.data.map((cohort) => <li key={cohort.id} className="border-b last:border-b-0"><Link href={`/giang-vien/${encodeURIComponent(cohort.id)}/hoc-vien`} className="kieu-than-strong flex min-h-11 items-center justify-between gap-3 px-5 py-3 text-foreground"><span className="min-w-0 break-words">{cohort.code} · {cohort.title}<SoChuaNop cohortId={cohort.id} /></span><ChevronRight aria-hidden="true" className="size-5 shrink-0 text-text-tertiary" /></Link></li>)}</ul></Card>}
  </ReadyMain>;
}
