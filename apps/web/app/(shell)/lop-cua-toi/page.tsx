"use client";

/**
 * `/lop-cua-toi` — "Tổng quan" của học viên chưa chọn lớp (`SPEC-web-ui §4.3`, DC-redesign-phase4 §4.4c,
 * DC-web-hoc-vien-13-10 §2, DC-lop-cua-toi-trang-thai-ghi-danh). Ghi danh chia ba nhóm theo
 * `enrollmentAccess`: vào được · chờ (`pending`/`deferred`) · đã rời. Bốn trạng thái dưới dòng chào:
 *  - A0: chưa có ghi danh nào ⇒ `EmptyState` kèm nút sang `/khoa-hoc`.
 *  - Chỉ có ghi danh đã rời ⇒ "Chưa có lớp đang học" và nhóm "Lớp đã rời" mở sẵn.
 *  - A1: mọi lớp vào được đã kết thúc, không có lớp chờ ⇒ thẻ "Đã học xong" và danh sách "Lớp đã học" mở sẵn.
 *  - B: còn lớp đang học hoặc lớp chờ ⇒ thẻ lớp (lớp chờ ở cuối, không có nút vào lớp); lớp đã kết thúc
 *    nằm sau nút "Xem lớp đã học".
 * Thẻ lớp `live` chưa kết thúc hiện thêm "Buổi tiếp theo" (lịch R-03, buổi chưa qua và chưa huỷ sớm nhất).
 * Nhóm "Lớp đã rời" (đóng sẵn, trừ khi là nội dung duy nhất) đứng sau cùng. Khối "Lịch học bù" (mọi lớp gốc
 * vào được, kể cả đã kết thúc) đứng trên danh sách lớp khi có buổi bù chưa kết thúc.
 */

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { AlignLeft, CalendarDays, CheckCircle2, ChevronRight } from "lucide-react";
import { MeFailed } from "@/components/shell/MeFailed";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { CourseCover } from "@/components/course/CourseCover";
import { CourseProgress } from "@/components/course/CourseProgress";
import { HocBuList } from "@/components/course/HocBuList";
import { EmptyState, ErrorState, ForbiddenState, MyCohortsLoadingState, ReadyMain } from "@/components/ui/states";
import { PageHeader } from "@/components/ui/page-header";
import { SectionCard } from "@/components/ui/section-card";
import { ApiError, getCohortSessions, getMyEnrollments } from "@/lib/api";
import { isSelfPaced, resolveNextLesson } from "@/lib/delivery-mode";
import { formatDateOnly, formatSessionWhen } from "@/lib/format";
import { hocBuChuaKetThuc, loadHocBuCuaLop, type HocBuEntry } from "@/lib/hoc-bu";
import { groupLiveSchedule } from "@/lib/schedule-groups";
import type { CohortSession, MyEnrollment } from "@/lib/schemas";
import { FORBIDDEN_HOC_VIEN } from "@/lib/messages";
import { useShellSession } from "@/lib/shell-session";
import { cachGoiTuMe, cachGoiVietHoaTuMe, danhXungTuMe } from "@/lib/cach-goi";
import { EMAIL_LIEN_HE, SDT_LIEN_HE, SDT_LIEN_HE_HIEN_THI } from "@/lib/lien-he";
import { enrollmentAccess, enrollmentStatusBadge, myCohortBadge } from "@/lib/status";
import { useAsync } from "@/lib/use-async";
import { cn } from "@/lib/utils";
import { KHUNG_HEP } from "@/lib/page-width";

const CLOCK_TICK_MS = 30_000;
const KHOA_HOC_HREF = "/khoa-hoc";
const LABEL_KHOA_HOC = "Xem các khoá học đang mở";
const LINK_LIEN_HE = "kieu-body-admin inline-flex min-h-11 items-center font-medium text-primary underline";
const PAGE_WIDTH = `${KHUNG_HEP} py-4`;

/** Một dòng giải thích cho ghi danh nhóm "chờ"; trạng thái nào ngoài hai giá trị này không vào nhóm đó. */
const GIAI_THICH_CHO: Readonly<Record<string, string>> = {
  pending: "Lớp sẽ mở khi trung tâm xác nhận ghi danh.",
  deferred: "Đang bảo lưu. Muốn học tiếp, nhắn Bé Thông trên Zalo hoặc liên hệ trung tâm.",
};

