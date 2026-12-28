// pg Pool — cấu hình đúng §13 cuối trang. `application_name: 'hnca-worker'`
// giúp phân biệt connection của worker với `hnca-api` khi debug lock
// contention trên production (đã có tiền lệ đúng vấn đề này ở Task #12).

import { Pool } from "pg";
import type { Env } from "../config/env.js";

// Nhận `env` qua tham số (DI) thay vì tự import singleton — xem
// `config/env.ts`: main.ts kiểm soát việc load/validate env, module khác chỉ
// nhận giá trị cần thiết, giữ test được độc lập với `process.env` thật.
export function createPool(env: Pick<Env, "DATABASE_URL" | "DATABASE_POOL_MAX" | "DATABASE_STATEMENT_TIMEOUT_MS">): Pool {
  return new Pool({
    connectionString: env.DATABASE_URL,
    max: env.DATABASE_POOL_MAX,
    application_name: "hnca-worker",
    statement_timeout: env.DATABASE_STATEMENT_TIMEOUT_MS,
  });
}

/**
 * Kiểm tra pool kết nối được — dùng cho bootstrap step 2 (§3.1, KHÔNG kết nối
 * được -> exit(1)) VÀ cho `/readyz` (live mỗi request, §3.4 — readyz PHẢI
 * chạm DB thật, khác `/healthz` tuyệt đối không được chạm DB, Forbidden #18).
 *
 * `timeoutMs` chặn trần thời gian chờ — readyz không được tự treo vô hạn nếu
 * DB không phản hồi (khác hẳn hành vi timeout mặc định của pool).
 */
export async function assertConnected(pool: Pool, timeoutMs = 2_000): Promise<boolean> {
  try {
    await Promise.race([
      pool.query("SELECT 1"),
      new Promise((_, reject) => setTimeout(() => reject(new Error("assertConnected timeout")), timeoutMs)),
    ]);
    return true;
  } catch {
    return false;
  }
}
