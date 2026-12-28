import http from "node:http";
import type pg from "pg";
import { extractSecretToken, verifySecretToken } from "./auth.js";
import { insertInboxEvent } from "./db.js";
import type { ParseAlertTracker } from "./parse-alert.js";
import { parseZaloWebhookPayload } from "./parser.js";
import {
  buildPrivacyNotice,
  claimPrivacyNotice,
  confirmPrivacyNotice,
  releasePrivacyNotice,
} from "./privacy-notice.js";
import type { ZaloBotApi, ZaloParsedEvent } from "./types.js";
import { formatEchoMessage } from "./zalo.client.js";
import { stripGroupBotTag, type AssistantApiClient, type VideoCatOkOutcome } from "./assistant-api.js";
import { buildLinkResultReply, buildPhoneQuestion, ERROR_COPY } from "./copy.js";
import { extractPhoneCandidate } from "./link-flow.js";
import type { ZaloOutboundKind } from "./outbound.js";

export interface WebhookServerOptions {
  pool: pg.Pool;
  secretToken: string;
  zaloClient?: ZaloBotApi;
  echoConfirmEnabled?: boolean;
  botDisplayName?: string;
  /** Bộ đếm parse-fail (nợ N8). Vắng ⇒ không đếm, hành vi HTTP không đổi. */
  parseAlert?: ParseAlertTracker;
  /**
   * Nợ N9 — báo học viên rằng tin nhắn được lưu. MẶC ĐỊNH BẬT: quyền được biết
   * của học viên không nên phụ thuộc việc ai đó nhớ đặt biến môi trường.
   */
  privacyNoticeEnabled?: boolean;
  /** Tiêm cho test — mặc định giữ chỗ trong `he_thong.zalo_privacy_notices`. */
  claimPrivacyNoticeFn?: (pool: pg.Pool, chatId: string) => Promise<string | null>;
  /** Tiêm cho test — mặc định trả chỗ khi gửi hỏng. */
  releasePrivacyNoticeFn?: (pool: pg.Pool, chatId: string, token: string) => Promise<void>;
  /** Tiêm cho test — mặc định đóng chốt sau khi gửi được. */
  confirmPrivacyNoticeFn?: (pool: pg.Pool, chatId: string, token: string) => Promise<void>;
  insertEventFn?: (pool: pg.Pool, event: ZaloParsedEvent) => Promise<{ inserted: boolean; id?: string }>;
  assistantApiClient?: AssistantApiClient;
  sendOutbound?: (chatId: string, text: string, kind: ZaloOutboundKind) => Promise<{ ok: boolean }>;
}

/**
 * Đọc toàn bộ body của request dưới dạng Buffer/String.
 */
function readRequestBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/**
 * Khởi tạo HTTP server thuần (node:http) cho webhook Zalo Bot.
 * KHÔNG dùng framework bên ngoài (bám đúng mẫu apps/worker).
 */
/**
 * Mô tả HÌNH DẠNG của payload: giữ tên khoá, thay mọi giá trị bằng TÊN KIỂU.
 * Không bao giờ trả về giá trị thật ⇒ không thể rò nội dung/PII (08. SPEC-security §6.1).
 * Dùng để chẩn đoán "Zalo gửi payload dạng nào" mà không log nội dung học viên.
 */
export function describePayloadShape(value: unknown, depth = 0): unknown {
  if (depth > 6) return "…";
  if (value === null) return "null";
  if (Array.isArray(value)) {
    return value.length === 0 ? [] : [describePayloadShape(value[0], depth + 1), `…${value.length} phần tử`];
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = describePayloadShape(v, depth + 1);
    }
    return out;
  }
  return typeof value;
}

/**
 * Chat riêng, api trả `ZALO_NOT_LINKED`: tin giống SĐT ⇒ gọi route liên kết đúng một lần;
 * còn lại ⇒ hỏi SĐT. Không lưu trạng thái, không log SĐT hay tên.
 */
