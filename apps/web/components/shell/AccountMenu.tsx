"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { LogOut, Menu } from "lucide-react";
import { cohortIdFromPathname, isNavItemActive, type NavIcon, type NavItem } from "@/lib/nav";
import { cn } from "@/lib/utils";
import { NAV_ICON } from "./nav-icons";

/**
 * Menu tài khoản theo khung Figma 285:2587 (trang 05 Mobile) và `Menu/Item` của thư viện: panel nền `surface-raised`, viền,
 * bo menu, `elevation-2`, đệm 4; đầu menu là tên (chữ thân 16, không đậm); mỗi mục cao ≥ 44 (`--size-touch-min`), đệm ngang 12,
 * chữ thân 16 màu chính, bo mục. Thứ tự: tên, kẻ, các mục điều hướng, kẻ, Đăng xuất. "Đăng xuất" là một mục như các mục khác
 * (không kiểu link). Mục đang là trang hiện tại có nền `primary-fill` VÀ chữ đậm hơn một bậc (không chỉ đổi màu).
 */
const MUC = "flex min-h-[var(--size-touch-min)] w-full items-center gap-3 rounded-[var(--hnca-radius-menu-item)] px-3 text-left whitespace-nowrap text-foreground hover:bg-primary-fill";

function MucIcon({ name }: { name: NavIcon }) {
  const Icon = NAV_ICON[name];
  return <Icon aria-hidden="true" strokeWidth={1.8} className="size-5 shrink-0" />;
}

export function AccountMenu({
  hoTen,
  navItems = [],
  signOutNow,
  pending,
  error,
  anTuMd = false,
}: {
  hoTen: string | null;
  /** Mục nav không có trên thanh tab dưới; rỗng ⇒ menu chỉ có tài khoản. */
  navItems?: readonly NavItem[];
  signOutNow: () => void;
  pending: boolean;
  error: string | null;
  /** Ẩn từ 768: thanh dưới đã có đủ mục, topbar ghi tên + Đăng xuất. */
  anTuMd?: boolean;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const pathname = usePathname() ?? "/";

  // Đóng khi đổi route
  useEffect(() => {
    setIsOpen(false);
  }, [pathname]);

  // Đóng khi nhấn Escape và trả focus về nút hamburger
  useEffect(() => {
    if (!isOpen) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setIsOpen(false);
        buttonRef.current?.focus();
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [isOpen]);

  // Đóng khi pointerdown bên ngoài panel và nút hamburger
  useEffect(() => {
    if (!isOpen) return;
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node | null;
      if (
        target &&
        !panelRef.current?.contains(target) &&
        !buttonRef.current?.contains(target)
      ) {
        setIsOpen(false);
      }
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [isOpen]);

  const panelId = "account-menu-panel";
  const ariaLabel = hoTen !== null ? `Tài khoản — ${hoTen}` : "Tài khoản";

  return (
    <div className={cn("relative", anTuMd ? "md:hidden" : "lg:hidden")}>
      <button
        ref={buttonRef}
        type="button"
        aria-label={ariaLabel}
        aria-expanded={isOpen}
        aria-controls={panelId}
        onClick={() => setIsOpen((prev) => !prev)}
        className="inline-flex min-h-11 min-w-11 items-center justify-center text-muted-foreground"
      >
        <Menu aria-hidden="true" strokeWidth={1.8} className="size-4" />
      </button>

      {isOpen ? (
        <div
          id={panelId}
          ref={panelRef}
          className="absolute right-0 top-full mt-2 w-56 rounded-[var(--hnca-radius-menu)] border bg-card p-1 shadow-elevation-2 z-[var(--z-dropdown)]"
        >
          {hoTen !== null ? (
            <div data-slot="dau-menu" className="px-3 py-2 kieu-body text-foreground truncate">
              {hoTen}
            </div>
          ) : null}
          {hoTen !== null ? <hr data-slot="ke" className="m-0 h-px w-full border-0 bg-border-separator" /> : null}
          {navItems.length > 0 ? (
            <>
              <nav aria-label="Điều hướng thêm" className="flex flex-col">
                {navItems.map((item) => {
                  // "Bài của tôi" nằm trong nhánh `/tai-lieu`: khi đang ở đó chỉ mục con sáng, để một menu có đúng một `aria-current`.
                  const active =
                    isNavItemActive(item, pathname, cohortIdFromPathname(pathname)) &&
                    !(item.key === "tai-lieu" && navItems.some((m) => m.key === "bai-cua-toi" && isNavItemActive(m, pathname, null)));
                  return (
                    <Link
                      key={item.key}
                      href={item.href}
                      aria-current={active ? "page" : undefined}
                      className={cn(MUC, active ? "bg-primary-fill text-primary kieu-body-strong" : "kieu-body")}
                    >
                      {item.icon !== null ? <MucIcon name={item.icon} /> : null}
                      {item.label}
                    </Link>
                  );
                })}
              </nav>
              <hr data-slot="ke" className="m-0 h-px w-full border-0 bg-border-separator" />
            </>
          ) : null}
          <button
            type="button"
            onClick={signOutNow}
            disabled={pending}
            className={cn(MUC, "kieu-body disabled:text-text-on-disabled disabled:hover:bg-transparent")}
          >
            <LogOut aria-hidden="true" strokeWidth={1.8} className="size-5 shrink-0" />
            {pending ? "Đang đăng xuất…" : "Đăng xuất"}
          </button>
          {error !== null ? (
            <div role="alert" className="px-3 py-2 kieu-caption text-danger-ink">
              {error}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
