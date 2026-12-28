import { ERROR_COPY, isSharedAssistantErrorCode, type AssistantReplyFailure, type LinkByPhoneResult } from "./copy.js";
import { buildAssistantErrorCopy, cachGoi } from "@hnca/assistant/copy";
import { escapeHtml } from "./zalo.client.js";

export const ZALO_API_TIMEOUT_MS = 60_000;

export type { AssistantReplyFailure } from "./copy.js";

/**
 * `silent`: người hỏi không được hỏi Bé Thông và câu báo đã gửi trong kỳ — không gửi gì
 * (`.ai/DC-lop-tat-hoi-be-thong.md` H3, H5).
 */
export type AssistantAskOutcome = { kind: "reply"; text: string } | { kind: "not_linked" } | { kind: "silent" };

export type LinkByPhoneOutcome = { result: LinkByPhoneResult; cach_goi?: string } | "error";

/**
 * Kết quả người duyệt trả lời "ok" cho tin xin duyệt cắt video (`.ai/DR-cat-dau-cuoi-video-buoi-hoc.md` §5.3).
 * `khong_ap_dung` (kể cả mọi lỗi gọi API) ⇒ tin đi tiếp vào Bé Thông như tin thường.
 */
export type VideoCatOkOutcome =
  | { kind: "da_nhan"; cohortCode: string; soBuoiHoc: number; link: string }
  | { kind: "nhieu_buoi"; soBuoi: number; link: string }
  | { kind: "khong_ap_dung" };

export interface AssistantApiClient {
  /** `not_linked` chỉ xuất hiện ở chat riêng: nhóm luôn nhận câu trả lời cố định. */
  ask(input: { zaloUserId: string; zaloChatId: string; chatType: "PRIVATE" | "GROUP"; message?: string; imageUrl?: string; zaloDisplayName?: string }): Promise<AssistantAskOutcome>;
  unsupportedFile(input: { zaloUserId: string }): Promise<{ kind: "reply"; text: string }>;
  linkByPhone(input: { zaloUserId: string; sdt: string; zaloDisplayName: string }): Promise<LinkByPhoneOutcome>;
  /** Vắng ⇒ không chặn "ok", tin đi thẳng vào Bé Thông. */
  videoCatOk?(input: { zaloUserId: string }): Promise<VideoCatOkOutcome>;
}

export function stripGroupBotTag(text: string, botDisplayName: string | undefined): string {
  const tag = botDisplayName ? `@${botDisplayName}` : "";
  if (!tag || !text.startsWith(tag)) return text;
  const remainder = text.slice(tag.length);
  if (remainder.trim() === "") return "";
  return /^\s/.test(remainder) ? remainder.trim() : text;
}

