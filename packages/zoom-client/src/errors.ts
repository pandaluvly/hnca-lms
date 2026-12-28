/**
 * Loại lỗi gọi Zoom, đủ để người gọi chọn cách thử lại mà không cần đọc chữ của Zoom:
 * - `rate_limited`: 429, kèm `retryAfterSeconds` khi Zoom gửi header `Retry-After`.
 * - `transient`: 5xx, 408, hết giờ chờ, đứt mạng, phản hồi không đọc được — thử lại được.
 * - `terminal`: 4xx còn lại (kể cả 401 sau khi đã lấy token mới) — thử lại nguyên văn cũng sai.
 */
export type ZoomErrorKind = "rate_limited" | "transient" | "terminal";

/** Nguyên nhân dạng enum cố định; không bao giờ là chữ do Zoom trả về. */
export type ZoomErrorReason = "http" | "timeout" | "network" | "bad_response";

export interface ZoomApiErrorInit {
  readonly kind: ZoomErrorKind;
  readonly reason: ZoomErrorReason;
  readonly status?: number;
  readonly zoomCode?: number;
  readonly retryAfterSeconds?: number;
}

/**
 * `message` chỉ gồm chuỗi cố định + số (HTTP status, mã `code` của Zoom). Thông báo tự do trong body
 * Zoom không được đưa vào message, log hay trường nào của lỗi này.
 *
 * `status` trùng tên với thuộc tính mà `classifyError` của worker đọc, nên lỗi này đi thẳng qua đó.
 */
export class ZoomApiError extends Error {
  readonly kind: ZoomErrorKind;
  readonly reason: ZoomErrorReason;
  readonly status: number | undefined;
  readonly zoomCode: number | undefined;
  readonly retryAfterSeconds: number | undefined;

  constructor(init: ZoomApiErrorInit) {
    super(`Zoom ${init.kind}: reason=${init.reason} http=${init.status ?? "none"} code=${init.zoomCode ?? "none"}`);
    this.name = "ZoomApiError";
    this.kind = init.kind;
    this.reason = init.reason;
    this.status = init.status;
    this.zoomCode = init.zoomCode;
    this.retryAfterSeconds = init.retryAfterSeconds;
  }

  /** Chuỗi ngắn khớp `^[A-Za-z0-9_.:-]{1,64}$` để ghi vào cột `*_error_code`. */
  toErrorCode(): string {
    if (this.zoomCode !== undefined) return `${this.kind}:zoom_${this.zoomCode}`;
    if (this.status !== undefined) return `${this.kind}:http_${this.status}`;
    return `${this.kind}:${this.reason}`;
  }
}
