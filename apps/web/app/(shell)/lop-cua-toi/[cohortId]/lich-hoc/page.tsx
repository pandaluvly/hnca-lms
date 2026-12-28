"use client";

/**
 * `/lop-cua-toi/[cohortId]/lich-hoc` — lịch học đầy đủ (`SPEC-web-ui §4.4`).
 *
 * D15 (DR §7, Plan C task 6) — lớp `self_paced`: tiêu đề đổi thành "Bài học" và hiện `LessonStatusList`
 * (brief §14): sắp theo `lesson.order_index` (KHÔNG theo `session_date` — mọi buổi tự học dùng CHUNG
 * một ngày), trạng thái ✓/→/○ theo `progress.lessons_completed`, hàng tiếp theo có nút "Tiếp tục".
 *
 * Lớp `live` (brief §15): chia Tiếp theo / Sắp tới / Đã học qua `LiveSchedule` theo đồng hồ client.
 */

import { use, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ChuaVaoDuocLop, khongVaoDuocLop } from "@/components/course/ChuaVaoDuocLop";
import { HocBuList } from "@/components/course/HocBuList";
import { LiveSchedule } from "@/components/course/LiveSchedule";
import { LessonStatusList } from "@/components/course/LessonStatusList";
import { SessionList } from "@/components/course/SessionList";
import { Card, CardBody } from "@/components/ui/card";
import { SectionCard } from "@/components/ui/section-card";
import { EmptyState, ErrorState, ForbiddenState, LoadingState, ReadyMain } from "@/components/ui/states";
import { PageHeader } from "@/components/ui/page-header";
import { isSelfPaced } from "@/lib/delivery-mode";
import { FORBIDDEN_HOC_VIEN } from "@/lib/messages";
import { getCohortSessions, getMyEnrollments, getMyHocBu } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useReportCohortDeliveryMode, useShellSession } from "@/lib/shell-session";
import { danhXungTuMe } from "@/lib/cach-goi";
import { useAsync } from "@/lib/use-async";
import { KHUNG_HEP } from "@/lib/page-width";

const CLOCK_TICK_MS = 30_000;
const PAGE_WIDTH = `${KHUNG_HEP} py-4`;

export default function SchedulePage({ params }: { params: Promise<{ cohortId: string }> }) {
  const { cohortId } = use(params);
  const router = useRouter();
  const xung = danhXungTuMe(useShellSession().me);
  const id = Number(cohortId);

  const state = useAsync(`sessions:${id}`, async () => {
    const enrollments = await getMyEnrollments();
    const enrollment = enrollments.find((e) => e.cohort.id === id) ?? null;
    if (enrollment === null) return { enrollment: null, sessions: [] as const, hocBu: [] as const, soLop: enrollments.length };
    if (khongVaoDuocLop(enrollment)) return { enrollment, sessions: [] as const, hocBu: [] as const, soLop: enrollments.length };
    const [sessions, hocBu] = await Promise.all([getCohortSessions(id), getMyHocBu(id).catch(() => [])]);
    return { enrollment, sessions, hocBu, soLop: enrollments.length };
  });

  useReportCohortDeliveryMode(cohortId, state.status === "ready" ? state.data.enrollment?.cohort.delivery_mode ?? null : null, state.status === "ready" ? state.data.soLop : null);

  // Đồng hồ chỉ đặt sau mount (tránh lệch hydration); nhịp 30 s để buổi vừa kết thúc chuyển sang "Đã học".
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const timer = setInterval(() => setNow(new Date()), CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (state.status === "error" && state.unauthorized) router.replace("/dang-nhap");
  }, [state, router]);

  if (state.status === "loading" || now === null) return <main className={PAGE_WIDTH}><LoadingState /></main>;
  if (state.status === "error")
    return (
      <main className={PAGE_WIDTH}>
        <Card>
          <CardBody>
            {state.forbidden ? (
              <ForbiddenState message={FORBIDDEN_HOC_VIEN} />
            ) : (
              <ErrorState message={state.message} onRetry={state.reload} />
            )}
          </CardBody>
        </Card>
      </main>
    );

  const { enrollment, sessions, hocBu } = state.data;

  if (enrollment === null) {
    return (
      <main className={PAGE_WIDTH}>
        <Card>
          <CardBody>
            <EmptyState title="Không tìm thấy lớp này" description={`Lớp không tồn tại, hoặc ${xung} không có tên trong lớp.`} />
          </CardBody>
        </Card>
      </main>
    );
  }

  if (khongVaoDuocLop(enrollment)) return <ChuaVaoDuocLop enrollment={enrollment} className={PAGE_WIDTH} />;

  const selfPaced = isSelfPaced(enrollment.cohort);

  return (
    <ReadyMain className={cn(PAGE_WIDTH, "flex flex-col gap-5 pb-10")}>
      {/* §5.1 bắt buộc nói rõ đang hiện theo múi giờ nào — học viên đi công tác múi khác mà thấy giờ máy sẽ tới lớp
          sai giờ. Câu múi giờ nằm ở chân thẻ lịch (`LiveSchedule`).
          Lớp tự học không có giờ học cố định để nói tới (D15) — không có câu múi giờ. */}
      <PageHeader back={{ href: `/lop-cua-toi/${enrollment.cohort.id}`, label: enrollment.cohort.title }} title={selfPaced ? "Bài học" : "Lịch học"} />
      {selfPaced ? (
        <SectionCard title="Nội dung khoá học" bodyClassName="p-0">
          <LessonStatusList
            sessions={sessions}
            cohortId={enrollment.cohort.id}
          />
        </SectionCard>
      ) : sessions.length === 0 ? (
        <SectionCard title="Danh sách buổi học">
          <SessionList sessions={sessions} timeZone={enrollment.cohort.timezone} cohortId={enrollment.cohort.id} />
        </SectionCard>
      ) : (
        <>
          <HocBuList items={hocBu.map((item) => ({ cohortId: enrollment.cohort.id, hocBu: item }))} now={now} />
          <LiveSchedule
            sessions={sessions}
            timeZone={enrollment.cohort.timezone}
            cohortId={enrollment.cohort.id}
            now={now}
          />
        </>
      )}
    </ReadyMain>
  );
}
