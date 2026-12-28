// Lease renewal + fence-check helper — §4.4 (renew) và §4.2 bước (b) (fence).
// Dùng chung cho mọi module Phase 1+ thay vì mỗi handler tự viết lại câu SQL.
//
// LƯU Ý (ghi trong .ai/PLAN-worker-phase0.md §3): tên bảng đến từ tham số
// `table` — engine generic không tự biết tên bảng cụ thể (outbox_events,
// telegram_action_receipts, ...), tránh SQL injection bằng allowlist ở call
// site (Phase 1+ chỉ truyền hằng số đã biết trước, không truyền input người dùng).

import type { PoolClient } from "pg";

// Allowlist bằng type thay vì chỉ bằng comment — §3.2 chỉ có 2 schema chứa cột
// lease (he_thong, dang_ky/payment_provider_events). Union literal ép compiler
// chặn schema lạ ngay lúc build thay vì tin vào kỷ luật "chỉ truyền hằng số đã
// biết trước" (phát hiện ở review code thật, vòng 2).
export type LeaseSchema = "he_thong" | "dang_ky";

// Allowlist tương tự `LeaseSchema` — `dang_ky.payment_provider_events` không
// có cột `status`, chỉ có `processing_status` (khác 3 bảng có lease còn lại).
// Phát hiện khi viết `.ai/PLAN-worker-phase1b.md` (4 cron lease-reclaim) —
// `assertLeaseHeld` hard-code `SELECT status` trước đây sẽ ném lỗi Postgres
// "column status does not exist" nếu gọi cho bảng đó (KHÔNG phải bug đang
// chạy — Phase 1b tự viết SQL riêng, không gọi hàm này — nhưng sẽ chặn cứng
// Phase 4/payment_inbox nếu không sửa trước, xem `.ai/KNOWN_ISSUES.md`).
export type LeaseStatusColumn = "status" | "processing_status";

export class LeaseLostError extends Error {
  constructor(table: string, id: number | string) {
    super(`Lease đã mất cho ${table}#${id} — huỷ handler ngay, không ghi gì thêm.`);
    this.name = "LeaseLostError";
  }
}

/**
 * §4.4 — handler dự kiến chạy > 50% lease TTL phải tự gọi hàm này (engine
 * KHÔNG tự động renew hộ — chỉ handler biết mình có chạy dài hay không).
 * `rowCount=0` -> lease đã mất -> throw ngay, caller phải hủy handler, không
 * ghi gì thêm.
 *
 * `schema` mặc định `"he_thong"` — ĐA SỐ bảng có lease sống ở đây, nhưng
 * §3.2 cũng liệt `dang_ky.payment_provider_events` (schema khác). Hard-code
 * `he_thong.` trước đây khiến helper này KHÔNG dùng được cho bảng đó (phát
 * hiện ở review code thật) — sửa bằng tham số `schema` tường minh thay vì
 * hard-code, caller Phase 1+ (payment_inbox) truyền `schema: "dang_ky"`.
 */
export async function renewLease(
  client: PoolClient,
  table: string,
  id: number | string,
  leaseToken: string,
  ttlSec: number,
  schema: LeaseSchema = "he_thong",
): Promise<void> {
  const { rowCount } = await client.query(
    `UPDATE ${schema}.${table}
        SET lease_expires_at = now() + ($1 || ' seconds')::interval
      WHERE id = $2 AND lease_token = $3`,
    [ttlSec, id, leaseToken],
  );
  if (!rowCount) {
    throw new LeaseLostError(`${schema}.${table}`, id);
  }
}

/**
 * §4.2 bước (b) — fence check trước MỌI write. Trả `true` nếu lease vẫn thuộc
 * về đúng token đang giữ (status='processing' AND lease_token=token), `false`
 * nếu đã bị reclaim bởi instance khác (caller phải ROLLBACK, không ghi gì).
 *
 * `schema` mặc định `"he_thong"` — xem ghi chú ở `renewLease` phía trên.
 * `statusColumn` mặc định `"status"` — ĐA SỐ bảng có lease dùng tên cột này,
 * nhưng `dang_ky.payment_provider_events` dùng `"processing_status"` (khác
 * chuẩn). Alias `AS status` trong SQL để giữ nguyên shape kết quả/logic so
 * sánh phía dưới bất kể tên cột thật là gì — caller Phase 4 (payment_inbox)
 * truyền `statusColumn: "processing_status"` cùng `schema: "dang_ky"`.
 */
export async function assertLeaseHeld(
  client: PoolClient,
  table: string,
  id: number | string,
  leaseToken: string,
  schema: LeaseSchema = "he_thong",
  statusColumn: LeaseStatusColumn = "status",
): Promise<boolean> {
  const { rows } = await client.query<{ status: string; lease_token: string | null }>(
    `SELECT ${statusColumn} AS status, lease_token FROM ${schema}.${table} WHERE id = $1 FOR UPDATE`,
    [id],
  );
  const row = rows[0];
  return row !== undefined && row.status === "processing" && row.lease_token === leaseToken;
}
