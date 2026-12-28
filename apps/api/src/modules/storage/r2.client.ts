import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  CopyObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { assertNoProtectedR2Keys } from "@hnca/shared";
import type { EnvConfig } from "../../common/config/env.schema";
import type { HeadObjectResult } from "./storage.types";

export const R2_CONNECTION_TIMEOUT_MS = 2_000;
export const R2_REQUEST_TIMEOUT_MS = 5_000;
export const R2_MAX_ATTEMPTS = 2;

/** Object trên R2 đã đổi so với ETag được yêu cầu (HTTP 412). */
export class R2PreconditionFailedError extends Error {
  constructor() {
    super("R2_PRECONDITION_FAILED");
    this.name = "R2PreconditionFailedError";
  }
}

/**
 * Client S3-compatible cho Cloudflare R2 — B14 (API-BOT-09, App Service
 * `StorageService.createUploadIntent`). `region: "auto"` là giá trị R2 yêu
 * cầu (không phải AWS region thật). Credentials/endpoint đọc qua
 * `ConfigService` (Zod env schema, §10.3 chỉ freeze tên
 * `R2_ACCESS_KEY_ID`/`R2_SECRET_ACCESS_KEY` — `R2_ENDPOINT`/`R2_BUCKET_NAME`
 * tự đặt tên, xem docstring `env.schema.ts`).
 *
 * Wrapper MỎNG có chủ đích: B14 dùng `createPresignedPutUrl`; B16 bổ sung
 * `createPresignedGetUrl` cho API-BOT-21 qua
 * `StorageService.signDownloadUrl` (§13/§14b.3), TTL do caller giới hạn.
 */
@Injectable()
export class R2Client {
  private readonly s3: S3Client;
  private readonly bucketName: string;

  /**
   * D23 (`.ai/DR-web-hoc-vien-v1.md` §8, `.ai/PLAN-web-hoc-vien-G.md` task 4) — trần thời gian
   * cho các lệnh R2 từ client này (kết nối 2s, request 5s, tối đa 2 lần thử). Cấu hình ở tầng
   * client (`requestHandler`/`maxAttempts` của
   * `@aws-sdk/client-s3`, KHÔNG thêm dependency) — an toàn cho `createPresignedPutUrl`/
   * `createPresignedGetUrl` vì hai hàm đó CHỈ ký URL cục bộ (`getSignedUrl`), không bao giờ gọi
   * `s3.send()`.
   */
  constructor(configService: ConfigService<EnvConfig, true>) {
    this.bucketName = configService.get("R2_BUCKET_NAME", { infer: true });
    this.s3 = new S3Client({
      region: "auto",
      endpoint: configService.get("R2_ENDPOINT", { infer: true }),
      credentials: {
        accessKeyId: configService.get("R2_ACCESS_KEY_ID", { infer: true }),
        secretAccessKey: configService.get("R2_SECRET_ACCESS_KEY", {
          infer: true,
        }),
      },
      requestHandler: {
        connectionTimeout: R2_CONNECTION_TIMEOUT_MS,
        requestTimeout: R2_REQUEST_TIMEOUT_MS,
      },
      maxAttempts: R2_MAX_ATTEMPTS,
    });
  }

  /**
   * TTL mặc định gọi bằng số giây cụ thể ở caller — KHÔNG hardcode ở đây,
   * để `StorageService` quyết theo đúng convention đã freeze ở SPEC-api
   * §14b.3/§14 (15 phút, cùng TTL Web presigned-upload/GET).
   */
  async createPresignedPutUrl(input: {
    storageKey: string;
    contentType: string;
    expiresInSeconds: number;
  }): Promise<string> {
    const command = new PutObjectCommand({
      Bucket: this.bucketName,
      Key: input.storageKey,
      ContentType: input.contentType,
    });
    return getSignedUrl(this.s3, command, {
      expiresIn: input.expiresInSeconds,
    });
  }

