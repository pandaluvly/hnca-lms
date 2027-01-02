"use client";

import { use, useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { SurveyForm } from "@/components/khao-sat/SurveyForm";
import { Card, CardBody } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { SectionCard } from "@/components/ui/section-card";
import { ErrorState, ForbiddenState, LoadingState, ReadyMain } from "@/components/ui/states";
import { ApiError, getKhaoSat, submitKhaoSat } from "@/lib/api";
import { FORBIDDEN_HOC_VIEN } from "@/lib/messages";
import { useAsync } from "@/lib/use-async";
import { KHUNG_KHAO_SAT } from "@/lib/page-width";

const MAIN = `${KHUNG_KHAO_SAT} py-4`;

export default function KhaoSatPage({ params }: { params: Promise<{ cohortId: string }> }) {
  const { cohortId } = use(params);
  const id = Number(cohortId);
  const router = useRouter();
  const state = useAsync(`khao-sat:${id}`, () => loadSurvey(id));
  useEffect(() => { if (state.status === "error" && state.unauthorized) router.replace("/dang-nhap"); }, [router, state]);
  if (state.status === "loading") return <main className={MAIN}><LoadingState /></main>;
  if (state.status === "error") {
    return (
      <main className={MAIN}>
        <Card>
          <CardBody>
            {state.forbidden ? <ForbiddenState message={FORBIDDEN_HOC_VIEN} /> : <ErrorState message={state.message} onRetry={state.reload} />}
          </CardBody>
        </Card>
      </main>
    );
  }
  const survey = state.data;
  return (
    <ReadyMain className={`${MAIN} flex flex-col gap-5 pb-10`}>
      <PageHeader back={{ href: `/lop-cua-toi/${id}`, label: "Về lớp" }} title="Góp ý cuối khoá" />
      {survey.kind === "no-survey" ? (
        <NoSurvey cohortId={id} />
      ) : survey.kind === "not-open" || !survey.data.open ? (
        <NotOpen cohortId={id} />
      ) : survey.data.submitted ? (
        <ThankYou text={survey.data.thank_you} cohortId={id} />
      ) : (
        <Card>
          <CardBody>
            <p className="kieu-than leading-relaxed">{survey.data.intro}</p>
            <SurveyForm survey={survey.data} onSubmit={async (body) => { await submitKhaoSat(id, body); state.reload(); }} />
          </CardBody>
        </Card>
      )}
    </ReadyMain>
  );
}

async function loadSurvey(cohortId: number): Promise<{ kind: "survey"; data: Awaited<ReturnType<typeof getKhaoSat>> } | { kind: "not-open" } | { kind: "no-survey" }> {
  try {
    return { kind: "survey", data: await getKhaoSat(cohortId) };
  } catch (error) {
    if (error instanceof ApiError && error.status === 403 && error.code === "SURVEY_NOT_OPEN") return { kind: "not-open" };
    // API trả `404 NOT_FOUND` khi khoá của lớp không có khảo sát: bấm "Thử lại" không đổi được gì.
    if (error instanceof ApiError && error.kind === "not_found" && error.code === "NOT_FOUND") return { kind: "no-survey" };
    throw error;
  }
}

function NotOpen({ cohortId }: { cohortId: number }) {
  return (
    <SectionCard title="Khảo sát chưa mở">
      <p className="kieu-body-admin leading-relaxed text-muted-foreground">Khảo sát sẽ mở sau khi buổi học cuối kết thúc. Anh/chị có thể quay lại lớp để xem lịch học.</p>
      <Link href={`/lop-cua-toi/${cohortId}`} className="kieu-label mt-3 inline-flex min-h-11 items-center text-primary underline">Về lớp</Link>
    </SectionCard>
  );
}

function NoSurvey({ cohortId }: { cohortId: number }) {
  return (
    <SectionCard title="Lớp này chưa có khảo sát">
      <p className="kieu-body-admin leading-relaxed text-muted-foreground">Hiện chỉ khoá Cơ bản có khảo sát cuối khoá.</p>
      <Link href={`/lop-cua-toi/${cohortId}`} className="kieu-label mt-3 inline-flex min-h-11 items-center text-primary underline">Về lớp</Link>
    </SectionCard>
  );
}

function ThankYou({ text, cohortId }: { text: string; cohortId: number }) {
  return (
    <Card>
      <CardBody>
        <p className="kieu-than leading-relaxed">{text}</p>
        <Link href={`/lop-cua-toi/${cohortId}`} className="kieu-label mt-3 inline-flex min-h-11 items-center text-primary underline">Về lớp</Link>
      </CardBody>
    </Card>
  );
}
