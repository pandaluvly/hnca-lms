/** Tên file ASCII an toàn cho header `Content-Disposition` (bỏ dấu, chỉ giữ chữ-số-`.`-`_`-`-`). */
export function toSafeAsciiFilename(title: string, fallback = "slide"): string {
  const base = title
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[-._]+|[-._]+$/g, "")
    .slice(0, 80)
    .replace(/[-._]+$/g, "");
  return base === "" ? fallback : base;
}

/**
 * Tuỳ chọn ký URL cho `slide_pdf`: `inline` + `application/pdf` để trình duyệt di động mở xem
 * thay vì tải về.
 */
export function slidePdfResponseOptions(title: string): {
  contentType: string;
  contentDisposition: string;
} {
  return {
    contentType: "application/pdf",
    contentDisposition: `inline; filename="${toSafeAsciiFilename(title)}.pdf"`,
  };
}
