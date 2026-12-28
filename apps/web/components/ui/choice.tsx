/**
 * Checkbox / Radio — ô chọn gốc của trình duyệt (bàn phím và trình đọc màn hình dùng được nguyên
 * vẹn), tô bằng `accent-color` theo `--primary`, cỡ 20px. Cả hàng nhãn bấm được và cao ≥ 44px.
 *
 * Nhóm radio bọc trong `<fieldset>` + `<legend>`. Gợi ý và lỗi theo cùng luật với `Input`:
 * lỗi thay gợi ý, có chữ, nối vào nhóm qua `aria-describedby`.
 */
import * as React from "react";
import { cn } from "@/lib/utils";
import { FieldMessage, useFieldIds } from "./input";

const ROW =
  "kieu-than flex min-h-11 cursor-pointer items-center gap-3 text-foreground " +
  "has-[:disabled]:cursor-not-allowed has-[:disabled]:text-text-disabled";
const BOX = "size-5 shrink-0 accent-primary disabled:cursor-not-allowed";

export interface CheckboxProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "type" | "className"> {
  label: React.ReactNode;
  hint?: React.ReactNode;
  error?: React.ReactNode;
  className?: string;
}

export const Checkbox = React.forwardRef<HTMLInputElement, CheckboxProps>(
  ({ label, hint, error, className, id: idProp, "aria-describedby": describedByProp, "aria-invalid": ariaInvalid, ...props }, ref) => {
    const ids = useFieldIds(idProp, hint, error, describedByProp);
    return (
      <div className={cn("flex flex-col", className)}>
        <label htmlFor={ids.id} className={ROW}>
          <input
            ref={ref}
            id={ids.id}
            type="checkbox"
            aria-invalid={ids.invalid ? true : ariaInvalid}
            aria-describedby={ids.describedBy}
            className={BOX}
            {...props}
          />
          <span>{label}</span>
        </label>
        <FieldMessage hint={hint} error={error} hintId={ids.hintId} errorId={ids.errorId} />
      </div>
    );
  },
);
Checkbox.displayName = "Checkbox";

export interface RadioProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "type" | "className"> {
  label: React.ReactNode;
  className?: string;
}

/** Một lựa chọn trong `RadioGroup`. Nơi dùng truyền `name`, `value`, `checked`, `onChange` như `<input type="radio">`. */
export const Radio = React.forwardRef<HTMLInputElement, RadioProps>(({ label, className, ...props }, ref) => (
  <label className={cn(ROW, className)}>
    <input ref={ref} type="radio" className={BOX} {...props} />
    <span>{label}</span>
  </label>
));
Radio.displayName = "Radio";

export interface RadioGroupProps extends Omit<React.FieldsetHTMLAttributes<HTMLFieldSetElement>, "className"> {
  legend: React.ReactNode;
  hint?: React.ReactNode;
  error?: React.ReactNode;
  className?: string;
  /** `quiet` ⇒ nhãn nhóm chữ thường, màu phụ (Figma "Trạng thái mới"); mặc định `strong` (đậm, màu chữ chính). */
  legendTone?: "strong" | "quiet";
}

export const RadioGroup = React.forwardRef<HTMLFieldSetElement, RadioGroupProps>(
  ({ legend, hint, error, className, legendTone = "strong", children, id: idProp, "aria-describedby": describedByProp, ...props }, ref) => {
    const ids = useFieldIds(idProp, hint, error, describedByProp);
    return (
      <fieldset
        ref={ref}
        id={ids.id}
        aria-invalid={ids.invalid ? true : undefined}
        aria-describedby={ids.describedBy}
        className={cn("flex min-w-0 flex-col gap-1", className)}
        {...props}
      >
        <legend className={cn("kieu-body-admin mb-1", legendTone === "quiet" ? "text-text-secondary" : "font-semibold text-foreground")}>
          {legend}
        </legend>
        {children}
        <FieldMessage hint={hint} error={error} hintId={ids.hintId} errorId={ids.errorId} />
      </fieldset>
    );
  },
);
RadioGroup.displayName = "RadioGroup";
