/**
 * Input / Textarea — ô nhập theo component `Input` của Figma (trang Components, 64:17).
 *
 * Cột dọc cách 6px: nhãn · ô · gợi ý/lỗi. Nhãn luôn hiện và gắn `<label htmlFor>`. Lỗi thay chỗ
 * của gợi ý, có chữ (không chỉ đổi màu — BB-2), nối vào ô qua `aria-describedby` và bật `aria-invalid`.
 *
 * Màu và viền đều là token (`--color-border-control`, `--color-primary-strong`, `--color-danger-ink`…). Focus giữ nguyên vòng
 * `:focus-visible` toàn cục (DESIGN-TOKENS §5) và thêm viền primary 2px; không có `outline-none`.
 */
import * as React from "react";
import { cn } from "@/lib/utils";

/** `true` khi `node` có nội dung hiển thị được (chuỗi rỗng, `false`, `null` coi như không có). */
function hasMessage(node: React.ReactNode): boolean {
  return node !== undefined && node !== null && node !== false && node !== true && node !== "";
}

/**
 * Id của ô + hai dòng phụ, và chuỗi `aria-describedby` đã gộp. Lỗi thay gợi ý nên chỉ một trong hai
 * id được nối; `describedBy` do nơi dùng truyền vào luôn đứng trước.
 */
export function useFieldIds(idProp: string | undefined, hint: React.ReactNode, error: React.ReactNode, describedBy?: string) {
  const generated = React.useId();
  const id = idProp ?? generated;
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const messageId = hasMessage(error) ? errorId : hasMessage(hint) ? hintId : undefined;
  const joined = [describedBy, messageId].filter((part) => part !== undefined && part !== "").join(" ");
  return { id, hintId, errorId, describedBy: joined === "" ? undefined : joined, invalid: hasMessage(error) };
}

/** Dòng dưới ô: câu lỗi (nếu có) thay gợi ý. Lỗi mang `role="alert"` để trình đọc màn hình đọc ngay. */
export function FieldMessage({ hint, error, hintId, errorId }: { hint: React.ReactNode; error: React.ReactNode; hintId: string; errorId: string }) {
  if (hasMessage(error)) {
    return (
      <p id={errorId} role="alert" className="kieu-caption text-danger-ink">
        {error}
      </p>
    );
  }
  if (hasMessage(hint)) {
    return (
      <p id={hintId} className="kieu-caption text-text-tertiary">
        {hint}
      </p>
    );
  }
  return null;
}

// `max-md:text-base`: trên điện thoại chữ trong ô phải đủ 16px, nhỏ hơn thì iOS Safari tự phóng to trang khi focus.
const CONTROL =
  "kieu-than w-full rounded-[var(--radius)] border border-border-control bg-card px-3.5 text-foreground max-md:text-base " +
  "placeholder:text-text-tertiary " +
  "transition-[border-color,box-shadow] duration-[var(--motion-duration-fast)] ease-standard " +
  "focus-visible:border-primary focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary " +
  "aria-invalid:border-danger-ink aria-invalid:ring-[0.5px] aria-invalid:ring-inset aria-invalid:ring-danger-ink " +
  "disabled:cursor-not-allowed disabled:border-border-disabled disabled:bg-surface-disabled disabled:text-text-on-disabled disabled:placeholder:text-text-on-disabled";

interface FieldCommonProps {
  /** Nhãn luôn hiện, gắn vào ô bằng `htmlFor`. */
  label: React.ReactNode;
  hint?: React.ReactNode;
  /** Có giá trị ⇒ ô `aria-invalid` và câu lỗi thay gợi ý. */
  error?: React.ReactNode;
  /** Class của khung ngoài (khoảng cách với phần tử kế bên). */
  className?: string;
  /** Class của chính ô nhập. */
  controlClassName?: string;
}

export interface InputProps extends FieldCommonProps, Omit<React.InputHTMLAttributes<HTMLInputElement>, "className"> {}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ label, hint, error, className, controlClassName, id: idProp, "aria-describedby": describedByProp, "aria-invalid": ariaInvalid, ...props }, ref) => {
    const ids = useFieldIds(idProp, hint, error, describedByProp);
    return (
      <div className={cn("flex flex-col gap-1.5", className)}>
        <label htmlFor={ids.id} className={cn("kieu-body-admin-strong text-foreground", props.disabled === true && "text-text-disabled")}>
          {label}
        </label>
        <input
          ref={ref}
          id={ids.id}
          aria-invalid={ids.invalid ? true : ariaInvalid}
          aria-describedby={ids.describedBy}
          className={cn(CONTROL, "min-h-[var(--hnca-control-md)]", controlClassName)}
          {...props}
        />
        <FieldMessage hint={hint} error={error} hintId={ids.hintId} errorId={ids.errorId} />
      </div>
    );
  },
);
Input.displayName = "Input";

export interface TextareaProps extends FieldCommonProps, Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, "className"> {}

export const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ label, hint, error, className, controlClassName, id: idProp, "aria-describedby": describedByProp, "aria-invalid": ariaInvalid, ...props }, ref) => {
    const ids = useFieldIds(idProp, hint, error, describedByProp);
    return (
      <div className={cn("flex flex-col gap-1.5", className)}>
        <label htmlFor={ids.id} className={cn("kieu-body-admin-strong text-foreground", props.disabled === true && "text-text-disabled")}>
          {label}
        </label>
        <textarea
          ref={ref}
          id={ids.id}
          aria-invalid={ids.invalid ? true : ariaInvalid}
          aria-describedby={ids.describedBy}
          className={cn(CONTROL, "min-h-24 resize-y py-3", controlClassName)}
          {...props}
        />
        <FieldMessage hint={hint} error={error} hintId={ids.hintId} errorId={ids.errorId} />
      </div>
    );
  },
);
Textarea.displayName = "Textarea";
