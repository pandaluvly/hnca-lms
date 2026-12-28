import { Skeleton } from "@/components/ui/skeleton";

/** Khối giữ chỗ khi đang tải danh sách (frame `Đang tải` 531:8189): hai thẻ, mỗi thẻ vài dòng và một ô ảnh. */
export function DanhSachDangTai() {
  return (
    <div className="hn-hien-tre flex flex-col gap-5" aria-busy="true" aria-live="polite">
      <span className="sr-only">Đang tải danh sách bài…</span>
      {[0, 1].map((i) => (
        <div key={i} className="flex flex-col gap-3 rounded-[var(--radius-lg)] border border-border bg-card p-5">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-5 w-2/5" />
          <Skeleton className="h-4 w-3/5" />
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-10 w-3/5 rounded-[var(--radius)]" />
        </div>
      ))}
    </div>
  );
}