  /**
   * `responseContentType`/`responseContentDisposition` (tuỳ chọn) được ký vào URL — R2 trả đúng hai
   * header đó bất kể metadata của object, nên trình duyệt không tự render nội dung lạ.
   */
  async createPresignedGetUrl(input: {
    storageKey: string;
    expiresInSeconds: number;
    responseContentType?: string;
    responseContentDisposition?: string;
  }): Promise<string> {
    const command = new GetObjectCommand({
      Bucket: this.bucketName,
      Key: input.storageKey,
      ...(input.responseContentType ? { ResponseContentType: input.responseContentType } : {}),
      ...(input.responseContentDisposition ? { ResponseContentDisposition: input.responseContentDisposition } : {}),
    });
    return getSignedUrl(this.s3, command, { expiresIn: input.expiresInSeconds });
  }

  async putObject(key: string, bytes: Uint8Array, contentType: string): Promise<void> {
    await this.s3.send(
      new PutObjectCommand({ Bucket: this.bucketName, Key: key, Body: bytes, ContentType: contentType }),
    );
  }

  /** Sao chép object trong cùng bucket; metadata (kể cả `Content-Type`) đi theo object nguồn. */
  async copyObject(sourceKey: string, destinationKey: string): Promise<void> {
    await this.s3.send(
      new CopyObjectCommand({
        Bucket: this.bucketName,
        CopySource: `${this.bucketName}/${encodeURIComponent(sourceKey)}`,
        Key: destinationKey,
      }),
    );
  }

  async getObject(key: string): Promise<Uint8Array> {
    const result = await this.s3.send(new GetObjectCommand({ Bucket: this.bucketName, Key: key }));
    if (!result.Body) throw new Error("R2_GET_OBJECT_BODY_MISSING");
    return result.Body.transformToByteArray();
  }

  /** Cả object như `getObject`; object không tồn tại ⇒ `null`, lỗi khác ném nguyên vẹn. */
  async getObjectOrNull(key: string): Promise<Uint8Array | null> {
    try {
      return await this.getObject(key);
    } catch (err) {
      if (this.isMissingObjectError(err) || (err as { name?: string })?.name === "NoSuchKey") return null;
      throw err;
    }
  }

  /**
   * Đọc một đoạn byte của object (HTTP Range). `range` là `{ start, end }` (end tính cả) hoặc
   * `{ suffix }` (n byte cuối). `ifMatch` (ETag) buộc R2 trả đúng phiên bản đã HEAD; object đã bị
   * ghi đè ⇒ ném `R2PreconditionFailedError`. Object không tồn tại ⇒ `null`; lỗi khác ném nguyên vẹn.
   */
  async getObjectRange(
    key: string,
    range: { start: number; end: number } | { suffix: number },
    ifMatch?: string,
  ): Promise<Uint8Array | null> {
    const header = "suffix" in range ? `bytes=-${range.suffix}` : `bytes=${range.start}-${range.end}`;
    try {
      const result = await this.s3.send(
        new GetObjectCommand({ Bucket: this.bucketName, Key: key, Range: header, ...(ifMatch ? { IfMatch: ifMatch } : {}) }),
      );
      if (!result.Body) return new Uint8Array();
      return await result.Body.transformToByteArray();
    } catch (err) {
      if (this.isPreconditionFailed(err)) throw new R2PreconditionFailedError();
      if (this.isMissingObjectError(err) || (err as { name?: string })?.name === "NoSuchKey") return null;
      throw err;
    }
  }

  /** `maxBytes` byte đầu của object; xem `getObjectRange`. */
  async getObjectPrefix(key: string, maxBytes: number, ifMatch?: string): Promise<Uint8Array | null> {
    const bytes = await this.getObjectRange(key, { start: 0, end: maxBytes - 1 }, ifMatch);
    return bytes === null ? null : bytes.subarray(0, maxBytes);
  }

