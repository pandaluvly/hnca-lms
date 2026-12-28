"use client";

import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { SectionCard } from "@/components/ui/section-card";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { getAdminOverview, getWebsiteOrdersNeedsReviewCount } from "@/lib/api";
import type { AdminOverview as AdminOverviewData } from "@/lib/schemas";
import { formatSessionDay, formatTime, GIO_VIET_NAM } from "@/lib/format";
import type { StatusBadge } from "@/lib/status";
import { useAsync } from "@/lib/use-async";

/** Số buổi "Buổi trong 7 ngày tới" hiện trước khi bấm "Xem thêm". */
const BUOI_7_NGAY_TRAN = 8;

/** Khối con trong thẻ "Cần chú ý": nền `--color-surface-page`, tiêu đề + chip số bên phải, nội dung bên dưới. */
function KhoiCanChuY({ title, chip, children }: { title: string; chip: StatusBadge; children: ReactNode }) {
  return (
    <section aria-label={title} className="rounded-[var(--radius)] bg-background p-4">
      <div className="flex items-start justify-between gap-3">
        <h3 className="kieu-than-strong text-foreground">{title}</h3>
        <Badge badge={chip} className="shrink-0" />
      </div>
      {children}
    </section>
  );
}

/** Hàng liên kết trong khối con: chữ chính + chữ phụ, cả hàng là link. */
function HangLienKet({ href, title, meta, linkRef }: { href: string; title: string; meta?: string; linkRef?: React.Ref<HTMLAnchorElement> }) {
  return (
    <Link ref={linkRef} href={href} className="flex min-h-11 items-center justify-between gap-3 py-1">
      <span className="min-w-0">
        <span className="kieu-than-strong block text-foreground">{title}</span>
        {meta === undefined ? null : <span className="kieu-caption mt-0.5 block text-text-tertiary">{meta}</span>}
      </span>
      <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-text-tertiary" />
    </Link>
  );
}

/**
 * Hàng "Đơn website cần xử lý" (`.ai/DR-website-orders-needs-review.md` §4): số đơn `needs_review`, dẫn tới
 * `/quan-tri/don-website`. Lỗi tải số đếm không chặn trang quản trị — hàng vẫn dẫn tới danh sách.
 */
function DonWebsiteRow() {
  const state = useAsync("quan-tri-don-website-dem", getWebsiteOrdersNeedsReviewCount);
  const chip: StatusBadge =
    state.status === "loading"
      ? { label: "Đang tải…", tone: "neutral" }
      : state.status === "error"
        ? { label: "Chưa tải được số đơn", tone: "neutral" }
        : { label: `${state.data} đơn`, tone: state.data > 0 ? "warning" : "neutral" };
  return (
    <Link
      href="/quan-tri/don-website"
      className="flex min-h-11 items-center justify-between gap-3 rounded-[var(--radius)] bg-background px-4 py-3"
    >
      <span className="kieu-than font-medium text-foreground">Đơn website cần xử lý</span>
      <span className="flex shrink-0 items-center gap-2">
        <Badge badge={chip} />
        <ChevronRight aria-hidden="true" className="size-5 text-text-tertiary" />
      </span>
    </Link>
  );
}

