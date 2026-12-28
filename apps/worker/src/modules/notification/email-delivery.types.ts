import type { ClaimedItem } from "../../runtime/poller.js";

export interface EmailDeliveryClaimedItem extends ClaimedItem {
  id: number;
  notification_id: number;
  max_attempts: number;
  recipient: string | null;
  title: string;
  body: string;
  // DC-zalo-T1b Task 2 — `type`/`data_json`/`created_at` của chính `notifications` để poller
  // chọn mẫu thư RIÊNG cho `zalo_link_created` (`buildZaloLinkEmail`) thay vì mẫu chung
  // (`buildNotificationEmail`). Mọi loại notification KHÁC vẫn dùng mẫu chung như trước.
  notification_type: string;
  notification_data_json: unknown;
  notification_created_at: Date;
}
