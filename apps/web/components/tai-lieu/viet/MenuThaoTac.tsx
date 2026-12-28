"use client";

/**
 * Nút mở menu thao tác ("⋯", "⋮") theo mẫu menu button của WAI-ARIA.
 *
 * Mở bằng click, Enter, Space hoặc ↓ ⇒ focus mục đầu; ↑ ⇒ focus mục cuối. Trong menu: ↑/↓ đi vòng, Home/End về mục đầu/cuối.
 * Mọi mục có `tabIndex=-1`, focus chuyển bằng `focus()`. Tab/Shift+Tab đóng menu và để focus đi tiếp từ nút mở;
 * Esc đóng và trả focus về nút mở; bấm ra ngoài thì đóng. Chọn một mục: đóng, đưa focus về nút mở rồi chạy việc của mục
 * (việc mở dialog thì dialog tự lo focus của nó).
 */

import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react";
import type { LucideIcon } from "lucide-react";

export interface MucMenuThaoTac {
  readonly nhan: string;
  readonly icon: LucideIcon;
  readonly onChon: () => void;
  readonly kieu?: "danger";
}

const LOP_MUC_CHUNG = "flex min-h-11 w-full items-center gap-2 rounded-[var(--hnca-radius-menu-item)] px-3 text-left kieu-body-admin";
const LOP_MUC_THEO_KIEU = {
  thuong: "text-foreground hover:bg-accent",
  danger: "text-danger-ink hover:bg-danger-fill",
} as const;

function cacMuc(goc: HTMLElement | null): HTMLButtonElement[] {
  return goc === null ? [] : Array.from(goc.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
}

export function MenuThaoTac({
  nhanNut,
  nhanMenu,
  bieuTuongNut,
  muc,
  nutRef,
  lopMauNut = "text-foreground",
  lopBeRongMenu = "min-w-40",
  className = "relative",
}: {
  /** `aria-label` của nút mở. */
  readonly nhanNut: string;
  /** `aria-label` của danh sách mục. */
  readonly nhanMenu: string;
  /** Icon trong nút mở. */
  readonly bieuTuongNut: ReactNode;
  readonly muc: readonly MucMenuThaoTac[];
  /** Ref của nút mở khi nơi gọi cần trả focus về nút này (vd ngăn mở từ một mục). */
  readonly nutRef?: RefObject<HTMLButtonElement | null>;
  readonly lopMauNut?: string;
  readonly lopBeRongMenu?: string;
  readonly className?: string;
}) {
  const [mo, setMo] = useState(false);
  const goc = useRef<HTMLDivElement>(null);
  const nutRieng = useRef<HTMLButtonElement>(null);
  const nut = nutRef ?? nutRieng;
  const mucKhiMo = useRef<"dau" | "cuoi">("dau");
  const idMenu = useId();

  useEffect(() => {
    if (!mo) return;
    const ds = cacMuc(goc.current);
    ds[mucKhiMo.current === "cuoi" ? ds.length - 1 : 0]?.focus();
    const ngoai = (e: MouseEvent) => {
      if (goc.current !== null && !goc.current.contains(e.target as Node)) setMo(false);
    };
    document.addEventListener("mousedown", ngoai);
    return () => document.removeEventListener("mousedown", ngoai);
  }, [mo]);

  const moMenu = (viTri: "dau" | "cuoi") => {
    mucKhiMo.current = viTri;
    setMo(true);
  };

  const phimNut = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (mo) {
        const ds = cacMuc(goc.current);
        ds[e.key === "ArrowDown" ? 0 : ds.length - 1]?.focus();
      }
      else moMenu(e.key === "ArrowDown" ? "dau" : "cuoi");
    }
  };

  const phimMenu = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const ds = cacMuc(goc.current);
    const n = ds.length;
    const hienTai = ds.findIndex((m) => m === document.activeElement);
    const focusVong = (viTri: number) => {
      if (n > 0) ds[((viTri % n) + n) % n]?.focus();
    };
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        focusVong(hienTai + 1);
        return;
      case "ArrowUp":
        e.preventDefault();
        focusVong(hienTai < 0 ? n - 1 : hienTai - 1);
        return;
      case "Home":
        e.preventDefault();
        focusVong(0);
        return;
      case "End":
        e.preventDefault();
        focusVong(n - 1);
        return;
      case "Escape":
        e.preventDefault();
        e.stopPropagation();
        setMo(false);
        nut.current?.focus();
        return;
      case "Tab":
        // Không chặn phím: focus đứng ở nút mở rồi trình duyệt chuyển tiếp (Tab) hoặc lùi (Shift+Tab) từ đó.
        nut.current?.focus();
        setMo(false);
        return;
      default:
        return;
    }
  };

  const chon = (m: MucMenuThaoTac) => {
    setMo(false);
    nut.current?.focus();
    m.onChon();
  };

  return (
    <div ref={goc} className={className}>
      <button
        ref={nut}
        type="button"
        aria-label={nhanNut}
        aria-haspopup="menu"
        aria-expanded={mo}
        aria-controls={mo ? idMenu : undefined}
        onClick={() => (mo ? setMo(false) : moMenu("dau"))}
        onKeyDown={phimNut}
        className={`inline-flex size-11 items-center justify-center rounded-[var(--radius)] hover:bg-accent ${lopMauNut}`}
      >
        {bieuTuongNut}
      </button>
      {mo ? (
        <div
          id={idMenu}
          role="menu"
          aria-label={nhanMenu}
          tabIndex={-1}
          onKeyDown={phimMenu}
          className={`absolute right-0 top-full z-[var(--z-dropdown)] mt-1 rounded-[var(--hnca-radius-menu)] border border-border bg-card p-1 shadow-elevation-2 ${lopBeRongMenu}`}
        >
          {muc.map((m) => {
            const Icon = m.icon;
            return (
              <button
                key={m.nhan}
                type="button"
                role="menuitem"
                tabIndex={-1}
                onClick={() => chon(m)}
                className={`${LOP_MUC_CHUNG} ${LOP_MUC_THEO_KIEU[m.kieu ?? "thuong"]}`}
              >
                <Icon aria-hidden="true" strokeWidth={1.8} className="size-4" />
                {m.nhan}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
