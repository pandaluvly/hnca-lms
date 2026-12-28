/** Dùng chung cho spec kiểm "không có khung thứ hai trong thẻ". */
/** Lớp tạo khung: viền, nền, bo góc, đệm (kể cả đệm riêng một chiều), bóng, vòng. */
export const LOP_KHUNG = /(^|\s)(?:[a-z0-9]+:)*(?:border(?:-\S+)?|bg-\S+|rounded(?:-\S+)?|p[xytblrse]?-\S+|shadow(?:-\S+)?|ring(?:-\S+)?)(\s|$)/;

/**
 * Lớp của các tổ tiên của `control` nằm giữa nó và thẻ chứa nó (`section[aria-labelledby]`) mà tạo khung
 * thứ hai. Đệm ngang `px-5` của thân thẻ / vùng gập của `<details>` không tính.
 */
export function khungThuHaiTrongThe(control: Element): string[] {
  const ra: string[] = [];
  for (let el = control.parentElement; el !== null && !(el.tagName === "SECTION" && el.hasAttribute("aria-labelledby")); el = el.parentElement) {
    if (LOP_KHUNG.test(el.className) && !/(^|\s)px-5(\s|$)/.test(el.className)) ra.push(el.className);
  }
  return ra;
}
