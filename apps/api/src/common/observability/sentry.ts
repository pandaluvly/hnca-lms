// GlitchTip (giao thức Sentry) cho hnca-api — RULES §V9.
//
// VÌ SAO ĐỌC `process.env` TRỰC TIẾP, KHÔNG QUA ConfigService:
// `Sentry.init()` phải chạy TRƯỚC `NestFactory.create()` — sớm nhất có thể,
// để lỗi ngay trong lúc dựng module cũng được bắt. Nhưng `ConfigService` chỉ
// tồn tại SAU khi app được tạo. Vòng lặp đó không gỡ được, nên đây là ngoại
// lệ có chủ đích duy nhất trong repo: một biến, đọc thẳng, ở đúng một chỗ.
// `SENTRY_DSN` VẪN được khai trong `env.schema.ts` để nó là một phần hợp
// đồng env tường minh (và được validate định dạng khi app khởi động), chứ
// không phải biến ma chỉ tồn tại trong file này.
//
// VẮNG DSN = KHÔNG init, mọi hàm dưới đây thành no-op, hnca-api chạy y hệt
// như trước. Đây là điều kiện để code này merge được trước khi dựng DSN thật.
//
// `tracesSampleRate: 0` + `sendDefaultPii: false`: xem cùng lý do ở
// `apps/worker/src/shared/observability.ts` — GlitchTip ở đây là error
// tracker, và hnca-api xử lý dữ liệu học viên thật nên không đính kèm PII.

import * as Sentry from "@sentry/node";
import { PARTIAL_REDACT_KEYS, REDACT_KEYS, normalizeKey, redactSecretsInText } from "@hnca/shared";

let initialized = false;

/** Gọi ở dòng đầu `bootstrap()`, trước `NestFactory.create()`. */
export function initSentry(): boolean {
  if (initialized) return true;

  const dsn = process.env.SENTRY_DSN;
  if (!dsn) {
    // `console` chứ không phải Nest `Logger`: hàm này chạy trước khi Nest
    // dựng xong logger.
    console.warn(
      "[observability] SENTRY_DSN chưa cấu hình — hnca-api ĐANG CHẠY KHÔNG CÓ ERROR TRACKER NÀO " +
        "(RULES §V9). Lỗi 5xx sẽ chỉ còn lại một dòng log trong container.",
    );
    return false;
  }

  // `release` — thêm sau review Opus: worker CÓ, api thì KHÔNG. Bản thân
  // chênh lệch đó vô hại, nhưng nó nằm NGOÀI vùng mà test parity khoá (test
  // chỉ khoá từ `MAX_SCRUB_DEPTH` tới hết `scrubEvent`) — tức đúng loại lệch
  // đã sinh ra lỗ rò gốc: api có `beforeSend`, worker không, và không ai thấy.
  // Cho hai bên giống nhau để không phải nhớ "chỗ này được phép khác".
  Sentry.init({
    dsn,
    environment: process.env.NODE_ENV,
    release: process.env.SENTRY_RELEASE,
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
});
  initialized = true;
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
 * Báo một exception kèm ngữ cảnh ĐÃ ĐƯỢC LÀM SẠCH.
 *
 * ⚠️ `context` chỉ nhận giá trị do CHÍNH SERVER sinh ra hoặc thuộc tập đóng
 * đã revalidate (vd `logId`, `code` khớp `HNCA_ERROR_CODES`, `status`) —
 * KHÔNG nhận bất cứ thứ gì bắt nguồn từ request. Đây là cùng ranh giới mà
 * `HncaExceptionFilter` đã trả giá 6 vòng review để dựng (§11.4
 * Zero-Sensitive Logging); GlitchTip là một đích đến ngoài process, nên nó
 * chịu đúng ranh giới đó, không được nới lỏng vì "chỉ là monitoring".
 */
export function captureException(err: unknown, context?: Record<string, string | number>): void {
  if (!initialized) return;
  Sentry.captureException(err, context ? { extra: context } : undefined);
}

/**
 * Đẩy nốt event còn trong buffer trước khi process thoát. SDK gửi bất đồng
 * bộ, nên lỗi gây ra chính việc thoát — loại đáng xem nhất — cũng là loại dễ
 * mất nhất. Đối xứng với `flushObservability` của worker.
 */
export async function flushSentry(timeoutMs = 2_000): Promise<void> {
  if (!initialized) return;
  try {
    await Sentry.flush(timeoutMs);
  } catch {
    // Nuốt có chủ đích: lỗi của lớp giám sát không được chặn đường thoát.
  }
}
