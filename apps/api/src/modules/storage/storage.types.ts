/**
 * `StorageModule` — B10 chỉ dựng bề mặt TỐI THIỂU cần cho
 * `SubmissionsModule` (`POST /v1/assignments/:id/submissions` — SPEC-api
 * §14, §16.2 Atomic CAS Double-Attach Update). Phase 2 liệt "BTVN Upload
 * Intent" là scope của phase này (§20 Phase 2), KHÔNG phải kéo Phase sớm như
 * `CommercialModule` ở B9 — presigned-upload/complete-upload (tạo mới
 * `upload_intents`) vẫn CHƯA code (đó là route riêng, ngoài phạm vi B10; xem
 * docstring `StorageService`).
 */

/** Input cho `StorageService.attachUploadsToSubmission` — CAS Double-Attach, §16.2. */
export interface AttachUploadsToSubmissionInput {
  uploadIds: string[];
  userId: bigint;
  submissionId: bigint;
}

export interface AttachUploadsToSubmissionResult {
  attachedCount: number;
}

/**
 * Record đọc từ `upload_intents` để `SubmissionsModule` verify trước khi
 * nộp bài — đây là READ, không phải WRITE, nên `SubmissionsRepository` tự
 * query trực tiếp (§12 liệt `upload_intents` là Read-only Dependency tường
 * minh của `SubmissionsModule`, khác tình huống CONTRA-PENDING của B9 với
 * `cohort_sessions`/`lessons`). Type định nghĩa ở đây để `StorageModule` và
 * `SubmissionsModule` dùng chung shape, tránh lệch field.
 */
export interface UploadIntentForAttachRecord {
  id: bigint;
  uploadId: string;
  userId: bigint;
  assignmentId: bigint;
  fileName: string;
  expectedMime: string;
  expectedSizeBytes: bigint;
  storageKey: string;
  status: string;
  expiresAt: Date;
}

/**
 * MIME whitelist của file bài nộp, giá trị là đuôi file trong storage key. Web
 * (`POST /v1/me/assignments/:id/upload-intents`, `POST /v1/me/upload-links/upload-intents`) và bot
 * (API-BOT-09) cùng đi qua `StorageService.createUploadIntent`. Ảnh gồm JPG, WebP và HEIC/HEIF (ảnh chụp
 * từ iPhone); `apps/web/lib/submit-flow.ts::ALLOWED_UPLOAD_MIME_TYPES` mirror bảng này.
 */
export const UPLOAD_MIME_EXTENSION: Readonly<Record<string, string>> = {
  "application/pdf": "pdf",
  "application/zip": "zip",
  "application/json": "json",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/heif": "heif",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    "docx",
};

/** Ảnh trợ lý được sao chép thành bài nộp (`StorageService.createCopiedImageUploadIntent`) — đúng
 * ba định dạng ảnh trợ lý nhận (`assistant-attachments.ts`). Không mở rộng
 * `UPLOAD_MIME_EXTENSION` của đường tải lên web/bot. */
export const ASSISTANT_COPY_IMAGE_EXTENSION: Readonly<Record<string, string>> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

/** SPEC-api §14 dòng "Sinh S3/R2 Presigned PUT URL (15m TTL)" — cùng TTL cho cả route Web lẫn Bot (App Service chung). Đây LÀ hạn dùng thật của chữ ký R2 (và của field `expires_at` trả cho client) — KHÔNG phải hạn sống của row `upload_intents` (xem `UPLOAD_INTENT_DB_TTL_SECONDS`). */
export const PRESIGNED_UPLOAD_TTL_SECONDS = 15 * 60;

/**
 * SPEC-api §13.2 Response literal `max_size_bytes: 26214400` (25 MiB) — trần dung lượng upload,
 * dùng ở CẢ HAI nơi: `StorageService.createUploadIntent` (gate lúc xin vé, đã có từ B14) VÀ
 * `SubmissionsService.verifyUploadedFileOnStorage` (D21, gate HEAD lúc nộp — "≤ trần 25 MiB" là
 * một trong ba điều kiện xác nhận file). Export ở đây (thay vì để riêng một bản trong mỗi file) để
 * hai gate CHẮC CHẮN dùng CÙNG một con số, không lệch nếu trần đổi sau này.
 */
