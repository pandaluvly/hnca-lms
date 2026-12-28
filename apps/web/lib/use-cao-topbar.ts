"use client";

import { useLayoutEffect, useState } from "react";

/** Chiều cao thật (px) của một phần tử, theo dõi bằng `ResizeObserver`; `null` ⇒ 0. */
export function useCaoPhanTu(phanTu: HTMLElement | null): number {
  const [cao, setCao] = useState(0);
  useLayoutEffect(() => {
    if (phanTu === null) return;
    const doCao = () => setCao(Math.round(phanTu.getBoundingClientRect().height));
    doCao();
    if (typeof ResizeObserver === "undefined") return;
    const quan = new ResizeObserver(doCao);
    quan.observe(phanTu);
    return () => quan.disconnect();
  }, [phanTu]);
  return cao;
}

/**
 * Chiều cao thật (px) của topbar dính của shell. Phần dính khác của trang dùng số này làm `top` để nằm ngay dưới topbar thay vì
 * chui dưới nó. Topbar là `header` đầu tiên của tài liệu (`AppShell` dựng `TopBar` trước mọi nội dung) và phải đang dính
 * (`sticky`/`fixed`); không có ⇒ 0.
 */
export function useCaoTopbar(): number {
  const [topbar, setTopbar] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const dau = document.querySelector<HTMLElement>("header");
    if (dau === null) return;
    const viTri = window.getComputedStyle(dau).position;
    if (viTri === "sticky" || viTri === "fixed") setTopbar(dau);
  }, []);
  return useCaoPhanTu(topbar);
}