/** Các nhóm trong thẻ "Cần chú ý"; không nhóm nào có việc ⇒ một EmptyState. */
function NhomCanChuY({ attention, now }: { attention: AdminOverviewData["attention"]; now: Date }) {
  const { sessions_missing_venue: thieuDiaDiem, open_sessions_without_deadline: thieuHan, learners_without_class: chuaGanLop, cohorts_without_documents: thieuTaiLieu } = attention;
  const coCanChuY = thieuDiaDiem.length > 0 || thieuHan.length > 0 || chuaGanLop.count > 0 || thieuTaiLieu.length > 0;
  if (!coCanChuY) return <EmptyState title="Không có việc cần chú ý" description="Việc cần xử lý trong các lớp sẽ hiện ở đây." />;
  return (
    <>
      {chuaGanLop.count > 0 ? (
        <KhoiCanChuY title="Học viên chưa được gán lớp" chip={{ label: `${chuaGanLop.count} học viên`, tone: "warning" }}>
          <p className="kieu-body-admin mt-2 text-muted-foreground">{chuaGanLop.sample.map((learner) => learner.display_name).join(" · ")}</p>
          <HangLienKet href="/quan-tri/hoc-vien/chua-co-lop" title="Gán lớp" />
        </KhoiCanChuY>
      ) : null}
      {thieuDiaDiem.length > 0 ? (
        <KhoiCanChuY title="Buổi chưa có link hoặc địa điểm" chip={{ label: `${thieuDiaDiem.length} buổi`, tone: "warning" }}>
          <ul className="m-0 mt-1 list-none p-0">
            {thieuDiaDiem.map((session) => (
              <li key={session.session_id}>
                <HangLienKet
                  href={`/quan-tri/${session.cohort_id}`}
                  title={session.cohort_code}
                  meta={`${formatSessionDay(session.session_date, GIO_VIET_NAM, now)} · ${formatTime(session.session_date, GIO_VIET_NAM)}`}
                />
              </li>
            ))}
          </ul>
        </KhoiCanChuY>
      ) : null}
      {thieuHan.length > 0 ? (
        <KhoiCanChuY title="Bài tập đã mở chưa có hạn nộp" chip={{ label: `${thieuHan.length} bài`, tone: "warning" }}>
          <ul className="m-0 mt-1 list-none p-0">
            {thieuHan.map((assignment) => (
              <li key={assignment.session_id}>
                <HangLienKet href={`/quan-tri/${assignment.cohort_id}`} title={assignment.assignment_title} meta={assignment.cohort_code} />
              </li>
            ))}
          </ul>
        </KhoiCanChuY>
      ) : null}
      {thieuTaiLieu.length > 0 ? (
        <KhoiCanChuY title="Lớp chưa có tài liệu Bé Thông" chip={{ label: `${thieuTaiLieu.length} lớp`, tone: "warning" }}>
          <ul className="m-0 mt-1 list-none p-0">
            {thieuTaiLieu.map((cohort) => (
              <li key={cohort.cohort_id}>
                <HangLienKet href={`/quan-tri/${cohort.cohort_id}?the=tai-lieu`} title={cohort.title} meta={cohort.cohort_code} />
              </li>
            ))}
          </ul>
        </KhoiCanChuY>
      ) : null}
    </>
  );
}

/**
 * Thân của `/quan-tri` (`SPEC-giao-dien-phase1 §7.2`): các thẻ Cần chú ý → Buổi trong 7 ngày tới → Điểm danh 7 ngày
 * qua, lát cắt read model dành riêng cho academic/super admin. Thẻ đầu trang (`<h1>`) do `/quan-tri/page.tsx`
 * dựng; ở đây chỉ có `<h2>`/`<h3>`. Trả về nhiều thẻ anh em để trang tự xếp khoảng cách.
 *
 * Thẻ "Cần chú ý" luôn có mặt, kể cả khi tổng quan đang tải hoặc lỗi: hàng "Đơn website cần xử lý" là lời gọi riêng và
 * giữ nguyên chỗ trong cây nên không bị dựng lại (gọi lại số đơn) khi tổng quan tải xong. Hai thẻ còn lại chỉ có khi
 * có dữ liệu.
 *
 * Danh sách lớp đang chạy (`running_cohorts`) không còn ở đây: `/quan-tri/lop` liệt kê mọi lớp.
 */
