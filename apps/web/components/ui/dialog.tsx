"use client";

/**
 * Dialog — hộp thoại modal theo component `Dialog` của Figma (trang Components, 211:80), hai kiểu:
 * `default` (thao tác thường) và `risk` (thao tác rủi ro: nút chính là `danger`).
 *
 * Khung: nền `--color-surface-raised`, viền `--color-border-default`, bo `--radius-lg`, bóng `elevation-2`, đệm 20, rộng tối đa 480
 * (`size="lg"` cho nội dung cần chỗ như màn QR: 640). Cách mép 16 ở điện thoại; cao quá màn thì cuộn trong hộp.
 * Cột tiêu đề · mô tả · nội dung con cách nhau 8.
 *
 * Hàng hành động: từ 640px (`sm`) xếp ngang, căn phải, Huỷ bên trái, nút chính bên phải. Dưới 640px xếp dọc, rộng hết:
 * nút chính (cao 52) ở trên, Huỷ (cao 48) ở dưới, cách nhau 8. Huỷ là `secondary`, nút chính (`confirm`) là
 * `primary` hoặc `danger`. Thứ tự hai nút trong DOM đổi theo cỡ màn (`useTuSm`) để thứ tự Tab luôn theo thứ tự nhìn thấy.
 *
 * Hành vi (`useModalBehavior`): `role="dialog"` `aria-modal`, tên từ tiêu đề, mô tả nối `aria-describedby`;
 * focus vào `initialFocusRef` hoặc phần tử đầu tiên, Tab xoay vòng, Escape đóng trừ lúc `busy`, khoá cuộn nền,
 * trả focus về nút đã mở. Bấm ra ngoài hộp (vùng scrim) cũng đóng, trừ lúc `busy`: chỉ khi cả `mousedown` lẫn `click`
 * đều rơi trên chính scrim, nên kéo bôi chữ từ trong hộp ra ngoài không đóng. Vẽ qua portal vào phần tử gốc `[data-khu]` của `AppShell` (không có thì `body`), để chữ thân trong hộp theo cỡ của khu (`lib/dich-portal.ts`).
 */
import { useId, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { dichPortal } from "@/lib/dich-portal";
import { useModalBehavior } from "@/lib/use-modal-behavior";
import { useTuSm } from "@/lib/use-tu-sm";
import { cn } from "@/lib/utils";

interface DialogConfirm {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  /** id của dòng lý do (nơi dùng tự vẽ trong `children`): có thì nút tắt dùng `aria-disabled` + `aria-describedby`, vẫn nhận focus để đọc lý do. */
  disabledReasonId?: string;
  loading?: boolean;
  loadingText?: string;
}

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  /** `risk` ⇒ nút chính là `danger`. */
  tone?: "default" | "risk";
  size?: "md" | "lg";
  /** Đang gửi: khoá nút Huỷ, Escape không đóng, focus giữ ở hộp. */
  busy?: boolean;
  /** Nhãn nút Huỷ (mặc định "Huỷ"). */
  cancelLabel?: string;
  /** Nút chính; bỏ trống thì hộp chỉ có nút đóng. */
  confirm?: DialogConfirm;
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** Ref của nút Huỷ: nơi dùng đặt focus ban đầu ở nút an toàn bằng `initialFocusRef={cancelRef}`, kể cả khi hai nút xếp dọc. */
  cancelRef?: RefObject<HTMLButtonElement | null>;
}

export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  tone = "default",
  size = "md",
  busy = false,
  cancelLabel = "Huỷ",
  confirm,
  initialFocusRef,
  cancelRef,
}: DialogProps) {
  const hopRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const tuSm = useTuSm();
  /** `mousedown` bắt đầu trên chính scrim; `click` chỉ đóng hộp khi cả hai đầu đều ở scrim. */
  const nhanChuotTrenScrim = useRef(false);
  // Đích portal lấy lúc mở, phía client: lúc hộp mở ngay khi trang vừa dựng, thẻ gốc `[data-khu]` của shell chưa có trong DOM
  // ở lần render đầu, nên chỉ đọc nó sau khi đã commit; hộp vẽ ở lượt render kế, trước khi trình duyệt vẽ hình.
  const [dich, setDich] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    setDich(open ? dichPortal() : null);
  }, [open]);
  useModalBehavior({ active: open && dich !== null, containerRef: hopRef, onEscape: onClose, busy, initialFocusRef });

  if (!open || dich === null) return null;

  const hasDescription = description !== undefined && description !== null && description !== false;

  function nhanChuot(event: MouseEvent<HTMLDivElement>): void {
    nhanChuotTrenScrim.current = event.target === event.currentTarget;
  }
  function bamScrim(event: MouseEvent<HTMLDivElement>): void {
    const hopLe = nhanChuotTrenScrim.current && event.target === event.currentTarget;
    nhanChuotTrenScrim.current = false;
    if (hopLe && !busy) onClose();
  }

  const nutHuy = (
    <Button ref={cancelRef} type="button" variant="secondary" onClick={onClose} disabled={busy} className="w-full sm:w-auto">
      {cancelLabel}
    </Button>
  );
  const nutChinh =
    confirm === undefined ? null : (
      <Button
        type="button"
        size="lg"
        variant={tone === "risk" ? "danger" : "primary"}
        onClick={confirm.onClick}
        {...(confirm.disabled === true && confirm.disabledReasonId !== undefined
          ? { "aria-disabled": "true" as const, "aria-describedby": confirm.disabledReasonId }
          : { disabled: confirm.disabled })}
        loading={confirm.loading}
        loadingText={confirm.loadingText}
        className="sm:w-auto sm:px-4"
      >
        {confirm.label}
      </Button>
    );

  return createPortal(
    // Chuột là đường phụ để huỷ; bàn phím đã có Escape (`useModalBehavior`), nên scrim không cần là phần tử focus được.
    <div
      role="presentation"
      onMouseDown={nhanChuot}
      onClick={bamScrim}
      className="fixed inset-0 z-[var(--z-modal)] flex items-center justify-center bg-overlay-scrim p-4"
    >
      <div
        ref={hopRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={hasDescription ? descriptionId : undefined}
        tabIndex={-1}
        className={cn(
          "flex max-h-full w-full flex-col gap-2 overflow-y-auto rounded-[var(--radius-lg)] border border-border bg-card p-5 text-card-foreground shadow-elevation-2",
          size === "lg" ? "max-w-[640px]" : "max-w-[480px]",
        )}
      >
        <h2 id={titleId} className="kieu-title-sm text-foreground">{title}</h2>
        {hasDescription ? <p id={descriptionId} className="kieu-body-admin text-text-secondary">{description}</p> : null}
        {children}
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:justify-end">
          {tuSm ? nutHuy : nutChinh}
          {tuSm ? nutChinh : nutHuy}
        </div>
      </div>
    </div>,
    dich,
  );
}
