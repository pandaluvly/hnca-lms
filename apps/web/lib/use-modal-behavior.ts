"use client";

import { useEffect, useEffectEvent, useLayoutEffect, type RefObject } from "react";

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Phần tử focus được và đang hiện. Nút nằm trong vùng `hidden`/`display:none`/`inert` không nhận
 * focus, nên không được coi là đầu hay cuối vòng Tab (nếu không Tab sẽ rơi ra ngoài hộp).
 */
function dangHien(el: HTMLElement, hop: HTMLElement): boolean {
  if (typeof el.checkVisibility === "function" && !el.checkVisibility({ visibilityProperty: true })) return false;
  // `visibility` kế thừa và con được đặt lại `visible`, nên chỉ xét giá trị tính được của chính phần tử.
  if (window.getComputedStyle(el).visibility === "hidden") return false;
  for (let n: HTMLElement | null = el; n !== null && n !== hop.parentElement; n = n.parentElement) {
    if (n.hidden || n.inert) return false;
    if (window.getComputedStyle(n).display === "none") return false;
  }
  return true;
}

function mucFocusDuoc(hop: HTMLElement): HTMLElement[] {
  return Array.from(hop.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => dangHien(el, hop));
}

/** Các hộp đang mở, hộp mở sau nằm cuối. Chỉ hộp trên cùng xử lý Escape và Tab. */
const nganXepHop: symbol[] = [];

/** Số hộp đang khoá cuộn nền; `overflow` của `body` chỉ trả về lúc hộp cuối cùng đóng. */
let soHopKhoaCuon = 0;
let overflowTruocKhiKhoa = "";

function khoaCuonNen(): () => void {
  if (soHopKhoaCuon === 0) {
    overflowTruocKhiKhoa = document.body.style.overflow;
    document.body.style.overflow = "hidden";
  }
  soHopKhoaCuon += 1;
  return () => {
    soHopKhoaCuon -= 1;
    if (soHopKhoaCuon === 0) document.body.style.overflow = overflowTruocKhiKhoa;
  };
}

export interface ModalBehaviorOptions {
  /** `true` lúc hộp đang mở. */
  active: boolean;
  /** Phần tử hộp: nơi giữ focus, bắt Tab, và là chỗ focus đáp xuống khi không có gì focus được. Cần `tabIndex={-1}`. */
  containerRef: RefObject<HTMLElement | null>;
  /** Gọi khi bấm Escape và hộp không `busy`. */
  onEscape?: () => void;
  /** Đang gửi: Escape không đóng, focus về chính hộp (nút vừa bấm đã bị khoá). */
  busy?: boolean;
  /** Phần tử nhận focus lúc mở; mặc định là phần tử focus được đầu tiên trong hộp (hoặc chính hộp). */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** Đóng xong trả focus về phần tử đang focus lúc mở. Mặc định `true`. */
  restoreFocus?: boolean;
}

/**
 * Hành vi chung của hộp thoại modal: focus vào trong khi mở, Tab/Shift+Tab xoay vòng trong hộp,
 * Escape đóng (trừ lúc `busy`), khoá cuộn nền, trả focus về phần tử đã mở hộp.
 * Không vẽ gì: `Dialog` dùng nó cho hộp 480/640, còn sheet toàn màn hình của trợ lý dùng riêng phần hành vi này.
 */
export function useModalBehavior({ active, containerRef, onEscape, busy = false, initialFocusRef, restoreFocus = true }: ModalBehaviorOptions): void {
  const escape = useEffectEvent(() => onEscape?.());
  const dangBan = useEffectEvent(() => busy);

  // Layout effect chạy trước mọi effect thường, nên nhớ được nút mở hộp trước khi nội dung hộp tự giành focus.
  useLayoutEffect(() => {
    if (!active) return;
    const moTu = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const nhaFocus = restoreFocus;
    return () => {
      if (nhaFocus && moTu !== null && moTu.isConnected) moTu.focus();
    };
  }, [active, restoreFocus]);

  useEffect(() => {
    if (!active) return;
    return khoaCuonNen();
  }, [active]);

  useEffect(() => {
    if (!active) return;
    const hop = containerRef.current;
    if (hop === null) return;
    if (initialFocusRef?.current) {
      initialFocusRef.current.focus();
    } else if (!hop.contains(document.activeElement)) {
      (mucFocusDuoc(hop)[0] ?? hop).focus();
    }
  }, [active, containerRef, initialFocusRef]);

  // Nút vừa bấm bị khoá và làm mất focus; giữ focus trong hộp để Escape/Tab vẫn do hộp xử lý.
  useEffect(() => {
    if (active && busy) containerRef.current?.focus();
  }, [active, busy, containerRef]);

  useEffect(() => {
    if (!active) return;
    const toi = Symbol("hop");
    nganXepHop.push(toi);
    function onKeyDown(event: KeyboardEvent): void {
      // Hai hộp chồng nhau: chỉ hộp trên cùng phản ứng. Phần tử bên trong đã tự xử lý phím
      // (vd. menu thả xuống đóng bằng Escape) thì gọi preventDefault, hộp để yên.
      if (nganXepHop[nganXepHop.length - 1] !== toi || event.defaultPrevented) return;
      if (event.key === "Escape") {
        event.preventDefault();
        if (!dangBan()) escape();
        return;
      }
      if (event.key !== "Tab") return;
      const hop = containerRef.current;
      if (hop === null) return;
      const muc = mucFocusDuoc(hop);
      const dau = muc[0];
      const cuoi = muc[muc.length - 1];
      if (dau === undefined || cuoi === undefined) {
        // Mọi phần tử trong hộp đang bị khoá, không có chỗ để Tab tới ⇒ giữ focus ở chính hộp.
        event.preventDefault();
        hop.focus();
        return;
      }
      const dangO = document.activeElement;
      if (!hop.contains(dangO)) {
        event.preventDefault();
        (event.shiftKey ? cuoi : dau).focus();
      } else if (event.shiftKey && (dangO === dau || dangO === hop)) {
        event.preventDefault();
        cuoi.focus();
      } else if (!event.shiftKey && dangO === cuoi) {
        event.preventDefault();
        dau.focus();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      const viTri = nganXepHop.indexOf(toi);
      if (viTri !== -1) nganXepHop.splice(viTri, 1);
    };
  }, [active, containerRef]);
}
