"use client";

import Link from "next/link";
import { SectionCard } from "@/components/ui/section-card";
import { getKhaoSat } from "@/lib/api";
import { useAsync } from "@/lib/use-async";

export function SurveyCard({ cohortId }: { cohortId: number }) {
  const state = useAsync(`survey-card:${cohortId}`, () => getKhaoSat(cohortId));
  if (state.status !== "ready" || !state.data.open || state.data.submitted) return null;
  return <SectionCard title="Góp ý cuối khoá"><p className="kieu-than">Đội ngũ Hưng Nghiệp Cùng AI mong nhận góp ý của anh/chị để điều chỉnh chương trình.</p><Link href={`/lop-cua-toi/${cohortId}/khao-sat`} className="kieu-label mt-3 inline-flex min-h-11 items-center text-primary underline">Gửi góp ý</Link></SectionCard>;
}
