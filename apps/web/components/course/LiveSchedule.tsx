"use client";

import { useState } from "react";
import { ArrowRight, ChevronDown } from "lucide-react";
import { SessionList } from "@/components/course/SessionList";
import { SessionLocationInfo } from "@/components/course/SessionLocation";
import { ButtonLink } from "@/components/ui/button";
import { SectionCard } from "@/components/ui/section-card";
import { formatSessionWhen, timezoneLabel } from "@/lib/format";
import { groupLiveSchedule, UPCOMING_VISIBLE } from "@/lib/schedule-groups";
import type { CohortSession } from "@/lib/schemas";

/**
 * Lịch lớp `live` theo ba nhóm Tiếp theo / Sắp tới / Đã học (brief §15, §38.5–38.6). Nhóm rỗng không hiện. Các thẻ xếp
 * dọc theo khoảng cách của trang chứa; câu múi giờ (SPEC-giao-dien-phase1 §2.2) ghi một lần ở chân thẻ cuối cùng.
 * "Đã học" mở sẵn và đặt buổi mới nhất lên đầu: học viên vào lịch để xem lại buổi vừa học, không phải bấm mở mục gập.
 */
export function LiveSchedule({
  sessions,
  timeZone,
  cohortId,
  now,
}: {
  sessions: readonly CohortSession[];
  timeZone: string;
  cohortId: number;
  now: Date;
}) {
  const [showAll, setShowAll] = useState(false);
  const { next, upcoming, past } = groupLiveSchedule(sessions, now);
  const visibleUpcoming = showAll ? upcoming : upcoming.slice(0, UPCOMING_VISIBLE);
  const theCuoi = past.length > 0 ? "da-hoc" : upcoming.length > 0 ? "sap-toi" : next !== null ? "tiep-theo" : null;
  const cauMuiGio = (the: typeof theCuoi) =>
    the === theCuoi ? <p className="kieu-caption mt-3 text-text-tertiary">Tất cả giờ theo {timezoneLabel(timeZone)}.</p> : null;

  return (
    <>
      {next !== null ? (
        <SectionCard title="Tiếp theo" variant="noi-bat">
          <p className="kieu-title-sm">{next.lesson.title}</p>
          <p className="kieu-caption mt-1 tabular-nums text-text-tertiary">
            {formatSessionWhen(next.session_date, next.end_time, timeZone, now)}
          </p>
          {next.location !== null ? (
            <div className="mt-2">
              <SessionLocationInfo location={next.location} />
            </div>
          ) : null}
          <ButtonLink href={`/lop-cua-toi/${cohortId}/buoi/${next.id}`} className="mt-3">
            Xem buổi học <ArrowRight className="size-4" aria-hidden="true" />
          </ButtonLink>
          {cauMuiGio("tiep-theo")}
        </SectionCard>
      ) : null}
      {upcoming.length > 0 ? (
        <SectionCard title="Sắp tới">
          <SessionList sessions={visibleUpcoming} timeZone={timeZone} cohortId={cohortId} now={now} />
          {!showAll && upcoming.length > UPCOMING_VISIBLE ? (
            <button
              type="button"
              className="mt-2 inline-flex min-h-11 items-center kieu-body-admin font-medium text-primary underline"
              onClick={() => setShowAll(true)}
            >
              Xem toàn bộ lịch ({upcoming.length} buổi)
            </button>
          ) : null}
          {cauMuiGio("sap-toi")}
        </SectionCard>
      ) : null}
      {past.length > 0 ? (
        <SectionCard title="Đã học">
          <details data-testid="lich-da-hoc" className="group" open>
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 kieu-body-admin font-medium text-primary [&::-webkit-details-marker]:hidden">
              <span>{past.length} buổi đã qua</span>
              <ChevronDown aria-hidden="true" className="size-4 shrink-0 transition-transform group-open:rotate-180" />
            </summary>
            <SessionList sessions={[...past].reverse()} timeZone={timeZone} cohortId={cohortId} now={now} finished />
          </details>
          {cauMuiGio("da-hoc")}
        </SectionCard>
      ) : null}
    </>
  );
}
