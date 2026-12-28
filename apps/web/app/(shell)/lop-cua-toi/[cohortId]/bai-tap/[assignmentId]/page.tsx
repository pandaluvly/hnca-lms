"use client";

/**
 * `/lop-cua-toi/[cohortId]/bai-tap/[assignmentId]` — trang nộp bài riêng (brief §17.2–17.4,
 * `.ai/DC-redesign-phase4.md` §4.1).
 *
 * Logic nộp bài nằm trọn trong `AssignmentSection` (nháp, `attempts_seen`, huỷ PUT, cửa sổ chờ
 * 3 giây, remount ô soạn sau khi nộp); trang này chỉ tìm đúng bài rồi dựng khung quanh nó.
 *
 * Tìm bài: R-05 (`getMyAssignments(cohortId)`) lọc theo lớp của actor ⇒ `assignmentId` không có
 * trong danh sách thì bài không thuộc lớp này (hoặc actor không ghi danh) ⇒ "không tìm thấy". Có thì
 * đọc chi tiết buổi của bài (`session_id`) để lấy đề, và đối chiếu `detail.assignment.id` một lần
 * nữa. Buổi chưa release (`assignment === null`) hay 404 đều gộp vào cùng một `EmptyState`.
 */

import { use, useEffect } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { AssignmentSection } from "@/components/course/AssignmentSection";
import { ChuaVaoDuocLop, khongVaoDuocLop } from "@/components/course/ChuaVaoDuocLop";
import { Breadcrumb } from "@/components/ui/breadcrumb";
import { Card, CardBody } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { SectionCard } from "@/components/ui/section-card";
import { EmptyState, ErrorState, ForbiddenState, LoadingState, ReadyMain } from "@/components/ui/states";
import { FORBIDDEN_HOC_VIEN } from "@/lib/messages";
import { ApiError, getCohortSessionDetail, getMyAssignments, getMyEnrollments } from "@/lib/api";
import { isSelfPaced } from "@/lib/delivery-mode";
import { useReportCohortDeliveryMode, useShellSession } from "@/lib/shell-session";
import { danhXungTuMe } from "@/lib/cach-goi";
import { useAsync } from "@/lib/use-async";
import { KHUNG_HEP } from "@/lib/page-width";

const MAIN = `${KHUNG_HEP} py-4`;

export default function AssignmentSubmitPage({
  params,
}: {
  params: Promise<{ cohortId: string; assignmentId: string }>;
}) {
  const { cohortId, assignmentId } = use(params);
  const router = useRouter();
  const xung = danhXungTuMe(useShellSession().me);
  const cid = Number(cohortId);
  const aid = Number(assignmentId);

  const state = useAsync(`assignment-page:${cid}:${aid}`, async () => {
    const enrollments = await getMyEnrollments();
    const enrollment = enrollments.find((e) => e.cohort.id === cid) ?? null;
    if (enrollment === null) return { enrollment: null, detail: null, soLop: enrollments.length };
    if (khongVaoDuocLop(enrollment)) return { enrollment, detail: null, soLop: enrollments.length };
    const mine = (await getMyAssignments(cid)).find((a) => a.assignment_id === aid && a.cohort_id === cid) ?? null;
    if (mine === null) return { enrollment, detail: null, soLop: enrollments.length };
    try {
      const detail = await getCohortSessionDetail(mine.session_id);
      if (detail.assignment === null || detail.assignment.id !== aid) return { enrollment, detail: null, soLop: enrollments.length };
      return { enrollment, detail: { ...detail, assignment: detail.assignment }, soLop: enrollments.length };
    } catch (err) {
      if (err instanceof ApiError && err.kind === "not_found") return { enrollment, detail: null, soLop: enrollments.length };
      throw err;
    }
  });

  useReportCohortDeliveryMode(
    cohortId,
    state.status === "ready" ? (state.data.enrollment?.cohort.delivery_mode ?? null) : null,
    state.status === "ready" ? state.data.soLop : null,
  );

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

  const { enrollment, detail } = state.data;

  if (enrollment !== null && khongVaoDuocLop(enrollment)) return <ChuaVaoDuocLop enrollment={enrollment} className={MAIN} />;

  if (enrollment === null || detail === null) {
    return (
      <main className={MAIN}>
        <Card>
          <CardBody>
            <EmptyState
              title="Không tìm thấy bài tập này"
              description={`Bài tập không tồn tại, chưa mở, hoặc ${xung} không có tên trong lớp này. Nếu nghĩ đây là nhầm lẫn, hãy liên hệ đội ngũ giảng viên HNCA.`}
              action={
                enrollment !== null ? (
                  <Breadcrumb
                    href={`/lop-cua-toi/${enrollment.cohort.id}/bai-tap`}
                    className="inline-flex min-h-11 min-w-11 items-center justify-center"
                  >
                    Về danh sách bài tập
                  </Breadcrumb>
                ) : (
                  <Link
                    href="/lop-cua-toi"
                    className="inline-flex min-h-11 min-w-11 items-center justify-center kieu-body-admin font-medium text-primary underline"
                  >
                    Về danh sách lớp
                  </Link>
                )
              }
            />
          </CardBody>
        </Card>
      </main>
    );
  }

  const tz = enrollment.cohort.timezone;
  const selfPaced = isSelfPaced(enrollment.cohort);

  return (
    <ReadyMain className={`${MAIN} flex flex-col gap-5 pb-10`}>
      <PageHeader
        back={{ href: `/lop-cua-toi/${enrollment.cohort.id}/buoi/${detail.id}`, label: `${selfPaced ? "Bài" : "Buổi"} ${detail.lesson.order_index}` }}
        title={detail.assignment.title}
        subtitle={detail.lesson.title}
      />

      <SectionCard title="Yêu cầu">
        <AssignmentSection assignment={detail.assignment} timezone={tz} cohortId={cid} compactHistory statusFirst />
      </SectionCard>
    </ReadyMain>
  );
}
