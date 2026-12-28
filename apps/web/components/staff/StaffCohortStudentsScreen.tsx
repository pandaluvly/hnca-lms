"use client";

import { useState } from "react";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { SectionCard } from "@/components/ui/section-card";
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from "@/components/ui/table";
import { EmptyState, ErrorState, ForbiddenState, LoadingState, ReadyMain } from "@/components/ui/states";
import { completeManualLessonProgress, getStaffCohortProgress, getStaffCohorts } from "@/lib/api";
import { formatFullDate, formatTime, GIO_VIET_NAM } from "@/lib/format";
import { FORBIDDEN_GIANG_VIEN } from "@/lib/messages";
import type { StaffCohortProgress } from "@/lib/schemas";
import { useAsync } from "@/lib/use-async";
import { KHUNG_RONG } from "@/lib/page-width";

/** "23:59 · Thứ Tư, 28/10/2026" theo giờ Việt Nam; chuỗi không phải thời điểm hợp lệ giữ nguyên. */
function formatHan(deadline: string): string {
  if (Number.isNaN(Date.parse(deadline))) return deadline;
  return `${formatTime(deadline, GIO_VIET_NAM)} · ${formatFullDate(deadline, GIO_VIET_NAM)}`;
}

function missingAssignments(progress: StaffCohortProgress, userId: string) {
  return progress.assignments.filter((assignment) => assignment.missing.some((student) => student.user_id === userId));
}

function MissingAssignments({ progress, userId }: { progress: StaffCohortProgress; userId: string }) {
  const assignments = missingAssignments(progress, userId);
  if (assignments.length === 0) return <span className="text-muted-foreground">Đã nộp đủ bài.</span>;
  return <ul className="mt-1 space-y-1 text-muted-foreground">{assignments.map((assignment) => <li key={assignment.assignment_id}>
    {assignment.title}{assignment.deadline !== null ? <> · Hạn: {formatHan(assignment.deadline)}</> : null}{assignment.is_overdue ? " · Quá hạn" : null}
  </li>)}</ul>;
}

/** `cohortLabel` có sẵn (trang chọn lớp đã tải danh sách lớp) thì không tải lại danh sách lớp. */
export function StaffCohortStudentsScreen({ cohortId, cohortLabel }: { cohortId: string; cohortLabel?: string }) {
  const [pendingManualCompletion, setPendingManualCompletion] = useState<string | null>(null);
  const [manualCompletionError, setManualCompletionError] = useState(false);
  const state = useAsync(`staff-students:${cohortId}`, async () => {
    const [progress, cohorts] = await Promise.all([
      getStaffCohortProgress(cohortId),
      // Tên lớp chỉ là dòng phụ dưới tiêu đề: không tải được thì trang vẫn hiện, chỉ thiếu tên lớp.
      cohortLabel !== undefined ? Promise.resolve(null) : getStaffCohorts().catch(() => null),
    ]);
    const cohort = cohorts?.find((c) => c.id === cohortId);
    return { progress, label: cohortLabel ?? (cohort !== undefined ? `${cohort.code} · ${cohort.title}` : null) };
  });

  if (state.status === "loading") return <main className={`${KHUNG_RONG} py-4`}><LoadingState /></main>;
  if (state.status === "error") return <main className={`${KHUNG_RONG} py-4`}>{state.forbidden ? <ForbiddenState message={FORBIDDEN_GIANG_VIEN} /> : <ErrorState message="Không tải được danh sách học viên. Vui lòng thử lại." onRetry={state.reload} />}</main>;

  const { progress, label } = state.data;
  const incompleteManualLessons = progress.students.flatMap((student) =>
    student.manual_lessons
      .filter((lesson) => lesson.status !== "completed")
      .map((lesson) => ({ student, lesson })),
  );

  async function markManualLessonComplete(enrollmentId: string, lessonId: string) {
    const key = `${enrollmentId}:${lessonId}`;
    setPendingManualCompletion(key);
    setManualCompletionError(false);
    try {
      await completeManualLessonProgress(cohortId, lessonId, enrollmentId);
      await state.reload();
    } catch {
      setManualCompletionError(true);
    } finally {
      setPendingManualCompletion(null);
    }
  }

  return <ReadyMain className={`${KHUNG_RONG} flex flex-col gap-5 py-4 pb-10`}>
    <PageHeader back={{ href: `/giang-vien/${encodeURIComponent(cohortId)}`, label: "Lịch buổi" }} eyebrow={label ?? undefined} title="Học viên" titleClassName="break-words" />
    {progress.students.length === 0 ? <Card as="section" className="p-5"><EmptyState title="Lớp này chưa có học viên đang hoạt động." /></Card> : <>
      <div className="flex flex-col gap-5 lg:hidden">{progress.students.map((student) => <article key={student.user_id}><Card className="p-5">
        <h2 className="kieu-title-sm">{student.ho_ten}</h2>
        <p className="kieu-than mt-2">Đã điểm danh {student.attended_count} · Đạt {student.passed_count}</p>
        <div className="kieu-than mt-2">{missingAssignments(progress, student.user_id).length > 0 ? <p className="font-medium">Bài chưa nộp</p> : null}<MissingAssignments progress={progress} userId={student.user_id} /></div>
      </Card></article>)}</div>
      <Table caption="Học viên của lớp" className="hidden lg:block">
        <TableHead>
          <TableHeaderCell>Học viên</TableHeaderCell>
          <TableHeaderCell>Điểm danh</TableHeaderCell>
          <TableHeaderCell>Đạt</TableHeaderCell>
          <TableHeaderCell>Bài chưa nộp</TableHeaderCell>
        </TableHead>
        <TableBody>
          {progress.students.map((student) => (
            <TableRow key={student.user_id}>
              <TableCell className="font-medium">{student.ho_ten}</TableCell>
              <TableCell>{student.attended_count}</TableCell>
              <TableCell>{student.passed_count}</TableCell>
              <TableCell><MissingAssignments progress={progress} userId={student.user_id} /></TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {incompleteManualLessons.length > 0 ? <SectionCard title="Bài học cần đánh dấu">
        {manualCompletionError ? <InlineAlert tone="danger" className="mb-3">Không thể đánh dấu đã học. Vui lòng thử lại.</InlineAlert> : null}
        <ul className="space-y-2">{incompleteManualLessons.map(({ student, lesson }) => {
          const key = `${student.enrollment_id}:${lesson.lesson_id}`;
          const pending = pendingManualCompletion === key;
          return <li key={key} className="flex items-center justify-between gap-3 rounded-[var(--radius)] border p-3 kieu-body-admin">
            <span>{student.ho_ten} · {lesson.title}</span>
            <Button
              size="sm"
              variant="secondary"
              className="shrink-0"
              aria-label={`Đánh dấu đã học: ${student.ho_ten} — ${lesson.title}`}
              loading={pending}
              loadingText="Đang đánh dấu…"
              onClick={() => void markManualLessonComplete(student.enrollment_id, lesson.lesson_id)}
            >Đánh dấu đã học</Button>
          </li>;
        })}</ul>
      </SectionCard> : null}
    </>}
  </ReadyMain>;
}
