"use client";

import { createContext, useContext, useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import Link from "next/link";
import { ChevronDown } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { TabList, TabPanel, tabId, tabPillClass } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

/** Tham số URL giữ thẻ đang chọn (`DC-redesign-phase4 §4.5` mục 2). */
const COHORT_TAB_PARAM = "the";

export type CohortTab = { key: string; label: string; content: ReactNode };

const ChonTheContext = createContext<((key: string) => void) | null>(null);

/**
 * Hàm chuyển sang thẻ `key` của `CohortTabs` đang bọc nội dung này (đổi cả `?the=`, đưa focus về thẻ nếu nó hiện ở
 * hàng); `null` khi không nằm trong `CohortTabs`. Dùng cho nút trong một panel dẫn sang panel khác, vd "Phân công nhân sự".
 */
export function useChonThe(): ((key: string) => void) | null {
  return useContext(ChonTheContext);
}

/** Mục cùng hàng thẻ nhưng dẫn sang trang khác — là link thường, nằm ngoài `role=tablist`. */
export type CohortTabLink = { href: string; label: string };

const HANG_CLASS = "flex flex-wrap items-center gap-2";
const MUC_MENU_CLASS = "kieu-than flex min-h-11 w-full items-center px-4 text-left text-foreground";

/**
 * Hàng thẻ của trang staff (trang lớp, trang quản trị chung), dạng viên thuốc (`SPEC-giao-dien-phase1 §3.5`):
 * thẻ chọn = nền navy chữ trắng, chưa chọn = viền đậm nền trắng, hàng xuống dòng khi hẹp, không cuộn ngang. Thẻ đầu tiên là mặc định:
 * URL không có `?the=` hoặc giá trị lạ đều rơi về đó. Đổi thẻ ghi lại URL bằng `history.replaceState` — Next đồng bộ
 * `useSearchParams` theo, không thêm mục lịch sử, không cuộn trang.
 *
 * Panel không được chọn dùng `hidden`, không unmount: tệp/tên đang điền ở thẻ kia không mất.
 *
 * `links` — mục dẫn sang route khác (vd "Học viên" của trang lớp). Chúng đứng cùng hàng, cùng kiểu viên thuốc
 * chưa chọn, nhưng ở NGOÀI `role=tablist`: một link điều hướng không phải `role=tab`. Mũi tên trái/phải chỉ đi
 * giữa các thẻ đang hiện; phím Tab tới được link sau thẻ đang chọn.
 *
 * `maxVisible` — số mục (thẻ rồi tới link) hiện thành viên thuốc; mục dư gom vào nút "Thêm ▾" mở danh sách ngay dưới
 * hàng (`role=menu`, nằm trong luồng chứ không trôi nổi). Thẻ nằm trong "Thêm" vẫn chọn được, vẫn theo
 * `?the=`, và nút "Thêm" sáng lên khi thẻ đang chọn nằm trong đó. Không truyền ⇒ mọi mục đều hiện.
 *
 * `header` — nhận hàng thẻ (kèm danh sách "Thêm") để đặt vào trong thẻ đầu trang; panel vẫn vẽ ngay sau. Không
 * truyền ⇒ hàng thẻ tự đứng riêng.
 */
export function CohortTabs({
  tabs,
  links = [],
  label = "Mục của lớp",
  className,
  maxVisible,
  header,
  panelClassName,
}: {
  tabs: CohortTab[];
  links?: readonly CohortTabLink[];
  /** Tên đọc của thanh thẻ (`aria-label`). */
  label?: string;
  /** Thêm class cho hàng thẻ (lề/khung theo trang chứa nó). */
  className?: string;
  maxVisible?: number;
  header?: (hang: ReactNode) => ReactNode;
  /** Thêm class cho từng panel (vd. khoảng cách giữa các thẻ bên trong). */
  panelClassName?: string;
}) {
  const macDinh = tabs[0]?.key ?? "";
  const searchParams = useSearchParams();
  const fromUrl = searchParams?.get(COHORT_TAB_PARAM) ?? null;
  const [active, setActive] = useState(() =>
    tabs.some((t) => t.key === fromUrl) ? (fromUrl as string) : macDinh,
  );
  const [menuMo, setMenuMo] = useState(false);
  const baseId = useId();
  const menuId = `${baseId}-them`;
  const themRef = useRef<HTMLButtonElement | null>(null);
  const khungRef = useRef<HTMLDivElement | null>(null);

  const soHienThi = maxVisible ?? tabs.length + links.length;
  const tabHien = tabs.slice(0, soHienThi);
  const tabDu = tabs.slice(soHienThi);
  const linkHien = links.slice(0, Math.max(0, soHienThi - tabs.length));
  const linkDu = links.slice(Math.max(0, soHienThi - tabs.length));
  const coMenu = tabDu.length + linkDu.length > 0;
  const dangTrongMenu = tabDu.some((t) => t.key === active);

  useEffect(() => {
    if (!menuMo) return;
    function dongKhiBamNgoai(e: PointerEvent): void {
      if (khungRef.current !== null && !khungRef.current.contains(e.target as Node)) setMenuMo(false);
    }
    document.addEventListener("pointerdown", dongKhiBamNgoai);
    return () => document.removeEventListener("pointerdown", dongKhiBamNgoai);
  }, [menuMo]);

  function select(key: string): void {
    setActive(key);
    const url = new URL(window.location.href);
    if (key === macDinh) url.searchParams.delete(COHORT_TAB_PARAM);
    else url.searchParams.set(COHORT_TAB_PARAM, key);
    window.history.replaceState(window.history.state, "", url);
  }

  function onKhungKeyDown(e: KeyboardEvent<HTMLDivElement>): void {
    if (!menuMo) return;
    if (e.key === "Escape") {
      e.preventDefault();
      setMenuMo(false);
      themRef.current?.focus();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const muc = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    const i = muc.findIndex((el) => el === document.activeElement);
    if (i < 0 && document.activeElement !== themRef.current) return;
    e.preventDefault();
    const buoc = e.key === "ArrowDown" ? 1 : muc.length - 1;
    muc[(i < 0 ? (e.key === "ArrowDown" ? 0 : muc.length - 1) : i + buoc) % muc.length]?.focus();
  }

  function chonThe(key: string): void {
    if (!tabs.some((t) => t.key === key)) return;
    select(key);
    setMenuMo(false);
    document.getElementById(tabId(baseId, key))?.focus();
  }

  const linkNodes = linkHien.map((l) => (
    <Link key={l.href} href={l.href} className={tabPillClass(false)}>
      {l.label}
    </Link>
  ));

  const hang = (
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- ủy quyền phím mũi tên/Escape của menu "Thêm" (các mục menu nằm trong khung này); đặt lên tablist sẽ không phủ menu
    <div ref={khungRef} onKeyDown={onKhungKeyDown} className={cn(header === undefined && "mt-4", className)}>
      <div className={HANG_CLASS}>
        <TabList items={tabHien} value={active} onChange={select} baseId={baseId} label={label} />
        {linkNodes}
        {coMenu ? (
          <button
            ref={themRef}
            type="button"
            aria-haspopup="menu"
            aria-expanded={menuMo}
            aria-controls={menuMo ? menuId : undefined}
            onClick={() => setMenuMo((mo) => !mo)}
            className={cn(tabPillClass(dangTrongMenu), "gap-1")}
          >
            Thêm
            <ChevronDown aria-hidden="true" className={cn("size-4 transition-transform", menuMo && "rotate-180")} />
          </button>
        ) : null}
      </div>
      {coMenu && menuMo ? (
        <div
          id={menuId}
          role="menu"
          aria-label="Thêm mục của lớp"
          className="mt-2 overflow-hidden rounded-[var(--radius)] border border-border bg-card"
        >
          {tabDu.map((t) => (
            <button
              key={t.key}
              type="button"
              role="menuitem"
              aria-current={t.key === active ? "true" : undefined}
              onClick={() => { select(t.key); setMenuMo(false); }}
              className={cn(MUC_MENU_CLASS, "border-b border-border last:border-b-0", t.key === active && "bg-primary-fill font-semibold text-primary")}
            >
              {t.label}
            </button>
          ))}
          {linkDu.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              role="menuitem"
              onClick={() => setMenuMo(false)}
              className={cn(MUC_MENU_CLASS, "border-b border-border last:border-b-0")}
            >
              {l.label}
            </Link>
          ))}
        </div>
      ) : null}
    </div>
  );

  return (
    <ChonTheContext.Provider value={chonThe}>
      {header === undefined ? hang : header(hang)}
      {tabs.map((t) => {
        const trongMenu = tabDu.some((du) => du.key === t.key);
        return (
          <TabPanel
            key={t.key}
            baseId={baseId}
            tabKey={t.key}
            ariaLabel={trongMenu ? t.label : undefined}
            hidden={t.key !== active}
            className={panelClassName}
          >
            {t.content}
          </TabPanel>
        );
      })}
    </ChonTheContext.Provider>
  );
}
