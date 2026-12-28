import { randomUUID } from "node:crypto";
import { Injectable, Logger } from "@nestjs/common";
import type { PrismaTransactionClient } from "../../common/database/base.repository";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { R2Client } from "./r2.client";
import { StorageRepository } from "./storage.repository";
import {
  ASSISTANT_COPY_IMAGE_EXTENSION,
  MAX_UPLOAD_SIZE_BYTES,
  PRESIGNED_UPLOAD_TTL_SECONDS,
  UPLOAD_INTENT_DB_TTL_SECONDS,
  UPLOAD_MIME_EXTENSION,
  type AttachUploadsToSubmissionInput,
  type AttachUploadsToSubmissionResult,
  type CreateUploadIntentInput,
  type CreateUploadIntentResult,
  type HeadObjectResult,
  type OpenUploadRecord,
  type PresignedUploadReplayBody,
} from "./storage.types";

/**
 * Exported Application Facade của `StorageModule` (§3.2, §12: `Exported
 * Application Facades = StorageService`). B10 chỉ dựng 1 method — đúng phần
 * `SubmissionsModule` cần cho `POST /v1/assignments/:id/submissions` (§14,
 * §16.2). Presigned-upload/complete-upload (tạo `upload_intents` mới) chưa
 * code — ngoài scope B10, xem `.ai/CHECKPOINT-2026-08-20-phase2-b10.md`.
 *
 * `tx: PrismaTransactionClient` KHÔNG optional — cùng lý do
 * `CommercialService` (B9): buộc write của `StorageModule` LUÔN nằm chung
 * transaction với write của `SubmissionsModule` gọi nó (INSERT
 * `assignment_submissions` + CAS attach `upload_intents` phải atomic, §18
 * Row-Lock Matrix "Assignment Submit").
 */
@Injectable()
export class StorageService {
  private readonly logger = new Logger(StorageService.name);

  constructor(
    private readonly storageRepo: StorageRepository,
    private readonly r2Client: R2Client,
  ) {}

  /**
   * CAS attach TỪNG upload một (không phải bulk UPDATE) — đúng nguyên văn
   * predicate §16.2 (`WHERE upload_id = :upload_id AND ...`, theo từng
   * `upload_id`). Fail-fast: upload đầu tiên affected=0 sẽ throw ngay,
   * rollback toàn bộ transaction nghiệp vụ (kể cả INSERT
   * `assignment_submissions` đã chạy trước đó trong cùng `tx`) — không có
   * commit một phần.
   */
  async attachUploadsToSubmission(
    tx: PrismaTransactionClient,
    input: AttachUploadsToSubmissionInput,
  ): Promise<AttachUploadsToSubmissionResult> {
    let attachedCount = 0;
    for (const uploadId of input.uploadIds) {
      const affected = await this.storageRepo.attachOneCas(
        uploadId,
        input.userId,
        input.submissionId,
        { tx },
      );
      if (affected !== 1) {
        this.logger.warn(
          `attachUploadsToSubmission: CAS UPDATE affected 0 rows for uploadId=${uploadId} — already attached or state changed concurrently.`,
        );
        throw new HncaException({
          code: "ATTEMPT_ALREADY_ATTACHED",
          message: `Upload "${uploadId}" is not attachable (already attached, wrong owner, or not verified).`,
        });
      }
      attachedCount += 1;
    }
    return { attachedCount };
  }

