import Link from "next/link";
import { useContext } from "react";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody } from "@/components/ui/card";
import { SectionCard } from "@/components/ui/section-card";
import { EmptyState } from "@/components/ui/states";
import { computeAssignmentDisplayStatus } from "@/lib/assignment-status";
import { danhXungVietHoaTuMe } from "@/lib/cach-goi";
import { formatFullDate, formatTime, timezoneLabel } from "@/lib/format";
import { ShellSessionContext } from "@/lib/shell-session";
import { assignmentStatusBadge } from "@/lib/status";
import { sortAssignmentsByDeadline } from "@/lib/todo";
import type { MyAssignment } from "@/lib/schemas";

/**
 * Nhóm của một bài trên trang `/bai-tap` (brief §18): theo việc học viên phải làm tiếp, đọc từ
 * `latest_submission.status` mà R-05 trả. R-05 đã bỏ bản `superseded` khi chọn `latest_submission`
 * (bản thay mang cùng `attempt_no`); chuỗi trạng thái lạ nào, kể cả `superseded`, rơi về `todo` —
 * không bao giờ thành một nhóm hay một trạng thái riêng.
 */
export type AssignmentGroupKey = "todo" | "needs_revision" | "waiting" | "done";

const ASSIGNMENT_GROUPS: readonly { key: AssignmentGroupKey; title: string; cta: string }[] = [
  { key: "todo", title: "Cần làm", cta: "Làm bài" },
  { key: "needs_revision", title: "Cần nộp lại", cta: "Nộp lại" },
  { key: "waiting", title: "Chờ phản hồi", cta: "Xem bài nộp" },
  { key: "done", title: "Đã hoàn thành", cta: "Xem kết quả" },
];

export function assignmentGroupOf(a: MyAssignment): AssignmentGroupKey {
  switch (a.latest_submission?.status) {
    case "passed":
      return "done";
    case "submitted":
      return "waiting";
    case "needs_revision":
      return "needs_revision";
    default:
      return "todo";
  }
}

/**
 * `/lop-cua-toi/[cohortId]/bai-tap` — mọi bài tập của lớp (R-05), chia nhóm theo `ASSIGNMENT_GROUPS`,
 * nhóm rỗng không hiện. Trong nhóm sắp theo `sortAssignmentsByDeadline` (cùng luật Home). Mỗi hàng là
 * một link tới trang nộp bài `/lop-cua-toi/{cohortId}/bai-tap/{assignment_id}`. Huy hiệu đọc thẳng
 * `is_overdue`/`latest_submission.status` của server qua `computeAssignmentDisplayStatus`.
 *
 * `selfPaced`: lớp tự học không có giảng viên mở bài, nên câu rỗng không nhắc tới việc đó.
 */
export function MyAssignmentList({
  assignments,
  timeZone,
  cohortId,
  selfPaced = false,
}: {
  assignments: readonly MyAssignment[];
  timeZone: string;
  cohortId: number;
  selfPaced?: boolean;
}) {
  const Xung = danhXungVietHoaTuMe(useContext(ShellSessionContext)?.me ?? null);
  if (assignments.length === 0) {
    return (
      <Card>
        <CardBody>
          <EmptyState
            title={`${Xung} chưa có bài tập cần làm.`}
            description={selfPaced ? "Khoá học này hiện chưa có bài tập." : "Bài tập mới sẽ xuất hiện tại đây khi giảng viên mở."}
          />
        </CardBody>
      </Card>
    );
  }

  const sorted = sortAssignmentsByDeadline(assignments);
  const nhomCoBai = ASSIGNMENT_GROUPS.filter((group) => sorted.some((a) => assignmentGroupOf(a) === group.key));
  const nhomCuoi = nhomCoBai[nhomCoBai.length - 1]?.key;
  // Câu múi giờ ghi MỘT lần cho cả màn (SPEC-giao-dien-phase1 §2.2), ở chân thẻ cuối; chỉ khi có bài mang hạn nộp.
  const coGio = assignments.some((a) => a.deadline !== null);

  return (
    <>
      {ASSIGNMENT_GROUPS.map((group) => {
        const rows = sorted.filter((a) => assignmentGroupOf(a) === group.key);
        if (rows.length === 0) return null;
        return (
          <SectionCard key={group.key} title={group.title} bodyClassName="px-4 pb-4 pt-0">
            <ul className="list-none p-0">
              {rows.map((a) => (
                <AssignmentRow key={a.assignment_id} a={a} cta={group.cta} timeZone={timeZone} cohortId={cohortId} />
              ))}
            </ul>
            {coGio && group.key === nhomCuoi ? (
              <p className="kieu-caption mt-3 text-text-tertiary">Tất cả giờ theo {timezoneLabel(timeZone)}.</p>
            ) : null}
          </SectionCard>
        );
      })}
    </>
  );
}

function AssignmentRow({
  a,
  cta,
  timeZone,
  cohortId,
}: {
  a: MyAssignment;
  cta: string;
  timeZone: string;
  cohortId: number;
}) {
  const badge = assignmentStatusBadge(
    computeAssignmentDisplayStatus({
      latestStatus: a.latest_submission?.status ?? null,
      isOverdue: a.is_overdue,
    }),
  );
  return (
    <li className="border-b py-3 last:border-b-0">
      <Link
        href={`/lop-cua-toi/${cohortId}/bai-tap/${a.assignment_id}`}
        // Mobile: trạng thái + nút xem xếp dưới tên bài để tên bài có trọn bề ngang; từ `sm` về cột phải.
        className="-mx-2 flex flex-col gap-2 rounded-[var(--radius)] px-2 py-1 transition-[background-color,box-shadow,scale] duration-[var(--motion-duration-fast)] ease-standard active:scale-[0.98] hover:bg-primary-fill hover:shadow-elevation-1 sm:flex-row sm:items-center sm:justify-between sm:gap-3"
      >
        <div className="min-w-0">
          <p className="kieu-than line-clamp-2 break-words font-medium">{a.title}</p>
          <p className="kieu-caption mt-1 tabular-nums text-text-tertiary">
            {a.deadline !== null ? (
              <>
                Hạn nộp: {formatTime(a.deadline, timeZone)} · {formatFullDate(a.deadline, timeZone)}
              </>
            ) : (
              "Không có hạn nộp cố định"
            )}
          </p>
          {a.latest_submission?.status !== "passed" ? (
            <p className="kieu-caption mt-1 text-muted-foreground">
              Còn {a.attempts_remaining}/{a.max_attempts} lượt nộp
            </p>
          ) : null}
        </div>
        <div
          data-testid="assignment-row-status"
          className="flex items-center justify-between gap-2 sm:shrink-0 sm:flex-col sm:items-end sm:justify-start sm:gap-1.5"
        >
          <Badge badge={badge} />
          <span className="kieu-caption font-semibold text-primary">{cta} →</span>
        </div>
      </Link>
    </li>
  );
}
