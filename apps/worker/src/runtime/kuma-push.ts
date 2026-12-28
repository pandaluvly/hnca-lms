// Đẩy một nhịp `up`/`down` lên Kuma Push monitor cho các job chạy định kỳ có monitor riêng.
//
// Kuma đứng sau Cloudflare Access: request thiếu credential nhận trang login HTML với HTTP 200, không
// phải 401/403. Nên ở đây parse JSON và ĐÒI `ok === true` — cùng hợp đồng `heartbeat.ts::pushKuma` và
// `apps/zalo-bot/src/heartbeat.ts`.

const PUSH_TIMEOUT_MS = 5_000;

export interface KumaPushOptions {
  readonly status: "up" | "down";
  /** Chuỗi cố định do code đặt, không bao giờ là chữ từ dữ liệu hay từ thông báo lỗi. */
  readonly msg: string;
  readonly cfAccessClientId?: string;
  readonly cfAccessClientSecret?: string;
}

export async function pushKumaStatus(pushUrl: string, options: KumaPushOptions): Promise<void> {
  // URL do Kuma cấp có thể đã kèm `?status=up&msg=OK&ping=`; `set` ghi đè thay vì thêm tham số trùng.
  const url = new URL(pushUrl);
  url.searchParams.set("status", options.status);
  url.searchParams.set("msg", options.msg);

  const headers: Record<string, string> = {};
  if (options.cfAccessClientId && options.cfAccessClientSecret) {
    headers["CF-Access-Client-Id"] = options.cfAccessClientId;
    headers["CF-Access-Client-Secret"] = options.cfAccessClientSecret;
  }

  const res = await fetch(url, { headers, signal: AbortSignal.timeout(PUSH_TIMEOUT_MS) });
  if (!res.ok) {
    throw new Error(`push Kuma trả ${res.status}`);
  }

  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new Error(
      "push Kuma trả 200 nhưng body không phải JSON hợp lệ — nhiều khả năng bị chặn bởi lớp trước Kuma " +
        "(vd Cloudflare Access trả trang login HTML), KHÔNG PHẢI push thành công thật",
    );
  }
  if (typeof body !== "object" || body === null || (body as { ok?: unknown }).ok !== true) {
    throw new Error(`push Kuma trả JSON nhưng "ok" không phải true: ${JSON.stringify(body)}`);
  }
}
