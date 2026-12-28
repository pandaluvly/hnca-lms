import type { NavItem } from "@/lib/nav";
import { NavLinks } from "./NavLinks";

export function SidebarNav({
  items,
  pathname,
  cohortId,
}: {
  items: readonly NavItem[];
  pathname: string;
  cohortId: string | null;
}) {
  return (
    <nav
      aria-label="Điều hướng chính trên desktop"
      className="hidden lg:flex lg:w-58 lg:flex-none lg:flex-col lg:items-stretch lg:justify-start lg:gap-1 lg:border-r lg:px-3 lg:pt-5 lg:pb-4"
    >
      <NavLinks items={items} pathname={pathname} cohortId={cohortId} variant="sidebar" />
    </nav>
  );
}
