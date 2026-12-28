// Kho R2 của job cắt video: đọc chữ (VTT), ký URL đọc ngắn hạn (cho ffprobe đo độ dài mà không tải cả file), tải object về
// file tạm, đẩy file đã cắt lên khoá mới, HEAD kiểm kích thước. Không có hàm xoá: file gốc và bản cắt cũ giữ nguyên.

import { createReadStream, createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import type { Readable } from "node:stream";
import { GetObjectCommand, HeadObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

export interface VideoCatStore {
  headSize(key: string): Promise<number | null>;
  getText(key: string, maxBytes: number): Promise<string>;
  signedGetUrl(key: string, ttlSeconds: number): Promise<string>;
  downloadToFile(key: string, path: string, signal: AbortSignal): Promise<void>;
  uploadFile(key: string, path: string, options: { contentType: string; signal: AbortSignal }): Promise<void>;
}

export class StoreTooLargeError extends Error {
  constructor() {
    super("video cat store: object too large");
    this.name = "StoreTooLargeError";
  }
}

export function createVideoCatStore(client: S3Client, bucket: string, options: { partSizeBytes: number; queueSize: number }): VideoCatStore {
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

    async getText(key, maxBytes) {
      const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      if (result.ContentLength !== undefined && result.ContentLength > maxBytes) {
        (result.Body as Readable | undefined)?.destroy();
        throw new StoreTooLargeError();
      }
      const text = (await result.Body?.transformToString("utf-8")) ?? "";
      if (Buffer.byteLength(text, "utf8") > maxBytes) throw new StoreTooLargeError();
      return text;
    },

    signedGetUrl(key, ttlSeconds) {
      return getSignedUrl(client, new GetObjectCommand({ Bucket: bucket, Key: key }), { expiresIn: ttlSeconds });
    },

    async downloadToFile(key, path, signal) {
      const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }), { abortSignal: signal });
      if (!result.Body) throw new Error("video cat store: empty body");
      await pipeline(result.Body as Readable, createWriteStream(path), { signal });
    },

    async uploadFile(key, path, { contentType, signal }) {
      const body = createReadStream(path);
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
