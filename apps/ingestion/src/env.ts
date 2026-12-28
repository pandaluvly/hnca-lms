import "dotenv/config";
import { z } from "zod";

/**
 * Env config riêng của `apps/ingestion` — tiến trình offline độc lập với
 * `hnca-api` (`docs/spec/07. SPEC-rag.md` §2: "Ingestion Worker (offline), CLI/cron,
 * KHÔNG phải HTTP"). KHÔNG tái dùng `apps/api/src/common/config/env.schema.ts`
 * (app khác, không phải NestJS, không có `ConfigService`) — nhưng
 * `INGESTION_DATABASE_URL`/`R2_*`/`GEMINI_API_KEY`/`QDRANT_URL` PHẢI trỏ ĐÚNG
 * cùng hạ tầng thật với `apps/api` (cùng Postgres, cùng bucket R2, cùng
 * resource Qdrant) — 2 tiến trình khác nhau, cùng hạ tầng.
 * `INGESTION_DATABASE_URL` nối bằng role `hnca_ingestion_user` (quyền khai ở
 * migration 031: SELECT bảng giáo trình + tài liệu, UPDATE hai cột trạng thái
 * nạp), không dùng chung connection string với `apps/api`. (Đổi từ `LANCEDB_PATH`
 * 2026-08-22 — xem `TECHNICAL_NOTES.md`.)
 */
export const ingestionEnvSchema = z.object({
  INGESTION_DATABASE_URL: z
    .string()
    .min(1, "INGESTION_DATABASE_URL is required")
    .refine(
      (v) => v.startsWith("postgresql://") || v.startsWith("postgres://"),
      "INGESTION_DATABASE_URL must be a postgres connection string",
    ),
  R2_ACCESS_KEY_ID: z.string().min(1, "R2_ACCESS_KEY_ID is required"),
  R2_SECRET_ACCESS_KEY: z.string().min(1, "R2_SECRET_ACCESS_KEY is required"),
  R2_ENDPOINT: z
    .string()
    .url("R2_ENDPOINT must be a valid URL")
    .refine((v) => v.startsWith("https://"), "R2_ENDPOINT must use https://"),
  R2_BUCKET_NAME: z.string().min(1, "R2_BUCKET_NAME is required"),
  // Cùng key dùng ở `apps/api` (RagQueryService, taskType RETRIEVAL_QUERY) —
  // ingestion gọi CÙNG model `gemini-embedding-2` nhưng taskType
  // RETRIEVAL_DOCUMENT (bất đối xứng theo đúng khuyến nghị Gemini — xem
  // docstring `gemini-embedding.client.ts`).
  GEMINI_API_KEY: z.string().min(1, "GEMINI_API_KEY is required"),
  // Qdrant (đổi từ LANCEDB_PATH 2026-08-22, §13 Q6 SPEC-rag mở lại) — KHÔNG
  // default, PHẢI trỏ đúng resource Qdrant deploy qua Coolify.
  QDRANT_URL: z.string().url("QDRANT_URL must be a valid URL"),
  QDRANT_API_KEY: z.string().optional(),
  // `docs/spec/07. SPEC-rag.md` §13 Q2 ĐÃ QUYẾT 2026-08-22: Whisper API
  // (`whisper-1`), KHÔNG dùng PhoWhisper local. KHÔNG có giá trị mặc định —
  // fail-fast nếu thiếu, không âm thầm bỏ qua bước video.
  WHISPER_API_KEY: z.string().min(1, "WHISPER_API_KEY is required"),
  // Endpoint OpenAI-compatible cho Whisper — tách riêng khỏi hardcode để đổi
  // được nếu Panda dùng proxy/reseller (đã có tiền lệ reseller không tương
  // thích 100% ở `code_with_codex` — xem MCP server instructions "fleet").
  WHISPER_API_BASE_URL: z
    .string()
    .url()
    .default("https://api.openai.com/v1"),
  // Binary path — cho phép override khi triển khai trên máy không có sẵn
  // trong PATH chuẩn (vd container tối giản).
  YTDLP_BINARY: z.string().min(1).default("yt-dlp"),
  FFMPEG_BINARY: z.string().min(1).default("ffmpeg"),
  FFPROBE_BINARY: z.string().min(1).default("ffprobe"),
  // `soffice` (LibreOffice headless) — chuẩn hoá `template_file` về PDF theo
  // `docs/spec/07. SPEC-rag.md` §13 Q3 ĐÃ QUYẾT 2026-08-21.
  SOFFICE_BINARY: z.string().min(1).default("soffice"),
  // Thư mục scratch cho file audio/video tải tạm — dọn sau mỗi lesson ingest
  // xong, không giữ lại (tiết kiệm disk trên VPS).
  INGESTION_SCRATCH_DIR: z.string().min(1).default("./.data/ingestion-scratch"),
  // Tuỳ chọn: thư mục bài Markdown nạp thẳng vào kho Bé Thông. Mỗi lượt máy nạp đồng bộ các bài khớp
  // `^[A-Z][0-9]+[A-Z]?-.*\.md$` ở đây vào `lop_hoc.knowledge_documents` (nguon='repo'). Không đặt (hoặc để rỗng) ⇒
  // bỏ bước đồng bộ thư mục; bài của Bé Thông đến từ Thư viện và trang quản trị tài liệu.
  KHO_REPO_DIR: z.preprocess((value) => (value === "" ? undefined : value), z.string().min(1).optional()),
  // Chế độ chạy lặp (`run-loop.ts`): số giây nghỉ giữa hai lượt. CLI một lượt
  // (`run-ingestion.ts`) không dùng biến này.
  INGESTION_INTERVAL_SECONDS: z.coerce.number().int().positive().default(600),
  // Kuma push monitor (RULES §V9) cho `run-loop.ts`: đẩy `status=up` sau mỗi
  // lượt sạch. Trống ⇒ không đẩy. Chuỗi rỗng coi như không khai.
  KUMA_PUSH_URL: z.preprocess((v) => (v === "" ? undefined : v), z.string().url().optional()),
  // Cloudflare Access Service Token đứng trước Kuma — cùng cặp biến với
  // `apps/worker`. Chỉ gửi header khi có đủ cả hai.
  CF_ACCESS_CLIENT_ID: z.string().optional(),
  CF_ACCESS_CLIENT_SECRET: z.string().optional(),
});

export type IngestionEnvConfig = z.infer<typeof ingestionEnvSchema>;

let cached: IngestionEnvConfig | undefined;

/**
 * Fail-fast: process thoát ngay nếu env thiếu/sai, thay vì crash giữa lúc
 * ingest một lesson bất kỳ — cùng nguyên tắc `validateEnv` của `apps/api`.
 * Lazy + cached (không parse `process.env` mỗi lần gọi) — script này chạy
 * ngắn (1 lần quét rồi thoát), nhưng nhiều module import `env` ở top-level.
 */
export function loadIngestionEnv(): IngestionEnvConfig {
  if (cached) return cached;
  const parsed = ingestionEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join(".")}: ${i.message}`)
      .join("\n");
    // `console` cố ý ở đây: CLI đứng đơn, chưa có Logger framework riêng.
    // (Trước 2026-09-07 dòng này là `eslint-disable-next-line no-console` —
    // directive CHẾT vì config không bật `no-console`. Directive chết tạo cảm
    // giác đang có luật canh trong khi không có gì canh cả.)
    console.error(`Invalid ingestion environment configuration:\n${issues}`);
    process.exit(1);
  }
  cached = parsed.data;
  return cached;
}
