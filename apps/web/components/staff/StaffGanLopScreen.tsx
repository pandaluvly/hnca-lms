"use client";

/**
 * `/quan-tri/hoc-vien/chua-co-lop/[userId]` — chọn lớp để gán một học viên đã có tài khoản (`SPEC-giao-dien-phase1 §7`,
 * mẫu Figma `110:804`). Chỉ AA/SA. Lệnh ghi: `POST /v1/cohorts/:cohortId/enrollments/existing-user`.
 *
 * Người và lớp lấy từ hai danh sách có sẵn (chưa có endpoint một người): `getLearnersWithoutClass` và `getStaffCohorts`.
 */

import { useEffect, useId, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { MeFailed } from "@/components/shell/MeFailed";
import { Badge } from "@/components/ui/badge";
import { InlineAlert } from "@/components/ui/alert";
import { Button, ButtonLink } from "@/components/ui/button";
import { Radio } from "@/components/ui/choice";
import { PageHeader } from "@/components/ui/page-header";
import { SectionCard } from "@/components/ui/section-card";
import { EmptyState, ErrorState, ForbiddenState, LoadingState, ReadyMain } from "@/components/ui/states";
import { ApiError, assignExistingLearner, getLearnersWithoutClass, getStaffCohorts } from "@/lib/api";
import { formatSessionDay } from "@/lib/format";
import { FORBIDDEN_QUAN_TRI, ganLopErrorMessage, lyDoKhongMoLai } from "@/lib/messages";
import { KHUNG_HEP } from "@/lib/page-width";
import { laQuanTri } from "@/lib/roles";
import type { LearnerWithoutClass, StaffCohort } from "@/lib/schemas";
import { useShellSession } from "@/lib/shell-session";
import { cohortStatusBadge, ENROLLABLE_COHORT_STATUSES, enrollmentStatusBadge } from "@/lib/status";
import { useAsync } from "@/lib/use-async";
import { cn } from "@/lib/utils";
import { datThongBaoGanLop } from "./gan-lop-thong-bao";

const MAIN = `${KHUNG_HEP} flex flex-col gap-5 py-4 pb-10`;
const LIST_HREF = "/quan-tri/hoc-vien/chua-co-lop";

/** Ghi danh cũ ở lớp được chọn mà API mở lại được thay vì tạo mới; các trạng thái bị chặn xem `lyDoKhongMoLai`. */
const TRANG_THAI_MO_LAI_DUOC: readonly string[] = ["withdrawn", "suspended"];

interface DuLieu {
  readonly learner: LearnerWithoutClass | null;
  readonly cohorts: readonly StaffCohort[];
}

function conLink(cohort: StaffCohort): boolean {
  return (cohort.zalo_group_invite_url ?? "").trim() !== "";
}

function daDu(cohort: StaffCohort): boolean {
  return cohort.enrolled_count >= cohort.capacity;
}

/** "T6, 30/10" — `start_date` là cột DATE nên ghép nửa đêm UTC rồi format theo UTC (xem `StaffCohortList`). */
function ngayKhaiGiang(cohort: StaffCohort, now: Date): string | null {
  return /^\d{4}-\d{2}-\d{2}/.test(cohort.start_date) ? formatSessionDay(`${cohort.start_date.slice(0, 10)}T00:00:00.000Z`, "UTC", now) : null;
}

function LuaChonLop({
  cohort,
  learner,
  chon,
  onChon,
  now,
}: {
  cohort: StaffCohort;
  learner: LearnerWithoutClass;
  chon: boolean;
  onChon: () => void;
  now: Date;
}) {
  const id = useId();
  const cu = learner.last_enrollment;
  const cuOLopNay = cu !== null && cu.cohort_id === cohort.id ? cu : null;
  // Ghi danh `suspended` ở lớp này đã nằm trong sĩ số của API, mở lại không cần chỗ mới.
  const du = daDu(cohort) && cuOLopNay?.status !== "suspended";
  const thieuLink = !conLink(cohort);
  const khongMoLai = cuOLopNay === null ? null : lyDoKhongMoLai(cuOLopNay.status);
  const khoa = du || thieuLink || khongMoLai !== null;
  const khaiGiang = ngayKhaiGiang(cohort, now);
  const moLai = cuOLopNay !== null && TRANG_THAI_MO_LAI_DUOC.includes(cuOLopNay.status) ? enrollmentStatusBadge(cuOLopNay.status).label : null;
  const lyDoId = `${id}-ly-do`;
  return (
    <li className={cn("rounded-[var(--radius)] border p-3", chon ? "border-primary border-[1.5px]" : "border-border", khoa && "bg-background")}>
      <Radio
        className="items-start"
        name="lop"
        value={cohort.id}
        checked={chon}
        disabled={khoa}
        onChange={onChon}
        aria-describedby={khoa ? lyDoId : undefined}
        label={
          <span className="block min-w-0">
            <span className="kieu-than-strong block">{cohort.code} · {cohort.title}</span>
            <span className="kieu-caption mt-0.5 block text-text-tertiary">
              {khaiGiang === null ? null : `Khai giảng ${khaiGiang} · `}{cohort.enrolled_count}/{cohort.capacity} chỗ
            </span>
            {moLai === null ? null : <span className="kieu-caption mt-0.5 block text-text-tertiary">Mở lại ghi danh cũ ({moLai})</span>}
            <Badge badge={du ? { label: "Đã đủ chỗ", tone: "warning" } : cohortStatusBadge(cohort.status)} className="mt-2" />
          </span>
        }
      />
      {khoa ? (
        <div id={lyDoId} className="kieu-caption mt-2 pl-8 text-warning-ink">
          {khongMoLai === null ? null : <p>Ghi danh cũ ở lớp này {khongMoLai} nên không mở lại được.</p>}
          {du ? <p>Lớp đã đủ sĩ số.</p> : null}
          {thieuLink ? (
            <p>
              Lớp chưa có link nhóm Zalo — thêm ở{" "}
              <Link href={`/quan-tri/${encodeURIComponent(cohort.id)}`} className="underline">trang lớp</Link> trước.
            </p>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function ChonLop({ learner, cohorts }: { learner: LearnerWithoutClass; cohorts: readonly StaffCohort[] }) {
  const router = useRouter();
  const [chonId, setChonId] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const now = new Date();
  const lop = cohorts.filter((cohort) => ENROLLABLE_COHORT_STATUSES.includes(cohort.status));
  const dangChon = lop.find((cohort) => cohort.id === chonId) ?? null;
  const lyDoTatId = useId();
  const chuaChonLop = lop.length > 0 && dangChon === null;

  async function gan(): Promise<void> {
    if (pending || dangChon === null) return;
    setPending(true);
    setError(null);
    try {
      const result = await assignExistingLearner(dangChon.id, learner.user_id);
      datThongBaoGanLop({ ten: learner.ho_ten, maLop: dangChon.code, moLai: result.reopened });
      router.push(LIST_HREF);
    } catch (err) {
      if (err instanceof ApiError && err.kind === "unauthorized") {
        router.replace("/dang-nhap");
        return;
      }
      if (err instanceof ApiError && err.kind === "forbidden") setError(FORBIDDEN_QUAN_TRI);
      else {
        const cu = learner.last_enrollment;
        setError(ganLopErrorMessage(err instanceof ApiError ? err.code : null, cu !== null && cu.cohort_id === dangChon.id ? cu.status : null));
      }
      setPending(false);
    }
  }

  return (
    <>
      <SectionCard title="Chọn lớp">
        <p className="kieu-body-admin text-text-tertiary">Chỉ hiện lớp đang mở đăng ký, sắp khai giảng hoặc đang học.</p>
        {lop.length === 0 ? (
          <div className="mt-3">
            <EmptyState title="Chưa có lớp nào nhận ghi danh" description="Mở đăng ký cho một lớp ở trang lớp, rồi quay lại đây." />
          </div>
        ) : (
          <fieldset className="m-0 mt-3 min-w-0 border-0 p-0" disabled={pending}>
            <legend className="sr-only">Chọn lớp</legend>
            <ul className="m-0 flex list-none flex-col gap-3 p-0">
              {lop.map((cohort) => (
                <LuaChonLop key={cohort.id} cohort={cohort} learner={learner} chon={cohort.id === chonId} onChon={() => setChonId(cohort.id)} now={now} />
              ))}
            </ul>
          </fieldset>
        )}
      </SectionCard>
      <SectionCard title="Sau khi gán">
        <p className="kieu-than text-text-secondary">
          Học viên vào lớp ngay (ghi danh &quot;đang học&quot;), nhận email vào học và lời mời nhóm Zalo của lớp. Không gỡ được bằng nút trên web.
        </p>
        {error === null ? null : <InlineAlert tone="danger" className="mt-3">{error}</InlineAlert>}
        <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
          <Button
            size="lg"
            className="sm:w-auto"
            disabled={lop.length === 0}
            aria-disabled={chuaChonLop ? "true" : undefined}
            aria-describedby={chuaChonLop ? lyDoTatId : undefined}
            loading={pending}
            loadingText="Đang gán…"
            onClick={() => void gan()}
          >
            {dangChon === null ? "Gán vào lớp" : `Gán vào ${dangChon.code}`}
          </Button>
          {/* Điện thoại: câu nằm ngay dưới nút Gán, trước Huỷ; từ sm hai nút cùng hàng nên câu xuống dòng cuối. */}
          {chuaChonLop ? <p id={lyDoTatId} className="kieu-body-admin text-muted-foreground sm:order-last sm:w-full">Chọn một lớp ở thẻ &quot;Chọn lớp&quot; để gán.</p> : null}
          <ButtonLink href={LIST_HREF} variant="ghost" size="lg" className="sm:w-auto">Huỷ</ButtonLink>
        </div>
      </SectionCard>
    </>
  );
}

function Than({ userId }: { userId: string }) {
  const router = useRouter();
  const state = useAsync<DuLieu>(`quan-tri-gan-lop:${userId}`, async () => {
    const [learners, cohorts] = await Promise.all([getLearnersWithoutClass(), getStaffCohorts()]);
    return { learner: learners.find((l) => l.user_id === userId) ?? null, cohorts };
  });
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
  const { learner, cohorts } = state.data;
  if (learner === null) {
    return (
      <ReadyMain className={MAIN}>
        <PageHeader back={{ href: LIST_HREF, label: "Học viên chưa có lớp" }} title="Gán lớp" />
        <SectionCard title="Không còn trong danh sách">
          <EmptyState
            title="Học viên này không còn trong danh sách chưa có lớp"
            description="Có thể họ đã được gán lớp. Quay lại danh sách để xem người còn lại."
            action={<ButtonLink href={LIST_HREF} variant="secondary">Về danh sách</ButtonLink>}
          />
        </SectionCard>
      </ReadyMain>
    );
  }
  return (
    <ReadyMain className={MAIN}>
      <PageHeader
        back={{ href: LIST_HREF, label: "Học viên chưa có lớp" }}
        title="Gán lớp"
        subtitle={learner.email === null ? learner.ho_ten : `${learner.ho_ten} · ${learner.email}`}
      />
      <ChonLop learner={learner} cohorts={cohorts} />
    </ReadyMain>
  );
}

export function StaffGanLopScreen({ userId }: { userId: string }) {
  const { me } = useShellSession();
  if (me === null) return <MeFailed />;
  if (!laQuanTri(me.roles)) {
    return (
      <main className={`${KHUNG_HEP} py-4`}>
        <ForbiddenState message={FORBIDDEN_QUAN_TRI} />
      </main>
    );
  }
  return <Than userId={userId} />;
}