  /**
   * B14 (API-BOT-09) — App Service literal SPEC-api §13.2. Enrollment check
   * (`403 NOT_ENROLLED`) là trách nhiệm của CALLER (`BotGatewayIngressService`,
   * qua `EnrollmentService.hasActiveEnrollment`) — `StorageModule` không có
   * quyền đọc `enrollments` trực tiếp (§12 Ownership Matrix: Read-only
   * Dependencies chỉ `assignments`, `cohorts`), cùng cách chia việc B13 giữa
   * `UsersService`/`EnrollmentService`.
   *
   * `storageKey` pattern `btvn/{cohortId}/{assignmentId}/{userId}/{uploadId}.
   * {ext}` — KHÔNG có "Taxonomy Key" nào được SPEC-web/SPEC-api định nghĩa cụ
   * thể (chỉ nhắc tên, SPEC-web §14 dòng "theo Taxonomy Key" không giải
   * thích thêm) — CONTRA-PENDING, tự chọn pattern hợp lý (scoped theo
   * cohort/assignment/user, tránh đoán được, có phần mở rộng để đọc tên file
   * gốc dễ hơn khi debug). `tx: PrismaTransactionClient` bắt buộc — cùng lý
   * do `attachUploadsToSubmission`: ghi `upload_intents` phải chung
   * transaction với Idempotency Phase 1/2 của route Bot Gateway gọi vào đây
   * (§18 Row-Lock Matrix áp dụng đồng nhất cho mọi write `StorageModule`).
   */
  async createUploadIntent(
    tx: PrismaTransactionClient,
    input: CreateUploadIntentInput,
  ): Promise<CreateUploadIntentResult> {
    // Bug thật phát hiện qua review_diff B14 round 2 — xem docstring
    // `StorageRepository.isAssignmentInCohortCurriculum`. §13.2 API-BOT-09
    // Errors chỉ đóng băng đúng 3 code (`INVALID_MIME_TYPE`,
    // `FILE_SIZE_EXCEEDS_LIMIT`, `NOT_ENROLLED`) — KHÔNG có code riêng cho
    // "assignment sai cohort". Tái dùng `NOT_ENROLLED` (actor không có
    // enrollment HỢP LỆ cho ĐÚNG assignment này qua cohort đã khai) — cùng
    // nguyên tắc tái dùng code có sẵn thay vì tự đặt code mới (B7-B9).
    const inCohort = await this.storageRepo.isAssignmentInCohortCurriculum(
      input.assignmentId,
      input.cohortId,
      { tx },
    );
    if (!inCohort) {
      throw new HncaException({
        code: "NOT_ENROLLED",
        message: "Assignment does not belong to this cohort's curriculum.",
      });
    }

    const extension = UPLOAD_MIME_EXTENSION[input.mimeType];
    if (!extension) {
      throw new HncaException({
        code: "INVALID_MIME_TYPE",
        message: `MIME type "${input.mimeType}" is not allowed.`,
      });
    }

    // Defense-in-depth — Request DTO Zod đã đóng băng `.max(26214400)` literal
    // (SPEC-api §13.2), nên nhánh này thực tế hiếm khi tới được qua HTTP
    // (ZodValidationPipe chặn trước, throw `VALIDATION_FAILED` chung). Giữ
    // check này vì Errors list §13.2 vẫn liệt kê `FILE_SIZE_EXCEEDS_LIMIT`
    // tường minh cho route — không xoá literal đã đóng băng dù có vẻ thừa.
    if (input.fileSizeBytes > MAX_UPLOAD_SIZE_BYTES) {
      throw new HncaException({
        code: "FILE_SIZE_EXCEEDS_LIMIT",
        message: `File size ${input.fileSizeBytes} exceeds limit ${MAX_UPLOAD_SIZE_BYTES}.`,
      });
    }

    const uploadId = randomUUID();
    const storageKey = `btvn/${input.cohortId}/${input.assignmentId}/${input.userId}/${uploadId}.${extension}`;
    // 2 hạn TÁCH BIỆT (SPEC-bot §AUTH-07, xem docstring
    // `UPLOAD_INTENT_DB_TTL_SECONDS`): `presignedUrlExpiresAt` (15m) là hạn
    // CHỮ KÝ R2 thật, trả cho client qua field `expires_at`; `dbExpiresAt`
    // (2h) là hạn SỐNG của row `upload_intents`, ghi DB — cho phép
    // `IdempotencyPreReservationInterceptor` ký lại URL mới khi replay sau
    // khi chữ ký cũ hết hạn nhưng intent còn trong 2h.
    const presignedUrlExpiresAt = new Date(
      Date.now() + PRESIGNED_UPLOAD_TTL_SECONDS * 1000,
    );
    const dbExpiresAt = new Date(Date.now() + UPLOAD_INTENT_DB_TTL_SECONDS * 1000);

    const uploadUrl = await this.r2Client.createPresignedPutUrl({
      storageKey,
      contentType: input.mimeType,
      expiresInSeconds: PRESIGNED_UPLOAD_TTL_SECONDS,
    });

    await this.storageRepo.createUploadIntent(
      uploadId,
      storageKey,
      input,
      dbExpiresAt,
      { tx },
    );

    return {
      uploadId,
      uploadUrl,
      expiresAt: presignedUrlExpiresAt,
      maxSizeBytes: MAX_UPLOAD_SIZE_BYTES,
    };
  }