/** in_progress trước → sắp học → đã xong. Sắp ở CLIENT vì R-02 không nhận sort. */
const ORDER: Record<string, number> = { in_progress: 0, upcoming: 1, enrollment_open: 1, draft: 2, completed: 3, archived: 4 };

/** H1 — lớp "đã học xong" = lớp đã kết thúc hoặc đã lưu trữ. */
function isFinishedCohort(status: string): boolean {
  return status === "completed" || status === "archived";
}

interface CohortRow {
  readonly enrollment: MyEnrollment;
  /** H2 — `/lop-cua-toi/{id}/buoi/{sessionId}` của bài kế tiếp; `null` khi không có nút "Tiếp tục học". */
  readonly continueHref: string | null;
  /** Lớp tự học chưa kết thúc mà học viên đã xong mọi bài: hiện "Đã hoàn thành" thay cho "Tiếp tục học". */
  readonly lessonsDone: boolean;
  /** Lịch của lớp `live` chưa kết thúc (R-03); rỗng khi không tải được hoặc không thuộc nhóm đó. Buổi kế tiếp tính lúc vẽ theo đồng hồ của trang. */
  readonly liveSessions: readonly CohortSession[];
}

interface PageData {
  readonly rows: readonly CohortRow[];
  readonly hocBu: readonly HocBuEntry[];
}

/**
 * H2 — bài kế tiếp theo ĐÚNG `resolveNextLesson` (cùng luật Home lớp) cho lớp tự học; lớp `live` lấy lịch để
 * hiện "Buổi tiếp theo". Chỉ tải buổi cho lớp vào được, chưa kết thúc. R-03 lỗi khác 401 ⇒ lớp đó rơi về
 * thẻ không có nút "Tiếp tục học"/dòng buổi tiếp theo, trang vẫn hiện.
 */
async function loadRow(enrollment: MyEnrollment): Promise<CohortRow> {
  const khongCoBuoi: CohortRow = { enrollment, continueHref: null, lessonsDone: false, liveSessions: [] };
  if (enrollmentAccess(enrollment.status) !== "vao_duoc" || isFinishedCohort(enrollment.cohort.status)) return khongCoBuoi;
  try {
    const sessions = await getCohortSessions(enrollment.cohort.id);
    if (!isSelfPaced(enrollment.cohort)) return { ...khongCoBuoi, liveSessions: sessions };
    const next = resolveNextLesson(sessions);
    return {
      ...khongCoBuoi,
      continueHref: next === null ? null : `/lop-cua-toi/${enrollment.cohort.id}/buoi/${next.id}`,
      lessonsDone: sessions.length > 0 && sessions.every((session) => session.lesson_progress.status === "completed"),
    };
  } catch (error) {
    if (error instanceof ApiError && error.kind === "unauthorized") throw error;
    return khongCoBuoi;
  }
}

/** Lịch học bù tải cho MỌI ghi danh vào được, kể cả lớp gốc đã kết thúc hoặc lưu trữ. */
async function loadPage(): Promise<PageData> {
  const enrollments = await getMyEnrollments();
  const [rows, hocBu] = await Promise.all([
    Promise.all(enrollments.map(loadRow)),
    Promise.all(
      enrollments.map((enrollment) =>
        enrollmentAccess(enrollment.status) === "vao_duoc" ? loadHocBuCuaLop(enrollment.cohort.id) : Promise.resolve([]),
      ),
    ),
  ]);
  return { rows, hocBu: hocBu.flat() };
}

function unitOf(cohort: MyEnrollment["cohort"]): "bài" | "buổi" {
  return isSelfPaced(cohort) ? "bài" : "buổi";
}

function LienHeTrungTam() {
  return (
    <p className="-mt-2 flex flex-wrap items-center gap-x-3">
      {SDT_LIEN_HE !== null ? <a href={`tel:${SDT_LIEN_HE}`} className={LINK_LIEN_HE}>{SDT_LIEN_HE_HIEN_THI}</a> : null}
      <a href={`mailto:${EMAIL_LIEN_HE}`} className={LINK_LIEN_HE}>{EMAIL_LIEN_HE}</a>
    </p>
  );
}

