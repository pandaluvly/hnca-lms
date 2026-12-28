import Link from "next/link";
import { isNavItemActive, type NavItem } from "@/lib/nav";
import { cn } from "@/lib/utils";
import { NAV_ICON } from "./nav-icons";

export function NavLinks({
  items,
  pathname,
  cohortId,
  variant,
}: {
  items: readonly NavItem[];
  pathname: string;
  cohortId: string | null;
  variant: "mobile" | "sidebar";
}) {
  return items.map((item) => {
    const Icon = item.icon !== null ? NAV_ICON[item.icon] : null;
    const active = isNavItemActive(item, pathname, cohortId);
    const layout =
      variant === "sidebar"
        ? // Thanh bên: icon 20px, nhãn theo cỡ thân của khu; mục đang chọn đậm hơn một bậc.
          cn("flex-none flex-row justify-start gap-2.5 rounded-[var(--radius)] px-3 py-2.5", active ? "kieu-than-strong" : "kieu-than")
        : // Ba mục ở 390px có đệm ngang hẹp và nhãn một dòng để icon thẳng hàng.
          "min-w-0 flex-1 flex-col items-center justify-center gap-0.5 px-0.5 py-1.5 font-medium kieu-caption";
    return (
      <Link
        key={item.key}
        href={item.href}
        aria-current={active ? "page" : undefined}
        // Mục đang chọn có nền `bg-primary-fill` ở cả sidebar lẫn tab dưới: dấu hiệu không chỉ dựa vào màu chữ (BB-2).
        data-chi-tu-md={variant === "mobile" && item.mobile !== true ? "" : undefined}
        className={cn("flex min-h-11 min-w-11 text-muted-foreground transition-[color,background-color,scale] duration-[var(--motion-duration-fast)] ease-standard active:scale-[0.98]", layout, active && "bg-primary-fill text-primary", active && variant === "mobile" && "rounded-[var(--radius)]", variant === "mobile" && item.mobile !== true && "max-md:hidden")}
      >
        {Icon !== null ? <Icon aria-hidden="true" strokeWidth={1.8} className={variant === "sidebar" ? "size-5" : "size-4"} /> : null}
        <span className={variant === "mobile" ? "max-w-full truncate" : undefined}>{item.label}</span>
      </Link>
    );
  });
}
