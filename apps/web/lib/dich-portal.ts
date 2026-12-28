/**
 * Đích của portal (hộp thoại, danh sách thả xuống vẽ ngoài luồng): phần tử gốc mang `data-khu` của `AppShell`
 * nếu trang đang ở trong shell, không thì `document.body`. Chữ `kieu-than*` đọc cỡ thân từ `[data-khu]`
 * (globals.css: 16/24 khu học viên, 14/22 quản trị và giảng viên), nên nội dung portal phải nằm dưới nó.
 * Gọi lúc mở (phía client), không lúc render trên server.
 */
export function dichPortal(): HTMLElement {
  return document.querySelector<HTMLElement>("[data-khu]") ?? document.body;
}
