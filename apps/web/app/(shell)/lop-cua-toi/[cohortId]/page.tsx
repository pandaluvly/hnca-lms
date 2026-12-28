"use client";

import { use, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight } from "lucide-react";
import { AssistantSlot } from "@/components/assistant/AssistantSlot";
import { ChuaVaoDuocLop, khongVaoDuocLop } from "@/components/course/ChuaVaoDuocLop";
import { BuoiDaHocGanNhat } from "@/components/course/BuoiDaHocGanNhat";
import { CourseProgress } from "@/components/course/CourseProgress";
import { LessonStatusList } from "@/components/course/LessonStatusList";
import { SessionList } from "@/components/course/SessionList";
import { TodoList } from "@/components/course/TodoList";
import { DynamicPrimaryCard } from "@/components/jit/DynamicPrimaryCard";
import { HocBuList } from "@/components/course/HocBuList";
import { SurveyCard } from "@/components/khao-sat/SurveyCard";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody } from "@/components/ui/card";
import { HOME_MAIN_CELL, HOME_ROW1_LEFT, HOME_ROW1_RIGHT, HOME_ROW2_FULL, HomeAssistantCell, HomeGrid, type HomeLayout } from "@/components/ui/home-grid";
import { PageHeader } from "@/components/ui/page-header";
import { SectionCard } from "@/components/ui/section-card";
import { CohortHomeLoadingState, EmptyState, ErrorState, ForbiddenState, LoadingState, ReadyMain } from "@/components/ui/states";
import { ApiError, getCohortSessions, getMyAssignments, getMyEnrollments } from "@/lib/api";
import { duocHoiBeThong } from "@/lib/be-thong";
import { isSelfPaced } from "@/lib/delivery-mode";
import { timezoneLabel } from "@/lib/format";
import { myCohortBadge } from "@/lib/status";
import { cn } from "@/lib/utils";
import { hocBuChuaKetThuc, loadHocBuCuaLop } from "@/lib/hoc-bu";
import { resolveJitState } from "@/lib/jit-engine";
import { buoiDaHocGanNhat, demBuoiTheoGio, soBuoiDaHoc, trangThaiLopTheoGio } from "@/lib/trang-thai-lop";
import { FORBIDDEN_HOC_VIEN } from "@/lib/messages";
import { resolveTodoItems, withoutHeroTodo } from "@/lib/todo";
import { useReportCohortDeliveryMode, useShellSession } from "@/lib/shell-session";
import { cachGoiTuMe, danhXungTuMe } from "@/lib/cach-goi";
import { useAsync } from "@/lib/use-async";
import type { MyAssignment } from "@/lib/schemas";
import { KHUNG_RONG } from "@/lib/page-width";

const CLOCK_TICK_MS = 30_000;
const PAGE_WIDTH = `${KHUNG_RONG} py-4 pb-10`;
interface AssignmentsLoad { readonly assignments: readonly MyAssignment[]; readonly error: string | null }

async function loadAssignmentsDegraded(cohortId: number): Promise<AssignmentsLoad> {
  try { return { assignments: await getMyAssignments(cohortId), error: null }; }
  catch (error) {
    if (error instanceof ApiError && error.kind === "unauthorized") throw error;
    return { assignments: [], error: error instanceof Error ? error.message : String(error) };
  }
}

