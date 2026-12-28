"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/states";
import { formatShortDate } from "@/lib/format";
import { sapLopStaff } from "@/lib/staff-cohort-order";
import { cohortStatusBadge } from "@/lib/status";
import type { StaffCohort } from "@/lib/schemas";

/**
 * Danh sách lớp — dùng chung `/giang-vien` và `/quan-tri` (`§5.1`).
 *
 * Khác nhau đúng hai thứ: đường dẫn con và câu của màn rỗng. Cả hai vào bằng
 * prop, nên không có nhánh `if (laAdmin)` nào ở đây — "màn nào hiện gì" đọc từ
 * chỗ gọi là biết.
 *
 * Mỗi lớp là MỘT link cả thẻ (`SPEC-giao-dien-phase1 §6.2`). Lớp `archived` gom vào một dòng cuối, mở tại chỗ
 * bằng nút "Xem".
 */
export function StaffCohortList({
  cohorts,
  basePath,
  emptyTitle,
  emptyDescription,
}: {
  cohorts: readonly StaffCohort[];
  basePath: "/giang-vien" | "/quan-tri";
  emptyTitle: string;
  emptyDescription: string;
}) {
  const [luuTruMo, setLuuTruMo] = useState(false);
  const luuTruId = useId();

  if (cohorts.length === 0) {
    // RỖNG THẬT — §6.1. Phải là giao diện KHÁC màn lỗi (`SPEC-web-ui §6`).
    return (
      <Card as="section" className="p-5">
        <EmptyState title={emptyTitle} description={emptyDescription} />
      </Card>
    );
  }

  const { dangDung, luuTru } = sapLopStaff(cohorts);

  return (
    <div className="flex flex-col gap-5">
      {dangDung.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-5 p-0">
          {dangDung.map((c) => (
            <CohortItem key={c.id} c={c} basePath={basePath} />
          ))}
        </ul>
      ) : null}
      {luuTru.length > 0 ? (
        <section aria-label="Lớp đã lưu trữ" className="flex flex-col gap-5">
          <div className="flex min-h-11 items-center justify-between gap-3 rounded-[var(--radius-lg)] bg-muted px-4 py-2">
            <p className="kieu-than text-text-tertiary">Đã lưu trữ ({luuTru.length} lớp)</p>
            <button
              type="button"
              aria-expanded={luuTruMo}
              aria-controls={luuTruId}
              onClick={() => setLuuTruMo((mo) => !mo)}
              className="kieu-label inline-flex min-h-11 min-w-11 items-center justify-center text-primary"
            >
              {luuTruMo ? "Ẩn" : "Xem"}
            </button>
          </div>
          {luuTruMo ? (
            <ul id={luuTruId} className="m-0 flex list-none flex-col gap-5 p-0">
              {luuTru.map((c) => (
                <CohortItem key={c.id} c={c} basePath={basePath} />
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

/** "Bắt đầu T3, 20/10 · 0/10 học viên" — vế nào dữ liệu không có thì bỏ. */
function cohortMetadata(c: StaffCohort): string {
  const cacVe: string[] = [];
  // ⚠️ "UTC" Ở ĐÂY LÀ CỐ Ý, ĐỪNG ĐỔI SANG `c.timezone`.
  // `start_date` là cột DATE — chuỗi "YYYY-MM-DD", KHÔNG mang
  // phần giờ. Ghép `T00:00:00.000Z` rồi format theo UTC sẽ in
  // ĐÚNG cái ngày đang lưu. Format nó theo múi giờ của lớp là
  // đẩy mốc nửa đêm UTC sang múi khác ⇒ LỆCH MỘT NGÀY với mọi
  // múi âm, và lệch im lặng — không lỗi, không test đỏ.
  // (Các mốc CÓ giờ — `session_date`, `end_time` — thì ngược
  // lại: phải theo `timezone` của lớp. Xem `StaffSessionItem`.)
  if (/^\d{4}-\d{2}-\d{2}/.test(c.start_date)) cacVe.push(`Bắt đầu ${formatShortDate(`${c.start_date.slice(0, 10)}T00:00:00.000Z`, "UTC")}`);
  if (Number.isFinite(c.enrolled_count) && Number.isFinite(c.capacity)) cacVe.push(`${c.enrolled_count}/${c.capacity} học viên`);
  return cacVe.join(" · ");
}

function CohortItem({ c, basePath }: { c: StaffCohort; basePath: "/giang-vien" | "/quan-tri" }) {
  const metadata = cohortMetadata(c);
  return (
    <li>
      <Card>
        <Link
          href={`${basePath}/${c.id}`}
          className="flex min-h-11 items-center justify-between gap-3 rounded-[var(--radius-lg)] p-5 focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="min-w-0 flex-1">
            <span className="kieu-label-sm uppercase block text-text-tertiary">{c.code}</span>
            <span className="kieu-title-sm mt-1 block break-words text-foreground">{c.title}</span>
            {metadata === "" ? null : <span className="kieu-body-admin mt-1 block tabular-nums text-text-tertiary">{metadata}</span>}
            <Badge badge={cohortStatusBadge(c.status)} className="mt-2" />
          </span>
          <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-text-tertiary" />
        </Link>
      </Card>
    </li>
  );
}
