"use client";

/**
 * Tabs — thẻ dạng viên thuốc theo component `Tab` của Figma (trang Components, 211:25).
 *
 * Thẻ cao ≥ 44, bo pill, đệm ngang 14, chữ `kieu-than-strong`. Chọn: nền `--color-surface-inverse`, viền `--color-border-brand`, chữ trắng;
 * chưa chọn: nền `--color-surface-raised`, viền `--color-border-control`; focus theo vòng focus chung.
 *
 * Hành vi: `role="tablist"` có `aria-label`; mỗi thẻ `role="tab"` có `aria-selected`, `aria-controls`; roving tabindex
 * (chỉ thẻ đang chọn nằm trong thứ tự Tab; không thẻ nào đang chọn ở hàng thì thẻ đầu); mũi tên trái/phải xoay vòng,
 * Home/End về thẻ đầu/cuối — đổi thẻ ngay khi di chuyển và đưa focus theo.
 *
 * Mỗi thẻ có một `TabPanel` riêng (`panelId`), hoặc nhiều thẻ dùng chung một panel đổi nội dung (`shared`).
 */
import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export type TabItem = { key: string; label: string };

const VIEN_THUOC =
  "kieu-than-strong inline-flex min-h-11 shrink-0 items-center whitespace-nowrap rounded-[var(--radius-pill)] border px-3.5";
const CHON = "border-border-brand bg-surface-inverse text-white";
const KHONG_CHON = "border-border-control bg-card text-foreground";

/** Class của một viên thuốc: dùng cho thẻ và cho mục cùng hàng nhưng không phải thẻ (link, nút "Thêm"). */
export function tabPillClass(selected: boolean): string {
  return cn(VIEN_THUOC, selected ? CHON : KHONG_CHON);
}

/** `id` DOM của thẻ `key` trong nhóm `baseId`. */
export function tabId(baseId: string, key: string): string {
  return `${baseId}-tab-${key}`;
}

function panelId(baseId: string, key: string | null): string {
  return key === null ? `${baseId}-panel` : `${baseId}-panel-${key}`;
}

export function TabList({
  items,
  value,
  onChange,
  baseId,
  label,
  shared = false,
  className,
}: {
  items: readonly TabItem[];
  /** Khoá thẻ đang chọn; không có trong `items` thì không thẻ nào được chọn. */
  value: string;
  onChange: (key: string) => void;
  /** Tiền tố id; `TabPanel` cùng nhóm dùng đúng giá trị này. */
  baseId: string;
  /** Tên đọc của thanh thẻ (`aria-label`). */
  label: string;
  /** Các thẻ dùng chung một panel (`TabPanel shared`). */
  shared?: boolean;
  className?: string;
}) {
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const coChon = items.some((t) => t.key === value);

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number): void {
    let toi: number;
    if (event.key === "ArrowRight") toi = (index + 1) % items.length;
    else if (event.key === "ArrowLeft") toi = (index + items.length - 1) % items.length;
    else if (event.key === "Home") toi = 0;
    else if (event.key === "End") toi = items.length - 1;
    else return;
    event.preventDefault();
    const dich = items[toi];
    if (dich === undefined) return;
    onChange(dich.key);
    refs.current[dich.key]?.focus();
  }

  return (
    <div role="tablist" aria-label={label} className={cn("flex flex-wrap items-center gap-2", className)}>
      {items.map((t, index) => {
        const selected = t.key === value;
        return (
          <button
            key={t.key}
            ref={(el) => { refs.current[t.key] = el; }}
            type="button"
            role="tab"
            id={tabId(baseId, t.key)}
            aria-selected={selected}
            aria-controls={panelId(baseId, shared ? null : t.key)}
            tabIndex={selected || (!coChon && index === 0) ? 0 : -1}
            onClick={() => onChange(t.key)}
            onKeyDown={(event) => onKeyDown(event, index)}
            className={tabPillClass(selected)}
          >
            {t.label}
          </button>
        );
      })}
    </div>
  );
}

export function TabPanel({
  baseId,
  tabKey,
  shared = false,
  ariaLabel,
  hidden,
  className,
  active = true,
  children,
}: {
  baseId: string;
  /** Thẻ điều khiển panel này (với `shared`: thẻ đang chọn). */
  tabKey: string;
  shared?: boolean;
  /** Thẻ không nằm trong `TabList` (vd. gom vào menu "Thêm") thì panel lấy tên từ đây thay vì `aria-labelledby`. */
  ariaLabel?: string;
  hidden?: boolean;
  className?: string;
  /**
   * `false` khi không có `TabList` đi kèm (vd. ghi hình chỉ một phần): vẽ khối `div` thường, không `role`/`id`/`aria-*`,
   * để không có tabpanel đứng một mình trỏ `aria-labelledby` vào thẻ không tồn tại. Vẫn là `div` nên con không bị dựng lại
   * khi số thẻ đổi.
   */
  active?: boolean;
  children?: ReactNode;
}) {
  if (!active) {
    return (
      <div hidden={hidden} className={className}>
        {children}
      </div>
    );
  }
  return (
    <div
      role="tabpanel"
      id={panelId(baseId, shared ? null : tabKey)}
      {...(ariaLabel === undefined ? { "aria-labelledby": tabId(baseId, tabKey) } : { "aria-label": ariaLabel })}
      hidden={hidden}
      className={className}
    >
      {children}
    </div>
  );
}
