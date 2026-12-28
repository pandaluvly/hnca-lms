// Env schema — copy chính xác từ `docs/spec/05. SPEC-worker-v2.0.md` §13, cộng thêm
// `SENTRY_DSN` (deviation tường minh so với §13 gốc — xem
// `.ai/PLAN-worker-phase0.md` §0.2, quyết định Panda 2026-08-25 theo RULES §V9).
//
// `loadEnv()` KHÔNG tự gọi `process.exit()` VÀ KHÔNG tự chạy lúc import module
// (khác mô tả ban đầu ở plan — điều chỉnh khi code thật: auto-run ở top-level
// `import` sẽ throw đồng bộ giữa chừng ES module evaluation, không thể try/catch
// từ nơi import, khiến "main.ts kiểm soát exit code" không thực hiện được đúng
// nghĩa). Thay vào đó `main.ts` (bước 1 bootstrap, §3.1) tự gọi `loadEnv()`
// tường minh trong try/catch — vẫn đúng tinh thần "fail-fast NGAY khi bootstrap
// bắt đầu", chỉ khác cơ chế kỹ thuật. Mọi module khác (pool.ts, logger.ts, ...)
// nhận giá trị env cần thiết qua tham số, KHÔNG tự import singleton `env` —
// giữ chúng test được độc lập, không phụ thuộc `process.env` thật.

import "dotenv/config";
import { z } from "zod";

// `.env` điền sẵn khoá để trống (`ZOOM_ACCOUNT_ID=`) phải được hiểu là "chưa cấu hình", không phải lỗi.
function emptyToUndefined(value: unknown): unknown {
  return typeof value === "string" && value.trim() === "" ? undefined : value;
}

/** Bỏ khoảng trắng và dấu chấm; không phải số di động 10 chữ số thì coi như chưa đặt. */
function soHoTro(raw: unknown): string | undefined {
  const so = typeof raw === "string" ? raw.replace(/[\s.]/g, "") : "";
  return /^0\d{9}$/.test(so) ? so : undefined;
}

