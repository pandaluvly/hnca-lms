// GlitchTip (giao thức Sentry) cho hnca-worker — RULES §V9.
//
// VÌ SAO CẦN, khi đã có Kuma push monitor:
// Hai thứ bắt hai loại hỏng khác nhau, không thay thế nhau (§V9 nói thẳng).
// Kuma **chủ động** gọi định kỳ ⇒ bắt "worker chết / DB đứt / cron đứng
// hình", kể cả khi không có việc nào chạy. GlitchTip **bị động** chờ app bắn
// lỗi về ⇒ cho stack trace, tần suất, ngữ cảnh — thứ Kuma không bao giờ có.
// Cụ thể ở worker: một handler ném lỗi cho ĐÚNG MỘT event (payload lạ, n8n
// trả 500, Telegram 429) không hề làm poller "chết hẳn", nên
// `onLoopError` không lật cờ, nên heartbeat vẫn push, nên Kuma vẫn xanh —
// hoàn toàn đúng, vì worker vẫn khoẻ. Nhưng event đó vẫn hỏng, và hôm nay
// bằng chứng duy nhất là một dòng log trong container, không ai được báo,
// không có tần suất. Đó là khoảng trống GlitchTip lấp.
//
// SENTRY_DSN VẮNG MẶT = KHÔNG init, và nói to một lần (cùng tinh thần
// KUMA_PUSH_URL ở heartbeat.ts: "chưa cấu hình" phải là thứ nhìn thấy được
// trong log khởi động, không phải optional rồi im luôn). Vắng DSN thì mọi
// hàm dưới đây là no-op — code này an toàn để merge TRƯỚC khi dựng DSN thật
// trên VPS, và không đổi một hành vi nào của worker khi chưa có DSN.
//
// KHÔNG bật tracing (`tracesSampleRate: 0`): GlitchTip là error tracker ở
// đây, performance tracing của nó không phải thứ đang cần và chỉ làm dày
// lưu lượng gửi đi. `sendDefaultPii: false`: không đính kèm dữ liệu người
// dùng vào event — worker xử lý dữ liệu học viên thật, đây là ranh giới đỏ
// "data khách" của North Star, không phải tuỳ chọn.

import * as Sentry from "@sentry/node";
import type { Logger } from "pino";
import { PARTIAL_REDACT_KEYS, REDACT_KEYS, normalizeKey, redactSecretsInText } from "@hnca/shared";

export interface ObservabilityConfig {
  dsn?: string;
  environment?: string;
  release?: string;
}

let initialized = false;

/**
 * Tách riêng khỏi `initObservability` CHỈ để test chấm được cấu hình thật.
 *
 * Vì sao cần seam này: `@sentry/node` export bằng getter chỉ-đọc nên
 * `t.mock.method(Sentry, "init", ...)` ném "Cannot redefine property", và
 * `node:test` không có cơ chế mock module như `jest.mock`. Không có seam thì
 * cách duy nhất là test thẳng `scrubEvent` — mà như thế sẽ KHÔNG chứng minh
 * được nó thật sự được TRUYỀN VÀO `Sentry.init`, tức không bắt được đúng
 * bug đã rò ngày 2026-08-31 (hàm scrub tồn tại nhưng không ai gắn vào).
 *
 * Giới hạn còn lại, nói cho sòng phẳng: test chấm object này, còn việc
 * `initObservability` có gọi nó hay không thì chỉ có đúng một dòng ngay dưới
 * làm chứng. Đổi dòng đó mà không đổi test là vẫn lọt.
 */
