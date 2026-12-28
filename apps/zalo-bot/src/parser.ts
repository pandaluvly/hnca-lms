import type { ZaloParsedEvent } from "./types.js";

function getRecord(obj: unknown): Record<string, unknown> | null {
  if (typeof obj === "object" && obj !== null && !Array.isArray(obj)) {
    return obj as Record<string, unknown>;
  }
  return null;
}

/**
 * Phân tích webhook payload từ Zalo Bot thành cấu trúc ZaloParsedEvent.
 * RÀNG BUỘC CỨNG:
 * 1. Mọi cột id (chat_id, message_id, from_id) giữ nguyên CHUỖI, CẤM Number().
 * 2. chat_type chỉ nhận 'PRIVATE' hoặc 'GROUP'.
 * 3. raw_payload giữ nguyên vẹn 100% JSON gốc.
 */
export function parseZaloWebhookPayload(raw: unknown): ZaloParsedEvent | null {
  const payload = getRecord(raw);
  if (!payload) {
    return null;
  }

  // HÌNH DẠNG THẬT của webhook Zalo (đo trên production 2026-09-03, log hình dạng):
  //   {"event_name":"...", "message":{"date":..., "chat":{"chat_type":"...","id":"..."},
  //    "message_id":"...", "from":{"id":"...","is_bot":...,"display_name":"..."}, "text":"..."}}
  // Tức MỌI trường trừ `event_name` nằm BÊN TRONG `message`.
  //
  // Bản đầu chỉ tìm `chat` ở top level nên trượt 100% lưu lượng thật -> 400 -> Zalo KHÔNG
  // retry (400 là lỗi client) -> tin mất im lặng. 21 test + 9 vòng review không bắt được vì
  // mọi test đều dựng payload theo đúng hình dạng parser mong đợi.
  //
  // Nay đọc `message` TRƯỚC, rồi mới fallback về top level -> nhận CẢ HAI dạng.
  // Bóc bọc {"ok":true,"result":{...}} nếu có.
  // LỆCH GIỮA TÀI LIỆU VÀ THỰC TẾ (kiểm 2026-09-03):
  //   - Tài liệu Zalo (docs.zaloplatforms.com/docs/BOT/webhook): CÓ bọc `{ok, result}`
  //   - Production đo thật: KHÔNG bọc, gửi thẳng `{event_name, message}`
  // Nhận cả hai. Thiếu nhánh này thì dạng theo tài liệu -> null -> 400 -> Zalo không
  // retry -> mất tin im lặng, đúng lỗi đã xảy ra ngày 2026-09-03.
  const root: Record<string, unknown> = getRecord(payload.result) ?? payload;

  const messageObj = getRecord(root.message);
  const src: Record<string, unknown> = messageObj ?? root;

  // Trích xuất chat_id: message.chat.id | payload.chat.id | payload.chat_id | recipient.id
  const chatObj = getRecord(src.chat) || getRecord(root.chat);
  const recipientObj = getRecord(src.recipient) || getRecord(root.recipient);
  const rawChatId =
    chatObj?.id !== undefined
      ? chatObj.id
      : src.chat_id !== undefined
        ? src.chat_id
        : root.chat_id !== undefined
          ? root.chat_id
          : recipientObj?.id;

  if (rawChatId === undefined || rawChatId === null || rawChatId === "") {
    return null;
  }
  const chatId = String(rawChatId);

  // Trích xuất message_id: message.message_id | message.msg_id | payload.message_id | payload.msg_id
  const rawMessageId =
    src.message_id !== undefined
      ? src.message_id
      : src.msg_id !== undefined
        ? src.msg_id
        : root.message_id !== undefined
          ? root.message_id
          : root.msg_id;

  if (rawMessageId === undefined || rawMessageId === null || rawMessageId === "") {
    return null;
  }
  const messageId = String(rawMessageId);

  // Trích xuất chat_type: 'PRIVATE' hoặc 'GROUP'
  let chatType: "PRIVATE" | "GROUP" = "PRIVATE";
  const rawChatType = chatObj?.chat_type || chatObj?.type || src.chat_type || root.chat_type;
  if (typeof rawChatType === "string") {
    const upper = rawChatType.toUpperCase();
    if (upper === "GROUP" || upper === "PRIVATE") {
      chatType = upper;
    } else if (chatId.startsWith("zgr-")) {
      chatType = "GROUP";
    }
  } else if (chatId.startsWith("zgr-")) {
    chatType = "GROUP";
  }

  // Trích xuất event_name
  const eventName =
    typeof root.event_name === "string"
      ? root.event_name
      : typeof root.event === "string"
        ? root.event
        : undefined;

  // Trích xuất sender/from info
  const fromObj = getRecord(src.from) || getRecord(src.sender) || getRecord(root.from) || getRecord(root.sender);

  const rawFromId = fromObj?.id !== undefined ? fromObj.id : (src.from_id ?? root.from_id);
  const fromId = rawFromId !== undefined && rawFromId !== null ? String(rawFromId) : undefined;

  const rawDisplayName =
    fromObj?.display_name !== undefined ? fromObj.display_name : (src.from_display_name ?? root.from_display_name);
  const fromDisplayName =
    typeof rawDisplayName === "string" && rawDisplayName.trim() !== ""
      ? rawDisplayName
      : undefined;

  // Trích xuất text
  const rawText =
    typeof src.text === "string"
      ? src.text
      : typeof root.text === "string"
        ? root.text
        : undefined;
  const text = rawText !== undefined ? rawText : undefined;

  const rawCaption =
    typeof src.caption === "string"
      ? src.caption
      : typeof root.caption === "string"
        ? root.caption
        : undefined;
  const caption = rawCaption !== undefined ? rawCaption : undefined;

  const rawPhotoUrl =
    typeof src.photo_url === "string"
      ? src.photo_url
      : typeof root.photo_url === "string"
        ? root.photo_url
        : undefined;
  const photoUrl = rawPhotoUrl !== undefined ? rawPhotoUrl : undefined;

  // Trích xuất is_bot: boolean
  const isBot = Boolean(fromObj?.is_bot ?? src.is_bot ?? root.is_bot ?? false);

  // Trích xuất zalo_date_ms: bigint | null
  let zaloDateMs: bigint | null = null;
  const rawDate = src.date ?? src.timestamp ?? root.date ?? root.timestamp;
  if (rawDate !== undefined && rawDate !== null) {
    try {
      zaloDateMs = BigInt(rawDate as string | number | bigint | boolean);
    } catch {
      zaloDateMs = null;
    }
  }

  return {
    chatId,
    messageId,
    chatType,
    eventName,
    fromId,
    fromDisplayName,
    text,
    caption,
    photoUrl,
    isBot,
    zaloDateMs,
    rawPayload: payload,
  };
}