  /**
   * Sao chép object trong cùng bucket. `ifMatch` (ETag nguồn) bảo đảm chép đúng phiên bản đã kiểm;
   * nguồn đã đổi ⇒ `R2PreconditionFailedError`, nguồn mất ⇒ `null`.
   */
  async copyObjectIfMatch(sourceKey: string, destinationKey: string, ifMatch: string): Promise<true | null> {
    try {
      await this.s3.send(
        new CopyObjectCommand({
          Bucket: this.bucketName,
          Key: destinationKey,
          CopySource: `${this.bucketName}/${sourceKey.split("/").map(encodeURIComponent).join("/")}`,
          CopySourceIfMatch: ifMatch,
        }),
      );
      return true;
    } catch (err) {
      if (this.isPreconditionFailed(err)) throw new R2PreconditionFailedError();
      if (this.isMissingObjectError(err) || (err as { name?: string })?.name === "NoSuchKey") return null;
      throw err;
    }
  }

  private isPreconditionFailed(err: unknown): boolean {
    if (typeof err !== "object" || err === null) return false;
    const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
    return e.$metadata?.httpStatusCode === 412 || e.name === "PreconditionFailed";
  }

  /** Trả đúng các key R2 đã xác nhận xoá; caller giữ metadata của phần lỗi để thử lại sau. */
  async deleteObjects(keys: readonly string[]): Promise<string[]> {
    assertNoProtectedR2Keys(keys);
    if (keys.length === 0) return [];
    const result = await this.s3.send(
      new DeleteObjectsCommand({
        Bucket: this.bucketName,
        Delete: { Objects: keys.map((Key) => ({ Key })) },
      }),
    );
    return (result.Deleted ?? []).flatMap((item) => (item.Key ? [item.Key] : []));
  }

  async deleteAssistantAttachmentObjects(keys: readonly string[]): Promise<string[]> {
    return this.deleteObjects(keys);
  }

  /**
   * D21 (`.ai/DR-web-hoc-vien-v1.md` §8, `.ai/PLAN-web-hoc-vien-G.md` task 3) — xác nhận file THẬT
   * có trên R2 lúc nộp bài (sửa giả định sai của D5: submission service chờ vé chuyển
   * `pending -> verified`, nhưng không có code nào từng làm việc đó). `HeadObjectCommand` — HTTP
   * HEAD, KHÔNG tải nội dung file.
   *
   * Trả `null` khi object không tồn tại (S3/R2 báo 404 cho HEAD — theo tài liệu AWS SDK v3,
   * `HeadObjectCommand` KHÔNG có exception class riêng cho case này như `GetObjectCommand`/
   * `NoSuchKey`, chỉ có `$metadata.httpStatusCode` chung; check theo status code, KHÔNG theo
   * `err.name` — không tin cậy giữa các phiên bản SDK/endpoint R2). MỌI lỗi khác (mạng, timeout,
   * 5xx của chính R2) ném NGUYÊN VẸN lên caller — `SubmissionsService` phân biệt "thiếu object"
   * (từ chối lượt nộp) với "R2 không với tới được" (lỗi tạm thời, vé giữ nguyên), xem docstring
   * `SubmissionsService.verifyUploadedFileOnStorage`.
   *
   * D23 — hết giờ (timeout kết nối/request, xem trần ở constructor) ném lỗi `TimeoutError` của
   * `@smithy/node-http-handler` (`name: "TimeoutError"`, KHÔNG có `$metadata.httpStatusCode`) —
   * `isMissingObjectError` (dưới) KHÔNG khớp case này (không phải 404, không phải `NotFound`),
   * nên timeout đi đúng nhánh "lỗi tạm thời", không bị coi nhầm thành "thiếu object".
   */
  async headObject(storageKey: string): Promise<HeadObjectResult | null> {
    try {
      const result = await this.s3.send(
        new HeadObjectCommand({ Bucket: this.bucketName, Key: storageKey }),
      );
      return {
        sizeBytes: result.ContentLength ?? 0,
        contentType: result.ContentType ?? null,
        ...(result.ETag ? { etag: result.ETag } : {}),
      };
    } catch (err) {
      if (this.isMissingObjectError(err)) return null;
      throw err;
    }
  }

  private isMissingObjectError(err: unknown): boolean {
    if (typeof err !== "object" || err === null) return false;
    const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
    return e.$metadata?.httpStatusCode === 404 || e.name === "NotFound";
  }
}