  /**
   * SPEC-bot.md §AUTH-07 — gọi TỪ `IdempotencyPreReservationInterceptor`
   * khi Phase 1 phát hiện "replay" (cùng Idempotency-Key + request hash đã
   * `completed`) VÀ response cached "trông giống" response API-BOT-09 (duck
   * type `PresignedUploadReplayBody`) VÀ `expires_at` cached đã qua. Đọc
   * thuần, KHÔNG mở transaction, KHÔNG đụng `idempotency_records` (đây là
   * refresh chữ ký, không phải business write mới — `upload_id`/DB row giữ
   * nguyên, chỉ ký lại URL).
   *
   * Trả `null` khi KHÔNG áp dụng được (không đúng shape, intent không tồn
   * tại, đã qua trạng thái `pending`, hoặc đã vượt hạn 2h) — caller (guard
   * generic) fallback về hành vi replay cũ (trả nguyên response cached),
   * đúng tinh thần "AUTH-07 không nói rõ hành vi ngoài cửa sổ 2h" — không tự
   * suy diễn thêm.
   */
  async refreshPresignedReplayIfStale(
    cachedBody: unknown,
  ): Promise<PresignedUploadReplayBody | null> {
    if (!this.isPresignedUploadReplayBody(cachedBody)) return null;

    const cachedExpiresAt = new Date(cachedBody.expires_at);
    if (Number.isNaN(cachedExpiresAt.getTime()) || cachedExpiresAt > new Date()) {
      // Chữ ký cũ vẫn còn hạn (hoặc field không parse được) — không cần
      // refresh, để caller dùng nguyên cached body.
      return null;
    }

    const intent = await this.storageRepo.findUploadIntentForReplay(
      cachedBody.upload_id,
    );
    if (!intent || intent.status !== "pending" || intent.expiresAt <= new Date()) {
      return null;
    }

    const freshUrl = await this.r2Client.createPresignedPutUrl({
      storageKey: intent.storageKey,
      contentType: intent.expectedMime,
      expiresInSeconds: PRESIGNED_UPLOAD_TTL_SECONDS,
    });

    return {
      upload_id: cachedBody.upload_id,
      upload_url: freshUrl,
      expires_at: new Date(Date.now() + PRESIGNED_UPLOAD_TTL_SECONDS * 1000).toISOString(),
      max_size_bytes: cachedBody.max_size_bytes,
    };
  }

  /**
   * Vé upload cho một ảnh sẽ được SAO CHÉP phía server từ tệp đính kèm của trợ lý
   * (`.ai/DC-nop-bai-qua-zalo.md` §2 A2) — không ký URL PUT nào vì không có client tải lên. Cùng
   * pattern key và cùng kiểm "assignment thuộc curriculum của cohort" như `createUploadIntent`;
   * chỉ nhận ảnh trong `ASSISTANT_COPY_IMAGE_EXTENSION`. Caller sao chép object sang `storageKey`
   * trả về (`copyObject`) rồi nộp bằng đúng `uploadId` này qua đường nộp chung.
   */
  async createCopiedImageUploadIntent(
    tx: PrismaTransactionClient,
    input: CreateUploadIntentInput,
  ): Promise<{ uploadId: string; storageKey: string }> {
    const inCohort = await this.storageRepo.isAssignmentInCohortCurriculum(input.assignmentId, input.cohortId, { tx });
    if (!inCohort) {
      throw new HncaException({ code: "NOT_ENROLLED", message: "Assignment does not belong to this cohort's curriculum." });
    }
    const extension = ASSISTANT_COPY_IMAGE_EXTENSION[input.mimeType];
    if (!extension) {
      throw new HncaException({ code: "INVALID_MIME_TYPE", message: `MIME type "${input.mimeType}" is not allowed.` });
    }
    if (input.fileSizeBytes > MAX_UPLOAD_SIZE_BYTES) {
      throw new HncaException({
        code: "FILE_SIZE_EXCEEDS_LIMIT",
        message: `File size ${input.fileSizeBytes} exceeds limit ${MAX_UPLOAD_SIZE_BYTES}.`,
      });
    }
    const uploadId = randomUUID();
    const storageKey = `btvn/${input.cohortId}/${input.assignmentId}/${input.userId}/${uploadId}.${extension}`;
    const dbExpiresAt = new Date(Date.now() + UPLOAD_INTENT_DB_TTL_SECONDS * 1000);
    await this.storageRepo.createUploadIntent(uploadId, storageKey, input, dbExpiresAt, { tx });
    return { uploadId, storageKey };
  }

