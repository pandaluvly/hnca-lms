const PUSH_TIMEOUT_MS = 5_000;

/** Lý do đẩy Kuma thất bại — enum cố định, không mang chữ từ phía Kuma/Cloudflare. */
export type KumaPushFailure = "http_status" | "body_not_json" | "body_not_ok" | "request_failed";

export class KumaPushError extends Error {
  constructor(readonly reason: KumaPushFailure) {
    super(`kuma_push_${reason}`);
    this.name = "KumaPushError";
  }
}

/** URL push monitor kèm `status=up&msg=OK` (ghi đè nếu URL dán vào đã có sẵn hai tham số này). */
export function buildKumaUpUrl(pushUrl: string): string {
  const url = new URL(pushUrl);
  url.searchParams.set("status", "up");
  url.searchParams.set("msg", "OK");
  return url.toString();
}

/**
 * Đẩy một nhịp `up` lên Kuma. Cùng hợp đồng với `apps/worker/src/runtime/heartbeat.ts`
 * (`pushKuma`): gửi header Cloudflare Access khi có đủ cặp token, và đọc JSON `{ok:true}`
 * thay vì tin `res.ok` — trang đăng nhập Access trả HTTP 200 dạng HTML.
 */
export async function pushKumaUp(
  pushUrl: string,
  cfAccessClientId?: string,
  cfAccessClientSecret?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const headers: Record<string, string> = {};
  if (cfAccessClientId && cfAccessClientSecret) {
    headers["CF-Access-Client-Id"] = cfAccessClientId;
    headers["CF-Access-Client-Secret"] = cfAccessClientSecret;
  }
  let res: Response;
  try {
    res = await fetchImpl(buildKumaUpUrl(pushUrl), { headers, signal: AbortSignal.timeout(PUSH_TIMEOUT_MS) });
  } catch {
    throw new KumaPushError("request_failed");
  }
  if (!res.ok) throw new KumaPushError("http_status");
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new KumaPushError("body_not_json");
  }
  if (typeof body !== "object" || body === null || (body as { ok?: unknown }).ok !== true) {
    throw new KumaPushError("body_not_ok");
  }
}
