import {
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import type { IngestionEnvConfig } from "./env.js";

/** Kho ảnh bài đội trên R2: kiểm có chưa (HEAD) và ghi (PUT). */
export interface RepoImageStore {
  exists(key: string): Promise<boolean>;
  put(key: string, body: Buffer, contentType: string): Promise<void>;
}

/**
 * Client R2 ghi ảnh bài đội (`.ai/DC-thu-vien-pr2-viet-duyet.md` H18). Dùng cùng biến môi trường với `R2Downloader`;
 * khoá R2 của tiến trình nạp phải có quyền ghi bucket, nếu không `put` ném lỗi và bài có ảnh đó không được đồng bộ ở lượt này.
 */
export class R2ImageStore implements RepoImageStore {
  private readonly s3: S3Client;
  private readonly bucketName: string;

  constructor(
    env: Pick<
      IngestionEnvConfig,
      | "R2_ACCESS_KEY_ID"
      | "R2_SECRET_ACCESS_KEY"
      | "R2_ENDPOINT"
      | "R2_BUCKET_NAME"
    >,
  ) {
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

  async exists(key: string): Promise<boolean> {
    try {
      await this.s3.send(
        new HeadObjectCommand({ Bucket: this.bucketName, Key: key }),
      );
      return true;
    } catch (err) {
      const { name, $metadata } = err as {
        name?: string;
        $metadata?: { httpStatusCode?: number };
      };
      if (name === "NotFound" || $metadata?.httpStatusCode === 404)
        return false;
      throw err;
    }
  }

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    await this.s3.send(
      new PutObjectCommand({
        Bucket: this.bucketName,
        Key: key,
        Body: body,
        ContentType: contentType,
      }),
    );
  }
}