export function buildSentryOptions(config: ObservabilityConfig): Sentry.NodeOptions {
  return {
    dsn: config.dsn,
    environment: config.environment,
    release: config.release,
    // Xem docstring đầu file — hai cờ này là quyết định, không phải mặc định.
    tracesSampleRate: 0,
    sendDefaultPii: false,
    // TẮT `ContextLines` — xoá hẳn VẬT MANG, không cố nhận diện nội dung.
    //
    // Integration này đính kèm dòng mã nguồn tại chỗ lỗi + 5 dòng trước/sau.
    // Đo thật: một `const k = "<SECRET>"` hardcode trong source đi theo event
    // NGUYÊN VĂN, và không lớp scrub nào bắt được — nó là chuỗi trơ, không có
    // tên khoá, không có hình dạng đặc thù.
    //
    // Vì sao TẮT chứ không lọc nội dung: mọi phương án nhận diện đều là
    // heuristic. Đã đo một heuristic "trông giống token" (dài ≥20, có hoa +
    // thường + số): nó chỉ bắt 4/14 định dạng token thật, BỎ LỌT CẢ HAI token
    // hnca đang dùng (Telegram bot token, Kuma push token), mà vẫn mang rủi ro
    // xoá nhầm tên hàm/ID trong stack trace. Cảm giác an toàn giả còn tệ hơn
    // không có gì.
    //
    // GIÁ PHẢI TRẢ, nói rõ: mất đoạn mã hiển thị sẵn trong GlitchTip. VẪN CÒN
    // `filename` + `lineno` + `function` — đủ để mở đúng file đúng dòng. Đổi
    // một tiện nghi lấy việc đóng dứt điểm một đường rò không vá được.
    integrations: (defaults) => defaults.filter((i) => i.name !== "ContextLines"),
    beforeSend: scrubEvent,
 };
}

/**
 * Khởi tạo GlitchTip. Gọi SỚM NHẤT có thể sau khi có env (main.ts bước 1b) —
 * lỗi bootstrap (không nối được Postgres, schema drift) cũng là lỗi đáng báo,
 * mà chúng xảy ra trước cả khi poller kịp chạy.
 *
 * Idempotent: gọi lần hai không init lại (test import nhiều lần).
 */
export function initObservability(config: ObservabilityConfig, logger: Logger): boolean {
  if (initialized) return true;

  if (!config.dsn) {
    logger.warn(
      "[observability] SENTRY_DSN chưa cấu hình — hnca-worker ĐANG CHẠY KHÔNG CÓ ERROR TRACKER NÀO " +
        "(RULES §V9). Kuma vẫn bắt được worker chết, nhưng lỗi lẻ của từng event sẽ chỉ nằm trong log " +
        "container: không tần suất, không stack trace tập trung, không ai được báo.",
    );
    return false;
  }

  Sentry.init(buildSentryOptions(config));

  initialized = true;
  logger.info("[observability] GlitchTip đã bật.");
  return true;
}


/**
 * Trần độ sâu — chặn cấu trúc bệnh hoạn. Đặt rộng (12) vì giờ quét TOÀN BỘ
 * event: `exception.values[0].stacktrace.frames[n].pre_context[i]` đã sâu ~7.
 */
const MAX_SCRUB_DEPTH = 12;

/**
 * Tên khoá tố cáo secret, khớp theo CHỨA chứ không phải bằng đúng.
 *
 * Vì sao không dùng riêng `redactSensitiveFields` (§6.3, khớp CHÍNH XÁC tên
 * khoá): review độc lập (codex/sol, vòng 3) chứng minh bằng envelope thật
 * rằng `BOT_SERVICE_SECRET`, `TELEGRAM_BOT_TOKEN`, `R2_SECRET_ACCESS_KEY`
 * **không khớp** khoá generic nào, và giá trị của chúng cũng quá ngắn/vô
 * hình dạng để regex bắt. Đây đúng là tên biến môi trường của repo này —
 * thứ dễ rơi vào `extra`/`contexts` nhất khi ai đó log nguyên object config.
 * Nên khớp theo hậu tố/chuỗi con, phủ cả tên hiện có lẫn tên chưa đặt.
 */
const SENSITIVE_KEY_FRAGMENTS = [
  "secret", "token", "password", "passwd", "credential", "apikey",
  "privatekey", "accesskey", "dsn", "cookie", "session", "authorization",
  // Thêm sau review Opus: header tự đặt của repo (`x-hnca-signature`, `x-csrf`).
  // KHÔNG dùng "auth" trần vì nó khớp cả "author" — over-redact.
  "signature", "csrf", "xauth",
];

