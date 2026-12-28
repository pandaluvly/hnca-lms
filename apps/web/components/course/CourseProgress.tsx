/**
 * Tiến độ khoá — "4/9 buổi", KHÔNG hiện phần trăm.
 *
 * v2 §28: "4/9 cụ thể hơn 44%". Bỏ % còn tránh được việc phải quyết định làm
 * tròn, và tránh cảnh 8/9 hiện thành "89%" nghe như còn xa.
 *
 * BB-2: thanh màu chỉ là lớp phụ — con số bằng CHỮ luôn có mặt.
 *
 * `unit`: lớp live đếm theo "buổi", lớp tự học đếm theo "bài".
 */
export function CourseProgress({
  completed,
  total,
  unit = "buổi",
}: {
  completed: number;
  total: number;
  unit?: "buổi" | "bài";
}) {
  const safeTotal = Math.max(total, 1);
  const pct = Math.min(100, Math.round((completed / safeTotal) * 100));
  return (
    <div>
      <p className="kieu-caption tabular-nums text-text-tertiary">
        Đã học {completed}/{total} {unit}
      </p>
      <div
        role="progressbar"
        aria-valuenow={completed}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-label={`Đã học ${completed} trên ${total} ${unit}`}
        className="mt-2 h-1.5 w-full overflow-hidden rounded-[var(--radius-pill)] bg-muted"
      >
        <div className="h-full bg-primary" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
