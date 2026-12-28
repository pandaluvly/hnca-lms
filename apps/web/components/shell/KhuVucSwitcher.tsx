"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronDown } from "lucide-react";
import { KHU_VUC_HREF, KHU_VUC_NHAN, type KhuVuc } from "@/lib/nav";
import { cn } from "@/lib/utils";

/**
 * Nhãn khu trên topbar dạng nút mở danh sách khu, cho tài khoản vào được từ hai khu trở lên.
 * Mẫu disclosure (nút + danh sách liên kết), cùng cách đóng với `AccountMenu`: Escape trả focus
 * về nút, bấm ra ngoài hoặc đổi đường dẫn thì đóng.
 */
export function KhuVucSwitcher({
  khuVuc,
  khuChuyenDuoc,
  nhanClassName,
}: {
  /** Khu đang đứng — chữ trên nút và mục mang `aria-current`. */
  khuVuc: KhuVuc;
  khuChuyenDuoc: readonly KhuVuc[];
  /** Class viên nhãn khu (màu theo khu) do `TopBar` tính. */
  nhanClassName: string;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const pathname = usePathname() ?? "/";
  const panelId = useId();

  useEffect(() => {
    setIsOpen(false);
  }, [pathname]);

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

  useEffect(() => {
    if (!isOpen) return;
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node | null;
      if (target && !panelRef.current?.contains(target) && !buttonRef.current?.contains(target)) {
        setIsOpen(false);
      }
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [isOpen]);

  return (
    <div className="relative shrink-0">
      <button
        ref={buttonRef}
        type="button"
        aria-label={`Chuyển khu (đang ở ${KHU_VUC_NHAN[khuVuc]})`}
        aria-expanded={isOpen}
        aria-controls={panelId}
        onClick={() => setIsOpen((prev) => !prev)}
        className="inline-flex min-h-11 items-center"
      >
        <span data-testid="nhan-khu-vuc" className={cn(nhanClassName, "gap-1")}>
          {KHU_VUC_NHAN[khuVuc]}
          <ChevronDown aria-hidden="true" strokeWidth={2.2} className="size-3" />
        </span>
      </button>

      {isOpen ? (
        <div
          id={panelId}
          ref={panelRef}
          className="absolute left-0 top-full mt-1 w-48 rounded-[var(--radius)] border bg-card p-2 shadow-elevation-2 z-[var(--z-dropdown)]"
        >
          <ul>
            {khuChuyenDuoc.map((khu) => (
              <li key={khu}>
                <Link
                  href={KHU_VUC_HREF[khu]}
                  aria-current={khu === khuVuc ? "true" : undefined}
                  onClick={() => setIsOpen(false)}
                  className="flex min-h-11 w-full items-center rounded-[var(--radius)] px-3 kieu-body-admin font-medium text-foreground hover:bg-primary-fill aria-[current=true]:font-semibold aria-[current=true]:text-primary"
                >
                  {KHU_VUC_NHAN[khu]}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
