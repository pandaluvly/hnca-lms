import type { ReactNode } from "react";
import { Breadcrumb } from "@/components/ui/breadcrumb";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

interface PageHeaderProps {
  title: string;
  className?: string;
  /** Thêm class cho chữ tiêu đề. */
  titleClassName?: string;
  /** "Chào anh/chị …" — chỉ ở trang chủ của khu. */
  greeting?: string;
  /** Link quay lại `← {label}`. */
  back?: { readonly href: string; readonly label: string };
  eyebrow?: string;
  subtitle?: ReactNode;
  /** Chip trạng thái (`Badge`). */
  chip?: ReactNode;
  /** Khối thêm cuối thẻ (hàng tab, thanh tiến độ). */
  children?: ReactNode;
}

/**
 * Thẻ đầu trang (`SPEC-giao-dien-phase1 §3.2`): một Card Thường gom lời chào · quay lại · eyebrow · `<h1>` · phụ đề ·
 * chip · khối thêm, theo đúng thứ tự đó; mục nào không có thì bỏ. Không có chữ nằm trực tiếp trên nền trang.
 */
export function PageHeader({ title, className, titleClassName, greeting, back, eyebrow, subtitle, chip, children }: PageHeaderProps) {
  return (
    <Card as="section" className={cn("p-5", className)}>
      {greeting === undefined ? null : <p className="kieu-body-admin mb-2 text-muted-foreground">{greeting}</p>}
      {back === undefined ? null : (
        <Breadcrumb href={back.href} className="mb-1 inline-flex min-h-11 min-w-11 items-center justify-center">
          {back.label}
        </Breadcrumb>
      )}
      {eyebrow === undefined ? null : <p className="kieu-label-sm uppercase mb-1 text-text-tertiary">{eyebrow}</p>}
      <h1 className={cn("kieu-headline text-foreground", titleClassName)}>{title}</h1>
      {subtitle === undefined ? null : <p className="kieu-caption mt-1 text-text-tertiary">{subtitle}</p>}
      {chip === undefined ? null : <div className="mt-3">{chip}</div>}
      {children === undefined || children === null || children === false ? null : <div className="mt-3">{children}</div>}
    </Card>
  );
}
