import { useId, type ReactNode } from "react";
import { Card, CardBody, CardHeader, type CardVariant } from "@/components/ui/card";
import { cn } from "@/lib/utils";

/**
 * SectionCard — `Card` Thường có đầu thẻ (eyebrow tuỳ chọn + tiêu đề chữ thường).
 *
 * Tiêu đề là `<h2>` thật và gắn nhãn cho `<section>`. `overflow-hidden` để nội dung tràn mép (danh sách có
 * đường kẻ) bo theo góc thẻ.
 */
export function SectionCard({
  id,
  title,
  eyebrow,
  children,
  className,
  bodyClassName,
  variant,
}: {
  /** Mốc neo của thẻ (`#id` trong URL). */
  id?: string;
  title: string;
  eyebrow?: string;
  /** `noi-bat` chỉ cho việc tiếp theo (SPEC-giao-dien-phase1 §3.1). */
  variant?: CardVariant;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  const headingId = useId();
  return (
    <Card as="section" id={id} variant={variant} aria-labelledby={headingId} className={cn("overflow-hidden", className)}>
      <CardHeader id={headingId} eyebrow={eyebrow} title={title} className="mb-0 px-5 pb-3 pt-5" />
      <CardBody className={cn("px-5 pb-5 pt-0", bodyClassName)}>{children}</CardBody>
    </Card>
  );
}