function CohortDetails({ e }: { e: MyEnrollment }) {
  return (
    <div className="kieu-caption mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-text-tertiary">
      <span className="inline-flex items-center gap-1.5">
        <CalendarDays aria-hidden="true" className="size-3.5" />
        Khai giảng {formatDateOnly(e.cohort.start_date)}
      </span>
      <span className="inline-flex items-center gap-1.5">
        <AlignLeft aria-hidden="true" className="size-3.5" />
        Mã lớp: {e.cohort.code}
      </span>
    </div>
  );
}

/** Ghi danh nhóm "chờ": nhãn ghi danh thay nhãn lớp, không có đường vào lớp. */
function PendingItem({ row }: { row: CohortRow }) {
  const e = row.enrollment;
  return (
    <li>
      <Card className="overflow-hidden">
        <CourseCover variant="strip" title={e.cohort.course.title} thumbnailUrl={e.cohort.course.thumbnailUrl ?? null} />
        <CardBody>
          <div className="flex items-start justify-between gap-3">
            <p className="kieu-title-sm line-clamp-2 min-w-0 break-words">{e.cohort.title}</p>
            <Badge badge={enrollmentStatusBadge(e.status)} className="shrink-0" />
          </div>
          <CohortDetails e={e} />
          <p className="kieu-body-admin mt-3 text-muted-foreground">{GIAI_THICH_CHO[e.status]}</p>
          <LienHeTrungTam />
        </CardBody>
      </Card>
    </li>
  );
}

/** Buổi chưa kết thúc, chưa huỷ, sớm nhất của lớp `live`. Tên buổi và giờ đúng như R-03 trả (buổi chưa mở là "Buổi N"). */
function BuoiTiepTheo({ row, now }: { row: CohortRow; now: Date }) {
  const next = groupLiveSchedule(row.liveSessions, now).next;
  if (next === null) return null;
  return (
    <div className="mt-3">
      <p className="kieu-caption text-text-tertiary">Buổi tiếp theo</p>
      <p className="kieu-than-strong line-clamp-2 break-words">{next.lesson.title}</p>
      <p className="kieu-caption tabular-nums text-text-tertiary">
        {formatSessionWhen(next.session_date, next.end_time, row.enrollment.cohort.timezone, now)}
      </p>
    </div>
  );
}

function CohortItem({ row, now }: { row: CohortRow; now: Date | null }) {
  const e = row.enrollment;
  const vaoLop = `/lop-cua-toi/${e.cohort.id}`;
  return (
    <li>
      <Card className="overflow-hidden">
        <CourseCover variant="strip" title={e.cohort.course.title} thumbnailUrl={e.cohort.course.thumbnailUrl ?? null} />
        {/* Cả thẻ là một `<a>` + chevron phải (SPEC-giao-dien-phase1 §3.1). Nút "Tiếp tục học" trỏ nơi khác nên nằm NGOÀI
            link này (một `<a>` không lồng `<a>`), ngay dưới trong cùng thẻ. */}
        <Link
          href={vaoLop}
          className="flex min-h-11 w-full items-center justify-between gap-3 p-5 transition-colors hover:bg-primary-fill"
        >
          <div className="min-w-0 flex-1">
            <div className="flex items-start justify-between gap-3">
              <p className="kieu-title-sm line-clamp-2 min-w-0 break-words">{e.cohort.title}</p>
              <span className="flex shrink-0 flex-wrap justify-end gap-1.5">
                {e.status === "suspended" && <Badge badge={enrollmentStatusBadge(e.status)} />}
                <Badge badge={myCohortBadge(e.cohort.status, e.status)} />
              </span>
            </div>
            <CohortDetails e={e} />
            <div className="mt-3">
              <CourseProgress completed={e.progress.lessons_completed} total={e.progress.lessons_total} unit={unitOf(e.cohort)} />
            </div>
            {now === null ? null : <BuoiTiepTheo row={row} now={now} />}
            {row.lessonsDone && (
              <span className="kieu-body-admin mt-3 inline-flex items-center gap-1 font-medium text-success-ink">
                <CheckCircle2 aria-hidden="true" className="size-4" />
                Đã hoàn thành
              </span>
            )}
            <span className="kieu-label mt-3 block text-primary">Vào lớp</span>
          </div>
          <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
        </Link>
        {row.continueHref !== null && (
          <div className="px-5 pb-5">
            <ButtonLink href={row.continueHref} size="lg">
              Tiếp tục học
              <ChevronRight aria-hidden="true" />
            </ButtonLink>
          </div>
        )}
      </Card>
    </li>
  );
}

