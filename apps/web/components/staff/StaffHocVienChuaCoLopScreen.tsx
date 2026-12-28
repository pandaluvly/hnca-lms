"use client";

/**
 * `/quan-tri/hoc-vien/chua-co-lop` — danh sách học viên không có ghi danh đang học, mỗi người một nút "Gán lớp"
 * (`SPEC-giao-dien-phase1 §7`, mẫu Figma `110:685`). Chỉ AA/SA.
 */

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { MeFailed } from "@/components/shell/MeFailed";
import { InlineAlert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { ButtonLink } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { SectionCard } from "@/components/ui/section-card";
import { EmptyState, ErrorState, ForbiddenState, LoadingState, ReadyMain } from "@/components/ui/states";
import { getLearnersWithoutClass } from "@/lib/api";
import { FORBIDDEN_QUAN_TRI } from "@/lib/messages";
import { KHUNG_HEP } from "@/lib/page-width";
import { laQuanTri } from "@/lib/roles";
import type { LearnerWithoutClass } from "@/lib/schemas";
import { useShellSession } from "@/lib/shell-session";
import { enrollmentStatusBadge, type StatusBadge } from "@/lib/status";
import { useAsync } from "@/lib/use-async";
import { layThongBaoGanLop, loiThongBaoGanLop, type GanLopThongBao } from "./gan-lop-thong-bao";

const MAIN = `${KHUNG_HEP} flex flex-col gap-5 py-4 pb-10`;

/** Chip ghi danh gần nhất của một người: "Đã rút · CB-K01", hoặc "Chưa từng có lớp" khi chưa có ghi danh nào. */
function chipGhiDanhGanNhat(last: LearnerWithoutClass["last_enrollment"]): StatusBadge {
  if (last === null) return { label: "Chưa từng có lớp", tone: "primary" };
  // Hai nhãn riêng của màn này (theo mẫu Figma): "Hoãn" thay "Bảo lưu", và "Đã học xong" cho ghi danh `completed`
  // (`enrollmentStatusBadge` không có nhãn cho nó). Mọi trạng thái khác dùng đúng nhãn của `lib/status.ts`.
  const badge =
    last.status === "deferred"
      ? { label: "Hoãn", tone: "neutral" as const }
      : last.status === "completed"
        ? { label: "Đã học xong", tone: "neutral" as const }
        : enrollmentStatusBadge(last.status);
  return { label: `${badge.label} · ${last.cohort_code}`, tone: badge.tone };
}

function Dong({ learner }: { learner: LearnerWithoutClass }) {
  return (
    <li className="flex items-center justify-between gap-3 border-b border-border py-4 first:pt-0 last:border-b-0 last:pb-0">
      <div className="min-w-0">
        <p className="kieu-label break-words text-foreground">{learner.ho_ten}</p>
        {learner.email === null ? null : <p className="kieu-caption mt-0.5 break-all text-text-tertiary">{learner.email}</p>}
        <Badge badge={chipGhiDanhGanNhat(learner.last_enrollment)} className="mt-2" />
      </div>
      <ButtonLink
        href={`/quan-tri/hoc-vien/chua-co-lop/${encodeURIComponent(learner.user_id)}`}
        variant="secondary"
        aria-label={`Gán lớp cho ${learner.ho_ten}`}
        className="shrink-0"
      >
        Gán lớp
      </ButtonLink>
    </li>
  );
}

function Than() {
  const router = useRouter();
  const state = useAsync("quan-tri-hoc-vien-chua-co-lop", getLearnersWithoutClass);
  const [thongBao, setThongBao] = useState<GanLopThongBao | null>(null);

  useEffect(() => {
    const flash = layThongBaoGanLop();
    if (flash !== null) setThongBao(flash);
  }, []);
  useEffect(() => {
    if (state.status === "error" && state.unauthorized) router.replace("/dang-nhap");
  }, [state, router]);

  if (state.status === "loading") return <main className={`${KHUNG_HEP} py-4`}><LoadingState /></main>;
  if (state.status === "error") {
    return (
      <main className={`${KHUNG_HEP} py-4`}>
        {state.forbidden ? <ForbiddenState message={FORBIDDEN_QUAN_TRI} /> : <ErrorState message={state.message} onRetry={state.reload} />}
      </main>
    );
  }

  const learners = state.data;
  return (
    <ReadyMain className={MAIN}>
      <PageHeader
        back={{ href: "/quan-tri/hoc-vien", label: "Học viên" }}
        title="Học viên chưa có lớp"
        subtitle={`${learners.length} học viên · không có ghi danh đang học`}
      />
      {thongBao === null ? null : <InlineAlert tone="success">{loiThongBaoGanLop(thongBao)}</InlineAlert>}
      <SectionCard title="Chọn người để gán lớp">
        {learners.length === 0 ? (
          <EmptyState title="Mọi học viên đều đã có lớp" description="Học viên không có ghi danh đang học sẽ hiện ở đây." />
        ) : (
          <ul className="m-0 list-none p-0">
            {learners.map((learner) => <Dong key={learner.user_id} learner={learner} />)}
          </ul>
        )}
      </SectionCard>
    </ReadyMain>
  );
}

export function StaffHocVienChuaCoLopScreen() {
  const { me } = useShellSession();
  if (me === null) return <MeFailed />;
  if (!laQuanTri(me.roles)) {
    return (
      <main className={`${KHUNG_HEP} py-4`}>
        <ForbiddenState message={FORBIDDEN_QUAN_TRI} />
      </main>
    );
  }
  return <Than />;
}
