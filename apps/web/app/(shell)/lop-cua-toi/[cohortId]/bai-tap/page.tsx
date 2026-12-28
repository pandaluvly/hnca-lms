"use client";

/**
 * `/lop-cua-toi/[cohortId]/bai-tap` — mọi bài tập của lớp (R-05, DR D6), nhóm theo trạng thái
 * (brief §18, §38.11–38.12). `MyAssignmentList` không dùng đồng hồ client: đọc thẳng
 * `is_overdue`/`latest_submission.status` mà R-05 trả. Riêng khung "Hạn nộp sắp tới" của
 * `AssignmentsRail` so `deadline` với đồng hồ client.
 */

import { use, useEffect } from "react";
import { useRouter } from "next/navigation";
import { ChuaVaoDuocLop, khongVaoDuocLop } from "@/components/course/ChuaVaoDuocLop";
import { AssignmentsRail } from "@/components/course/AssignmentsRail";
import { MyAssignmentList } from "@/components/course/MyAssignmentList";
import { Card, CardBody } from "@/components/ui/card";
import { EmptyState, ErrorState, ForbiddenState, LoadingState, ReadyMain } from "@/components/ui/states";
import { PageHeader } from "@/components/ui/page-header";
import { isSelfPaced } from "@/lib/delivery-mode";
import { FORBIDDEN_HOC_VIEN } from "@/lib/messages";
import { getMyAssignments, getMyEnrollments } from "@/lib/api";
import { useReportCohortDeliveryMode, useShellSession } from "@/lib/shell-session";
import { danhXungTuMe } from "@/lib/cach-goi";
import { useAsync } from "@/lib/use-async";
import { KHUNG_HEP, KHUNG_RONG } from "@/lib/page-width";

const MAIN = `${KHUNG_HEP} py-4`;

export default function AssignmentsPage({ params }: { params: Promise<{ cohortId: string }> }) {
  const { cohortId } = use(params);
  const router = useRouter();
  const xung = danhXungTuMe(useShellSession().me);
  const id = Number(cohortId);

  const state = useAsync(`assignments:${id}`, async () => {
    const enrollments = await getMyEnrollments();
    const enrollment = enrollments.find((e) => e.cohort.id === id) ?? null;
    // Cùng luật `CohortHomePage`/`SchedulePage`: không tìm thấy lớp trong danh sách CỦA CHÍNH MÌNH
    // thì xử như không có, không đoán, không gọi R-05 "thử xem có không".
    if (enrollment === null) return { enrollment: null, assignments: [] as const, soLop: enrollments.length };
    if (khongVaoDuocLop(enrollment)) return { enrollment, assignments: [] as const, soLop: enrollments.length };
    return { enrollment, assignments: await getMyAssignments(id), soLop: enrollments.length };
  });

  useReportCohortDeliveryMode(cohortId, state.status === "ready" ? state.data.enrollment?.cohort.delivery_mode ?? null : null, state.status === "ready" ? state.data.soLop : null);

  useEffect(() => {
    if (state.status === "error" && state.unauthorized) router.replace("/dang-nhap");
  }, [state, router]);

  if (state.status === "loading") {
    return (
      <main className={MAIN}>
        <LoadingState />
      </main>
    );
  }
  if (state.status === "error") {
    return (
      <main className={MAIN}>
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
  }

  const { enrollment, assignments } = state.data;

  if (enrollment === null) {
    return (
      <main className={MAIN}>
        <Card>
          <CardBody>
            <EmptyState
              title="Không tìm thấy lớp này"
              description={`Lớp không tồn tại, hoặc ${xung} không có tên trong lớp.`}
            />
          </CardBody>
        </Card>
      </main>
    );
  }

  if (khongVaoDuocLop(enrollment)) return <ChuaVaoDuocLop enrollment={enrollment} className={MAIN} />;

  return (
    <ReadyMain className={`${KHUNG_RONG} py-4 pb-10`}>
      <div data-testid="bai-tap-layout" className="lg:grid lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start lg:gap-5">
        <div data-testid="bai-tap-main" className="flex min-w-0 flex-col gap-5">
          <PageHeader back={{ href: `/lop-cua-toi/${enrollment.cohort.id}`, label: enrollment.cohort.title }} title="Bài tập" />
          <MyAssignmentList
            assignments={assignments}
            timeZone={enrollment.cohort.timezone}
            cohortId={enrollment.cohort.id}
            selfPaced={isSelfPaced(enrollment.cohort)}
          />
        </div>
        <AssignmentsRail enrollment={enrollment} assignments={assignments} />
      </div>
    </ReadyMain>
  );
}
