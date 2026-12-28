"use client";

/**
 * Chữ chìm phủ trên trình phát (DR-web-hoc-vien-v1 D3 mục 3): tên + 4 số cuối SĐT học viên (`lib/watermark-text.ts`),
 * mờ, đổi chỗ ngẫu nhiên định kỳ. Răn đe, không phải khoá — video có thể bị quay màn hình, và chữ chìm làm người phát
 * tán lộ danh tính. Dùng chung cho khung YouTube (`SessionVideoEmbed`) và `<video>` bản ghi R2 (`SessionRecordingVideo`).
 *
 * Phải đặt trong phần tử có `position: relative`; `pointer-events: none` để không chặn thao tác với trình phát bên dưới.
 *
 * Vị trí là phần trăm của khung chứa, dịch ngược đúng phần trăm đó của chính chữ (`translate(-x%, -y%)`): chữ luôn nằm
 * trọn trong khung ở mọi kích thước, nên đổi cỡ cửa sổ hay xoay máy không cần tính lại bằng JS.
 */

import { useEffect, useState } from "react";

/** Đổi chỗ mỗi 10 giây — đủ chậm để không phải "chuyển động liên tục" (DESIGN-TOKENS §6). */
export const NHIP_DOI_VI_TRI_MS = 10_000;

interface ViTri {
  /** 0–1: vị trí ngang / dọc trong khung. */
  readonly x: number;
  readonly y: number;
}

function boc(random: () => number): ViTri {
  const x = random();
  return { x, y: random() };
}

const phanTram = (v: number) => `${Math.round(v * 100)}%`;

export function SessionWatermark({ text, random = Math.random }: { readonly text: string; readonly random?: () => number }) {
  const [viTri, setViTri] = useState<ViTri>(() => boc(random));

  useEffect(() => {
    // `prefers-reduced-motion` — DESIGN-TOKENS §6: watermark VẪN HIỆN, chỉ ĐỨNG YÊN. Đọc MỘT lần
    // lúc mount là đủ (đổi thiết lập hệ điều hành giữa chừng một phiên xem là ca hiếm, và global CSS
    // reduced-motion vẫn tắt được phần `transition` dù `setInterval` còn chạy).
    if (typeof window === "undefined") return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const nhip = setInterval(() => setViTri(boc(random)), NHIP_DOI_VI_TRI_MS);
    return () => clearInterval(nhip);
  }, [random]);

  const x = phanTram(viTri.x);
  const y = phanTram(viTri.y);
  return (
    <span
      aria-hidden="true"
      className="pointer-events-none absolute select-none whitespace-nowrap rounded bg-[color:var(--watermark-shade)] px-2 py-1 kieu-caption font-medium text-[color:var(--watermark-ink)] transition-[top,left,transform] duration-[var(--motion-duration-base)] ease-standard"
      style={{ top: y, left: x, transform: `translate(-${x}, -${y})` }}
    >
      {text}
    </span>
  );
}
