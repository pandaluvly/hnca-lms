import Link from "next/link";
import { ArrowRight, PlayCircle } from "lucide-react";
import { ButtonLink } from "@/components/ui/button";
import { SectionCard } from "@/components/ui/section-card";
import { formatSessionWhen } from "@/lib/format";
import { tieuDeBuoi } from "@/lib/staff-session";
import type { CohortSession } from "@/lib/schemas";

/** Mốc neo của khối "Ghi hình buổi học" trên trang chi tiết buổi. */
export const NEO_GHI_HINH = "ghi-hinh";

/**
 * Thẻ "Buổi đã học gần nhất" ở trang lớp: một bước từ trang lớp tới trình phát ghi hình của buổi vừa học
 * (`/lop-cua-toi/{lớp}/buoi/{buổi}#ghi-hinh`), và một bước tới danh sách mọi buổi đã học. Buổi chưa mở (`is_released`
 * false) không có ghi hình để xem nên nút chỉ mở trang buổi. Nút là `secondary`: nút chính của trang lớp thuộc thẻ
 * "việc tiếp theo" ở đầu trang (vào lớp, nộp bài, xem nội dung mới), mỗi màn chỉ một nút chính.
 */
export function BuoiDaHocGanNhat({
  session,
  cohortId,
  timeZone,
  now,
  soBuoiDaHoc,
}: {
  session: CohortSession;
  cohortId: number;
  timeZone: string;
  now: Date;
  soBuoiDaHoc: number;
}) {
  const trangBuoi = `/lop-cua-toi/${cohortId}/buoi/${session.id}`;
  return (
    <SectionCard title="Buổi đã học gần nhất">
      <p className="kieu-title-sm break-words">{tieuDeBuoi("Buổi", session.lesson.order_index, session.lesson.title)}</p>
      <p className="kieu-caption mt-1 tabular-nums text-text-tertiary">
        {formatSessionWhen(session.session_date, session.end_time, timeZone, now)}
      </p>
      <div className="mt-3 flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:gap-6">
        <ButtonLink href={session.is_released ? `${trangBuoi}#${NEO_GHI_HINH}` : trangBuoi} variant="secondary">
          <PlayCircle aria-hidden="true" />
          {session.is_released ? "Xem lại ghi hình" : "Xem buổi học"}
        </ButtonLink>
        {soBuoiDaHoc > 1 ? (
          <Link
            href={`/lop-cua-toi/${cohortId}/lich-hoc`}
            className="kieu-label inline-flex min-h-11 min-w-11 items-center gap-1 text-primary"
          >
            Xem tất cả {soBuoiDaHoc} buổi đã học <ArrowRight className="size-4" aria-hidden="true" />
          </Link>
        ) : null}
      </div>
    </SectionCard>
  );
}
