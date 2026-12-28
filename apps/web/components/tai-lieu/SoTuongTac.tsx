import { Heart, MessageCircle } from "lucide-react";
import { soCoDauCham } from "@/lib/tai-lieu-tuong-tac";
import { cn } from "@/lib/utils";

/**
 * Số thích và số bình luận của một bài (frame 458:3558, 467:3958, 458:3783): mỗi số kèm icon nét `heart` và `message-circle`.
 * Icon chỉ trang trí; chữ ẩn "lượt thích" / "bình luận" cho trình đọc màn hình.
 */
export function SoTuongTac({ soThich, soBinhLuan, className }: { readonly soThich: number; readonly soBinhLuan: number; readonly className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-3 kieu-caption text-text-tertiary", className)}>
      <span className="inline-flex items-center gap-1">
        <Heart aria-hidden="true" strokeWidth={1.8} className="size-4" />
        {soCoDauCham(soThich)}
        <span className="sr-only"> lượt thích</span>
      </span>
      <span className="inline-flex items-center gap-1">
        <MessageCircle aria-hidden="true" strokeWidth={1.8} className="size-4" />
        {soCoDauCham(soBinhLuan)}
        <span className="sr-only"> bình luận</span>
      </span>
    </span>
  );
}
