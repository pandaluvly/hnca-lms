import { cn } from "@/lib/utils";

/**
 * Skeleton — khối xám giữ chỗ trong lúc tải.
 *
 * KHÔNG dùng spinner toàn trang: spinner không cho biết sắp thấy gì, còn
 * skeleton nói trước hình dạng nội dung (DESIGN-TOKENS §5).
 *
 * Nhấp nháy dùng animation tên riêng `hn-pulse`, và khối
 * `prefers-reduced-motion` toàn cục ở `globals.css` tắt nó (BB-4).
 */
export function Skeleton({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      aria-hidden="true"
      className={cn("rounded-[var(--radius)] bg-muted [animation:hn-pulse_1.5s_ease-in-out_infinite]", className)}
      {...props}
    />
  );
}
