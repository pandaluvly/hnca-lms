"use client";

import { useSyncExternalStore } from "react";

const TRUY_VAN_LG = "(min-width: 1024px)";

function dangKy(onChange: () => void): () => void {
  if (typeof window.matchMedia !== "function") return () => {};
  const mql = window.matchMedia(TRUY_VAN_LG);
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
}

function docHienTai(): boolean {
  return typeof window.matchMedia === "function" ? window.matchMedia(TRUY_VAN_LG).matches : true;
}

/**
 * `true` khi khung nhìn rộng từ `lg` (1024px). Màn có bảng dùng nó để chỉ vẽ MỘT trong hai: bảng (từ `lg`) hoặc
 * danh sách thẻ (dưới `lg`) — khi dòng có trạng thái riêng (đang mở form, đang gửi), vẽ cả hai rồi ẩn bằng CSS
 * sẽ có hai bản của cùng trạng thái. Không có `matchMedia` (môi trường test, lượt dựng trên máy chủ) thì coi là rộng.
 */
export function useTuLg(): boolean {
  return useSyncExternalStore(dangKy, docHienTai, () => true);
}
