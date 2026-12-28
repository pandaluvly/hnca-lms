/**
 * `ZaloLinkService.resolveByPhone` — DC-zalo-T1b §"Quyết định thiết kế" mục 2.
 *
 * `already_linked`: chính `zalo_user_id` này đã có liên kết hoạt động (idempotent — không ghi
 * gì thêm). `linked`: vừa ghép mới. `pending`: một trong ba ca lạ, ghi vào `zalo_link_requests`,
 * KHÔNG bao giờ ghi `zalo_links`.
 */
export type ZaloLinkPendingReason =
  | "no_match"
  | "multiple_match"
  | "already_linked_other";

export type ZaloLinkResolution =
  | { status: "already_linked" }
  | { status: "linked"; linkId: bigint; userId: bigint }
  | { status: "pending"; reason: ZaloLinkPendingReason; requestId: bigint };

export interface StudentPhoneCandidate {
  id: bigint;
}

export interface CreateZaloLinkInput {
  userId: bigint;
  zaloUserId: string;
  linkedVia: "auto_phone" | "staff";
}

export interface CreateOrRefreshPendingRequestInput {
  zaloUserId: string;
  sdtKhai: string;
}

/** `GET /v1/me/zalo-link` — Task 3. */
export interface MyZaloLink {
  zaloUserId: string;
  linkedAt: Date;
  linkedVia: string;
}

/** `GET /v1/admin/zalo-link-requests?status=` — một dòng trong danh sách ca lạ. */
export interface ZaloLinkRequestSummary {
  id: bigint;
  zaloUserId: string;
  sdtKhai: string;
  createdAt: Date;
  zaloDisplayNameSuggestion: string | null;
}

/**
 * Kết quả `ZaloLinkService.linkByPhoneFromBot` — bốn giá trị bot được biết, không hơn. `linked`
 * chỉ khi CHÍNH lần gọi này tạo liên kết; `ineligible` khi `zalo_user_id` đã có liên kết hoạt động
 * (học viên đó không qua được kiểm tra đủ điều kiện của route hỏi đáp).
 */
export type ZaloBotLinkResult = "linked" | "pending" | "invalid_phone" | "ineligible";

export type ZaloBotLinkResponse =
  | { result: "linked"; cach_goi: string }
  | { result: Exclude<ZaloBotLinkResult, "linked"> };