/** Một lớp đã kết thúc: cả dòng là link xem lại. */
function FinishedItem({ row }: { row: CohortRow }) {
  const e = row.enrollment;
  return (
    <li>
      <Link
        href={`/lop-cua-toi/${e.cohort.id}`}
        className="flex min-h-11 items-center justify-between gap-3 px-4 py-3 hover:bg-surface-muted"
      >
        <span className="min-w-0">
          <span className="kieu-than-strong line-clamp-2 block break-words">{e.cohort.title}</span>
          <span className="kieu-caption mt-0.5 block text-text-tertiary">
            Mã lớp: {e.cohort.code} · Đã học {e.progress.lessons_completed}/{e.progress.lessons_total} {unitOf(e.cohort)}
          </span>
          <span className="mt-1.5 flex flex-wrap gap-1.5">
            {e.status === "suspended" && <Badge badge={enrollmentStatusBadge(e.status)} />}
            <Badge badge={myCohortBadge(e.cohort.status, e.status)} />
          </span>
        </span>
        <span className="kieu-body-admin inline-flex shrink-0 items-center gap-1 font-medium text-primary">
          Xem lại lớp
          <ChevronRight aria-hidden="true" className="size-4" />
        </span>
      </Link>
    </li>
  );
}

function FinishedList({ rows, id }: { rows: readonly CohortRow[]; id?: string }) {
  return (
    <ul id={id} className="list-none divide-y divide-border p-0">
      {rows.map((row) => <FinishedItem key={row.enrollment.id} row={row} />)}
    </ul>
  );
}

/** Một ghi danh đã kết thúc: tên lớp, mã lớp, nhãn ghi danh — không có đường vào lớp. */
function LeftItem({ row }: { row: CohortRow }) {
  const e = row.enrollment;
  return (
    <li className="px-4 py-3">
      <span className="kieu-than-strong line-clamp-2 block break-words">{e.cohort.title}</span>
      <span className="kieu-caption mt-0.5 block text-text-tertiary">Mã lớp: {e.cohort.code}</span>
      <Badge badge={enrollmentStatusBadge(e.status)} className="mt-1.5" />
    </li>
  );
}

function LeftList({ rows, id }: { rows: readonly CohortRow[]; id?: string }) {
  return (
    <ul id={id} className="list-none divide-y divide-border p-0">
      {rows.map((row) => <LeftItem key={row.enrollment.id} row={row} />)}
    </ul>
  );
}

/** Thẻ chính khi không còn lớp đang học (Card Thường: không phải việc tiếp theo nên không Nổi bật). */
function CompletedHero({ soLop, cachGoi }: { soLop: number; cachGoi: string }) {
  return (
    <Card>
      <CardBody>
        <CardHeader eyebrow="Đã học xong" title={`${cachGoi} đã học xong ${soLop} lớp.`} />
        <ButtonLink href={KHOA_HOC_HREF} size="lg">
          {LABEL_KHOA_HOC}
        </ButtonLink>
      </CardBody>
    </Card>
  );
}

