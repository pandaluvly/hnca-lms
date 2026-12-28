/**
 * DI token cho Better Auth instance. Tách khỏi `auth.config.ts` để adapter
 * import token mà không kéo theo `pg`/`better-auth` vào đồ thị import của
 * file khác — giữ ranh giới gọn.
 */
export const HNCA_AUTH = Symbol("HNCA_AUTH");

/**
 * DI token cho pool `pg` mà Better Auth dùng.
 *
 * Vì sao pool phải là PROVIDER chứ không nằm ẩn trong `createAuth()`: trước 2026-09-07 pool được
 * `new` bên trong `createAuth` và **không ai giữ handle**, nên không có cách nào đóng nó. Một pool
 * không đóng giữ socket sống ⇒ tiến trình không tự thoát sau `app.close()`, phải chờ Docker
 * SIGKILL. Muốn đóng được thì trước hết phải có người CẦM nó.
 */
export const HNCA_AUTH_POOL = Symbol("HNCA_AUTH_POOL");
