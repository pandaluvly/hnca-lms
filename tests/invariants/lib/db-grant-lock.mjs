/**
 * Khoá tuần tự cho MỌI test invariant trên `DATABASE_URL` đọc quyền Postgres, đổi quyền, hoặc áp lại
 * migration/file grants (kể cả DDL thường: ALTER/CREATE/DROP cập nhật cùng dòng `pg_class` mà GRANT chạm).
 *
 * `node --test` chạy các file song song. Một số file cấp/thu quyền rộng rồi áp lại migration hoặc
 * `db/grants/hnca_worker_user.sql` (`db-zalo-024`, `db-assistant-turns-025`), file khác đọc quyền
 * (`db-least-privilege`). Chạy đồng thời thì:
 *  - hai câu GRANT/REVOKE/DDL cùng đụng một dòng catalog (vd ACL của schema `he_thong`, `pg_class` của một bảng)
 *    ⇒ `tuple concurrently updated` (XX000) hoặc deadlock;
 *  - file đọc quyền nhìn thấy trạng thái over-grant giữa chừng của file kia ⇒ đỏ giả;
 *  - hai bản cùng tạo/xoá role `hnca_zalobot_user`.
 *
 * Cách chữa là loại đua tận gốc, không retry: mọi file trên lấy CÙNG một advisory lock mức phiên trong
 * `withClient` (hoặc hàm tương đương), nên các test của chúng chạy lần lượt trên DB. Lock tự nhả khi connection đóng.
 * `finally` của nơi lấy khoá phải `ROLLBACK` trước khi chạy câu dọn dẹp, và luôn nhả khoá + đóng kết nối: transaction đã
 * hỏng làm câu dọn dẹp ném lỗi, phiên `idle in transaction` giữ khoá và mọi file khác chờ mãi.
 */
export const GRANT_LOCK_KEY = 7_250_924_001;

export async function acquireGrantLock(client) {
  await client.query("SELECT pg_advisory_lock($1)", [GRANT_LOCK_KEY]);
}

export async function releaseGrantLock(client) {
  await client.query("SELECT pg_advisory_unlock($1)", [GRANT_LOCK_KEY]).catch(() => undefined);
}
