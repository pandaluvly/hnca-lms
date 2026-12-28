import { escapeHtml } from "./zalo.client.js";
import { sessionStaffReminderParagraphs, type SessionStaffReminderInput } from "./session-staff-reminder-text.js";
import { HNCA_HOTLINE, cachGoi, deriveTenGoi, moiLienHe } from "@hnca/assistant/copy";

/**
 * Mọi câu cố định bot nói với học viên (trừ echo, đang tắt). Giọng theo `.ai/VOICE-be-thong.md`:
 * bot xưng "em", gọi người dùng "anh/chị" (kèm tên hiển thị Zalo khi có, đã escape HTML), không
 * dùng "bạn", "mình", "tôi". Test quét toàn bộ câu ở đây và ở `privacy-notice.ts`.
 */

export type AssistantReplyFailure =
  | "ZALO_NOT_LINKED"
  | "ZALO_GROUP_NOT_ASSIGNED"
  | "ZALO_GROUP_NOT_MEMBER"
  | "ASSISTANT_USER_DAILY_LIMIT"
  | "ASSISTANT_SYSTEM_BUDGET_EXHAUSTED"
  | "ASSISTANT_UPSTREAM_ERROR"
  | "NETWORK_ERROR";

type FixedAssistantReplyFailure = Exclude<AssistantReplyFailure,
  "ASSISTANT_USER_DAILY_LIMIT" | "ASSISTANT_SYSTEM_BUDGET_EXHAUSTED" | "ASSISTANT_UPSTREAM_ERROR">;

/** Câu giới thiệu bắt buộc ở tin đầu và mọi câu chào. */
export const BOT_INTRODUCTION = "Em là Bé Thông, trợ lý đến từ Hưng Nghiệp Cùng AI";

export const ERROR_COPY: Record<FixedAssistantReplyFailure, string> = {
  ZALO_NOT_LINKED: "Em chỉ trả lời cho học viên và giảng viên của lớp này thôi ạ.",
  ZALO_GROUP_NOT_ASSIGNED: "Nhóm này chưa được gắn với một lớp học nên em chưa trả lời được ạ. Anh chị nhắn riêng cho em nhé.",
  ZALO_GROUP_NOT_MEMBER: "Em chỉ trả lời cho học viên và giảng viên của lớp này thôi ạ.",
  NETWORK_ERROR: "Em đang bận chút, anh/chị vui lòng thử lại sau nhé.",
};

export function isSharedAssistantErrorCode(code: string): code is Extract<AssistantReplyFailure,
  "ASSISTANT_USER_DAILY_LIMIT" | "ASSISTANT_SYSTEM_BUDGET_EXHAUSTED" | "ASSISTANT_UPSTREAM_ERROR"> {
  return code === "ASSISTANT_USER_DAILY_LIMIT" || code === "ASSISTANT_SYSTEM_BUDGET_EXHAUSTED" || code === "ASSISTANT_UPSTREAM_ERROR";
}

export type LinkByPhoneResult = "linked" | "pending" | "invalid_phone" | "ineligible";

/** " <tên đã escape>" hoặc chuỗi rỗng khi payload không có tên. */
function goiTen(displayName?: string): string {
  const ten = displayName?.trim();
  return ten ? ` ${escapeHtml(ten)}` : "";
}

/** Chat riêng, chưa liên kết, tin không giống SĐT. */
export function buildPhoneQuestion(displayName?: string): string {
  return (
    `Chào anh/chị${goiTen(displayName)} 👋 ${BOT_INTRODUCTION}.\n` +
    "Để hỗ trợ đúng theo lớp của anh/chị, em cần liên kết Zalo này với tài khoản học viên. " +
    "Anh/chị vui lòng nhắn số điện thoại đã đăng ký học với HNCA. " +
    "Khi chưa liên kết, em chưa trả lời câu hỏi được ạ."
  );
}

export function buildLinkResultReply(result: LinkByPhoneResult, displayName?: string, linkedCachGoi?: string): string {
  switch (result) {
    case "linked": {
      const cachGoi = linkedCachGoi ? escapeHtml(linkedCachGoi) : `anh/chị${goiTen(displayName)}`;
      return (
        `Em đã liên kết Zalo này với tài khoản học viên của ${cachGoi}. ` +
        "Em đã gửi email xác nhận tới chính chủ tài khoản. " +
        `Từ giờ ${cachGoi} hỏi em được rồi ạ.`
      );
    }
    case "pending":
      return (
        `Em chưa liên kết được ngay, anh/chị${goiTen(displayName)}. ` +
        `Đội ngũ giảng viên HNCA sẽ kiểm tra và liên kết giúp anh/chị${goiTen(displayName)}. ` +
        `Khi liên kết xong, anh/chị${goiTen(displayName)} hỏi em được ngay ạ.`
      );
    case "ineligible":
      return `Zalo này đã gắn với một tài khoản học viên hiện chưa dùng được. Anh/chị vui lòng ${moiLienHe(HNCA_HOTLINE, "hotline HNCA")} để được hỗ trợ nhé ạ.`;
    case "invalid_phone":
      return `Em chưa đọc được số này, anh/chị${goiTen(displayName)}. Anh/chị${goiTen(displayName)} vui lòng gửi lại đúng số điện thoại đã đăng ký học với HNCA, chỉ gồm chữ số nhé.`;
  }
}