export default function MyCohortsPage() {
  const router = useRouter();
  const { me } = useShellSession();
  const state = useAsync("my-cohorts", loadPage);
  const [showFinished, setShowFinished] = useState(false);
  const [showLeft, setShowLeft] = useState(false);
  const [now, setNow] = useState<Date | null>(null);

  useEffect(() => {
    setNow(new Date());
    const timer = setInterval(() => setNow(new Date()), CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (state.status === "error" && state.unauthorized) router.replace("/dang-nhap");
  }, [state, router]);

  if (me === null) return <MeFailed />;
  if (state.status === "loading") return <main className={PAGE_WIDTH}><MyCohortsLoadingState /></main>;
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

  const sorted = [...state.data.rows].sort((a, b) => {
    const d = (ORDER[a.enrollment.cohort.status] ?? 9) - (ORDER[b.enrollment.cohort.status] ?? 9);
    return d !== 0 ? d : b.enrollment.cohort.start_date.localeCompare(a.enrollment.cohort.start_date);
  });
  const accessible = sorted.filter((row) => enrollmentAccess(row.enrollment.status) === "vao_duoc");
  const pending = sorted.filter((row) => enrollmentAccess(row.enrollment.status) === "cho");
  const left = sorted.filter((row) => enrollmentAccess(row.enrollment.status) === "da_roi");
  const active = [...accessible.filter((row) => !isFinishedCohort(row.enrollment.cohort.status)), ...pending];
  const finished = accessible.filter((row) => isFinishedCohort(row.enrollment.cohort.status));
  const leftGroup =
    left.length === 0 ? null : (
      <Card className="overflow-hidden">
        <div className="p-3">
          <Button
            variant="secondary"
            aria-expanded={showLeft}
            aria-controls="lop-da-roi"
            onClick={() => setShowLeft((v) => !v)}
          >
            Lớp đã rời ({left.length})
          </Button>
        </div>
        {showLeft && <LeftList rows={left} id="lop-da-roi" />}
      </Card>
    );

  return (
    <ReadyMain className={cn(PAGE_WIDTH, "flex flex-col gap-5 pb-10")}>
      <PageHeader greeting={`Chào ${cachGoiTuMe(me)}`} title="Lớp của tôi" />

      {sorted.length === 0 ? (
        // §6.2 — rỗng THẬT. Nguyên nhân hay gặp nhất là đăng nhập nhầm email,
        // nên phải nói ra, đừng để người dùng tưởng mất lớp.
        <Card>
          <CardBody>
            <EmptyState
              title="Chưa thấy lớp nào"
              description={`Tài khoản ${me.email} chưa có lớp nào. Nếu ${danhXungTuMe(me)} đã đăng ký, có thể đã đăng nhập bằng email khác với email dùng lúc đăng ký khoá học.`}
              action={<ButtonLink href={KHOA_HOC_HREF}>{LABEL_KHOA_HOC}</ButtonLink>}
            />
          </CardBody>
        </Card>
      ) : (
        <>
          {now === null ? null : <HocBuList items={hocBuChuaKetThuc(state.data.hocBu, now)} now={now} />}
          {active.length === 0 && finished.length === 0 ? (
            <>
              <Card>
                <CardBody>
                  <EmptyState
                    title="Chưa có lớp đang học"
                    description="Các lớp trước đây nằm ở mục Lớp đã rời bên dưới."
                    action={<ButtonLink href={KHOA_HOC_HREF}>{LABEL_KHOA_HOC}</ButtonLink>}
                  />
                </CardBody>
              </Card>
              <SectionCard title={`Lớp đã rời (${left.length})`} bodyClassName="p-0">
                <LeftList rows={left} />
              </SectionCard>
            </>
          ) : active.length === 0 ? (
            <>
              <CompletedHero soLop={finished.length} cachGoi={cachGoiVietHoaTuMe(me)} />
              <SectionCard title="Lớp đã học" bodyClassName="p-0">
                <FinishedList rows={finished} />
              </SectionCard>
              {leftGroup}
            </>
          ) : (
            <>
              <ul className="flex list-none flex-col gap-5 p-0">
                {active.map((row) =>
                  enrollmentAccess(row.enrollment.status) === "cho"
                    ? <PendingItem key={row.enrollment.id} row={row} />
                    : <CohortItem key={row.enrollment.id} row={row} now={now} />,
                )}
              </ul>
              {finished.length > 0 && (
                <Card className="overflow-hidden">
                  <div className="p-3">
                    <Button
                      variant="secondary"
                      aria-expanded={showFinished}
                      aria-controls="lop-da-hoc"
                      onClick={() => setShowFinished((v) => !v)}
                    >
                      {showFinished ? "Ẩn lớp đã học" : `Xem lớp đã học (${finished.length})`}
                    </Button>
                  </div>
                  {showFinished && <FinishedList rows={finished} id="lop-da-hoc" />}
                </Card>
              )}
              {leftGroup}
              <Card>
                <CardBody className="p-2">
                  <ButtonLink href={KHOA_HOC_HREF} variant="ghost">
                    {LABEL_KHOA_HOC}
                    <ChevronRight aria-hidden="true" />
                  </ButtonLink>
                </CardBody>
              </Card>
            </>
          )}
        </>
      )}
    </ReadyMain>
  );
}
