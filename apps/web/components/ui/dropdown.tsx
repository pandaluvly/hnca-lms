"use client";

/**
 * Dropdown — chọn một giá trị (DESIGN-TOKENS §5.2).
 *
 * Nút + listbox tự vẽ thay cho ô chọn gốc của trình duyệt: popup của nó trên macOS đặt dòng đang
 * chọn trùng vị trí ô nên đè lên chính ô. Danh sách ở đây luôn mở XUỐNG dưới ô, cách 4px.
 * Nhãn do nơi dùng render bằng `<label htmlFor={id}>` trỏ vào nút.
 *
 * `portal`: vẽ danh sách qua portal vào phần tử gốc `[data-khu]` của `AppShell` (không có thì `body`), đặt cố định theo vị trí ô (mở xuống; thiếu chỗ phía dưới mà phía trên rộng
 * hơn thì mở lên). Dùng khi ô nằm trong khung cuộn hoặc có `overflow` (vd hộp thoại), để danh sách không bị cắt và không làm
 * khung cao thêm. Cuộn hay đổi cỡ cửa sổ khi đang mở thì đóng danh sách.
 *
 * Focus DOM thật nằm trên dòng đang xét khi danh sách mở; nút lấy lại focus khi chọn hoặc Esc.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { dichPortal } from "@/lib/dich-portal";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

interface DropdownOption {
  value: string;
  label: string;
}

export interface DropdownProps {
  id: string;
  value: string;
  options: readonly DropdownOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  /** Hiện khi `value` không khớp dòng nào. */
  placeholder?: string;
  className?: string;
  /** Lớp thêm cho ô bấm (nút mở danh sách), vd chiều cao `min-h-[var(--hnca-control-md)]`; khác `className` là lớp của khung ngoài. */
  controlClassName?: string;
  /** Vẽ danh sách qua portal, đặt cố định theo ô (xem mô tả đầu file). */
  portal?: boolean;
}

const DO_CAO_DANH_SACH = 280;
const CACH_O = 4;
const LE_MAN_HINH = 8;

/** Vị trí cố định của danh sách theo hình chữ nhật của ô: mở xuống, hoặc lên khi phía dưới thiếu chỗ mà phía trên rộng hơn. */
function viTriDanhSach(o: DOMRect): CSSProperties {
  const duoi = window.innerHeight - o.bottom - CACH_O - LE_MAN_HINH;
  const tren = o.top - CACH_O - LE_MAN_HINH;
  const moLen = duoi < Math.min(DO_CAO_DANH_SACH, 160) && tren > duoi;
  const choTrong = Math.max(moLen ? tren : duoi, 0);
  const maxHeight = Math.min(DO_CAO_DANH_SACH, choTrong);
  return moLen
    ? { position: "fixed", left: o.left, width: o.width, bottom: window.innerHeight - o.top + CACH_O, maxHeight }
    : { position: "fixed", left: o.left, width: o.width, top: o.bottom + CACH_O, maxHeight };
}