export interface SessionReminderCopyInput {
  ordinal: number;
  total: number;
  lessonTitle: string;
  cohortCode: string;
  sessionId: string;
  /** Lớp chứa buổi: link buổi học của nhóm lớp và của học viên chính lớp nằm dưới lớp này. */
  cohortId: string;
  sessionDate: Date;
  webBaseUrl: string;
  rescheduled: boolean;
  /** Người nhận học bù buổi này từ lớp gốc `cohortGocId`: thêm dòng "Buổi học bù" và link buổi qua lớp gốc. */
  hocBu?: { cohortGocId: string };
  /**
   * `displayName` là họ tên; lời chào chỉ dùng tên gọi (chữ cuối), như Bé Thông. `joinUrl` là link vào lớp riêng của
   * người nhận (chỉ nhận `https:`); tin gửi nhóm không có `recipient` nên không bao giờ mang link này.
   */
  recipient?: {
    displayName: string;
    salutation: "anh" | "chi" | null;
    joinUrl?: string | null;
    /** Meeting ID + passcode Zoom (đường vào dự phòng); vắng ID ⇒ không có dòng dự phòng, vắng passcode ⇒ chỉ in ID. */
    zoomMeetingId?: string | null;
    zoomPasscode?: string | null;
  };
}

/** Meeting ID dạng Zoom hiển thị: 11 số ⇒ 3-4-4, 10 số ⇒ 3-3-4, 9 số ⇒ 3-3-3; giá trị khác giữ nguyên. */
export function formatZoomMeetingId(value: string): string {
  const trimmed = value.trim();
  const digits = trimmed.replace(/[\s-]/g, "");
  if (!/^\d+$/.test(digits)) return trimmed;
  const groups: Record<number, number[]> = { 11: [3, 4, 4], 10: [3, 3, 4], 9: [3, 3, 3] };
  const sizes = groups[digits.length];
  if (sizes === undefined) return digits;
  const parts: string[] = [];
  let at = 0;
  for (const size of sizes) {
    parts.push(digits.slice(at, at + size));
    at += size;
  }
  return parts.join(" ");
}

/** Trả URL đã chuẩn hoá nếu là `https:`; mọi giá trị khác (rỗng, sai cú pháp, scheme khác) ⇒ `null`. */
function httpsUrlOrNull(value: string | null | undefined): string | null {
  if (value === null || value === undefined || value === "") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function vietnamTime(date: Date): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Ho_Chi_Minh",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  return `${parts.find((part) => part.type === "hour")?.value}:${parts.find((part) => part.type === "minute")?.value}`;
}

/** Tin Zalo riêng nhắc người đứng lớp: các đoạn của nguồn chung nối bằng xuống dòng, escape một lần vì client gửi parse_mode HTML. */
export function buildSessionStaffReminderText(input: SessionStaffReminderInput): string {
  return escapeHtml(sessionStaffReminderParagraphs(input).join("\n"));
}

/** Nội dung Zalo nhắc lịch đã duyệt; biến từ DB được escape vì client gửi parse_mode HTML. */
export function buildSessionReminderText(input: SessionReminderCopyInput): string {
  const base = input.webBaseUrl.replace(/\/+$/, "");
  const linkCohortId = input.hocBu === undefined ? input.cohortId : input.hocBu.cohortGocId;
  const link = `${base}/lop-cua-toi/${encodeURIComponent(linkCohortId)}/buoi/${encodeURIComponent(input.sessionId)}`;
  const joinUrl = httpsUrlOrNull(input.recipient?.joinUrl);
  const meetingId = input.recipient?.zoomMeetingId?.trim() ?? "";
  const passcode = input.recipient?.zoomPasscode?.trim() ?? "";
  const fallback = meetingId === ""
    ? []
    : [`Nếu link không mở được: mở app Zoom → Join → nhập Meeting ID: ${escapeHtml(formatZoomMeetingId(meetingId))}${passcode === "" ? "" : ` · Passcode: ${escapeHtml(passcode)}`}`];
  const reminder = [
    `Nhắc lịch: Buổi ${input.ordinal}/${input.total} "${escapeHtml(input.lessonTitle)}" lớp ${escapeHtml(input.cohortCode)} bắt đầu lúc ${vietnamTime(input.sessionDate)} hôm nay. Vào lớp: ${link}`,
    ...(joinUrl === null ? [] : [`Link vào lớp của anh/chị (link riêng, vui lòng không chia sẻ): ${escapeHtml(joinUrl)}`]),
    ...fallback,
    "Anh/chị vào sớm 5–10 phút để kiểm tra âm thanh nhé ạ.",
  ];
  if (input.rescheduled) reminder.unshift("Lưu ý: buổi học đã đổi giờ.");
  if (input.hocBu) reminder.unshift("Buổi học bù");
  if (input.recipient) {
    reminder.unshift(`Chào ${escapeHtml(cachGoi(input.recipient.salutation, deriveTenGoi(input.recipient.displayName)))},`);
  }
  return reminder.join("\n");
}

export function buildThankYouText(input: { cohortCode: string; cohortId: string; webBaseUrl: string }): string {
  const link = `${input.webBaseUrl.replace(/\/+$/, "")}/lop-cua-toi/${encodeURIComponent(input.cohortId)}/khao-sat`;
  return `Cảm ơn các anh/chị đã học cùng lớp ${escapeHtml(input.cohortCode)}. Đội ngũ rất mong nhận góp ý (khoảng 3 phút): ${link}`;
}

/** Mọi câu cố định của file này, để test quét giọng. */
export function allFixedCopy(): string[] {
  const results: LinkByPhoneResult[] = ["linked", "pending", "invalid_phone", "ineligible"];
  return [
    ...Object.values(ERROR_COPY),
    buildPhoneQuestion(),
    buildPhoneQuestion("Tên"),
    buildThankYouText({ cohortCode: "CB-K02", cohortId: "1", webBaseUrl: "https://app.hnca.test" }),
    ...results.flatMap((result) => [buildLinkResultReply(result), buildLinkResultReply(result, "Tên")]),
  ];
}
