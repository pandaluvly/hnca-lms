import type pg from "pg";
import { pushKuma } from "./heartbeat.js";
import type { ZaloOutboundKind } from "./outbound.js";
import { escapeHtml } from "./zalo.client.js";

/**
 * Báo nhóm Zalo nội bộ khi một đơn website bị đỗ `needs_review` (`.ai/DR-website-orders-needs-review.md` §2).
 *
 * Mỗi nhịp xử lý tối đa `batchSize` đơn, MỖI ĐƠN MỘT TRANSACTION:
 *  1. Giành một dòng `needs_review` chưa báo bằng `FOR UPDATE SKIP LOCKED` — hai tiến trình chạy song
 *     song không bao giờ cùng giữ một đơn. Thứ tự: đơn chưa từng gửi hỏng trước (`staff_alert_attempted_at`
 *     NULL), rồi đơn gửi hỏng lâu nhất, rồi `id` — đơn gửi hỏng mãi không chặn được đơn mới.
 *  2. Đọc các nhóm nội bộ đang hoạt động (`removed_at IS NULL`), gửi mỗi nhóm một tin qua bộ gửi có trần
 *     tháng (`kind = notification`).
 *  3. Ít nhất một nhóm nhận ⇒ đặt `staff_notified_at` rồi COMMIT; vẫn đang giữ khoá dòng nên tiến trình kia
 *     không thể giành lại đơn giữa lúc gửi và lúc đánh dấu. Không nhóm nào nhận ⇒ `staff_notified_at` vẫn
 *     NULL, ghi `staff_alert_attempted_at`, nhịp sau thử lại. Không có nhóm ⇒ không ghi gì.
 *
 * Tin gửi với `parse_mode` html (mặc định của `ZaloClient`), nên mã đơn và mã lớp — chữ do website đối tác
 * gửi — đi qua `escapeHtml`. Tin chỉ mang mã đơn, mã lớp, lý do và đường dẫn màn quản trị — không họ tên,
 * email, số điện thoại. Vòng
 * này không đọc `payload` (role `hnca_zalobot_user` không có quyền đọc cột đó, migration 045).
 * Log chỉ là enum.
 */

export const WEBSITE_ORDER_ALERT_INTERVAL_MS = 60_000;
export const WEBSITE_ORDER_ALERT_BATCH_SIZE = 20;

export const WEBSITE_ORDER_REVIEW_REASON_LABELS: Record<string, string> = {
  cohort_not_found: "Không tìm thấy lớp theo mã lớp",
  cohort_not_enrollable: "Lớp không ở trạng thái nhận ghi danh",
  cohort_full: "Lớp đã đủ chỗ",
  phone_taken: "Số điện thoại đã thuộc tài khoản khác",
  already_enrolled: "Học viên đã ghi danh lớp này",
};

export type SendOutbound = (chatId: string, text: string, kind: ZaloOutboundKind) => Promise<{ ok: boolean }>;

export interface PendingWebsiteOrder {
  maDonHang: string;
  maLop: string | null;
  lyDoReview: string | null;
}

/**
 * `idle` = không còn đơn chờ báo; `notified` = mọi đơn giành được đều đã báo; `no_staff_group` = có đơn
 * nhưng chưa có nhóm nội bộ nào; `send_failed` = có đơn mà không nhóm nào nhận tin.
 */
export type WebsiteOrderAlertOutcome = "idle" | "notified" | "no_staff_group" | "send_failed";

export interface WebsiteOrderAlertTickResult {
  outcome: WebsiteOrderAlertOutcome;
  notified: number;
  pending: number;
}

export function buildWebsiteOrderAlertText(order: PendingWebsiteOrder, webBaseUrl: string): string {
  const reason = (order.lyDoReview && WEBSITE_ORDER_REVIEW_REASON_LABELS[order.lyDoReview]) ?? "Cần nhân viên kiểm tra";
  const link = `${webBaseUrl.replace(/\/+$/, "")}/quan-tri/don-website`;
  return [
    "Đơn website đã thanh toán cần xử lý",
    `Mã đơn: ${escapeHtml(order.maDonHang)}`,
    `Mã lớp: ${order.maLop === null ? "(không có)" : escapeHtml(order.maLop)}`,
    `Lý do: ${reason}`,
    `Xử lý tại: ${link}`,
  ].join("\n");
}

const CLAIM_SQL = `
  SELECT id, ma_don_hang, ma_lop, ly_do_review
  FROM dang_ky.website_order_inbox
  WHERE trang_thai = 'needs_review' AND staff_notified_at IS NULL AND NOT (id = ANY($1::bigint[]))
  ORDER BY staff_alert_attempted_at NULLS FIRST, id
  LIMIT 1
  FOR UPDATE SKIP LOCKED
`;
const ACTIVE_GROUPS_SQL = `
  SELECT zalo_chat_id FROM he_thong.zalo_staff_groups WHERE removed_at IS NULL ORDER BY zalo_chat_id
`;
const MARK_SQL = "UPDATE dang_ky.website_order_inbox SET staff_notified_at = now() WHERE id = $1";
const MARK_ATTEMPT_SQL = "UPDATE dang_ky.website_order_inbox SET staff_alert_attempted_at = now() WHERE id = $1";

type RowOutcome = "none" | "notified" | "no_staff_group" | "send_failed";

