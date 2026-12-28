"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";
import { BiaBaiTuDung } from "./BiaBaiTuDung";

/**
 * Ảnh bìa bài 16:9. Bài có ảnh bìa ⇒ hiện ảnh đó. Chưa có ảnh, hoặc ảnh tải lỗi (URL ký hết hạn) ⇒ bìa tự dựng
 * `BiaBaiTuDung` (H6, frame 540:5772) cùng tỉ lệ. Bìa chỉ trang trí, tiêu đề bài luôn nằm cạnh bằng chữ nên `alt` rỗng.
 */
export function AnhBia({
  url,
  tieuDe,
  nhom,
  ma,
  className,
}: {
  url: string | null;
  tieuDe: string;
  nhom: string | null;
  ma?: string | null;
  className?: string;
}) {
  const [loi, setLoi] = useState<string | null>(null);
  const hien = url !== null && loi !== url;
  return (
    <div data-slot="anh-bia" className={cn("relative aspect-video w-full overflow-hidden bg-primary-fill", className)}>
      {hien ? (
        <img src={url} alt="" loading="lazy" decoding="async" onError={() => setLoi(url)} className="absolute inset-0 size-full object-cover" />
      ) : (
        <BiaBaiTuDung tieuDe={tieuDe} nhom={nhom} ma={ma} />
      )}
    </div>
  );
}
