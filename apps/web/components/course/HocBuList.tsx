import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { SectionCard } from "@/components/ui/section-card";
import { formatSessionWhen } from "@/lib/format";
import type { HocBuEntry } from "@/lib/hoc-bu";

/**
 * Lịch học bù của học viên: mỗi dòng "Học bù buổi {n}: {tên buổi} — {ngày giờ theo mẫu buổi học}", bấm vào chi tiết buổi học bù
 * qua lớp gốc của dòng đó; giờ theo múi giờ của lớp chứa buổi bù. Không có lịch nào ⇒ không vẽ gì.
 */
export function HocBuList({ items, now, className }: { items: readonly HocBuEntry[]; now: Date; className?: string }) {
  if (items.length === 0) return null;
  return (
    <SectionCard title="Lịch học bù" className={className} bodyClassName="p-0">
      <ul className="divide-y divide-border">
        {items.map(({ cohortId, hocBu: it }) => (
          <li key={`${cohortId}:${it.id}`}>
            <Link
              href={`/lop-cua-toi/${cohortId}/buoi/${it.buoi_bu.id}`}
              className="flex min-h-11 items-center justify-between gap-3 px-4 py-3 hover:bg-surface-muted"
            >
              <span className="min-w-0 kieu-than font-medium text-text-primary">
                {`Học bù buổi ${it.buoi_goc.so_thu_tu}: ${it.buoi_goc.ten_buoi} — ${formatSessionWhen(it.buoi_bu.session_date, it.buoi_bu.end_time, it.buoi_bu.timezone, now)}`}
              </span>
              <ChevronRight className="size-4 shrink-0 text-text-tertiary" aria-hidden />
            </Link>
          </li>
        ))}
      </ul>
    </SectionCard>
  );
}
