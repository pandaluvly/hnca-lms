import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type { IngestionEnvConfig } from "./env.js";

/**
 * Tải NỘI DUNG THẬT (bytes) của `lesson_resources.storage_key` từ R2 — khác
 * `apps/api/src/modules/storage/r2.client.ts` (chỉ ký presigned URL, KHÔNG
 * bao giờ tự tải bytes vì đó là app phục vụ HTTP client). Ingestion là tiến
 * trình offline, cần đọc bytes thật để extract text/audio.
 *
 * `region: "auto"` — giá trị R2 yêu cầu (không phải AWS region thật), giống
 * `apps/api`.
 */
export class R2Downloader {
  private readonly s3: S3Client;
  private readonly bucketName: string;

  constructor(env: Pick<IngestionEnvConfig, "R2_ACCESS_KEY_ID" | "R2_SECRET_ACCESS_KEY" | "R2_ENDPOINT" | "R2_BUCKET_NAME">) {
    this.bucketName = env.R2_BUCKET_NAME;
    this.s3 = new S3Client({
      region: "auto",
      endpoint: env.R2_ENDPOINT,
      credentials: {
        accessKeyId: env.R2_ACCESS_KEY_ID,
        secretAccessKey: env.R2_SECRET_ACCESS_KEY,
      },
    });
  }

  async downloadBuffer(storageKey: string): Promise<Buffer> {
    const command = new GetObjectCommand({ Bucket: this.bucketName, Key: storageKey });
    const response = await this.s3.send(command);
    if (!response.Body) {
      throw new Error(`R2Downloader: empty body for storageKey="${storageKey}"`);
    }
    // `Body` là `SdkStream<Readable>` (Node runtime) — SDK v3 mixin cấp sẵn
    // `transformToByteArray()`, tránh tự viết stream-to-buffer thủ công.
    const bytes = await response.Body.transformToByteArray();
    return Buffer.from(bytes);
  }
}
