"use client";

import { useEffect, useId, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowRight, ChevronRight } from "lucide-react";
import { AssistantPanel } from "@/components/assistant/AssistantPanel";
import { StartTeachingButton } from "@/components/giang-vien/StartTeachingButton";
import { MeFailed } from "@/components/shell/MeFailed";
import { ButtonLink } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { HOME_MAIN_CELL, HomeAssistantCell, HomeGrid } from "@/components/ui/home-grid";
import { PageHeader } from "@/components/ui/page-header";
import { SectionCard } from "@/components/ui/section-card";
import { EmptyState, ErrorState, ForbiddenState, LoadingState, ReadyMain } from "@/components/ui/states";
import { getStaffCohortProgress, getStaffCohortSessions, getStaffCohorts } from "@/lib/api";
import { formatSessionDay, formatSessionWhen, formatTimeRange, timezoneLabel } from "@/lib/format";
import { selectInstructorSessions } from "@/lib/instructor-home";
import { FORBIDDEN_STAFF_DANH_SACH } from "@/lib/messages";
import { cachGoiTuMe } from "@/lib/cach-goi";
import type { QuickAction } from "@/lib/jit-engine";
import { tieuDeBuoi } from "@/lib/staff-session";
import { useShellSession } from "@/lib/shell-session";
import { useAsync } from "@/lib/use-async";
import { KHUNG_RONG } from "@/lib/page-width";

const CLOCK_TICK_MS = 30_000;

/** Gợi ý cho Bé Thông của giảng viên; Bé Thông chỉ tra cứu, việc chấm làm ở trang Bài cần chấm. */
const INSTRUCTOR_ASSISTANT_ACTIONS: readonly QuickAction[] = [
  { kind: "ask", label: "Ai chưa nộp bài?", prompt: "Các lớp của tôi còn học viên nào chưa nộp bài tập? Liệt kê theo lớp và theo bài." },
  { kind: "ask", label: "Buổi tới dạy gì?", prompt: "Buổi dạy sắp tới của các lớp tôi phụ trách là buổi nào, học nội dung gì?" },
  { kind: "ask", label: "Bài đang chờ chấm", prompt: "Các lớp của tôi đang có bài nộp nào chờ chấm?" },
];

