// Kho R2 của job chép bản ghi: HEAD một khoá, và đẩy một luồng byte lên bằng multipart (không ghi đĩa, không đọc cả
// file vào RAM). Chỉ có HEAD và ghi — không có hàm xoá nào ở đây, theo nghiệm thu 14.

import { HeadObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import type { Readable } from "node:stream";
import type { Env } from "../../config/env.js";

export interface RecordingObjectStore {
  /** `ContentLength` của object, hoặc `null` nếu chưa có (HTTP 404). Lỗi khác ném nguyên vẹn. */
  headSize(key: string): Promise<number | null>;
  /** Đẩy `body` lên `key` bằng multipart. `signal` bị huỷ ⇒ huỷ lượt đẩy (bỏ các phần đã gửi) rồi ném lỗi. */
  upload(key: string, body: Readable, options: { contentType: string; signal: AbortSignal }): Promise<void>;
}

export interface RecordingStoreOptions {
  readonly partSizeBytes: number;
  readonly queueSize: number;
}

export function createRecordingS3Client(env: Pick<Env, "R2_ACCOUNT_ID" | "R2_ACCESS_KEY_ID" | "R2_SECRET_ACCESS_KEY">): S3Client {
  return new S3Client({
    region: "auto",
    endpoint: `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY },
    // R2 không đòi checksum phụ của SDK; để mặc định "khi được hỗ trợ" thì SDK thêm trailer checksum vào luồng.
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    requestHandler: { connectionTimeout: 10_000, requestTimeout: 120_000 },
  });
}

export function createRecordingObjectStore(client: S3Client, bucket: string, options: RecordingStoreOptions): RecordingObjectStore {
  return {
    async headSize(key) {
      try {
        const result = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
        return result.ContentLength ?? null;
      } catch (error) {
        const status = (error as { $metadata?: { httpStatusCode?: number } } | null)?.$metadata?.httpStatusCode;
        if (status === 404) return null;
        throw error;
      }
    },

    async upload(key, body, { contentType, signal }) {
      const upload = new Upload({
        client,
        params: { Bucket: bucket, Key: key, Body: body, ContentType: contentType },
        partSize: options.partSizeBytes,
        queueSize: options.queueSize,
        leavePartsOnError: false,
      });
      const onAbort = (): void => {
        body.destroy();
        void upload.abort();
      };
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
      try {
        await upload.done();
      } finally {
        signal.removeEventListener("abort", onAbort);
      }
    },
  };
}
