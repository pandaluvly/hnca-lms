// Transaction + advisory lock helper dùng chung xuyên suốt Phase 1-6 — đặt
// nền móng đúng ngay Phase 0 để tránh mỗi module tự viết lại (Forbidden #12
// tinh thần chung).

import type { Pool, PoolClient } from "pg";

export async function withTransaction<T>(pool: Pool, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {
      // Nuốt lỗi ROLLBACK: nếu connection đã chết, ROLLBACK tự thân sẽ throw
      // lỗi thứ 2 che mất lỗi gốc — ưu tiên rethrow lỗi gốc bên dưới.
    });
    throw err;
  } finally {
    client.release();
  }
}

/**
 * `pg_try_advisory_lock` (KHÔNG CHỜ — §10.1, Forbidden #7 cấm dùng
 * `pg_advisory_lock` chờ vô hạn). Advisory lock gắn theo CONNECTION, không
 * phải theo pool — phải lock/chạy/unlock trên ĐÚNG 1 client (`pool.connect()`),
 * và chỉ unlock khi đã lock thành công (unlock một lock chưa từng giữ là lỗi
 * logic, che mất bug thật).
 *
 * Trả về `undefined` nếu instance khác đang giữ lock (không chạy `fn`,
 * KHÔNG throw — "Cron bị bỏ lỡ một nhịp là bình thường" §10.1).
 */
export async function withAdvisoryLock<T>(
  pool: Pool,
  lockId: number,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T | undefined> {
  const client = await pool.connect();
  let locked = false;
  try {
    const { rows } = await client.query<{ locked: boolean }>("SELECT pg_try_advisory_lock($1) AS locked", [lockId]);
    locked = rows[0]?.locked ?? false;
    if (!locked) {
      return undefined;
    }
    return await fn(client);
  } finally {
    if (locked) {
      await client.query("SELECT pg_advisory_unlock($1)", [lockId]).catch(() => {
        // Nuốt lỗi unlock: nếu connection đã chết, Postgres tự giải phóng
        // advisory lock khi connection đóng — không để lỗi unlock che lỗi
        // thật của `fn`.
      });
    }
    client.release();
  }
}