export function AdminOverview() {
  const state = useAsync("admin-overview", getAdminOverview);
  const [xemHet, setXemHet] = useState(false);
  // Bấm "Xem thêm" thì nút biến mất ⇒ đưa focus tới buổi đầu tiên vừa hiện, không rơi về <body>.
  const buoiDauMoiHien = useRef<HTMLAnchorElement | null>(null);
  useEffect(() => {
    if (xemHet) buoiDauMoiHien.current?.focus();
  }, [xemHet]);

  const now = new Date();
  return (
    <>
      <SectionCard title="Cần chú ý">
        <div className="flex flex-col gap-3">
          {state.status === "loading" ? (
            <LoadingState />
          ) : state.status === "error" ? (
            <ErrorState message={state.message} onRetry={state.reload} />
          ) : (
            <NhomCanChuY attention={state.data.attention} now={now} />
          )}
          <DonWebsiteRow />
        </div>
      </SectionCard>
      {state.status === "ready" ? <BuoiVaDiemDanh data={state.data} now={now} xemHet={xemHet} onXemHet={() => setXemHet(true)} buoiDauMoiHien={buoiDauMoiHien} /> : null}
    </>
  );
}

function BuoiVaDiemDanh({
  data,
  now,
  xemHet,
  onXemHet,
  buoiDauMoiHien,
}: {
  data: AdminOverviewData;
  now: Date;
  xemHet: boolean;
  onXemHet: () => void;
  buoiDauMoiHien: React.Ref<HTMLAnchorElement>;
}) {
  const { upcoming_sessions: sessions, recent_attendance: attendance } = data;
  const sapTheoGio = [...sessions].sort((a, b) => Date.parse(a.session_date) - Date.parse(b.session_date));
  const buoiHien = xemHet ? sapTheoGio : sapTheoGio.slice(0, BUOI_7_NGAY_TRAN);
  const soBuoiAn = sapTheoGio.length - buoiHien.length;
  const soLopCoBuoi = new Set(sessions.map((session) => session.cohort_id)).size;
  return (
    <>
      <SectionCard title="Buổi trong 7 ngày tới">
        {sessions.length === 0 ? (
          <EmptyState title="Không có buổi nào trong 7 ngày tới" description="Buổi của lớp đang học sẽ hiện ở đây." />
        ) : (
          <>
            <p className="kieu-body-admin text-text-tertiary">{sessions.length} buổi · {soLopCoBuoi} lớp trong 7 ngày tới</p>
            <ul className="m-0 mt-2 list-none p-0">
              {buoiHien.map((session, index) => (
                <li key={session.id} className="border-b border-border last:border-b-0">
                  <HangLienKet
                    linkRef={index === BUOI_7_NGAY_TRAN ? buoiDauMoiHien : undefined}
                    href={`/quan-tri/${session.cohort_id}`}
                    title={session.lesson_title}
                    meta={`${formatSessionDay(session.session_date, GIO_VIET_NAM, now)} · ${formatTime(session.session_date, GIO_VIET_NAM)} · ${session.cohort_code}`}
                  />
                </li>
              ))}
            </ul>
            {soBuoiAn > 0 ? (
              <button type="button" className="kieu-label mt-2 inline-flex min-h-11 items-center text-primary" onClick={onXemHet}>
                Xem thêm ({soBuoiAn})
              </button>
            ) : null}
          </>
        )}
      </SectionCard>

      <SectionCard title="Điểm danh 7 ngày qua">
        {attendance.length === 0 ? (
          <EmptyState title="Chưa có buổi nào trong 7 ngày qua" description="Tỉ lệ điểm danh từng lớp sẽ hiện sau buổi đầu tiên." />
        ) : (
          <ul className="m-0 list-none p-0">
            {attendance.map((session) => (
              <li key={session.session_id} className="border-b border-border last:border-b-0">
                <Link href={`/quan-tri/${session.cohort_id}/buoi/${session.session_id}`} className="flex min-h-11 items-center justify-between gap-3 py-1">
                  <span className="min-w-0">
                    <span className="kieu-than-strong block text-foreground">{session.lesson_title}</span>
                    <span className="kieu-caption mt-0.5 block text-text-tertiary">
                      {session.cohort_code} · {formatSessionDay(session.session_date, GIO_VIET_NAM, now)}
                    </span>
                  </span>
                  <Badge
                    className="shrink-0"
                    badge={
                      session.attended_count === 0
                        ? { label: "Chưa ai điểm danh", tone: "neutral" }
                        : { label: `${session.attended_count}/${session.enrolled_count} có mặt`, tone: "primary" }
                    }
                  />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>
    </>
  );
}