export default function GiangVienPage() {
  const { me } = useShellSession();
  const nextHeadingId = useId();
  const state = useAsync("instructor-home", async () => {
    const cohorts = await getStaffCohorts();
    const sessionEntries = await Promise.all(
      cohorts.map(async (cohort) => [cohort.id, await getStaffCohortSessions(cohort.id)] as const),
    );
    const progressResults = await Promise.allSettled(
      cohorts.map(async (cohort) => ({ cohort, progress: await getStaffCohortProgress(cohort.id) })),
    );
    const progressByCohort = new Map<string, { pending_review_count: number; students_missing_count: number }>();
    const progressErrors: typeof cohorts = [];
    for (const [index, result] of progressResults.entries()) {
      if (result.status === "fulfilled") progressByCohort.set(result.value.cohort.id, result.value.progress);
      else {
        const cohort = cohorts[index];
        if (cohort !== undefined) progressErrors.push(cohort);
      }
    }
    return { cohorts, sessionsByCohort: new Map(sessionEntries), progressByCohort, progressErrors };
  });
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (state.status === "error" && state.unauthorized) window.location.assign("/dang-nhap");
  }, [state]);

  const schedule = useMemo(() => {
    if (state.status !== "ready") return { next: null, upcoming: [] };
    return selectInstructorSessions(state.data.cohorts, state.data.sessionsByCohort, now);
  }, [state, now]);

  if (me === null) return <MeFailed />;
  if (state.status === "loading") {
    return <main className={`${KHUNG_RONG} py-4`}><LoadingState /></main>;
  }
  if (state.status === "error") {
    return <main className={`${KHUNG_RONG} py-4`}>
      {state.forbidden ? <ForbiddenState message={FORBIDDEN_STAFF_DANH_SACH} /> : <ErrorState message="Không tải được dữ liệu giảng viên. Vui lòng thử lại." onRetry={state.reload} />}
    </main>;
  }

  const { cohorts } = state.data;
  const { next, upcoming } = schedule;
  const pendingReviewCount = [...state.data.progressByCohort.values()].reduce((total, progress) => total + progress.pending_review_count, 0);
  const studentsMissingCount = [...state.data.progressByCohort.values()].reduce((total, progress) => total + progress.students_missing_count, 0);

  // Câu múi giờ một lần cho cả màn (SPEC §2.2), theo múi giờ của các lớp có giờ đang hiện.
  const muiGio = [...new Set([...(next === null ? [] : [next]), ...upcoming].map((item) => item.cohort.timezone))];
  const cauMuiGio = muiGio.length === 1 ? `Tất cả giờ theo ${timezoneLabel(muiGio[0]!)}.` : `Giờ theo múi giờ của từng lớp: ${muiGio.map(timezoneLabel).join(", ")}.`;

  return <ReadyMain className={`${KHUNG_RONG} flex flex-col gap-5 py-4 pb-10`}>
    <PageHeader greeting={`Chào ${cachGoiTuMe(me)}`} eyebrow="Giảng viên" title="Tổng quan" />

    <HomeGrid data-testid="instructor-home-grid">
      {cohorts.length === 0 || next === null ? <SectionCard title="Buổi dạy tiếp theo" className={HOME_MAIN_CELL}>
        <EmptyState title={cohorts.length === 0 ? "Anh/chị chưa được phân công lớp nào. Liên hệ quản trị để được thêm vào lớp." : "Chưa có buổi dạy nào sắp tới."} />
      </SectionCard> : <Card as="section" variant="noi-bat" aria-labelledby={nextHeadingId} className={HOME_MAIN_CELL}>
        <CardBody>
          <CardHeader id={nextHeadingId} eyebrow="Buổi dạy tiếp theo" title={tieuDeBuoi("Buổi", next.session.lesson.order_index, next.session.lesson.title)} className="mb-1" />
          <p className="kieu-body-admin text-text-secondary">{next.cohort.code} · {next.cohort.title}</p>
          <p className="kieu-display tabular-nums mt-3 text-foreground">{formatTimeRange(next.session.session_date, next.session.end_time, next.cohort.timezone)}</p>
          <p className="kieu-body-admin mt-1 text-text-secondary">{new Date(next.session.session_date).getTime() <= now.getTime() ? "Đang diễn ra · " : ""}{formatSessionDay(next.session.session_date, next.cohort.timezone, now)} · {next.cohort.enrolled_count} học viên</p>
          <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-start *:mt-0">
            <ButtonLink href={`/giang-vien/${next.cohort.id}/buoi/${next.session.id}`} size="lg" className="w-full sm:w-auto">Mở buổi học</ButtonLink>
            <StartTeachingButton sessionId={next.session.id} now={now} timeZone={next.cohort.timezone} />
          </div>
          {upcoming.length === 0 ? <p className="kieu-caption mt-4 text-text-tertiary">{cauMuiGio}</p> : null}
        </CardBody>
      </Card>}

      <SectionCard title="Cần xử lý" className={HOME_MAIN_CELL}>
        {pendingReviewCount === 0 && studentsMissingCount === 0 && state.data.progressErrors.length === 0 ? <EmptyState title="Không có việc cần xử lý." description="Bài nộp cần chấm sẽ hiện ở đây." /> : <>
          <div className="kieu-than space-y-1">
            <p>{pendingReviewCount} bài cần chấm</p>
            <p>{studentsMissingCount} học viên chưa nộp</p>
          </div>
          {state.data.progressErrors.length > 0 ? <p className="kieu-body-admin mt-3 text-muted-foreground">Số liệu hiện có chưa đầy đủ.</p> : null}
          {/* Có thẻ "Buổi dạy tiếp theo" thì nút chính của trang là "Mở buổi học"; nút này lùi về nút phụ. */}
          <ButtonLink href="/giang-vien/bai-can-cham" size="lg" variant={next === null ? "primary" : "secondary"} className="mt-4 w-full sm:w-auto">Xem bài cần chấm <ArrowRight aria-hidden="true" /></ButtonLink>
          {state.data.progressErrors.map((cohort) => <p key={cohort.id} className="kieu-body-admin mt-3 text-danger-ink">Không tải được việc cần xử lý của lớp {cohort.code}.</p>)}
        </>}
      </SectionCard>

      {upcoming.length > 0 ? <SectionCard title="Sắp tới" className={HOME_MAIN_CELL}>
        <ul className="m-0 list-none p-0">{upcoming.map((item) => <li key={item.session.id} className="border-b last:border-b-0"><Link href={`/giang-vien/${item.cohort.id}/buoi/${item.session.id}`} className="flex min-h-11 items-center justify-between gap-3 py-3">
          <span className="min-w-0">
            <span className="kieu-than-strong flex items-baseline gap-1 text-foreground"><span className="min-w-0 truncate">{tieuDeBuoi("Buổi", item.session.lesson.order_index, item.session.lesson.title)}</span><span className="shrink-0">· </span><span className="shrink-0">{item.cohort.code}</span></span>
            <span className="kieu-caption mt-0.5 block tabular-nums text-text-tertiary">{formatSessionWhen(item.session.session_date, item.session.end_time, item.cohort.timezone, now)}</span>
          </span>
          <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-text-tertiary" />
        </Link></li>)}</ul>
        <p className="kieu-caption mt-3 text-text-tertiary">{cauMuiGio}</p>
      </SectionCard> : null}

      {/* Dưới lg khung cao theo nội dung, trần 32rem để cuộc trò chuyện dài cuộn bên trong; từ lg khung lấp ô kéo giãn của lưới. */}
      {cohorts.length > 0 ? <HomeAssistantCell frameClassName="flex max-h-[32rem] flex-col lg:max-h-none">
        <aside aria-label="Trợ lý Bé Thông" data-testid="instructor-assistant" className="flex min-h-0 flex-col lg:h-full">
          <AssistantPanel workspace="staff" quickActions={INSTRUCTOR_ASSISTANT_ACTIONS} cachGoi={cachGoiTuMe(me)} />
        </aside>
      </HomeAssistantCell> : null}
    </HomeGrid>
  </ReadyMain>;
}