function isSensitiveKey(key: string): boolean {
  const k = normalizeKey(key);
  // Tập §6.3 đã freeze (email/sdt/ho_ten/...) — chính sách dùng chung, không bịa lại.
  if (REDACT_KEYS.has(k)) return true;
  // `PARTIAL_REDACT_KEYS` (hiện là `account_number`) — §6.3 chỉ che một phần
  // ("****1234") vì UI CẦN 4 số cuối để người dùng nhận ra tài khoản. Ở
  // telemetry thì KHÔNG ai cần điều đó, nên siết chặt hơn spec: redact toàn
  // phần. Nghiêm hơn hợp đồng là được; lỏng hơn thì không.
  if (PARTIAL_REDACT_KEYS.has(k)) return true;
  return SENSITIVE_KEY_FRAGMENTS.some((f) => k.includes(f));
}

/**
 * Khoá mang URL — giá trị bị hạ xuống còn ORIGIN thay vì redact toàn phần.
 *
 * Ca thật: `KUMA_PUSH_URL = https://status.example.invalid/api/push/<TOKEN>`.
 * Tên khoá không chứa mảnh nhạy cảm nào ("url" không phải secret), giá trị
 * cũng không khớp pattern nào — nhưng token nằm trong PATH. Redact toàn phần
 * thì mất luôn thông tin "gọi đi đâu"; giữ origin là điểm cân bằng đúng,
 * cùng cách đã áp cho `request.url` và breadcrumb HTTP.
 */
const URL_KEY_WORDS = ["url", "urls", "uri", "uris", "endpoint", "endpoints", "webhook", "webhooks", "href", "callback"];

/**
 * Khớp theo TỪ TRỌN, không phải chuỗi con.
 *
 * Bản `includes` sai nặng: `normalizeKey("security_context")` = `securitycontext`
 * CHỨA `"uri"` ⇒ cả cây con dưới khoá đó bị `safeUrl()` ⇒ mọi chuỗi chẩn đoán
 * biến thành `[REDACTED-URL]`. Đo thật: `{security_context:{msg:"khong ket
 * noi duoc"}}` -> `{"msg":"[REDACTED-URL]"}`. Cùng bệnh với `expiring`,
 * `during`, `configuring`. Fail-closed nên không rò, nhưng phá sạch giá trị
 * điều tra — mà một scrubber phá hết chẩn đoán thì cũng vô dụng như không có.
 * Tách theo dấu phân cách rồi so từ trọn: `KUMA_PUSH_URL` ✓, `n8n_webhook` ✓,
 * `security_context` ✗.
 */
/**
 * Tách tên khoá thành TỪ, hiểu cả `snake_case` LẪN `camelCase`.
 *
 * Vòng trước tôi sửa `includes` (khớp chuỗi con -> over-redact `security_context`)
 * thành tách theo dấu phân cách — và swing sang THIẾU TAY: `callbackUrl` chỉ
 * ra đúng MỘT từ `callbackurl`, không khớp `url`, nên `/reset/SHORT_TOKEN`
 * đi nguyên văn. Đo thật: `callback_url` bị dọn, `callbackUrl` thì không.
 * Đây là lần thứ hai trong nhánh này tôi ĐỔI MỘT LỖ LẤY MỘT LỖ (lần đầu là
 * regex JWT `{20,}` <-> `{20,512}`). Dấu hiệu: sửa bằng cách đảo tham số
 * thay vì đảo cách tiếp cận.
 */