export function Dropdown({ id, value, options, onChange, disabled = false, placeholder = "", className, controlClassName, portal = false }: DropdownProps) {
  const listId = `${useId()}-listbox`;
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const optionRefs = useRef<(HTMLLIElement | null)[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [viTri, setViTri] = useState<CSSProperties | null>(null);

  const selectedIndex = options.findIndex((option) => option.value === value);
  const selected = selectedIndex === -1 ? undefined : options[selectedIndex];

  const openList = () => {
    setActive(selectedIndex === -1 ? 0 : selectedIndex);
    setOpen(true);
  };
  const closeToButton = () => {
    setOpen(false);
    buttonRef.current?.focus();
  };

  // Đo ô trước khi vẽ để danh sách không nháy ở vị trí cũ; chỉ khi dùng `portal`.
  useLayoutEffect(() => {
    if (!portal || !open || buttonRef.current === null) return;
    setViTri(viTriDanhSach(buttonRef.current.getBoundingClientRect()));
  }, [portal, open]);

  useEffect(() => {
    if (!portal || !open) return;
    const dong = () => setOpen(false);
    window.addEventListener("resize", dong);
    window.addEventListener("scroll", dong, true);
    return () => {
      window.removeEventListener("resize", dong);
      window.removeEventListener("scroll", dong, true);
    };
  }, [portal, open]);

  useEffect(() => {
    if (open && (!portal || viTri !== null)) optionRefs.current[active]?.focus();
  }, [open, active, portal, viTri]);

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!rootRef.current?.contains(target) && !listRef.current?.contains(target)) setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open]);

  const choose = (index: number) => {
    const option = options[index];
    if (option === undefined) return;
    if (option.value !== value) onChange(option.value);
    closeToButton();
  };

  const onButtonKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    if (!open) openList();
  };

  const onListKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        setActive((current) => Math.min(current + 1, options.length - 1));
        break;
      case "ArrowUp":
        event.preventDefault();
        setActive((current) => Math.max(current - 1, 0));
        break;
      case "Home":
        event.preventDefault();
        setActive(0);
        break;
      case "End":
        event.preventDefault();
        setActive(options.length - 1);
        break;
      case "Enter":
      case " ":
        event.preventDefault();
        choose(active);
        break;
      case "Escape":
        event.preventDefault();
        closeToButton();
        break;
      case "Tab":
        setOpen(false);
        break;
    }
  };

  const renderList = () => {
    const list = (
      <ul
        ref={listRef}
        id={listId}
        role="listbox"
        aria-labelledby={id}
        onKeyDown={onListKeyDown}
        style={portal ? (viTri ?? undefined) : undefined}
        className={cn(
          "overflow-y-auto rounded-[var(--radius)] border border-border-control bg-card p-1 shadow-elevation-2",
          portal ? "z-[var(--z-modal)]" : "absolute left-0 right-0 top-full z-[var(--z-dropdown)] mt-1 max-h-[280px]",
        )}
      >
        {options.map((option, index) => (
          // eslint-disable-next-line jsx-a11y/click-events-have-key-events -- bàn phím do `onListKeyDown` trên `<ul role="listbox">` xử lý (mũi tên, Enter, Space, Escape)
          <li
            key={option.value}
            ref={(node) => { optionRefs.current[index] = node; }}
            role="option"
            aria-selected={index === selectedIndex}
            tabIndex={-1}
            onClick={() => choose(index)}
            className={cn(
              "cursor-pointer rounded-[calc(var(--radius)-4px)] px-3 py-2.5 kieu-body-admin hover:bg-primary-fill focus:bg-primary-fill focus-visible:outline-offset-[-2px]",
              index === selectedIndex ? "font-semibold text-primary" : "text-foreground",
            )}
          >
            {option.label}
          </li>
        ))}
      </ul>
    );
    return portal ? createPortal(list, dichPortal()) : list;
  };

  return (
    <div ref={rootRef} className={cn("relative", className)}>
      <button
        ref={buttonRef}
        id={id}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openList())}
        onKeyDown={onButtonKeyDown}
        className={cn(
          "relative flex min-h-11 w-full items-center rounded-[var(--radius)] border border-border-control bg-card py-2.5 pl-3 pr-10 text-left kieu-body-admin text-foreground",
          "transition-[border-color] duration-[var(--motion-duration-fast)] ease-standard",
          "focus:border-primary aria-expanded:border-primary disabled:cursor-not-allowed disabled:border-border-disabled disabled:bg-surface-disabled disabled:text-text-on-disabled",
          controlClassName,
        )}
      >
        <span className={cn("truncate", selected === undefined && !disabled && "text-text-tertiary")}>{selected?.label ?? placeholder}</span>
        <ChevronDown aria-hidden="true" size={20} strokeWidth={1.8} className={cn("pointer-events-none absolute right-3 top-1/2 -translate-y-1/2", disabled ? "text-text-on-disabled" : "text-text-tertiary")} />
      </button>
      {open && (!portal || viTri !== null) ? renderList() : null}
    </div>
  );
}