export function createAssistantApiClient(options: {
  baseUrl: string;
  serviceSecret: string;
  timeoutMs?: number;
}): AssistantApiClient {
  const timeoutMs = options.timeoutMs ?? ZALO_API_TIMEOUT_MS;
  return {
    async ask(input) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const path = input.chatType === "GROUP" ? "group-messages" : "messages";
        const body = {
          zalo_user_id: input.zaloUserId,
          ...(input.chatType === "GROUP" ? { zalo_chat_id: input.zaloChatId } : {}),
          ...(input.message === undefined ? {} : { message: input.message }),
          ...(input.imageUrl === undefined ? {} : { image_url: input.imageUrl }),
        };
        const response = await fetch(new URL(`/v1/channels/zalo/assistant/${path}`, options.baseUrl), {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Service-Key": options.serviceSecret },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        const payload = await response.json().catch(() => null) as { data?: { reply?: unknown; assistant_disabled?: unknown }; error?: { code?: unknown; details?: { cach_goi?: unknown } } } | null;
        // Chỉ log enum cố định, không log chữ học viên, id hay SĐT (H9).
        if (response.ok && payload?.data?.assistant_disabled === true) {
          if (typeof payload.data.reply === "string") {
            console.info("[zalo-bot] assistant_disabled_notice_sent");
            return { kind: "reply", text: payload.data.reply };
          }
          console.info("[zalo-bot] assistant_disabled_silenced");
          return { kind: "silent" };
        }
        if (response.ok && typeof payload?.data?.reply === "string") return { kind: "reply", text: payload.data.reply };
        const code = typeof payload?.error?.code === "string" ? payload.error.code : "NETWORK_ERROR";
        const known = code in ERROR_COPY || isSharedAssistantErrorCode(code) ? code as AssistantReplyFailure : "NETWORK_ERROR";
        console.warn(`[zalo-bot] assistant_api_error=${known}`);
        if (known === "ZALO_NOT_LINKED" && input.chatType === "PRIVATE") return { kind: "not_linked" };
        if (isSharedAssistantErrorCode(known)) {
          const cachGoiTuApi = typeof payload?.error?.details?.cach_goi === "string" ? escapeHtml(payload.error.details.cach_goi) : null;
          const cachGoiDuPhong = escapeHtml(input.chatType === "GROUP" ? "anh/chị" : cachGoi(null, input.zaloDisplayName));
          return { kind: "reply", text: buildAssistantErrorCopy(known, cachGoiTuApi ?? cachGoiDuPhong) };
        }
        return { kind: "reply", text: ERROR_COPY[known] };
      } catch {
        console.warn("[zalo-bot] assistant_api_error=NETWORK_ERROR");
        return { kind: "reply", text: buildAssistantErrorCopy("ASSISTANT_UPSTREAM_ERROR", escapeHtml(input.chatType === "GROUP" ? "anh/chị" : cachGoi(null, input.zaloDisplayName))) };
      } finally {
        clearTimeout(timer);
      }
    },
    async linkByPhone(input) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetch(new URL("/v1/channels/zalo/link/by-phone", options.baseUrl), {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Service-Key": options.serviceSecret },
          body: JSON.stringify({ zalo_user_id: input.zaloUserId, sdt: input.sdt, zalo_display_name: input.zaloDisplayName }),
          signal: controller.signal,
        });
        const payload = await response.json().catch(() => null) as { data?: { result?: unknown; cach_goi?: unknown } } | null;
        const result = payload?.data?.result;
        if (response.ok && (result === "linked" || result === "pending" || result === "invalid_phone" || result === "ineligible")) {
          const cachGoiTuApi = typeof payload?.data?.cach_goi === "string" ? payload.data.cach_goi : undefined;
          return cachGoiTuApi === undefined ? { result } : { result, cach_goi: cachGoiTuApi };
        }
        console.warn("[zalo-bot] link_api_error=BAD_RESPONSE");
        return "error";
      } catch {
        console.warn("[zalo-bot] link_api_error=NETWORK_ERROR");
        return "error";
      } finally {
        clearTimeout(timer);
      }
    },
    async videoCatOk(input) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetch(new URL("/v1/channels/zalo/video-cat/ok", options.baseUrl), {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Service-Key": options.serviceSecret },
          body: JSON.stringify({ zalo_user_id: input.zaloUserId }),
          signal: controller.signal,
        });
        const payload = await response.json().catch(() => null) as { data?: Record<string, unknown> } | null;
        const data = response.ok ? payload?.data : undefined;
        const link = typeof data?.link === "string" && /^https?:\/\//.test(data.link) ? data.link : undefined;
        if (data?.ket_qua === "da_nhan" && typeof data.cohort_code === "string" && Number.isInteger(data.so_buoi_hoc) && link) {
          return { kind: "da_nhan", cohortCode: data.cohort_code, soBuoiHoc: data.so_buoi_hoc as number, link };
        }
        if (data?.ket_qua === "nhieu_buoi" && Number.isInteger(data.so_buoi) && link) {
          return { kind: "nhieu_buoi", soBuoi: data.so_buoi as number, link };
        }
        if (data?.ket_qua !== "khong_ap_dung") console.warn("[zalo-bot] video_cat_ok_api_error=BAD_RESPONSE");
        return { kind: "khong_ap_dung" };
      } catch {
        console.warn("[zalo-bot] video_cat_ok_api_error=NETWORK_ERROR");
        return { kind: "khong_ap_dung" };
      } finally {
        clearTimeout(timer);
      }
    },
    async unsupportedFile(input) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetch(new URL("/v1/channels/zalo/assistant/unsupported-file", options.baseUrl), {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Service-Key": options.serviceSecret },
          body: JSON.stringify({ zalo_user_id: input.zaloUserId }),
          signal: controller.signal,
        });
        const payload = await response.json().catch(() => null) as { data?: { reply?: unknown } } | null;
        if (response.ok && typeof payload?.data?.reply === "string") return { kind: "reply", text: payload.data.reply };
        console.warn("[zalo-bot] unsupported_file_api_error=BAD_RESPONSE");
        return { kind: "reply", text: ERROR_COPY.NETWORK_ERROR };
      } catch {
        console.warn("[zalo-bot] unsupported_file_api_error=NETWORK_ERROR");
        return { kind: "reply", text: ERROR_COPY.NETWORK_ERROR };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
