/**
 * Báo "số chưa đọc CÓ THỂ đã đổi" cho mọi nơi trong app đang hiển thị nó — hiện chỉ có chuông ở
 * `AppShell` (D9, D7, Plan B Task 5).
 *
 * VÌ SAO CẦN MỘT FILE RIÊNG, KHÔNG DÙNG `reload()` CỦA `useAsync`: `useAsync` gắn với MỘT `key` của
 * MỘT màn cụ thể — chuông sống trong `AppShell`, một cây HOÀN TOÀN khác với trang `/thong-bao` (nó
 * BỌC trang đó, không phải con của nó). Không có cách nào truyền thẳng `reload` của trang con lên
 * `AppShell` mà không đổi chữ ký `AppShell` ở toàn bộ 7 chỗ gọi (D9) chỉ để phục vụ một trang.
 *
 * VÌ SAO KHÔNG DÙNG CONTEXT/THƯ VIỆN STATE: `lib/use-async.ts` đã ghi triết lý "CỐ Ý không dùng thư
 * viện state/query" (`SPEC-web-ui §2.3` tinh thần tương tự — không tự dựng tầng lưu state phức tạp
 * ở client). Đây là MỘT SỰ KIỆN ("vừa có gì đó đổi"), không phải một giá trị cần đọc lại ở nhiều
 * nơi — một danh sách listener cục bộ, không phụ thuộc gì ngoài JS thuần, là đủ.
 *
 * KHÔNG gọi ở `lib/api.ts`: các hàm `mark*` ở đó là tầng DỮ LIỆU thuần (fetch + Zod), không biết gì
 * về UI đang hiển thị cái gì (cùng lý do `lib/messages.ts` tách câu chữ ra khỏi `api.ts`). Nơi PHÁT
 * sự kiện là chỗ gọi UI vừa làm xong hành động ghi (`components/notifications/NotificationList.tsx`).
 */

type Listener = () => void;

const listeners = new Set<Listener>();

/** Gọi SAU khi một lệnh ghi có thể đã đổi `unread_count` ở server (đánh dấu đọc một/tất cả). */
export function notifyNotificationsMaybeChanged(): void {
  for (const fn of listeners) fn();
}

/** Đăng ký nghe; trả về hàm HUỶ đăng ký — gọi trong cleanup của `useEffect`. */
export function onNotificationsMaybeChanged(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