async function alertOne(
  client: pg.PoolClient,
  options: { send: SendOutbound; webBaseUrl: string },
  skipIds: string[],
): Promise<{ outcome: RowOutcome; id?: string }> {
  await client.query("BEGIN");
  try {
    // Dòng đã thử trong nhịp này mà chưa báo được thì không giành lại: `staff_notified_at` vẫn NULL,
    // `staff_alert_attempted_at` có giá trị ⇒ nhịp sau thử lại, xếp sau các đơn chưa từng gửi hỏng.
    const claimed = await client.query<{ id: string; ma_don_hang: string; ma_lop: string | null; ly_do_review: string | null }>(
      CLAIM_SQL,
      [skipIds],
    );
    const row = claimed.rows[0];
    if (!row) {
      await client.query("COMMIT");
      return { outcome: "none" };
    }
    const groups = await client.query<{ zalo_chat_id: string }>(ACTIVE_GROUPS_SQL);
    if (groups.rows.length === 0) {
      await client.query("COMMIT");
      return { outcome: "no_staff_group", id: String(row.id) };
    }
    const text = buildWebsiteOrderAlertText(
      { maDonHang: row.ma_don_hang, maLop: row.ma_lop, lyDoReview: row.ly_do_review },
      options.webBaseUrl,
    );
    let delivered = 0;
    for (const group of groups.rows) {
      const result = await options.send(group.zalo_chat_id, text, "notification");
      if (result.ok) delivered += 1;
    }
    if (delivered === 0) {
      await client.query(MARK_ATTEMPT_SQL, [row.id]);
      await client.query("COMMIT");
      return { outcome: "send_failed", id: String(row.id) };
    }
    await client.query(MARK_SQL, [row.id]);
    await client.query("COMMIT");
    return { outcome: "notified", id: String(row.id) };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  }
}

/** Một nhịp của vòng báo. Ném lỗi khi DB lỗi (nhịp đó không đẩy Kuma). */
export async function runWebsiteOrderAlertTick(options: {
  pool: pg.Pool;
  send: SendOutbound;
  webBaseUrl: string;
  batchSize?: number;
}): Promise<WebsiteOrderAlertTickResult> {
  const batchSize = options.batchSize ?? WEBSITE_ORDER_ALERT_BATCH_SIZE;
  const client = await options.pool.connect();
  const skipIds: string[] = [];
  let notified = 0;
  let pending = 0;
  let noStaffGroup = false;
  try {
    for (let i = 0; i < batchSize; i += 1) {
      const { outcome, id } = await alertOne(client, options, skipIds);
      if (outcome === "none") break;
      if (outcome === "notified") {
        notified += 1;
        continue;
      }
      pending += 1;
      if (id) skipIds.push(id);
      if (outcome === "no_staff_group") {
        noStaffGroup = true;
        break;
      }
    }
  } finally {
    client.release();
  }

  if (noStaffGroup) {
    console.warn("[zalo-bot] website_order_alert_no_staff_group");
    return { outcome: "no_staff_group", notified, pending };
  }
  if (pending > 0) {
    console.warn("[zalo-bot] website_order_alert_send_failed");
    return { outcome: "send_failed", notified, pending };
  }
  return { outcome: notified > 0 ? "notified" : "idle", notified, pending };
}

export type StopWebsiteOrderAlert = () => Promise<void>;

/**
 * Chạy vòng báo mỗi `intervalMs`. Sau mỗi nhịp đọc DB thành công thì đẩy Kuma: `up` khi không còn đơn
 * nào chưa báo được, `down` kèm enum (`no_staff_group` / `send_failed`) khi còn. Nhịp lỗi DB không đẩy
 * gì, Kuma tự đỏ sau cửa sổ chờ (cửa sổ phải ≥ 2 nhịp, `09. SPEC-deployment.md`). Thiếu URL Kuma thì vòng
 * vẫn chạy, chỉ không đẩy.
 */
export function startWebsiteOrderAlertLoop(options: {
  pool: pg.Pool;
  send: SendOutbound;
  webBaseUrl: string;
  intervalMs?: number;
  kumaPushUrl?: string;
  cfAccessClientId?: string;
  cfAccessClientSecret?: string;
}): StopWebsiteOrderAlert {
  const intervalMs = options.intervalMs !== undefined && Number.isFinite(options.intervalMs) && options.intervalMs > 0
    ? options.intervalMs
    : WEBSITE_ORDER_ALERT_INTERVAL_MS;

  let inFlight = false;
  let current: Promise<void> = Promise.resolve();

  const tick = async (): Promise<void> => {
    inFlight = true;
    try {
      let result: WebsiteOrderAlertTickResult;
      try {
        result = await runWebsiteOrderAlertTick(options);
      } catch {
        console.warn("[zalo-bot] website_order_alert_tick_failed");
        return;
      }
      if (!options.kumaPushUrl) return;
      const healthy = result.outcome === "idle" || result.outcome === "notified";
      try {
        await pushKuma(options.kumaPushUrl, {
          status: healthy ? "up" : "down",
          msg: healthy ? "OK" : `WEBSITE ORDER ALERT ${result.outcome}`,
          cfAccessClientId: options.cfAccessClientId,
          cfAccessClientSecret: options.cfAccessClientSecret,
        });
      } catch {
        console.warn("[zalo-bot] website_order_alert_kuma_push_failed");
      }
    } finally {
      inFlight = false;
    }
  };

  const run = (): void => {
    if (inFlight) return;
    current = tick();
  };
  const handle = setInterval(run, intervalMs);
  handle.unref?.();
  run();

  return async () => {
    clearInterval(handle);
    await current;
  };
}
