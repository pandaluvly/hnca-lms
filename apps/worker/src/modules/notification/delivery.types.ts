// Types cho Delivery Poller (Phase 2, `notification_delivery`) —
// PLAN-worker-phase2.md §0.10. `he_thong.notification_deliveries` KHÔNG có
// cột `correlation_id` (khác `outbox_events`) — `ClaimedItem.correlation_id`
// vẫn BẮT BUỘC theo hợp đồng engine (dùng cho `dead_letter_metadata`/log),
// nên `delivery.repository.ts`'s `claim()` luôn gán `null` (không lấy từ cột
// DB nào — không có gì để lấy).

import type { ClaimedItem } from "../../runtime/poller.js";

export interface DeliveryClaimedItem extends ClaimedItem {
  notification_id: number;
  channel: string;
  max_attempts: number;
}
