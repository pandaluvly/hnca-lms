"use client";

import { useSyncExternalStore } from "react";

const TRUY_VAN_SM = "(min-width: 640px)";

function dangKy(onChange: () => void): () => void {
  if (typeof window.matchMedia !== "function") return () => {};
  const mql = window.matchMedia(TRUY_VAN_SM);
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
}

function docHienTai(): boolean {
  return typeof window.matchMedia === "function" ? window.matchMedia(TRUY_VAN_SM).matches : true;
}

/**
 * `true` khi khung nhìn rộng từ `sm` (640px) — cùng ngưỡng với tiền tố `sm:` của Tailwind. Dùng khi thứ tự phần tử trong DOM
 * (thứ tự Tab) phải khác nhau giữa điện thoại và màn rộng, thứ mà `flex-row-reverse`/`order` không đổi được. Không có `matchMedia`
 * (môi trường test, lượt dựng trên máy chủ) thì coi là rộng.
 */
export function useTuSm(): boolean {
  return useSyncExternalStore(dangKy, docHienTai, () => true);
}
