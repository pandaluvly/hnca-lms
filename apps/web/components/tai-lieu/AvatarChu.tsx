import { chuCaiTen } from "@/lib/tai-lieu";
import { cn } from "@/lib/utils";

/** Ảnh đại diện bằng chữ cái đầu tên, nền `primary-fill` (frame 531:7743). `aria-hidden`: tên người luôn nằm cạnh bằng chữ. */
export function AvatarChu({ hoTen, kichCo = "sm", className }: { hoTen: string; kichCo?: "sm" | "md"; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-full bg-primary-fill text-primary",
        kichCo === "sm" ? "size-6 kieu-caption" : "size-10 kieu-body-strong",
        className,
      )}
    >
      {chuCaiTen(hoTen)}
    </span>
  );
}
