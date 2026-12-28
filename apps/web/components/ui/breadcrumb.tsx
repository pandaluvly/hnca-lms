import Link from "next/link";
import type { ReactNode } from "react";

const LINK = "kieu-label text-primary";

/**
 * Breadcrumb — link quay về trang cha, dạng `← <tên trang cha>`.
 *
 * `className` thêm lớp đứng trước lớp gốc (vd vùng chạm `inline-flex min-h-11`).
 */
export function Breadcrumb({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  return (
    <Link href={href} className={className === undefined ? LINK : `${className} ${LINK}`}>
      ← {children}
    </Link>
  );
}
