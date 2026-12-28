import { cn } from "@/lib/utils";
import { toneClass, type StatusBadge } from "@/lib/status";

/**
 * Chip trạng thái (`SPEC-giao-dien-phase1 §3.3`): pill, đệm 4/10, Inter Medium 12. Nhận nguyên `StatusBadge` từ `lib/status.ts` — component
 * KHÔNG tự chọn nhãn hay màu, vì đó là việc của nguồn duy nhất.
 */
export function Badge({ badge, className }: { badge: StatusBadge; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-[var(--radius-pill)] px-2.5 py-1 kieu-caption font-medium",
        toneClass[badge.tone],
        className,
      )}
    >
      {badge.label}
    </span>
  );
}
