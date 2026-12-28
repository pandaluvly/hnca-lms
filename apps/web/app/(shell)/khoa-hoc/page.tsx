"use client";

/**
 * `/khoa-hoc` — các khoá học HNCA đang giới thiệu (`.ai/DC-khoa-hoc-danh-muc.md`). Chỉ course quản trị
 * đã bật; mỗi course kèm lớp đang mở / sắp mở và giá. Chưa có nút mua.
 */

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ChevronRight, ExternalLink } from "lucide-react";
import { MeFailed } from "@/components/shell/MeFailed";
import { Badge } from "@/components/ui/badge";
import { CourseCover } from "@/components/course/CourseCover";
import { Card, CardBody } from "@/components/ui/card";
import { EmptyState, ErrorState, ForbiddenState, LoadingState, ReadyMain } from "@/components/ui/states";
import { PageHeader } from "@/components/ui/page-header";
import { getCatalogCourses } from "@/lib/api";
import { catalogPriceLabel, catalogStartLabel } from "@/lib/catalog";
import { staffLanding } from "@/lib/roles";
import type { CatalogCourse } from "@/lib/schemas";
import { useShellSession } from "@/lib/shell-session";
import { useAsync } from "@/lib/use-async";
import { KHUNG_HEP } from "@/lib/page-width";

const KHUNG = `${KHUNG_HEP} py-4`;

const TIEU_DE_CHI_HOC_VIEN = "Trang này dành cho học viên";
const MO_TA_CHI_HOC_VIEN = "Danh mục khoá học chỉ hiện với tài khoản học viên.";

const DONG_LOP = "flex flex-wrap items-baseline justify-between gap-2 rounded-[var(--radius)] border border-border px-3 py-2";

function CohortLine({ cohort }: { cohort: CatalogCourse["cohorts"][number] }) {
  return (
    <>
      <div className="min-w-0 flex-1">
        <p className="kieu-than font-medium">{cohort.title}</p>
        <p className="kieu-caption text-text-tertiary">{catalogStartLabel(cohort)}</p>
      </div>
      <p className="kieu-than-strong shrink-0 text-primary">{catalogPriceLabel(cohort.price)}</p>
    </>
  );
}

function CourseCard({ course }: { course: CatalogCourse }) {
  const landingUrl = course.landing_url ?? null;
  return (
    <li>
      <Card className="overflow-hidden">
        <CourseCover title={course.title} thumbnailUrl={course.thumbnailUrl ?? null} />
        <CardBody>
          <div className="flex items-start justify-between gap-3">
            <h2 className="kieu-title-sm min-w-0">{course.title}</h2>
            {course.my_cohort_id !== null ? (
              <Badge badge={{ label: "Đã đăng ký", tone: "success" }} className="shrink-0" />
            ) : null}
          </div>
          {course.description !== null ? (
            <p className="kieu-than mt-2 whitespace-pre-line text-muted-foreground">{course.description}</p>
          ) : null}
          {course.cohorts.length === 0 ? (
            <p className="kieu-body-admin mt-3 text-text-tertiary">Chưa mở lớp mới.</p>
          ) : (
            <ul className="mt-3 list-none space-y-2 p-0">
              {course.cohorts.map((co) => (
                <li key={co.id}>
                  {landingUrl !== null ? (
                    <a
                      href={landingUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`${co.title}, xem trang giới thiệu`}
                      className={`${DONG_LOP} min-h-11 text-foreground no-underline hover:bg-accent`}
                    >
                      <CohortLine cohort={co} />
                      <ExternalLink aria-hidden="true" className="size-4 shrink-0 self-center text-muted-foreground" />
                    </a>
                  ) : (
                    <div className={DONG_LOP}>
                      <CohortLine cohort={co} />
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
          {course.my_cohort_id !== null ? (
            <div className="mt-3 flex justify-end">
              <Link
                href={`/lop-cua-toi/${course.my_cohort_id}`}
                className="inline-flex min-h-11 items-center gap-1 kieu-body-admin font-medium text-primary underline"
              >
                Vào lớp của tôi
                <ChevronRight aria-hidden="true" className="size-4" />
              </Link>
            </div>
          ) : null}
        </CardBody>
      </Card>
    </li>
  );
}

export default function KhoaHocPage() {
  const router = useRouter();
  const { me } = useShellSession();
  const state = useAsync("catalog-courses", getCatalogCourses);

  useEffect(() => {
    if (state.status === "error" && state.unauthorized) router.replace("/dang-nhap");
  }, [state, router]);

  if (me === null) return <MeFailed />;
  const khuVuc = staffLanding(me.roles);
  if (state.status === "loading") return <main className={KHUNG}><LoadingState /></main>;
  if (state.status === "error")
    return (
      <main className={KHUNG}>
        <Card>
          <CardBody>
            {state.forbidden ? (
              <ForbiddenState title={TIEU_DE_CHI_HOC_VIEN} message={MO_TA_CHI_HOC_VIEN}>
                {khuVuc !== null ? (
                  <Link href={khuVuc.href} className="mt-3 inline-flex min-h-11 items-center kieu-body-admin font-medium text-primary underline">
                    {khuVuc.href === "/quan-tri" ? "Về khu quản trị" : "Về khu giảng viên"}
                  </Link>
                ) : null}
              </ForbiddenState>
            ) : (
              <ErrorState message={state.message} onRetry={state.reload} />
            )}
          </CardBody>
        </Card>
      </main>
    );

  return (
    <ReadyMain className={`${KHUNG} flex flex-col gap-5 pb-10`}>
      <PageHeader title="Khoá học" subtitle="Các khoá học Hưng Nghiệp Cùng AI đang mở." />
      {state.data.length === 0 ? (
        <Card>
          <CardBody>
            <EmptyState title="Hiện chưa có khoá học nào đang mở" description="Khi có khoá mới, khoá sẽ hiện ở đây." />
          </CardBody>
        </Card>
      ) : (
        <ul className="flex list-none flex-col gap-5 p-0">
          {state.data.map((course) => <CourseCard key={course.id} course={course} />)}
        </ul>
      )}
    </ReadyMain>
  );
}