async function resolveNotLinkedReply(
  client: AssistantApiClient,
  input: { zaloUserId: string; message: string; displayName?: string },
): Promise<string> {
  const sdt = extractPhoneCandidate(input.message);
  if (sdt === null) return buildPhoneQuestion(input.displayName);
  const outcome = await client.linkByPhone({
    zaloUserId: input.zaloUserId,
    sdt,
    zaloDisplayName: input.displayName?.trim() ?? "",
  });
  if (outcome === "error") return ERROR_COPY.NETWORK_ERROR;
  return buildLinkResultReply(outcome.result, input.displayName, outcome.cach_goi);
}

/** Tin chữ là lời duyệt "ok": bỏ khoảng trắng và dấu câu hai đầu, không phân biệt hoa thường; nhận `ok` và `oke`. */
export function laTraLoiOk(text: string): boolean {
  const chuan = text.trim().toLowerCase().replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, "");
  return chuan === "ok" || chuan === "oke";
}

export function buildVideoCatOkReply(outcome: Exclude<VideoCatOkOutcome, { kind: "khong_ap_dung" }>): string {
  return outcome.kind === "da_nhan"
    ? `Đã nhận. Đang cắt video Buổi ${outcome.soBuoiHoc} · ${outcome.cohortCode}; xong sẽ mở cho học viên.`
    : `Đang có ${outcome.soBuoi} video chờ duyệt, anh duyệt từng video trên trang quản trị: ${outcome.link}`;
}

/**
 * Chat riêng trả lời "ok": hỏi API xem đây có phải lời duyệt cắt video không. `true` = đã trả lời, không hỏi Bé Thông.
 * `khong_ap_dung` hoặc lỗi ⇒ `false`, tin đi tiếp như tin thường (không lộ tính năng). Không bao giờ ném.
 */
async function xuLyOkVideoCat(
  client: AssistantApiClient,
  reply: (text: string) => Promise<unknown>,
  zaloUserId: string,
): Promise<boolean> {
  if (!client.videoCatOk) return false;
  let outcome: VideoCatOkOutcome;
  try {
    outcome = await client.videoCatOk({ zaloUserId });
  } catch {
    console.warn("[zalo-bot] video_cat_ok_api_error=NETWORK_ERROR");
    return false;
  }
  if (outcome.kind === "khong_ap_dung") return false;
  console.info(`[zalo-bot] video_cat_ok=${outcome.kind}`);
  try {
    await reply(buildVideoCatOkReply(outcome));
  } catch {
    console.warn("[zalo-bot] video_cat_ok_reply_failed");
  }
  return true;
}