export const MAX_UPLOAD_SIZE_BYTES = 26214400;

/**
 * SPEC-bot.md §AUTH-07 "Presigned URL Replay Freshness": "Replay request
 * presigned-upload sau khi URL ban đầu hết hạn (nhưng intent < 2h) → Server
 * sinh URL mới hợp lệ cho cùng upload_id" — bug thật phát hiện qua
 * review_diff B14 round 3: DB row `expires_at` trước đó DÙNG CHUNG giá trị
 * 15m với chữ ký R2, khiến Worker cleanup (`idx_upload_intents_cleanup`) và
 * "cửa sổ còn refresh được" trùng làm một, trong khi AUTH-07 đòi hỏi 2 hạn
 * TÁCH BIỆT: chữ ký R2 ngắn (15m, refresh được nhiều lần) bên trong một
 * "intent" sống lâu hơn (2h). Không có migration nào thêm cột mới cho phần
 * này (không tự ý sửa DDL đã đóng băng) — dùng lại DUY NHẤT cột
 * `upload_intents.expires_at` sẵn có để biểu diễn hạn 2h (khớp đúng ngữ
 * nghĩa "khi nào intent thật sự chết, Worker mới được dọn" hơn 15m cũ).
 */
export const UPLOAD_INTENT_DB_TTL_SECONDS = 2 * 60 * 60;

/** Input cho `StorageService.createUploadIntent` — API-BOT-09, §14 API tương đương. */
export interface CreateUploadIntentInput {
  userId: bigint;
  assignmentId: bigint;
  cohortId: bigint;
  fileName: string;
  fileSizeBytes: number;
  mimeType: string;
}

export interface CreateUploadIntentResult {
  uploadId: string;
  /** Hạn dùng của CHỮ KÝ R2 (15m) — field trả cho client (`expires_at`), KHÔNG phải hạn DB row. */
  uploadUrl: string;
  expiresAt: Date;
  maxSizeBytes: number;
}

/**
 * Shape TỐI THIỂU của response API-BOT-09 (`RequestPresignedUploadResult`,
 * `bot-gateway.types.ts`) — định nghĩa lại (duck-typing) ở đây để
 * `IdempotencyPreReservationInterceptor` (common/) nhận diện structurally
 * mà KHÔNG cần import ngược từ `BotGatewayModule` (tránh vòng phụ thuộc
 * common -> modules/bot-gateway).
 */
export interface PresignedUploadReplayBody {
  upload_id: string;
  upload_url: string;
  expires_at: string;
  max_size_bytes: number;
}

/**
 * D21 — kết quả `R2Client.headObject` (HTTP HEAD, không tải nội dung file). `sizeBytes` đến từ
 * `Content-Length` (luôn có trên một HEAD 200 OK, R2 tự tính từ object thật — không phải giá trị
 * client tự khai). `contentType` là `null` khi R2 không trả header `Content-Type` cho object đó
 * (một số client PUT không set) — `SubmissionsService.verifyUploadedFileOnStorage` chỉ so khớp
 * `expectedMime` KHI field này khác `null` (DR-web-hoc-vien-v1 D21: "content-type khớp
 * expected_mime (nếu R2 trả)" — không coi "R2 không trả content-type" là một lý do từ chối).
 */
export interface HeadObjectResult {
  sizeBytes: number;
  contentType: string | null;
  /** ETag của phiên bản vừa HEAD (khi R2 trả) — dùng làm điều kiện If-Match cho lần đọc/chép sau. */
  etag?: string;
}

/**
 * Vé upload của một học viên chưa gắn vào bài nộp nào và còn hạn — đầu vào của tool MCP
 * `my_pending_uploads`. Cùng shape `UploadIntentForAttachRecord` của `SubmissionsModule` (kể cả
 * `cohortId`) để đi qua đúng bước xác nhận file trên R2 của đường nộp bài.
 */
export interface OpenUploadRecord {
  id: bigint;
  uploadId: string;
  userId: bigint;
  assignmentId: bigint;
  cohortId: bigint;
  fileName: string;
  expectedMime: string;
  expectedSizeBytes: bigint;
  storageKey: string;
  status: string;
  expiresAt: Date;
  createdAt: Date;
}