export default function CohortHomePage({ params }: { params: Promise<{ cohortId: string }> }) {
  const { cohortId } = use(params);
  const id = Number(cohortId);
  const router = useRouter();
  const { me } = useShellSession();
  const state = useAsync(`cohort:${id}`, async () => {
    const enrollments = await getMyEnrollments();
    const enrollment = enrollments.find((item) => item.cohort.id === id) ?? null;
    if (enrollment === null) return { enrollment: null, sessions: [] as const, assignments: { assignments: [] as const, error: null }, hocBu: [] as const, soLop: enrollments.length };
    if (khongVaoDuocLop(enrollment)) return { enrollment, sessions: [] as const, assignments: { assignments: [] as const, error: null }, hocBu: [] as const, soLop: enrollments.length };
    const [sessions, assignments, hocBu] = await Promise.all([getCohortSessions(id), loadAssignmentsDegraded(id), loadHocBuCuaLop(id)]);
    return { enrollment, sessions, assignments, hocBu, soLop: enrollments.length };
  });
  useReportCohortDeliveryMode(cohortId, state.status === "ready" ? state.data.enrollment?.cohort.delivery_mode ?? null : null, state.status === "ready" ? state.data.soLop : null);
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => { setNow(new Date()); const timer = setInterval(() => setNow(new Date()), CLOCK_TICK_MS); return () => clearInterval(timer); }, []);
  useEffect(() => { if (state.status === "error" && state.unauthorized) router.replace("/dang-nhap"); }, [state, router]);

  const jit = useMemo(() => {
    if (state.status !== "ready" || state.data.enrollment === null || now === null) return null;
    return resolveJitState({ enrollment: state.data.enrollment, sessions: state.data.sessions, assignments: state.data.assignments.assignments }, now);
  }, [state, now]);
  const allTodoItems = useMemo(() => {
    if (state.status !== "ready" || now === null) return [];
    return resolveTodoItems(state.data.assignments.assignments, state.data.sessions, now);
  }, [state, now]);
  const todoItems = useMemo(() => {
    return withoutHeroTodo(allTodoItems, {
      sessionId: jit?.session?.id ?? null,
      assignmentId: jit?.assignment?.assignment_id ?? null,
    });
  }, [allTodoItems, jit]);

  if (state.status === "loading") return <main className={PAGE_WIDTH}><CohortHomeLoadingState /></main>;
  if (state.status === "error") return <main className={PAGE_WIDTH}><Card><CardBody>{state.forbidden ? <ForbiddenState message={FORBIDDEN_HOC_VIEN} /> : <ErrorState message={state.message} onRetry={state.reload} />}</CardBody></Card></main>;
  const { enrollment, sessions, assignments: assignmentsLoad } = state.data;
  if (enrollment === null) return <main className={PAGE_WIDTH}><Card><CardBody><EmptyState title="Không tìm thấy lớp này" description={`Lớp không tồn tại, hoặc ${danhXungTuMe(me)} không có tên trong lớp.`} action={<Link href="/lop-cua-toi" className="kieu-label inline-flex min-h-11 min-w-11 items-center justify-center text-primary underline">Về danh sách lớp</Link>} /></CardBody></Card></main>;
  if (khongVaoDuocLop(enrollment)) return <ChuaVaoDuocLop enrollment={enrollment} className={PAGE_WIDTH} />;
  const selfPaced = isSelfPaced(enrollment.cohort);
  const tz = enrollment.cohort.timezone;
  const coBeThong = duocHoiBeThong(me);
  const layout: HomeLayout = coBeThong ? "co-be-thong" : "khong-be-thong";
  const cellJit = coBeThong ? HOME_MAIN_CELL : HOME_ROW1_LEFT;
  const cellTodo = coBeThong ? HOME_MAIN_CELL : HOME_ROW2_FULL;
  const cellLich = coBeThong ? HOME_MAIN_CELL : HOME_ROW1_RIGHT;
  const later = sessions.filter((session) => session.id !== jit?.session?.id && new Date(session.end_time).getTime() > (now?.getTime() ?? 0));
  const upcoming = later.slice(0, 3);
  // Lịch desktop mở đầu bằng buổi mà thẻ "việc tiếp theo" đang nói tới (buổi đã học của "Nội dung mới" thì không).
  const jitSession = jit !== null && (jit.state === "class-live" || jit.state === "class-starting" || jit.state === "next-session") ? jit.session : null;
  const desktopSessions = jitSession === null ? later.slice(0, 5) : [jitSession, ...later.slice(0, 5)];
  const nextSessionId = jit !== null && (jit.state === "class-starting" || jit.state === "next-session") ? jit.session?.id : undefined;
  // Lớp live: nhãn lớp, "Đã học x/y" và thẻ buổi vừa học đều tính từ giờ thật (`lib/trang-thai-lop.ts`), không từ cột `status`.
  const trangThaiLop = now === null ? enrollment.cohort.status : trangThaiLopTheoGio(enrollment.cohort, sessions, now);
  const daHoc = selfPaced || now === null ? enrollment.progress.lessons_completed : soBuoiDaHoc(enrollment.progress, sessions, now);
  const buoiVuaHoc = selfPaced || now === null ? null : buoiDaHocGanNhat(sessions, now);
  const todoEmptyText = jit?.state === "deadline" && allTodoItems.length === 1 && todoItems.length === 0
    ? "Ngoài việc ở trên, chưa có việc nào khác."
    : undefined;
  const cuoiLich = <>
    <p className="kieu-caption mt-3 text-text-tertiary">Tất cả giờ theo {timezoneLabel(tz)}.</p>
    <Link href={`/lop-cua-toi/${id}/lich-hoc`} className="kieu-label inline-flex min-h-11 min-w-11 items-center gap-1 text-primary">Xem lịch học <ArrowRight className="size-4" aria-hidden="true" /></Link>
  </>;
  const todo = <SectionCard title="Việc cần làm">
    {assignmentsLoad.error ? <p className="kieu-body-admin text-danger-ink">Không tải được &quot;việc cần làm tiếp theo&quot; — thử tải lại trang.</p> : <TodoList items={todoItems.slice(0, 3)} timeZone={tz} cohortId={id} emptyText={todoEmptyText} />}
    <Link href={`/lop-cua-toi/${id}/bai-tap`} className="kieu-label mt-2 inline-flex min-h-11 min-w-11 items-center gap-1 text-primary">Xem tất cả <ArrowRight className="size-4" aria-hidden="true" /></Link>
  </SectionCard>;
  const lich = selfPaced
    ? <SectionCard title="Nội dung khoá học" bodyClassName="p-0"><LessonStatusList sessions={sessions} cohortId={id} /></SectionCard>
    : <div className="flex flex-col gap-5">
      <div className="lg:hidden">
        <SectionCard title="Sắp tới">
          <SessionList sessions={upcoming} maxOnMobile={2} timeZone={tz} cohortId={id} now={now ?? undefined} emptyText="Không còn buổi nào phía trước." />
          {cuoiLich}
        </SectionCard>
      </div>
      <div className="hidden lg:block">
        <SectionCard title="Lịch học của lớp" className="h-full">
          <SessionList sessions={desktopSessions} timeZone={tz} cohortId={id} now={now ?? undefined} nextSessionId={nextSessionId} emptyText="Không còn buổi nào phía trước." />
          {cuoiLich}
        </SectionCard>
      </div>
      {buoiVuaHoc !== null && now !== null
        ? <BuoiDaHocGanNhat session={buoiVuaHoc} cohortId={id} timeZone={tz} now={now} soBuoiDaHoc={demBuoiTheoGio(sessions, now).ended} />
        : null}
    </div>;
  return <ReadyMain className={cn(PAGE_WIDTH, "flex flex-col gap-5")}>
    <PageHeader
      greeting={`Chào ${cachGoiTuMe(me)}`}
      eyebrow="Lớp của tôi"
      title={enrollment.cohort.title}
      subtitle={selfPaced ? undefined : `Đã học ${daHoc}/${enrollment.progress.lessons_total} buổi`}
      chip={<Badge badge={myCohortBadge(trangThaiLop, enrollment.status)} />}
    >
      {selfPaced ? <CourseProgress completed={enrollment.progress.lessons_completed} total={enrollment.progress.lessons_total} unit="bài" /> : null}
    </PageHeader>
    <SurveyCard cohortId={id} />
    {now === null ? null : <HocBuList items={hocBuChuaKetThuc(state.data.hocBu, now)} now={now} className="mt-0" />}
    {jit === null ? <LoadingState /> : <div className="hn-vao-khoi">
      <HomeGrid data-testid="cohort-home-grid" layout={layout}>
        <div className={cellJit}><DynamicPrimaryCard jit={jit} timeZone={tz} lessonsCompleted={daHoc} lessonsTotal={enrollment.progress.lessons_total} cohortId={id} now={now ?? undefined} showTimezone={selfPaced} /></div>
        {coBeThong ? <HomeAssistantCell><AssistantSlot quickActions={jit.quickActions} /></HomeAssistantCell> : null}
        <div className={cellTodo}>{todo}</div>
        <div className={cellLich}>{lich}</div>
      </HomeGrid>
    </div>}
  </ReadyMain>;
}
