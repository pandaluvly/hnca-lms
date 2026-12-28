/**
 * InlineAlert — khối thông báo nằm trong luồng trang (không phải toast, không chặn thao tác).
 *
 * Bốn tông (Figma `InlineAlert` 205:70), mỗi tông một cặp nền `-fill` + chữ đậm cùng tông, đã đo ở `DESIGN-TOKENS §4.4`
 * (info 4.69 · success 5.52 · warning 4.93 · danger 5.63). Tông luôn đi kèm icon VÀ chữ — màu
 * không phải tín hiệu duy nhất (BB-2). `danger` là `role="alert"` (đọc ngay), các tông còn lại
 * `role="status"` (đọc khi rảnh). Ô icon 20×20; `warning` và `danger` cùng hình tròn có chấm than (`AlertCircle`),
 * khác màu và khác tiêu đề.
 */
import * as React from "react";
import { AlertCircle, CheckCircle2, Info, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export type AlertTone = "info" | "success" | "warning" | "danger";

const TONES: Record<AlertTone, { box: string; Icon: LucideIcon; role: "alert" | "status" }> = {
  info: { box: "bg-primary-fill text-primary", Icon: Info, role: "status" },
  success: { box: "bg-success-fill text-success-ink", Icon: CheckCircle2, role: "status" },
  warning: { box: "bg-warning-fill text-warning-ink", Icon: AlertCircle, role: "status" },
  danger: { box: "bg-danger-fill text-danger-ink", Icon: AlertCircle, role: "alert" },
};

export interface InlineAlertProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "title"> {
  tone: AlertTone;
  title?: React.ReactNode;
}

export const InlineAlert = React.forwardRef<HTMLDivElement, InlineAlertProps>(({ tone, title, className, children, ...props }, ref) => {
  const { box, Icon, role } = TONES[tone];
  const hasBody = children !== undefined && children !== null && children !== false;
  return (
    <div ref={ref} role={role} className={cn("flex items-start gap-2.5 rounded-[var(--radius)] px-3.5 py-3", box, className)} {...props}>
      <Icon aria-hidden="true" className="size-5 shrink-0" />
      <div className="kieu-body-admin min-w-0 flex-1">
        {title === undefined ? null : <p className="font-semibold">{title}</p>}
        {hasBody ? <div className={title === undefined ? undefined : "mt-0.5"}>{children}</div> : null}
      </div>
    </div>
  );
});
InlineAlert.displayName = "InlineAlert";