export function createWebhookServer(options: WebhookServerOptions): http.Server {
  const {
    pool,
    secretToken,
    zaloClient,
    echoConfirmEnabled = false,
    botDisplayName,
    parseAlert,
    privacyNoticeEnabled = true,
    claimPrivacyNoticeFn = claimPrivacyNotice,
    releasePrivacyNoticeFn = releasePrivacyNotice,
    confirmPrivacyNoticeFn = confirmPrivacyNotice,
    insertEventFn = insertInboxEvent,
    assistantApiClient,
    sendOutbound,
  } = options;

  return http.createServer(async (req, res) => {
    const url = req.url || "/";
    const pathname = url.split("?")[0];
    const method = (req.method || "GET").toUpperCase();

    // Health check endpoint
    if (method === "GET" && (pathname === "/health" || pathname === "/healthz" || pathname === "/readyz")) {
      // Bộ đếm parse-fail lộ ra ở đây phục vụ CA B của nợ N8 (tin lạ lẻ tẻ):
      // nhìn được khi cần tra, nhưng KHÔNG réo. Ca A (mất lưu lượng) đi đường
      // riêng qua Kuma Push trong `heartbeat.ts`.
      // KHÔNG đưa vào điều kiện status: `/health` phải xanh khi process còn
      // sống — parse hỏng là chuyện của monitor push, trộn vào đây sẽ làm
      // Coolify restart container một cách vô ích.
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok", parseAlert: parseAlert?.snapshot() }));
      return;
    }

    // Webhook endpoint
    if (method === "POST" && (pathname === "/webhook" || pathname === "/")) {
      // BƯỚC 1: Xác thực Secret Token bằng timingSafeEqual
      // Nếu sai/thiếu ⇒ 401, KHÔNG ghi DB, không đọc body.
      const providedToken = extractSecretToken(req.headers);
      if (!verifySecretToken(providedToken, secretToken)) {
        // Chỉ log enum cố định — không log token hay giá trị header nào của bên gọi.
        console.warn(`[zalo-bot] webhook_unauthorized ${providedToken ? "invalid_token" : "missing_token"}`);
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Unauthorized" }));
        return;
      }

      let rawBody = "";
      try {
        rawBody = await readRequestBody(req);
      } catch {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Bad Request" }));
        return;
      }

      let jsonBody: unknown;
      try {
        jsonBody = JSON.parse(rawBody);
      } catch {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Invalid JSON" }));
        return;
      }

      const parsedEvent = parseZaloWebhookPayload(jsonBody);
      if (!parsedEvent) {
        // Payload không đọc được: đếm, log hình dạng, không ghi DB, trả 2xx.
        //
        // Trả 2xx vì Zalo xác minh webhook bằng một tin mẫu không có `chat`/`from`
        // (`{event_name, message:{date, message_id, text}}`) và chỉ nhận webhook
        // khi đường này trả 2xx; trả lỗi thì Zalo không giao tin. Zalo cũng không
        // gửi lại tin đã nhận lỗi client, nên 2xx không làm mất thêm gì.
        //
        // Log + bộ đếm là tín hiệu duy nhất khi Zalo đổi hình dạng payload: tin
        // bị bỏ qua vẫn hiện ở đây và ở Kuma (nợ N8), không mất im lặng.
        //
        // Log CHỈ hình dạng (tên khoá + KIỂU giá trị), KHÔNG BAO GIỜ giá trị.
        // Không dùng redactSensitiveFields() vì nó lọc theo danh sách khoá, mà
        // payload Zalo có khoá tuỳ ý và cả `text` là nội dung học viên — danh
        // sách chặn có thể sót. Ánh xạ sang tên kiểu thì không rò được giá trị
        // THEO THIẾT KẾ (08. SPEC-security §6.1/§6.3).
        parseAlert?.recordFailure();
        console.error(
          "[zalo-bot] PARSE FAILED — hình dạng payload:",
          JSON.stringify(describePayloadShape(jsonBody))
        );
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, ignored: "unrecognized_payload" }));
        return;
      }

      // Đếm THÀNH CÔNG ngay khi parse xong, KHÔNG đợi ghi DB.
      // Lệch nhẹ so với plan §3 (viết "nhánh ghi DB xong") và đây là chủ ý:
      // bộ đếm này đo SỨC KHOẺ CỦA PARSER. DB chết là tín hiệu khác hẳn — nó
      // trả 5xx nên Zalo CÓ retry (không mất tin), và đã được `select 1` trong
      // heartbeat canh riêng. Trộn lỗi DB vào đây sẽ khiến "DB chập" bị báo
      // thành "Zalo đổi payload" — sai địa chỉ, mất thời gian tìm.
      parseAlert?.recordSuccess();

      // BƯỚC 2: Ghi bền vào DB TRƯỚC KHI trả 200
      // Ghi lỗi / DB chết ⇒ trả 5xx, KHÔNG trả 200.
      try {
        await insertEventFn(pool, parsedEvent);
      } catch (dbError) {
        console.error("DB insertion failed in webhook handler:", dbError);
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Internal Server Error" }));
        return;
      }



      // BƯỚC 3: Ghi DB thành công ⇒ trả 200 ngay cho Zalo
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ success: true }));

      // BƯỚC 4: Echo xác nhận (nếu bật cờ và KHÔNG phải bot)
      // Echo lỗi ⇒ VẪN 200 (đã trả 200 ở trên, lỗi ở đây chỉ log, không ảnh hưởng phản hồi).
      if (echoConfirmEnabled && !parsedEvent.isBot && zaloClient) {
        try {
          const echoText = formatEchoMessage(parsedEvent, botDisplayName);
          if (sendOutbound) await sendOutbound(parsedEvent.chatId, echoText, "echo");
          else await zaloClient.sendMessage({ chat_id: parsedEvent.chatId, text: echoText, parse_mode: "html" });
        } catch (echoError) {
          console.warn("Failed to send echo confirmation:", echoError);
        }
      }
      // BƯỚC 5: Thông báo lưu dữ liệu — MỘT LẦN cho mỗi cuộc trò chuyện (nợ N9).
      // Trạng thái nằm ở bảng chốt riêng `he_thong.zalo_privacy_notices`, KHÔNG suy ra
      // từ inbox: "đã có tin" không phải "đã báo" (review độc lập 2026-09-05 bắt).
      //  - giành chỗ TRƯỚC khi gửi ⇒ hai tin đầu đến đồng thời chỉ gửi một lần;
      //  - gửi hỏng ⇒ TRẢ CHỖ để tin kế tiếp thử lại, không mất thông báo vĩnh viễn;
      //  - `!parsedEvent.isBot`: không đi báo chính bot.
      // ĐỂ SAU ECHO có lý do: bước này tốn một vòng đi-về DB trước khi gửi, mà echo mới là
      // phản hồi học viên đang chờ. Đặt trước echo thì tin xác nhận bị trễ theo độ trễ DB —
      // và chính nó đã làm test dây nối echo đỏ ngắt quãng (phát hiện 2026-09-05).
      // Không cần chốt `insertResult.inserted`: Zalo retry cùng tin thì chốt đã ghi rồi,
      // lần giành thứ hai trả false. Lỗi ở đây CHỈ warn — đã trả 200, cấm hoá thành 5xx.
      if (privacyNoticeEnabled && !parsedEvent.isBot && zaloClient) {
        let token: string | null = null;
        let daGuiDuoc = false;
        try {
          token = await claimPrivacyNoticeFn(pool, parsedEvent.chatId);
          if (token) {
            const gui = sendOutbound
              ? await sendOutbound(parsedEvent.chatId, buildPrivacyNotice(parsedEvent.fromDisplayName), "notice")
              : await zaloClient.sendMessage({ chat_id: parsedEvent.chatId, text: buildPrivacyNotice(parsedEvent.fromDisplayName) });
            // `ZaloClient.sendMessage` KHÔNG ném khi Zalo từ chối — nó trả `{ok:false}`
            // (HTTP lỗi, hoặc HTTP 200 mà thân trả ok:false). Chỉ bắt exception là bỏ lọt
            // đúng ca hay xảy ra nhất: API từ chối ⇒ chốt giữ vĩnh viễn ⇒ học viên không
            // bao giờ được báo (review độc lập vòng 2 bắt).
            if (!gui?.ok) {
              throw new Error("Zalo tu choi gui thong bao N9 (ok=false)");
            }
            // Từ đây trở đi tin ĐÃ tới tay học viên — mọi lỗi sau đó KHÔNG được phép
            // dẫn tới gửi lại ngay (xem nhánh catch).
            daGuiDuoc = true;
            await confirmPrivacyNoticeFn(pool, parsedEvent.chatId, token);
          }
        } catch (noticeError) {
          console.warn("Failed to send privacy notice:", noticeError);
          // TRẢ CHỖ chỉ khi CHƯA gửi được. Gửi xong rồi mà bước xác nhận hỏng thì trả chỗ
          // là tự tay gây gửi trùng ngay ở tin kế tiếp — học viên nhận hai lần liên tiếp
          // (review độc lập bắt 2026-09-05). Bỏ chốt ở trạng thái treo thì cùng lắm nó
          // được giành lại sau 10 phút, tức là lặp MUỘN và hiếm thay vì lặp NGAY và chắc.
          if (token && !daGuiDuoc) {
            await releasePrivacyNoticeFn(pool, parsedEvent.chatId, token);
          }
        }
      }

      if (assistantApiClient && zaloClient && !parsedEvent.isBot && parsedEvent.fromId) {
        const isPrivate = parsedEvent.chatType === "PRIVATE";
        const isImage = parsedEvent.eventName === "message.image.received";
        const isUnsupportedFile = parsedEvent.eventName === "message.unsupported.received";
        const caption = parsedEvent.caption?.trim();
        const botTag = botDisplayName ? `@${botDisplayName}` : undefined;
        const groupPhotoMentioned = Boolean(
          botTag
          && caption?.startsWith(botTag)
          && (caption.length === botTag.length || /^\s/.test(caption.slice(botTag.length))),
        );
        const imageUrl = isImage && parsedEvent.photoUrl
          ? parsedEvent.photoUrl
          : undefined;
        const message = !isImage && !isUnsupportedFile && parsedEvent.text
          ? (isPrivate ? parsedEvent.text.trim() : stripGroupBotTag(parsedEvent.text, botDisplayName))
          : isImage && imageUrl && (isPrivate || groupPhotoMentioned)
            ? (isPrivate ? caption : stripGroupBotTag(caption ?? "", botDisplayName)) || undefined
            : undefined;
        const shouldAsk = Boolean(message) || Boolean(imageUrl && (isPrivate || groupPhotoMentioned));
        if (isUnsupportedFile && isPrivate) {
          // Typing đúng MỘT lần cho mỗi tin cần gọi api (hỏi đáp hoặc liên kết), chạy song song với
          // lời gọi api. Lỗi typing bị nuốt: không bao giờ chặn câu trả lời.
          const typing = sendOutbound
            ? sendOutbound(parsedEvent.chatId, "", "typing").catch(() => ({ ok: false }))
            : undefined;
          try {
            const reply = (await assistantApiClient.unsupportedFile({ zaloUserId: parsedEvent.fromId })).text;
            await typing;
            if (sendOutbound) await sendOutbound(parsedEvent.chatId, reply, parsedEvent.chatType === "GROUP" ? "group_reply" : "reply");
            else await zaloClient.sendMessage({ chat_id: parsedEvent.chatId, text: reply });
          } catch {
            console.warn("[zalo-bot] unsupported_file_reply_failed");
          }
        } else if (shouldAsk) {
          // Lời duyệt cắt video ("ok" ở chat riêng) đi trước Bé Thông; API báo không áp dụng thì tin đi tiếp như thường.
          if (isPrivate && !isImage && message !== undefined && laTraLoiOk(message)) {
            const chatId = parsedEvent.chatId;
            const daXuLy = await xuLyOkVideoCat(
              assistantApiClient,
              (text) => sendOutbound ? sendOutbound(chatId, text, "reply") : zaloClient.sendMessage({ chat_id: chatId, text }),
              parsedEvent.fromId,
            );
            if (daXuLy) return;
          }
          // Typing đúng MỘT lần cho mỗi tin cần gọi api (hỏi đáp hoặc liên kết), chạy song song với
          // lời gọi api. Lỗi typing bị nuốt: không bao giờ chặn câu trả lời.
          const typing = sendOutbound
            ? sendOutbound(parsedEvent.chatId, "", "typing").catch(() => ({ ok: false }))
            : undefined;
          try {
            const outcome = await assistantApiClient.ask({
              zaloUserId: parsedEvent.fromId,
              zaloChatId: parsedEvent.chatId,
              chatType: parsedEvent.chatType,
              message,
              imageUrl,
              zaloDisplayName: parsedEvent.fromDisplayName,
            });
            if (outcome.kind === "silent") {
              await typing;
              return;
            }
            const reply = outcome.kind === "reply"
              ? outcome.text
              : await resolveNotLinkedReply(assistantApiClient, {
                  zaloUserId: parsedEvent.fromId,
                  message: message ?? "",
                  displayName: parsedEvent.fromDisplayName,
                });
            await typing;
            if (sendOutbound) await sendOutbound(parsedEvent.chatId, reply, parsedEvent.chatType === "GROUP" ? "group_reply" : "reply");
            else await zaloClient.sendMessage({ chat_id: parsedEvent.chatId, text: reply });
          } catch {
            console.warn("[zalo-bot] assistant_reply_failed");
          }
        }
      }

      return;
    }

    // Các route khác -> 404
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Not Found" }));
  });
}