function keyWords(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function isUrlKey(key: string): boolean {
  return keyWords(key).some((w) => URL_KEY_WORDS.includes(w));
}

/**
 * Khoá chứa NGUYÊN MỘT TÚI header/cookie — xoá cả cụm, không duyệt từng khoá.
 *
 * `stripRequest` chỉ dọn `event.request`. Nhưng `httpIntegration` còn ghi vào
 * `contexts.response.headers`, và người ta hay nhét `extra.headers`. Duyệt
 * từng khoá thì phải ĐOÁN ĐÚNG TÊN header — và không đoán hết được:
 * `x-hnca-signature`, `x-csrf` đều không khớp mảnh nào. Đo thật: chữ ký đi
 * nguyên văn. Tên header là tập MỞ, nên xoá cả túi mới là luật đóng được.
 */
function isHeaderBag(key: string): boolean {
  const k = normalizeKey(key);
  return k === "headers" || k === "cookies" || k === "requestheaders" || k === "responseheaders";
}

/**
 * Dọn MỌI URL nằm trong chuỗi tự do, không chỉ giá trị của khoá URL.
 *
 * Finding vòng 8 (codex/sol, probe transport thật): message lỗi chứa
 * `https://status.example.invalid/api/push/<TOKEN>` chỉ đi qua
 * `redactSecretsInText`, mà pattern hình dạng không dọn URL chung ⇒ token
 * trong PATH đi thẳng ra ngoài. Đây là kênh thứ ba của cùng một lỗ: trước
 * đó đã bịt `request.url` (vòng 3) và breadcrumb HTTP (vòng 2), nhưng URL
 * còn nằm được trong bất kỳ chuỗi nào.
 *
 * `[^\s"'<>)]+` là character class phủ định — tuyến tính, không quay lui,
 * cùng bài học ReDoS của vòng 6/7.
 */
const URL_IN_TEXT = /\bhttps?:\/\/[^\s"'<>)]+/gi;

function sanitizeUrlsInText(text: string): string {
  return text.replace(URL_IN_TEXT, (u) => safeUrl(u));
}

/**
 * Redact đệ quy MỌI chuỗi trong một giá trị bất kỳ.
 *
 * TỰ ĐI CÂY thay vì gọi `redactSensitiveFields` ở mỗi tầng — tách rõ hai
 * việc: **chính sách** (tập khoá §6.3 đã freeze, import từ `@hnca/shared`)
 * vẫn dùng chung, còn **cách duyệt** thì thuộc về đây, vì nó cần hai thứ
 * `redactSensitiveFields` không có:
 *   1. AN TOÀN VỚI VÒNG LẶP. Finding P2 vòng 4 (probe thật): một trường
 *      Sentry tự tham chiếu làm `redactSensitiveFields` đệ quy vô hạn ->
 *      `RangeError: Maximum call stack size exceeded` ném ra TỪ `beforeSend`
 *      -> **event gốc bị nuốt mất**. Với một lớp giám sát thì đó là lỗi tệ
 *      nhất có thể: nó im lặng làm mất chính thứ nó sinh ra để báo.
 *   2. Trần độ sâu áp được ngay trong lúc đi, không phải sau khi đã đi xong.
 *
 * Ba lớp chồng nhau:
 *   1. tên khoá tố cáo — `isSensitiveKey` (chuỗi con) HOẶC tập §6.3
 *   2. `redactSecretsInText` cho mọi chuỗi (hình dạng + email/sđt)
 *   3. luật cấu trúc ở `scrubEvent` (URL, request, frame.vars)
 */
function scrubDeep(value: unknown, depth = 0, seen = new WeakSet<object>(), inUrlKey = false): unknown {
  // `inUrlKey` — giá trị nằm DƯỚI một khoá kiểu URL, kể cả lồng trong
  // object/mảng. Vòng 8 chỉ ra nhánh xử lý chuỗi trực tiếp bị lách khi giá
  // trị là mảng hoặc object; nên truyền ngữ cảnh xuống thay vì chỉ xét
  // đúng một tầng.
  if (typeof value === "string") {
    return inUrlKey ? safeUrl(value) : redactSecretsInText(sanitizeUrlsInText(value));
  }
  if (value === null || typeof value !== "object") return value;
  if (depth >= MAX_SCRUB_DEPTH) return "[REDACTED:too-deep]";
  // Vòng lặp tham chiếu -> cắt, KHÔNG ném. Ném ở đây nghĩa là mất event.
  // `seen` = "đang trên đường đi", KHÔNG phải "đã từng thăm". Bản đầu chỉ
  // `add` mà không bao giờ `delete` ⇒ một object dùng chung ở hai nhánh
  // (`{a: X, b: X}`, hoàn toàn không có chu trình) bị đánh dấu là vòng lặp:
  // `b` thành `[REDACTED:cycle]`. Vừa mất dữ liệu chẩn đoán, vừa BÁO SAI bản
  // chất. Test cũ chỉ chấm chu trình THẬT nên không bắt được — Opus tìm ra.
  if (seen.has(value)) return "[REDACTED:cycle]";
  seen.add(value);

  try {
      if (Array.isArray(value)) return value.map((v) => scrubDeep(v, depth + 1, seen, inUrlKey));

    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (isSensitiveKey(k) || isHeaderBag(k)) out[k] = "[REDACTED]";
      // `inUrlKey` KHÔNG lan vào object con — chỉ áp cho chính giá trị và cho
    // MẢNG các giá trị. Bản đầu lan cả cây con: `{webhookUrls: {name: "n8n-prod",
    // url: "..."}}` làm `name` thành "[REDACTED-URL]". Review Opus chỉ ra.
    else out[k] = scrubDeep(v, depth + 1, seen, isUrlKey(k));
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

/** Giữ đúng origin của URL. Path/query/fragment/userinfo đều có thể mang token. */
function safeUrl(raw: string): string {
  try {
    return new URL(raw).origin + "/[REDACTED-PATH]";
  } catch {
    return "[REDACTED-URL]";
  }
}

/**
 * `event.request` — XOÁ theo CẤU TRÚC.
 *
 * `sendDefaultPii: false` KHÔNG cắt query string, và review vòng 3 chứng minh
 * bằng probe thật rằng `request.env` mang nguyên `DATABASE_URL`, còn path
 * kiểu `/reset/<TOKEN>` cũng đi theo. Token trong path/userinfo quá ngắn để
 * regex nào bắt được ⇒ phải bỏ theo cấu trúc, không theo nội dung.
 * Giữ origin + method: đủ biết "gọi đi đâu, bằng cách nào" mà hỏng.
 */
function stripRequest(request: Record<string, unknown> | undefined): void {
  if (!request) return;
  for (const k of ["cookies", "headers", "data", "query_string", "env"]) delete request[k];
  if (typeof request.url === "string") request.url = safeUrl(request.url);
}

/**
 * Breadcrumb HTTP — cùng lý do với `stripRequest`.
 *
 * Ca đã trả giá: `KUMA_PUSH_URL = https://status.example.invalid/api/push/<TOKEN>`
 * — push token nằm NGAY TRONG PATH, worker gọi mỗi 60 giây, nên mọi lỗi được
 * bắt đều kéo token đi theo.
 */
function scrubHttpBreadcrumb(data: Record<string, unknown>): void {
  if (typeof data.url === "string") data.url = safeUrl(data.url);
  delete data["http.query"];
  delete data["http.fragment"];
}

function scrubEvent(event: Sentry.ErrorEvent): Sentry.ErrorEvent {
  try {
    return scrubEventUnsafe(event);
  } catch {
    // `scrubDeep` dùng `Object.entries` -> kích hoạt getter; một getter (hoặc
    // Proxy trap) NÉM sẽ ném ra khỏi `beforeSend` và Sentry NUỐT LUÔN event
    // gốc — đúng "lỗi tệ nhất" mà file này tuyên bố đã phòng, nhưng trước đó
    // chỉ mới phòng được chu trình, chưa phòng đường ném chung. Review chỉ ra.
    //
    // Fail-closed: giữ đúng khung tối thiểu để còn biết CÓ lỗi và thuộc loại
    // gì, bỏ toàn bộ payload. Thà mất chẩn đoán còn hơn (a) mất hẳn event,
    // (b) gửi event chưa qua scrub.
    return {
      event_id: event.event_id,
      timestamp: event.timestamp,
      level: event.level,
      platform: event.platform,
      environment: event.environment,
      release: event.release,
      message: "[SCRUB THẤT BẠI — payload đã bị bỏ để không gửi dữ liệu chưa làm sạch]",
    } as Sentry.ErrorEvent;
  }
}

function scrubEventUnsafe(event: Sentry.ErrorEvent): Sentry.ErrorEvent {
  // --- Bước 1: luật theo CẤU TRÚC (thứ nội dung-scrub không làm được) ---
  stripRequest(event.request as Record<string, unknown> | undefined);
  for (const breadcrumb of event.breadcrumbs ?? []) {
    if (breadcrumb.data && (breadcrumb.category === "http" || "url" in breadcrumb.data)) {
      scrubHttpBreadcrumb(breadcrumb.data);
    }
  }
  // `vars` = biến cục bộ của frame, nơi giá trị thật dễ nằm nhất. Bỏ HẲN,
  // không cố redact (§11.4 vòng 4: không chứng minh được là KHÔNG phải secret).
  // Cả `exception` LẪN `threads` — review vòng 3 chỉ ra `threads` bị bỏ sót.
  for (const container of [...(event.exception?.values ?? []), ...(event.threads?.values ?? [])]) {
    for (const frame of container.stacktrace?.frames ?? []) delete frame.vars;
  }

  // --- Bước 2: quét TOÀN BỘ event, không liệt kê từng trường ---
  //
  // Bản trước liệt kê `extra`/`tags`/`contexts`/`user`/`breadcrumbs`... và
  // ba vòng review liên tiếp đều tìm ra thêm một kênh bị bỏ sót
  // (`mechanism.data`, rồi `request.env`, `logentry.params`, `fingerprint`,
  // `threads[].stacktrace`). Danh sách kiểu đó KHÔNG BAO GIỜ ĐÓNG ĐƯỢC —
  // Sentry còn thêm trường mới ở phiên bản sau, và mỗi trường mới là một lỗ
  // im lặng.
  //
  // Nên đảo thành MẶC ĐỊNH CHẶN: quét hết. Trường cấu trúc (`event_id`,
  // `level`, `platform`, `filename`, `lineno`...) không khớp pattern nào và
  // không có tên khoá nhạy cảm, nên đi qua nguyên vẹn — không cần allowlist.
  return scrubDeep(event) as Sentry.ErrorEvent;
}

/**
 * Báo một lỗi kèm ngữ cảnh nghiệp vụ (tên consumer, event_type, ...).
 *
 * `context` PHẢI là định danh vận hành (id, tên consumer, loại event) —
 * KHÔNG phải nội dung payload. Xem `08. SPEC-security.md` §11.4: bất cứ thứ
 * gì bắt nguồn từ dữ liệu người dùng đều có thể là secret, và GlitchTip là
 * một đích đến ngoài process giống như log.
 */
export function captureError(err: unknown, context?: Record<string, string | number>): void {
  if (!initialized) return;
  Sentry.captureException(err, context ? { extra: context } : undefined);
}

/**
 * Đẩy nốt event còn trong buffer trước khi process thoát. Không gọi thì lỗi
 * gây ra shutdown — đúng loại lỗi đáng quan tâm nhất — lại là loại dễ mất
 * nhất, vì SDK gửi bất đồng bộ.
 */
export async function flushObservability(timeoutMs = 2_000): Promise<void> {
  if (!initialized) return;
  try {
    await Sentry.flush(timeoutMs);
  } catch {
    // Nuốt có chủ đích: không để lỗi của lớp giám sát chặn graceful shutdown.
  }
}

/** Chỉ dùng cho test — reset trạng thái module-level. */
export function resetObservabilityForTest(): void {
  initialized = false;
}
