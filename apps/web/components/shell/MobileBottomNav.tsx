import type { NavItem } from "@/lib/nav";
import { NavLinks } from "./NavLinks";

export function MobileBottomNav({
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
      aria-label="Điều hướng chính"
      className="fixed inset-x-0 bottom-0 z-[var(--z-sticky)] flex min-h-[calc(var(--bottom-nav-height)+env(safe-area-inset-bottom))] items-stretch justify-around border-t bg-card pb-[env(safe-area-inset-bottom)] lg:hidden"
    >
      <NavLinks items={items} pathname={pathname} cohortId={cohortId} variant="mobile" />
    </nav>
  );
}
