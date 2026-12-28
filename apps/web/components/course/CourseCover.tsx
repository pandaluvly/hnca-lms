"use client";

import { useState } from "react";
import { GraduationCap } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Ảnh bìa khoá học trong khung tỉ lệ cố định: khung giữ chỗ trước khi ảnh tải xong nên trang không
 * nhảy layout.
 *
 * - `card`: đầu thẻ khoá/lớp, tỉ lệ 16:9.
 * - `strip`: dải mỏng đầu Home lớp, cao cố định 64px (80px từ `sm`) để hero vẫn nằm trong màn đầu ở 390.
 *
 * Chưa có ảnh (`thumbnailUrl === null`) hoặc ảnh tải lỗi (URL ký đã hết hạn, object bị xoá) ⇒ bìa
 * mặc định: nền token `--primary-fill`, icon mũ tốt nghiệp và chữ cái đầu tên khoá.
 */
export function CourseCover({
  title,
  thumbnailUrl,
  variant = "card",
  className,
}: {
  title: string;
  thumbnailUrl: string | null;
  variant?: "card" | "strip";
  className?: string;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const showImage = thumbnailUrl !== null && failedUrl !== thumbnailUrl;
  const initial = title.trim().charAt(0).toLocaleUpperCase("vi-VN");

  return (
    <div
      data-testid="course-cover"
      data-variant={variant}
      className={cn(
        "relative w-full overflow-hidden bg-primary-fill",
        variant === "card" ? "aspect-[16/9]" : "h-16 sm:h-20",
        className,
      )}
    >
      {showImage ? (
        <img
          src={thumbnailUrl}
          alt={title}
          loading="lazy"
          decoding="async"
          onError={() => setFailedUrl(thumbnailUrl)}
          className="absolute inset-0 size-full object-cover"
        />
      ) : (
        <div data-testid="course-cover-default" className="absolute inset-0 flex items-center justify-center gap-2 text-primary">
          <GraduationCap aria-hidden="true" className={variant === "card" ? "size-8" : "size-5"} strokeWidth={1.8} />
          {initial !== "" ? (
            <span aria-hidden="true" className={cn(variant === "card" ? "kieu-display" : "kieu-headline")}>
              {initial}
            </span>
          ) : null}
        </div>
      )}
    </div>
  );
}
