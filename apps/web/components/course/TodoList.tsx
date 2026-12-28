import Link from "next/link";
import { EmptyState } from "@/components/ui/states";
import { formatShortDate, formatTime } from "@/lib/format";
import type { TodoItem, TodoItemKind } from "@/lib/todo";

/**
 * "Việc cần làm tiếp theo" — Home (DR D8, Plan B Task 4).
 *
 * BB-2: chữ ĐI TRƯỚC màu — mỗi dòng có nhãn hạng dạng CHỮ (`KIND_LABEL`), màu (`KIND_TONE_CLASS`)
 * chỉ là lớp phụ, không dùng badge pill vì đây không phải "trạng thái của một thực thể" (khác
 * `Badge`/`StatusBadge`) mà là "lý do dòng này xuất hiện" — một nhãn ngắn đứng trên tiêu đề.
 *
 * `resolveTodoItems` (`lib/todo.ts`) đã SẮP SẴN theo đúng thứ tự ưu tiên — component KHÔNG tự sắp
 * lại, CÙNG kỷ luật `SessionList`/`QuickActions` (engine quyết định thứ tự, component chỉ vẽ).
 */

const KIND_LABEL: Record<TodoItemKind, string> = {
  overdue: "Quá hạn",
  "due-soon": "Sắp tới hạn",
  "needs-revision": "Cần nộp lại",
  "recording-new": "Ghi hình mới",
  "next-session": "Buổi học tiếp theo",
};

/** Chỉ MÀU CHỮ (không nền) — dòng đã đủ cấu trúc bằng nhãn CHỮ, không cần khối màu nổi bật hơn cả trang. */
const KIND_TONE_CLASS: Record<TodoItemKind, string> = {
  overdue: "text-danger-ink",
  "due-soon": "text-warning-ink",
  "needs-revision": "text-warning-ink",
  "recording-new": "text-success-ink",
  "next-session": "text-primary",
};

export function TodoList({
  items,
  timeZone,
  cohortId,
  emptyText,
}: {
  items: readonly TodoItem[];
  timeZone: string;
  cohortId: number;
  /** Thay câu rỗng mặc định (vd khi thẻ JIT đã nêu một việc); khi thay thì không kèm mô tả. */
  emptyText?: string;
}) {
  if (items.length === 0) {
    return emptyText === undefined ? (
      <EmptyState title="Không có việc gì cần làm ngay lúc này." description="Bài tập sẽ hiện ở đây khi buổi học được mở." />
    ) : (
      <EmptyState title={emptyText} />
    );
  }
  return (
    <ul className="list-none space-y-1 p-0">
      {items.map((item) => {
        // Đúng MỘT trong hai field có giá trị theo `kind` (`lib/todo.ts::TodoItem` docstring) —
        // ba hạng bài tập đọc `deadline`; `next-session`/`recording-new` đọc `sessionDate`
        // (hạng sau tái dùng field này để mang `recording_set_at`, xem docstring `todo.ts`).
        const when =
          item.kind === "next-session" || item.kind === "recording-new" ? item.sessionDate : item.deadline;
        return (
          <li key={item.key}>
            <Link
              href={`/lop-cua-toi/${cohortId}/buoi/${item.sessionId}`}
              // Cùng lớp hover bấm-được của `SessionItem` (DESIGN-TOKENS §5, Hover: hàng bấm được → nền + shadow khi hover).
              className="-mx-2 flex items-start justify-between gap-3 rounded-[var(--radius)] px-2 py-2 transition-[background-color,box-shadow,scale] duration-[var(--motion-duration-fast)] ease-standard active:scale-[0.98] hover:bg-primary-fill hover:shadow-elevation-1"
            >
              <div className="min-w-0">
                <p className={`kieu-label-sm uppercase ${KIND_TONE_CLASS[item.kind]}`}>
                  {KIND_LABEL[item.kind]}
                </p>
                <p className="kieu-than-strong line-clamp-2 break-words">{item.title}</p>
              </div>
              {when !== null ? (
                <p className="kieu-caption shrink-0 tabular-nums text-text-tertiary">
                  {formatTime(when, timeZone)} · {formatShortDate(when, timeZone)}
                </p>
              ) : null}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
