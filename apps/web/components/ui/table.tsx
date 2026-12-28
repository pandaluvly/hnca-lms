/**
 * Table — bảng dữ liệu theo component `Table / Ô` của Figma (trang Components, 211:85; ví dụ 211:116).
 *
 * Khung là `Card` bo `--radius-lg` `overflow-hidden`. Ô tiêu đề: `kieu-body-admin font-medium` màu `--color-text-secondary`,
 * nền `--color-surface-muted`, đệm 12, viền dưới `--color-border-default`, `<th scope="col">`. Ô thường: `kieu-body-admin` màu `--color-text-primary`,
 * đệm 12, viền dưới (hàng cuối không viền). Mỗi bảng có `caption` (đọc được bằng trình đọc màn hình, không hiện).
 *
 * Bảng không cuộn ngang: dưới `lg` màn tự thay bằng danh sách thẻ (`Card`) cùng dữ liệu — truyền `className="hidden lg:block"`
 * khi vẽ cả hai, hoặc chỉ vẽ một trong hai theo `useTuLg`.
 */
import * as React from "react";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

export function Table({ caption, className, children }: { caption: string; className?: string; children: React.ReactNode }) {
  return (
    <Card className={cn("overflow-hidden", className)}>
      <table className="w-full border-collapse text-left">
        <caption className="sr-only">{caption}</caption>
        {children}
      </table>
    </Card>
  );
}

/** Hàng tiêu đề: bọc các `TableHeaderCell`. */
export function TableHead({ children }: { children: React.ReactNode }) {
  return (
    <thead>
      <tr>{children}</tr>
    </thead>
  );
}

/** Thân bảng: ô của hàng cuối không có viền dưới. */
export function TableBody({ children }: { children: React.ReactNode }) {
  return <tbody className="[&>tr:last-child>td]:border-b-0">{children}</tbody>;
}

export function TableRow({ className, children }: { className?: string; children: React.ReactNode }) {
  return <tr className={cn("align-top", className)}>{children}</tr>;
}

type CellProps = { align?: "left" | "right"; className?: string; children?: React.ReactNode };

export function TableHeaderCell({ align = "left", className, children }: CellProps) {
  return (
    <th
      scope="col"
      className={cn(
        "border-b border-border bg-surface-muted p-3 kieu-body-admin font-medium text-text-secondary",
        align === "right" && "text-right",
        className,
      )}
    >
      {children}
    </th>
  );
}

export function TableCell({ align = "left", className, children }: CellProps) {
  return (
    <td className={cn("break-words border-b border-border p-3 kieu-body-admin text-foreground", align === "right" && "text-right", className)}>
      {children}
    </td>
  );
}
