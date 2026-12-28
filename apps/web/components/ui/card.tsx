import * as React from "react";
import { cn } from "@/lib/utils";

export type CardVariant = "thuong" | "noi-bat";

/**
 * Card — nền `--color-surface-raised` nổi trên `--color-surface-page` (`SPEC-giao-dien-phase1 §3.1`).
 *
 * Viền chỉ TRANG TRÍ: `--color-border-default` đo được 1.26:1 trên nền trang (DESIGN-TOKENS
 * §4.3), tức KHÔNG đạt 3:1 và không được là dấu hiệu duy nhất để nhận ra khối.
 * Cái tách card khỏi nền là NỀN TRẮNG, không phải đường viền.
 *
 * `noi-bat` (viền 1.5px `--color-primary-strong`) chỉ dành cho việc tiếp theo; mỗi màn tối đa một thẻ. Variant đi vào
 * `data-variant` để `CardHeader` đổi màu eyebrow bằng CSS (`group-data-*`), không cần context nên dùng được
 * từ server component.
 */
export const Card = React.forwardRef<
  HTMLElement,
  React.HTMLAttributes<HTMLElement> & { variant?: CardVariant; as?: "div" | "section" }
>(({ className, variant = "thuong", as: Tag = "div", ...props }, ref) => (
  <Tag
    ref={ref as React.Ref<HTMLDivElement>}
    data-variant={variant}
    className={cn(
      "group/card rounded-[var(--radius-lg)] bg-card text-card-foreground",
      variant === "noi-bat" ? "border-[1.5px] border-primary" : "border border-border",
      className,
    )}
    {...props}
  />
));
Card.displayName = "Card";

export const CardBody = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => <div ref={ref} className={cn("p-5", className)} {...props} />,
);
CardBody.displayName = "CardBody";

/**
 * Đầu thẻ: eyebrow (tuỳ chọn) trên tiêu đề. Eyebrow màu `--color-text-tertiary`, trong Card Nổi bật là `--color-primary-strong`.
 * `as` chọn cấp heading (mặc định `h2`); `id` để `<section aria-labelledby>` trỏ tới.
 */
export function CardHeader({
  eyebrow,
  title,
  as: Heading = "h2",
  id,
  className,
}: {
  eyebrow?: React.ReactNode;
  title: React.ReactNode;
  as?: "h2" | "h3";
  id?: string;
  className?: string;
}) {
  return (
    <div className={cn("mb-3", className)}>
      {eyebrow !== undefined && eyebrow !== null ? (
        <p className="kieu-label-sm uppercase mb-1 text-text-tertiary group-data-[variant=noi-bat]/card:text-primary">{eyebrow}</p>
      ) : null}
      <Heading id={id} className="kieu-title-sm text-foreground">
        {title}
      </Heading>
    </div>
  );
}
