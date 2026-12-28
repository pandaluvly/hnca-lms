import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import type { StatusBadge } from "@/lib/status";

/**
 * Thẻ bấm được cả thẻ dẫn tới một trang quản trị (`SPEC-giao-dien-phase1 §3.1`): tiêu đề + mô tả ngắn bên trái,
 * chevron phải, vùng chạm ≥ 44. Dùng cho hai trang gom `/quan-tri/hoc-vien` và `/quan-tri/he-thong`.
 * `badge` (tuỳ chọn) là chip nằm dưới mô tả, trong link nên là một phần tên của link.
 */
export function TheLienKet({ href, title, description, badge }: { href: string; title: string; description: string; badge?: StatusBadge }) {
  return (
    <Card>
      <Link
        href={href}
        className="flex min-h-11 items-center justify-between gap-3 rounded-[var(--radius-lg)] p-5 focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="min-w-0 flex-1">
          <span className="kieu-title-sm block text-foreground">{title}</span>
          <span className="kieu-body-admin mt-1 block text-text-tertiary">{description}</span>
          {badge === undefined ? null : <Badge badge={badge} className="mt-2" />}
        </span>
        <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-text-tertiary" />
      </Link>
    </Card>
  );
}
