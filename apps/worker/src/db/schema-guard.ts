// Schema Drift Guard — §3.2. Worker phụ thuộc trực tiếp vào cột vật lý; deploy
// worker mới lên DB cũ (hoặc ngược lại) phải fail RÕ RÀNG lúc bootstrap, không
// biến thành "event bị treo" khó chẩn đoán.
//
// KHÔNG tự gọi `process.exit()` ở đây — `main.ts` kiểm soát exit code (bootstrap
// step 3, §3.1), và để hàm này test được mà không cần Postgres thật.

import type { Pool } from "pg";

// Cặp (table_schema, table_name, column_name): 9 cột vận hành verbatim §3.2, cộng cột lớp của
// migration 048 và 051.
export const REQUIRED_COLUMNS = [
  ["he_thong", "outbox_events", "status"],
  ["he_thong", "outbox_events", "lease_token"],
  ["he_thong", "outbox_events", "lease_expires_at"],
  ["he_thong", "outbox_events", "max_attempts"],
  ["he_thong", "outbox_events", "dead_letter_metadata"],
  ["he_thong", "notification_deliveries", "lease_token"],
  ["he_thong", "notification_deliveries", "max_attempts"],
  ["dang_ky", "payment_provider_events", "lease_token"],
  ["he_thong", "telegram_action_receipts", "lease_expires_at"],
  ["lop_hoc", "cohorts", "zalo_group_invite_url"],
  ["lop_hoc", "cohorts", "cho_phep_hoi_be_thong"],
] as const;

export interface SchemaGuardResult {
  ok: boolean;
  missing: string[]; // "schema.table.column" — chỉ liệt cột THIẾU
}

function columnKey([schema, table, column]: readonly [string, string, string]): string {
  return `${schema}.${table}.${column}`;
}

export async function checkSchemaGuard(pool: Pool): Promise<SchemaGuardResult> {
  const { rows } = await pool.query<{ table_schema: string; table_name: string; column_name: string }>(
    `SELECT table_schema, table_name, column_name FROM information_schema.columns
     WHERE (table_schema, table_name, column_name) IN (${REQUIRED_COLUMNS.map(
       (_, i) => `($${i * 3 + 1}, $${i * 3 + 2}, $${i * 3 + 3})`,
     ).join(", ")})`,
    REQUIRED_COLUMNS.flat() as string[],
  );

  const present = new Set(rows.map((r) => `${r.table_schema}.${r.table_name}.${r.column_name}`));
  const missing = REQUIRED_COLUMNS.map(columnKey).filter((key) => !present.has(key));

  return { ok: missing.length === 0, missing };
}