  /** Vé upload của học viên còn gắn được vào bài nộp — `StorageRepository.findOpenUploadsForUser`. */
  async listOpenUploadsForUser(
    userId: bigint,
    assignmentId: bigint | null,
    limit: number,
  ): Promise<OpenUploadRecord[]> {
    return this.storageRepo.findOpenUploadsForUser(userId, assignmentId, new Date(), limit);
  }

  /** Sao chép object R2 trong cùng bucket — gọi NGOÀI transaction ghi, như `headObject`. */
  async copyObject(sourceKey: string, destinationKey: string): Promise<void> {
    await this.r2Client.copyObject(sourceKey, destinationKey);
  }

  /**
   * D21 (`.ai/DR-web-hoc-vien-v1.md` §8, Plan G task 3) — Facade THUẦN cho `R2Client.headObject`
   * (§3.2, cùng lý do `SubmissionsService` không tự `new S3Client` — mọi lời gọi R2 đi qua
   * `StorageModule`). Không nhận `tx`: đây là READ mạng thuần, không ghi gì, và chính vì KHÔNG có
   * write nào nên gọi được TRƯỚC khi caller mở transaction ghi (D21: "không giữ khoá dòng trong
   * lúc chờ mạng") — cùng nguyên tắc `signDownloadUrl` ngay dưới đây.
   */
  async headObject(storageKey: string): Promise<HeadObjectResult | null> {
    return this.r2Client.headObject(storageKey);
  }

  /** Facade cho `R2Client.getObjectRange` — đọc một đoạn byte, có điều kiện ETag. */
  async readObjectRange(
    storageKey: string,
    range: { start: number; end: number } | { suffix: number },
    ifMatch?: string,
  ): Promise<Uint8Array | null> {
    return this.r2Client.getObjectRange(storageKey, range, ifMatch);
  }

  /** Facade cho `R2Client.copyObject` — chép đúng phiên bản có ETag `ifMatch`. */
  async copyObjectIfMatch(sourceKey: string, destinationKey: string, ifMatch: string): Promise<true | null> {
    return this.r2Client.copyObjectIfMatch(sourceKey, destinationKey, ifMatch);
  }

  /** Facade cho `R2Client.createPresignedPutUrl` với TTL chuẩn của route upload. */
  async signUploadUrl(
    storageKey: string,
    contentType: string,
    expiresInSeconds: number = PRESIGNED_UPLOAD_TTL_SECONDS,
  ): Promise<{ url: string; expiresAt: Date }> {
    const url = await this.r2Client.createPresignedPutUrl({ storageKey, contentType, expiresInSeconds });
    return { url, expiresAt: new Date(Date.now() + expiresInSeconds * 1000) };
  }

  /** Xoá object R2 theo key; trả các key đã xoá được. */
  async deleteObjects(keys: readonly string[]): Promise<string[]> {
    return this.r2Client.deleteObjects(keys);
  }

  async signDownloadUrl(
    storageKey: string,
    expiresInSeconds: number,
    response?: { contentType: string; contentDisposition: string },
  ): Promise<string> {
    if (expiresInSeconds < 1 || expiresInSeconds > 900) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Presigned download TTL must be between 1 and 900 seconds.",
      });
    }
    if (response) {
      return this.r2Client.createPresignedGetUrl({
        storageKey,
        expiresInSeconds,
        responseContentType: response.contentType,
        responseContentDisposition: response.contentDisposition,
      });
    }
    return this.r2Client.createPresignedGetUrl({ storageKey, expiresInSeconds });
  }

  private isPresignedUploadReplayBody(
    body: unknown,
  ): body is PresignedUploadReplayBody {
    if (typeof body !== "object" || body === null) return false;
    const b = body as Record<string, unknown>;
    return (
      typeof b.upload_id === "string" &&
      typeof b.upload_url === "string" &&
      typeof b.expires_at === "string" &&
      typeof b.max_size_bytes === "number"
    );
  }
}
