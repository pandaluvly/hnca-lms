/**
 * Switch — công tắc bật/tắt một cài đặt, có hiệu lực ngay khi bấm (không cần nút Lưu).
 *
 * - `<button role="switch" aria-checked>`: Space/Enter đổi trạng thái, trình đọc màn hình đọc "bật/tắt".
 * - Vùng bấm cao ≥ 44px; đường trượt 44×24, núm 20px. Tắt: nền `text-tertiary` (đủ tương phản ≥ 3:1 trên
 *   nền thẻ); bật: nền `primary`. Trạng thái nói bằng cả vị trí núm và chữ bên cạnh ("Đang bật"/"Đang tắt"),
 *   không chỉ bằng màu. Chữ trạng thái `aria-hidden` vì `aria-checked` đã đọc trạng thái.
 * - Có `label` ⇒ nhãn nằm trái, công tắc phải, bấm vào nhãn cũng đổi được. Không có `label` thì nơi dùng
 *   phải đặt tên bằng `aria-labelledby` hoặc `aria-label`.
 * - `busy`: đang lưu ⇒ khoá bấm, `aria-busy`. Nơi dùng không tự lật `checked` trước khi lưu xong.
 * - Focus theo `:focus-visible` toàn cục.
 */
import * as React from "react";
import { cn } from "@/lib/utils";
import { FieldMessage, useFieldIds } from "./input";

export interface SwitchProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "type" | "role" | "onClick" | "onChange" | "className" | "children"> {
  checked: boolean;
  onCheckedChange: (next: boolean) => void;
  label?: React.ReactNode;
  hint?: React.ReactNode;
  error?: React.ReactNode;
  /** Chữ trạng thái cạnh công tắc. Mặc định "Đang bật" / "Đang tắt". */
  stateLabels?: { on: React.ReactNode; off: React.ReactNode };
  busy?: boolean;
  className?: string;
}

export const Switch = React.forwardRef<HTMLButtonElement, SwitchProps>(
  (
    {
      checked,
      onCheckedChange,
      label,
      hint,
      error,
      stateLabels = { on: "Đang bật", off: "Đang tắt" },
      busy = false,
      disabled,
      className,
      id: idProp,
      "aria-describedby": describedByProp,
      ...props
    },
    ref,
  ) => {
    const ids = useFieldIds(idProp, hint, error, describedByProp);
    const khoa = disabled === true || busy;
    const nut = (
      <button
        ref={ref}
        id={ids.id}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-describedby={ids.describedBy}
        aria-invalid={ids.invalid ? true : undefined}
        aria-busy={busy ? true : undefined}
        disabled={khoa}
        onClick={() => onCheckedChange(!checked)}
        className={cn(
          "inline-flex min-h-11 shrink-0 items-center gap-2 rounded-[var(--radius)] kieu-body-admin font-medium disabled:cursor-not-allowed",
          // Đang lưu (`busy`) giữ màu bật như nút loading (§3b); chỉ tắt hẳn mới đổi chữ sang màu tắt.
          disabled === true ? "text-text-disabled" : "text-foreground",
        )}
        {...props}
      >
        <span
          aria-hidden="true"
          data-slot="duong-truot"
          className={cn(
            "relative inline-block h-6 w-11 shrink-0 rounded-[var(--radius-pill)] transition-colors motion-reduce:transition-none",
            // Tắt hẳn (`disabled`, không phải đang gửi): đường trượt nền + viền tắt, núm màu chữ tắt; còn nhãn "Đang bật/tắt" cho biết trạng thái.
            disabled === true ? "bg-surface-disabled ring-1 ring-inset ring-border-disabled" : checked ? "bg-primary" : "bg-text-tertiary",
          )}
        >
          <span
            data-slot="num"
            className={cn(
              "absolute top-0.5 size-5 rounded-full transition-[left] motion-reduce:transition-none",
              disabled === true ? "bg-text-on-disabled" : "bg-card shadow-elevation-1",
              checked ? "left-[22px]" : "left-0.5",
            )}
          />
        </span>
        <span aria-hidden="true">{checked ? stateLabels.on : stateLabels.off}</span>
      </button>
    );
    if (label === undefined) {
      return (
        <div className={cn("flex flex-col", className)}>
          {nut}
          <FieldMessage hint={hint} error={error} hintId={ids.hintId} errorId={ids.errorId} />
        </div>
      );
    }
    return (
      <div className={cn("flex flex-col gap-1", className)}>
        <div className="flex items-center justify-between gap-3">
          <label htmlFor={ids.id} className={cn("kieu-body-admin font-medium text-foreground", khoa ? "cursor-not-allowed" : "cursor-pointer")}>
            {label}
          </label>
          {nut}
        </div>
        <FieldMessage hint={hint} error={error} hintId={ids.hintId} errorId={ids.errorId} />
      </div>
    );
  },
);
Switch.displayName = "Switch";
