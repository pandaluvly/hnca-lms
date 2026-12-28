// Gọi HTTP tới n8n — PLAN-worker-phase1a.md v2 §2.6. Hàm này KHÔNG BAO GIỜ
// nhận tham số transaction — tx-agnostic. Chỉ `throw`, không tự tính outcome
// (đó là việc của engine `processExternalEffect()`, `poller.ts`).

import type { OutboxClaimedItem, OutboxEnvelope } from "../outbox.types.js";
import { signN8nRequest } from "./hmac.js";

export interface N8nDispatchDeps {
  webhookUrl: string;
  sharedSecret: string;
  timeoutMs: number;
  fetchFn?: typeof fetch; // injectable cho test
}

export class N8nHttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "N8nHttpError";
  }
}

export async function dispatchToN8n(item: OutboxClaimedItem, deps: N8nDispatchDeps): Promise<void> {
  const envelope: OutboxEnvelope = {
    event_id: item.event_id,
    event_type: item.event_type,
    aggregate_type: item.aggregate_type,
    aggregate_id: item.aggregate_id,
    correlation_id: item.correlation_id,
    schema_version: item.schema_version,
    occurred_at: item.occurred_at.toISOString(),
    data: item.payload_json, // §0.4 — verbatim, worker không lọc field
  };

  // Serialize ĐÚNG MỘT LẦN — dùng chuỗi này cho cả ký lẫn gửi (§9.1 worker,
  // lỗi phổ biến nhất: ký từ object đã parse lại = luôn mismatch).
  const rawBody = JSON.stringify(envelope);
  const timestampSec = Math.floor(Date.now() / 1000).toString();
  const signature = signN8nRequest(timestampSec, rawBody, deps.sharedSecret);

  const doFetch = deps.fetchFn ?? fetch;
  // KHÔNG bọc try/catch ở đây, và đó là chủ ý: timeout (AbortError) hoặc lỗi
  // mạng thật phải NỔI NGUYÊN LÊN để `classifyError()` (retry.ts) phân loại
  // retryable. Trước 2026-09-07 chỗ này có một `try { } catch (err) { throw err }`
  // chỉ để chứa đúng câu giải thích đó — vỏ rỗng không đổi hành vi mà khiến
  // người đọc tưởng có xử lý lỗi. Giữ lời giải thích, bỏ cái vỏ.
  const response = await doFetch(deps.webhookUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-HNCA-Signature": signature,
      "X-HNCA-Timestamp": timestampSec,
      "X-HNCA-Webhook-Secret": deps.sharedSecret,
    },
    body: rawBody,
    signal: AbortSignal.timeout(deps.timeoutMs),
  });

  if (response.ok) return; // 2xx -> published (§9.2/§3.3)

  const bodyText = await response.text().catch(() => "");
  throw new N8nHttpError(response.status, `n8n trả ${response.status}: ${bodyText.slice(0, 200)}`);
}
