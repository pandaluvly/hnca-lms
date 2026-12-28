"use client";

import { useSyncExternalStore } from "react";

const TRUY_VAN_XL = "(min-width: 1280px)";

function dangKy(onChange: () => void): () => void {
  if (typeof window.matchMedia !== "function") return () => {};
  const mql = window.matchMedia(TRUY_VAN_XL);
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
}

function docHienTai(): boolean {
  return typeof window.matchMedia === "function" ? window.matchMedia(TRUY_VAN_XL).matches : true;
}

/**
 * `true` khi khung nhìn rộng từ `xl` (1280px). Bảng Bé Thông trên trang đọc dùng nó: từ 1280 là ngăn phải cạnh bài,
 * dưới 1280 là bảng toàn màn — ở 1024–1279 ngăn 440 chỉ để lại cho bài một cột quá hẹp. Không có `matchMedia` (môi
 * trường test, lượt dựng trên máy chủ) thì coi là rộng.
 */
export function useTuXl(): boolean {
  return useSyncExternalStore(dangKy, docHienTai, () => true);
}