export const envSchema = z.object({
  DATABASE_URL: z.string().url(),
  DATABASE_POOL_MAX: z.coerce.number().default(10),
  DATABASE_STATEMENT_TIMEOUT_MS: z.coerce.number().default(30_000),

  REDIS_URL: z.string().url(), // dual-lane rate limiter (packages/telegram-gateway) — chưa dùng ở Phase 0, vẫn bắt buộc đúng §13

  TELEGRAM_BOT_TOKEN: z.string().min(1),
  TELEGRAM_STAFF_CHAT_ID: z.coerce.number(),
  TELEGRAM_TRIAGE_THREAD_ID: z.coerce.number().default(0),

  N8N_WEBHOOK_URL: z.string().url(),
  N8N_SHARED_SECRET: z.string().min(32),
  N8N_TIMEOUT_MS: z.coerce.number().default(3_000),

  R2_ACCOUNT_ID: z.string().min(1),
  R2_ACCESS_KEY_ID: z.string().min(1),
  R2_SECRET_ACCESS_KEY: z.string().min(1),
  R2_BUCKET: z.string().min(1),

  // Dấu vết bản build, KHÔNG phải cấu hình hành vi: `apps/worker/Dockerfile`
  // nhận qua `ARG SOURCE_COMMIT` rồi `ENV` nên nó được NUNG vào image, không
  // phải thứ đổi lúc chạy. Phơi ở `/healthz` để trả lời được câu "bản nào đang
  // chạy" bằng một lệnh `curl`, thay vì phải mở Coolify UI dò Deployments —
  // đúng khoảng trống đã cắn ngày 2026-09-09 (`SPEC-worker-release-session §2.1`
  // ghi rõ: đối chiếu revision chỉ có nghĩa khi tag truy được về source version).
  // Default `"unknown"` là CÓ CHỦ ĐÍCH: thiếu dấu vết build KHÔNG được làm
  // worker exit(1) — và `"unknown"` hiện ra ở `/healthz` chính là tín hiệu
  // "đường truyền commit đang đứt", to hơn nhiều so với im lặng.
  SOURCE_COMMIT: z.string().min(1).default("unknown"),

  WORKER_HEALTH_PORT: z.coerce.number().default(3002),
  SHUTDOWN_GRACE_MS: z.coerce.number().default(30_000),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),

  // Deviation so với §13 gốc — xem .ai/PLAN-worker-phase0.md §0.2.
  SENTRY_DSN: z.string().url().optional(),

  // T0 mail gateway — optional để worker vẫn boot trước khi Brevo secret được
  // cấu hình. Thiếu key hoặc sender được báo tại delivery row là
  // `config_missing`, không được lặng lẽ bỏ qua.
  // `HNCA_WEB_BASE_URL` tuỳ chọn khi không có `BREVO_API_KEY`; có key (gửi mail
  // bật) mà thiếu hoặc rỗng thì `superRefine` cuối schema chặn khởi động.
  BREVO_API_KEY: z.string().min(1).optional(),
  MAIL_FROM: z.string().email().optional(),
  MAIL_FROM_NAME: z.string().min(1).optional(),
  HNCA_WEB_BASE_URL: z.preprocess(emptyToUndefined, z.string().url().optional()),

  // Link chat 1-1 với Bé Thông (Zalo OA), in vào email vào học. BẮT BUỘC: thiếu ⇒ worker không khởi
  // động, vì email vào học không có nút nhắn bot thì học viên không liên kết được Zalo.
  ZALO_BOT_CHAT_URL: z
    .string()
    .regex(/^https:\/\/zalo\.me\/\d+$/, "phải là https://zalo.me/<id số của bot>"),
  // Ảnh QR nhắn Bé Thông (tuỳ chọn). Trống ⇒ email bỏ ảnh, vẫn giữ nút.
  ZALO_BOT_QR_URL: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.string().url().refine((value) => new URL(value).protocol === "https:", "phải là https").optional(),
  ),

  // Số Zalo hỗ trợ in ở cuối email vào học (tuỳ chọn). Trống hoặc sai dạng ⇒ email chỉ nêu địa chỉ email hỗ trợ:
  // một dòng chữ trong email không được phép chặn worker khởi động. Cùng cách đọc với `dinhDangHotline` của hai bot.
  SUPPORT_PHONE: z.preprocess(soHoTro, z.string().optional()),

  // Push-heartbeat (RULES §V9) — đóng gap ghi ở memory
  // `hnca-worker-monitoring-gap.md` (2026-08-27). Optional: vắng mặt =
  // "chưa có monitor", KHÔNG dựng interval vô ích (xem runtime/heartbeat.ts).
  KUMA_PUSH_URL: z.string().url().optional(),
  KUMA_HEARTBEAT_INTERVAL_MS: z.coerce.number().optional(),
  // Push monitor RIÊNG cho job quét lịch sử hội thoại (mỗi ngày một nhịp). Optional: vắng mặt = job vẫn
  // chạy nhưng "chưa có monitor" — bootstrap log cảnh báo một lần (RULES §V9).
  KUMA_ASSISTANT_PURGE_PUSH_URL: z.string().url().optional(),
  KUMA_ASSISTANT_ATTACHMENT_PURGE_PUSH_URL: z.string().url().optional(),
  // Push monitor RIÊNG cho job dọn link tải file bài nộp (mỗi giờ một nhịp). Vắng mặt ⇒ job vẫn chạy.
  KUMA_SUBMISSION_UPLOAD_LINK_CLEANUP_PUSH_URL: z.string().url().optional(),
  KUMA_COHORT_THANK_YOU_PUSH_URL: z.string().url().optional(),
  // Push monitor RIÊNG cho job áp webhook Zoom (mỗi 20 giây một nhịp). Vắng mặt ⇒ job vẫn chạy.
  KUMA_ZOOM_WEBHOOK_PUSH_URL: z.string().url().optional(),
  // Push monitor RIÊNG cho job đồng bộ meeting Zoom (mỗi phút một nhịp). Vắng mặt ⇒ job vẫn chạy.
  KUMA_ZOOM_MEETINGS_PUSH_URL: z.string().url().optional(),
  // Push monitor RIÊNG cho job đối soát registrant Zoom (mỗi phút một nhịp). Vắng mặt ⇒ job vẫn chạy.
  KUMA_ZOOM_REGISTRANTS_PUSH_URL: z.string().url().optional(),
  // Push monitor RIÊNG cho job chép bản ghi Zoom sang R2 (mỗi phút một nhịp; `down` khi còn file chép lỗi quá
  // 24 giờ). Vắng mặt ⇒ job vẫn chạy.
  KUMA_ZOOM_RECORDING_COPY_PUSH_URL: z.string().url().optional(),
  // Push monitor RIÊNG cho job đối soát điểm danh Zoom (mỗi phút một nhịp; `down` khi còn buổi đối soát lỗi quá
  // 1 giờ hoặc vừa chốt provisional). Vắng mặt ⇒ job vẫn chạy.
  KUMA_ZOOM_ATTENDANCE_PUSH_URL: z.string().url().optional(),
  // App Server-to-Server OAuth của Zoom + user host duy nhất. Thiếu BẤT KỲ biến nào ⇒ job đồng bộ
  // meeting, job đối soát registrant và job chép bản ghi KHÔNG chạy (log cảnh báo một lần lúc bootstrap); worker vẫn khởi
  // động bình thường.
  ZOOM_ACCOUNT_ID: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  ZOOM_CLIENT_ID: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  ZOOM_CLIENT_SECRET: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  ZOOM_HOST_USER_ID: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  // Cloudflare Access Service Token — cùng cặp biến đã dùng ở hnca-bot, vì
  // Kuma đứng sau `status.example.invalid` (Access).
  CF_ACCESS_CLIENT_ID: z.string().min(1).optional(),
  CF_ACCESS_CLIENT_SECRET: z.string().min(1).optional(),

  // Phase 2 — BẮT BUỘC, KHÔNG default (§0.4 PLAN-worker-phase2.md). Cổng
  // fail-fast chống fan-out backlog lịch sử `submission.reviewed`/
  // `escalation.answered` khi mở rộng claim allowlist lần đầu. `.datetime({
  // offset: true })` bắt buộc chuỗi ISO CÓ offset (vd "2026-08-26T00:00:00+07:00"
  // hoặc "...Z") — chặn lỗi z.coerce.date() hiểu nhầm chuỗi date-only
  // ("2026-08-26") thành UTC midnight, lệch 7h so với giờ VN nếu ai đó set
  // nhầm định dạng (N7, review round 4).
  NOTIFICATION_FANOUT_MIN_OCCURRED_AT: z
    .string()
    .datetime({ offset: true })
    .transform((s) => new Date(s)),

  // --- session_release (SPEC-worker-release-session.md §4) ---
  // CÓ default, KHÁC các biến kết nối ở trên: job này có mặc định an toàn, nên
  // thiếu biến KHÔNG được làm worker exit(1). Sai một biến ở đây làm buổi học
  // mở sớm/muộn; sai DATABASE_URL làm worker không chạy — hai mức khác nhau.
  //
  // ⚠️ KHÔNG có `RELEASE_LEAD_MINUTES` ở đây nữa — CÓ CHỦ ĐÍCH, đừng thêm lại.
  // Mốc mở buổi là HỢP ĐỒNG với UI (`SPEC-web-ui.md §4.2.1`) nên nó sống ở
  // `@hnca/shared` (`SESSION_RELEASE_LEAD_MINUTES`) để hai bên đọc cùng một
  // nguồn. Để nó là env thì prod override được một bên mà bên kia đã build
  // cứng ⇒ lệch âm thầm, không test nào đỏ — đúng nợ R-09 vừa đóng
  // (quyết định Panda 2026-09-09). `z.object` không strict nên biến thừa còn
  // sót trên Coolify bị bỏ qua, không làm bootstrap đỏ.

  // Chốt chặn quá khứ (§2.4). Worker ngưng vài ngày rồi sống lại mà không có
  // cái này sẽ mở HÀNG LOẠT buổi đã qua cùng lúc — lộ tên bài của toàn bộ
  // giáo trình còn lại, đúng thứ INV-RAG-001 sinh ra để chặn.
  RELEASE_GRACE_HOURS: z.coerce.number().int().positive().default(24),

  // Cờ tắt khẩn cấp. Tắt ⇒ cron KHÔNG đăng ký, và bootstrap log rõ một dòng —
  // không đăng ký rồi im lặng không làm gì (đèn xanh giả, RULES §V9).
  SESSION_RELEASE_ENABLED: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  // Cắt đầu/cuối video buổi học (`.ai/DR-cat-dau-cuoi-video-buoi-hoc.md`). `VIDEO_CAT_TU_MO=true`: mốc rõ thì tự cắt
  // và mở cho học viên; mặc định `false` = mọi buổi xin người duyệt. Thiếu `GEMINI_API_KEY` ⇒ không tìm mốc tự động,
  // mọi buổi vào hàng chờ duyệt (video vẫn giữ). `KUMA_VIDEO_CAT_PUSH_URL` vắng mặt ⇒ job vẫn chạy, log cảnh báo.
  VIDEO_CAT_TU_MO: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  VIDEO_CAT_AI_MODEL: z.preprocess(emptyToUndefined, z.string().regex(/^[A-Za-z0-9._-]{1,80}$/).default("gemini-3.6-flash")),
  GEMINI_API_KEY: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  KUMA_VIDEO_CAT_PUSH_URL: z.preprocess(emptyToUndefined, z.string().url().optional()),
}).superRefine((env, ctx) => {
  // Mọi mẫu thư dựng link tuyệt đối từ `HNCA_WEB_BASE_URL`; thiếu thì từng thư bị
  // `config_missing` lúc gửi, nên chặn ngay khi khởi động.
  if (env.BREVO_API_KEY !== undefined && env.HNCA_WEB_BASE_URL === undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["HNCA_WEB_BASE_URL"],
      message: "bắt buộc khi đã đặt BREVO_API_KEY (gửi mail bật)",
    });
  }
});

export type Env = z.infer<typeof envSchema>;

export function enrollmentEmailConfig(env: Env) {
  return { webBaseUrl: env.HNCA_WEB_BASE_URL, zaloBotChatUrl: env.ZALO_BOT_CHAT_URL, zaloBotQrUrl: env.ZALO_BOT_QR_URL, supportPhone: env.SUPPORT_PHONE };
}

export function mailGatewayConfig(env: Env) {
  return { apiKey: env.BREVO_API_KEY, from: env.MAIL_FROM, fromName: env.MAIL_FROM_NAME };
}

export class EnvValidationError extends Error {
  readonly issues: string[];

  constructor(issues: string[]) {
    super(`Thiếu hoặc sai biến môi trường: ${issues.join(", ")}`);
    this.name = "EnvValidationError";
    this.issues = issues;
  }
}

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`);
    throw new EnvValidationError(issues);
  }
  return result.data;
}
