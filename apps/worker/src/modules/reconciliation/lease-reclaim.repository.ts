// §10.3 — mẫu SQL reclaim chung, tham số hoá cột/giá trị vì `payment_provider_events`
// lệch chuẩn (cột `processing_status`, target `'received'` — không phải
// `status`/`'pending'` như 3 bảng còn lại, xem `LeaseReclaimJobConfig` ở
// `config/constants.ts`). `attempts` KHÔNG bị đụng trong câu UPDATE này —
// đúng INV-LEASE-01 ("crash ≠ failure nghiệp vụ", verbatim §10.3).
//
// Identifier (`schema`/`table`/`statusColumn`) đến từ union type đã allowlist
// ở `LeaseReclaimJobConfig` — KHÔNG nhận string tự do (Postgres không hỗ trợ
// bind parameter cho tên cột/bảng, interpolate trực tiếp là bắt buộc về kỹ
// thuật, an toàn nhờ allowlist ở tầng type, cùng kỷ luật `runtime/lease.ts`).
// Value (`targetValue`/`processingValue`) bind qua parameter, không interpolate.

import type { PoolClient } from "pg";
import type { LeaseReclaimJobConfig } from "../../config/constants.js";

export async function reclaimExpiredLeases(client: PoolClient, config: LeaseReclaimJobConfig): Promise<number> {
  const { rows } = await client.query(
    `UPDATE ${config.schema}.${config.table}
        SET ${config.statusColumn} = $1,
            lease_token = NULL,
            lease_expires_at = NULL
      WHERE ${config.statusColumn} = $2
        AND lease_expires_at < now()
      RETURNING id`,
    [config.targetValue, config.processingValue],
  );
  return rows.length;
}
