import { z } from "zod";

const optionalNonBlank = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.string().min(1).optional(),
);

// Phase 1 (B4): thêm đúng 2 biến auth boundary — tên biến khớp NGUYÊN VĂN
// bảng Environment Variables Registry của hnca-api (SPEC-cross-core-bot.md
// §10.3), không tự đặt tên khác (checkpoint cũ ghi nhầm "HNCA_BOT_SERVICE_SECRET",
// canonical là "BOT_SERVICE_SECRET"). Idempotency/outbox không cần biến riêng.
export const envSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  PORT: z.coerce.number().int().positive().default(3001),
  // Số reverse proxy đứng trước `hnca-api`, truyền vào `app.set("trust proxy", n)` của Express
  // (`configure-http-app.ts`). Chỉ ảnh hưởng `req.ip`/`req.ips`; IP ghi vào audit KHÔNG đọc hai
  // giá trị này mà dùng `resolveClientIp` (`modules/audit/client-ip.ts`, DC-ip-that-sau-cloudflare §8).
  // PROD (Cloudflare → Traefik → api) đặt `2`. Đặt `0` khi chạy trực tiếp không proxy.
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(1),
  DATABASE_URL: z
    .string()
    .min(1, "DATABASE_URL is required")
    .refine(
      (v) => v.startsWith("postgresql://") || v.startsWith("postgres://"),
      "DATABASE_URL must be a postgres connection string",
    ),
  // 🔴 Khóa ký Session & Token của Better Auth. Cross-core §10.3 yêu cầu >= 32 ký tự.
  BETTER_AUTH_SECRET: z
    .string()
    .min(32, "BETTER_AUTH_SECRET must be >= 32 characters"),
  // 🔴 Auth boundary — thêm 2026-09-03 khi wire Better Auth
  // thật (`.ai/PLAN-auth-google-oauth.md`). Trước đó chỉ có
  // `BETTER_AUTH_SECRET`; `UnconfiguredSessionVerifierAdapter` ném lỗi thay
  // vì xác thực.
  //
  // `BETTER_AUTH_URL` = origin CÔNG KHAI phục vụ biên Web của hnca-api
  // (`.ai/DR-auth-one-origin.md`). Better Auth dùng đúng giá trị này để dựng
  // callback URL gửi sang Google; lệch một ký tự so với "Authorized redirect URI"
  // đã đăng ký ở Cloud Console ⇒ Google trả `redirect_uri_mismatch` và KHÔNG ai
  // đăng nhập được.
  //
  // Origin này CỰC KỲ QUAN TRỌNG: session cookie mang tiền tố `__Host-`,
  // do đó là host-only (RFC 6265bis cấm thuộc tính Domain) và bị ràng buộc
  // chặt chẽ vào đúng origin này.
  // Production: `https://app.hungnghiepcungai.com`
  // ⇒ redirect URI phải đăng ký: `<BETTER_AUTH_URL>/api/auth/callback/google`
  BETTER_AUTH_URL: z.string().url("BETTER_AUTH_URL must be a valid URL"),
  GOOGLE_CLIENT_ID: z.string().min(1, "GOOGLE_CLIENT_ID is required"),
  GOOGLE_CLIENT_SECRET: z.string().min(1, "GOOGLE_CLIENT_SECRET is required"),
  // 🔴 Secret Key xác thực request từ hnca-bot, so khớp với header X-Service-Key
  // (cross-core §8.2 bước 1 + §10.3). Không có độ dài tối thiểu canonical —
  // giữ ràng buộc tối thiểu hợp lý để chặn giá trị rỗng/placeholder.
  BOT_SERVICE_SECRET: z
    .string()
    .min(16, "BOT_SERVICE_SECRET must be >= 16 characters"),
  // 🔴 Optional — `08. SPEC-security.md §5.3` dual-secret rotation overlap
  // window (đóng S-03/KNOWN_ISSUES.md). Khi rotate BOT_SERVICE_SECRET không
  // downtime: set biến này = giá trị secret CŨ trong lúc redeploy `hnca-bot`
  // với secret MỚI, để cả hai cùng hợp lệ tạm thời; gỡ biến này (không set)
  // sau khi xác nhận hnca-bot đã chuyển hẳn sang secret mới (khuyến nghị
  // overlap tối đa 24h). KHÔNG có mặc định — bỏ trống nghĩa là không đang
  // rotate.
  BOT_SERVICE_SECRET_PREVIOUS: z
    .string()
    .min(16, "BOT_SERVICE_SECRET_PREVIOUS must be >= 16 characters")
    .optional(),
  ZALO_BOT_SERVICE_SECRET: z
    .string()
    .min(32, "ZALO_BOT_SERVICE_SECRET must be >= 32 characters"),
  ZALO_BOT_SERVICE_SECRET_PREVIOUS: z
    .string()
    .min(32, "ZALO_BOT_SERVICE_SECRET_PREVIOUS must be >= 32 characters")
    .optional(),
  // 🔴 R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY — tên biến khớp NGUYÊN VĂN
  // Environment Variables Registry (cross-core §10.3 dòng "Cấp phép sinh
  // Presigned PUT/GET URLs cho Cloudflare R2"). R2_ENDPOINT/R2_BUCKET_NAME
  // KHÔNG có tên canonical trong §10.3 (registry chỉ liệt 2 biến access
  // key) — tự đặt tên hợp lý cho phần hạ tầng chưa được SPEC-deployment
  // (Phase 5, chưa viết) đóng băng, CONTRA-PENDING nếu SPEC-deployment sau
  // này freeze tên khác.
  R2_ACCESS_KEY_ID: z.string().min(1, "R2_ACCESS_KEY_ID is required"),
  R2_SECRET_ACCESS_KEY: z.string().min(1, "R2_SECRET_ACCESS_KEY is required"),
  R2_ENDPOINT: z
    .string()
    .url("R2_ENDPOINT must be a valid URL")
    .refine((v) => v.startsWith("https://"), "R2_ENDPOINT must use https://"),
  R2_BUCKET_NAME: z.string().min(1, "R2_BUCKET_NAME is required"),
  // Miền công khai của bucket R2 (ảnh trong bài Tài liệu). Không đặt ⇒ bài chỉ nhận ảnh dạng `anh:<id>`.
  R2_PUBLIC_BASE_URL: z
    .string()
    .url("R2_PUBLIC_BASE_URL must be a valid URL")
    .refine((v) => v.startsWith("https://"), "R2_PUBLIC_BASE_URL must use https://")
    .optional(),
  // 🔴 GEMINI_API_KEY — RagModule (API-BOT-24, `docs/spec/07. SPEC-rag.md` §13 Q1
  // ĐÃ QUYẾT 2026-08-21). Dùng cho `gemini-embedding-2` (embed câu hỏi học
  // viên trước khi query Qdrant) — tên biến tự đặt theo đúng convention
  // "secret mới" đã ghi ở checkpoint freeze SPEC-rag, chưa có Environment
  // Variables Registry canonical nào khác đóng băng tên khác.
  GEMINI_API_KEY: z.string().min(1, "GEMINI_API_KEY is required"),
  // QDRANT_URL/QDRANT_API_KEY — thay LANCEDB_PATH (`docs/spec/07. SPEC-rag.md` §13
  // Q6 MỞ LẠI 2026-08-22: LanceDB embedded/file-based không share được giữa
  // 2 container Coolify riêng — `hnca-api` (đọc) và `apps/ingestion` (ghi)
  // — nên đổi sang Qdrant, server thật qua HTTP, không còn vấn đề share
  // filesystem). KHÔNG có tên canonical trong SPEC-cross-core-bot §10.3 (hạ
  // tầng vector store chưa được SPEC-deployment, Phase 5 chưa viết, đóng
  // băng) — tự đặt tên hợp lý, cùng CONTRA-PENDING như `R2_ENDPOINT`/
  // `R2_BUCKET_NAME` ở trên. KHÔNG default — production PHẢI trỏ đúng
  // resource Qdrant deploy qua Coolify (network `coolify` nội bộ), fail-fast
  // nếu thiếu thay vì âm thầm nối "http://qdrant:6333" sai chỗ.
  QDRANT_URL: z.string().url("QDRANT_URL must be a valid URL"),
  // Optional — Qdrant tự host qua Coolify không expose port ra ngoài
  // (network `coolify` nội bộ) có thể không cần API key. Nếu Qdrant bật
  // `QDRANT__SERVICE__API_KEY`, set biến này khớp giá trị đó.
  QDRANT_API_KEY: z.string().optional(),

  // ANTHROPIC_API_KEY / ASSISTANT_LLM_MODEL — mục 3+5 (`.ai/DC-be-thong-web-muc-3-5.md` §4/§7.5,
  // `.ai/DR-be-thong-web-v1.md` §8 D5). Endpoint `POST /v1/me/assistant/messages` (`AssistantModule`)
  // gọi Anthropic qua `ai` + `@ai-sdk/anthropic`, CÙNG SDK `apps/bot` đã dùng (`apps/bot/src/llm.ts`)
  // — không tự chế lại wrapper. Panda tự đặt secret này trên Coolify.
  //
  // OPTIONAL, khác GEMINI_API_KEY/BOT_SERVICE_SECRET ở trên — CỐ Ý, không phải thiếu sót: những biến
  // đó gate TOÀN BỘ `hnca-api` (RagModule/BotGateway phục vụ mọi request), còn thiếu key này chỉ nên
  // làm HỎNG một route (`AssistantController`), không kéo sập cả process. `AssistantModule` tự kiểm
  // key có mặt hay không (`AnthropicAssistantModel.isAvailable()`) và trả `502
  // ASSISTANT_UPSTREAM_ERROR` khi thiếu — bắt buộc để process boot được TRƯỚC KHI Panda kịp đặt
  // secret trên Coolify, và để CI (CHAOS-DB-01/CHAOS-QDRANT-01 trong `ci.yml`, khởi động `hnca-api`
  // thật với env giả không có biến này) không vỡ.
  //
  // `z.preprocess` coi chuỗi rỗng/toàn khoảng trắng NHƯ VẮNG MẶT (`undefined`) trước khi
  // `.optional()` xét — một biến CÓ ĐẶT nhưng để trống (`ANTHROPIC_API_KEY=` trong `.env`, hoặc
  // biến rỗng trên Coolify/compose) phải boot được y hệt như không đặt biến, không phải sập cả
  // process vì `z.string().min(1)` từ chối chuỗi rỗng. `.env.example` để trống biến này đúng
  // theo hình dạng optional này (không đặt giá trị mẫu — một khoá giả dạng thật sẽ khiến MỌI câu
  // hỏi gọi Anthropic thất bại và vẫn tốn một trong 30 câu/ngày của học viên).
  ANTHROPIC_API_KEY: optionalNonBlank,
  // Mặc định `claude-sonnet-5` (DR §8 D5: rẻ hơn VÀ mạnh hơn `claude-sonnet-4-5`, áp cho cả `apps/bot`).
  // Optional CÓ CHỦ ĐÍCH — cho phép đổi model bằng env mà không redeploy code, cùng ý đồ
  // `LLM_MODEL` của `apps/bot/src/llm.ts`.
  ASSISTANT_LLM_MODEL: z.string().min(1).default("claude-sonnet-5"),
  ASSISTANT_GEMINI_BASE_URL: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.string().url("ASSISTANT_GEMINI_BASE_URL must be a valid URL").optional(),
  ),
  ASSISTANT_GEMINI_KEY: optionalNonBlank,
  ASSISTANT_GEMINI_MODEL: optionalNonBlank,
  ASSISTANT_GEMINI_DAILY_CAP: z.coerce.number().int().min(0).default(1000),
  ASSISTANT_GEMINI_COOLDOWN_S: z.coerce.number().int().min(0).default(300),
  ASSISTANT_QUESTION_DEADLINE_MS: z.coerce.number().int().min(20_000).default(55_000),
  ASSISTANT_GEMINI_TIMEOUT_MS: z.coerce.number().int().positive().default(35_000),

  // 🔴 DC-zalo-T1b §"Quyết định thiết kế" mục 4 — ký token hủy liên kết Zalo (không phiên đăng
  // nhập, `POST /v1/zalo-links/unlink-by-token`). Cùng ngưỡng tối thiểu `BETTER_AUTH_SECRET`
  // (>= 32 ký tự) — cả hai đều ký chữ ký xác thực người dùng cuối.
  ZALO_UNLINK_TOKEN_SECRET: z
    .string()
    .min(32, "ZALO_UNLINK_TOKEN_SECRET must be >= 32 characters"),

  // Origin CÔNG KHAI của `apps/web`, dùng để dựng link hủy liên kết Zalo trong email báo chính
  // chủ (`ZaloLinkService.emitLinkCreated`). TÁCH khỏi `BETTER_AUTH_URL` (origin của hnca-api,
  // dùng cho callback OAuth) dù hai giá trị có thể trùng nhau ở một số môi trường — mỗi biến phục
  // vụ một mục đích riêng, không tái dùng biến auth chỉ vì giá trị hiện tại giống nhau. Bắt buộc
  // (không optional): thiếu biến này thì KHÔNG dựng được link hủy hợp lệ — email báo chính chủ là
  // lớp bảo vệ DUY NHẤT của đường tự ghép (DR §4 mục 7), nên để app không boot còn hơn boot rồi
  // ghép mà không có đường gỡ.
  HNCA_WEB_BASE_URL: z.string().url("HNCA_WEB_BASE_URL must be a valid URL"),

  // 🔴 `.ai/DR-website-paid-orders.md` §4 — HMAC key the partner website signs paid orders with
  // (`POST /v1/integrations/website/orders`). Optional: unset or blank means the route answers 503
  // and accepts nothing; the process still boots. When set it must be >= 32 characters, the same
  // floor as the other signing secrets. `WebsiteOrderSignatureGuard` re-checks blank values because
  // `ConfigService.get` returns the raw `process.env` string when the validated value is undefined.
  WEBSITE_WEBHOOK_SECRET: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.string().min(32, "WEBSITE_WEBHOOK_SECRET must be >= 32 characters").optional(),
  ),

  // 🔴 `.ai/DC-zoom-buoc-1.md` QĐ2 — "Secret Token" của app Zoom, khoá HMAC-SHA256 cho
  // `POST /v1/zoom/webhook` (chữ ký sự kiện và `endpoint.url_validation`). Optional: vắng hoặc rỗng
  // ⇒ route trả 503 và không ghi gì; tiến trình vẫn boot. Sàn 16 ký tự (không phải 32 như các khoá tự
  // sinh): Zoom tự phát Secret Token dài 22 ký tự, đặt sàn 32 sẽ từ chối chính token Zoom cấp.
  // `ZoomWebhookSignatureGuard` kiểm lại giá trị rỗng vì `ConfigService.get` trả chuỗi `process.env`
  // thô khi giá trị đã validate là `undefined`.
  ZOOM_WEBHOOK_SECRET_TOKEN: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.string().min(16, "ZOOM_WEBHOOK_SECRET_TOKEN must be >= 16 characters").optional(),
  ),

  // 🔴 `.ai/DC-zoom-buoc-1.md` QĐ6/QĐ7 (T7) — Zoom cho API: S2S OAuth (lấy ZAK, đọc meeting), Meeting SDK
  // (ký chữ ký vào phòng) và host key dự phòng. Tất cả optional: thiếu bất kỳ biến nào route cần ⇒ 503,
  // tiến trình vẫn boot. Giá trị rỗng coi như vắng (`ConfigService.get` trả chuỗi `process.env` thô khi
  // giá trị đã validate là `undefined`, nên `ZoomHostService` kiểm lại).
  ZOOM_ACCOUNT_ID: optionalNonBlank,
  ZOOM_CLIENT_ID: optionalNonBlank,
  ZOOM_CLIENT_SECRET: optionalNonBlank,
  ZOOM_HOST_USER_ID: optionalNonBlank,
  ZOOM_SDK_KEY: optionalNonBlank,
  ZOOM_SDK_SECRET: optionalNonBlank,
  ZOOM_HOST_KEY: optionalNonBlank,

  // 🔴 `.ai/DC-zoom-buoc-1.md` T9 — token của dịch vụ `apps/stt` gọi `POST /v1/stt/jobs/*`
  // (`Authorization: Bearer`). Optional: vắng hoặc rỗng ⇒ bốn route đó trả 503 và không ghi gì; tiến trình
  // vẫn boot. `SttServiceTokenGuard` kiểm lại giá trị rỗng vì `ConfigService.get` trả chuỗi `process.env`
  // thô khi giá trị đã validate là `undefined`.
  STT_SERVICE_TOKEN: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.string().min(32, "STT_SERVICE_TOKEN must be >= 32 characters").optional(),
  ),
  // Bản chữ trả cho người xem khi cả hai bản (OpenAI, Gemini) đều có; bản này chưa có thì trả bản còn lại.
  STT_DISPLAY_PROVIDER: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.enum(["openai", "gemini"]).default("openai"),
  ),

  // GlitchTip (giao thức Sentry) — RULES §V9. Optional CÓ CHỦ ĐÍCH: vắng
  // mặt = không init, hnca-api chạy y hệt như trước, chỉ log một cảnh báo
  // lúc bootstrap. Cho phép code này lên `main` TRƯỚC khi dựng DSN thật
  // trên VPS, thay vì bắt hai việc phải cùng lúc.
  //
  // Tiền lệ đã trả giá (RULES §V9, ghi trong CLAUDE.md): `hnca-api` chạy
  // nhiều ngày, log sạch, status Running, mà hostname DB không resolve —
  // connect lazy nên không ném exception. Bài học ở đó là "GlitchTip có DSN
  // cũng im lặng, phải có health check chủ động"; vế còn lại vẫn đúng và
  // vẫn đang thiếu: health check chủ động KHÔNG cho stack trace của lỗi lẻ.
  // Hai thứ bổ sung nhau, không thay thế nhau.
  SENTRY_DSN: z.string().url("SENTRY_DSN must be a valid URL").optional(),
}).superRefine((config, context) => {
  const botSecrets = [config.BOT_SERVICE_SECRET, config.BOT_SERVICE_SECRET_PREVIOUS];
  const zaloSecrets = [config.ZALO_BOT_SERVICE_SECRET, config.ZALO_BOT_SERVICE_SECRET_PREVIOUS];

  if (botSecrets.some((secret) => secret !== undefined && zaloSecrets.includes(secret))) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["ZALO_BOT_SERVICE_SECRET"],
      message: "BOT_SERVICE_SECRET* and ZALO_BOT_SERVICE_SECRET* must be distinct.",
    });
  }
});

export type EnvConfig = z.infer<typeof envSchema>;

/**
 * Dùng làm `validate` cho @nestjs/config ConfigModule.forRoot().
 * Fail-fast: process không boot nếu env thiếu/sai — tốt hơn crash muộn
 * giữa lúc xử lý request thật.
 */
export function validateEnv(config: Record<string, unknown>): EnvConfig {
  const parsed = envSchema.safeParse(config);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join(".")}: ${i.message}`)
      .join("\n");
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  return parsed.data;
}
