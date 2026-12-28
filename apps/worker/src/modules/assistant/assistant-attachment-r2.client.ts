import { DeleteObjectsCommand, S3Client } from "@aws-sdk/client-s3";
import { assertNoProtectedR2Keys } from "@hnca/shared";
import type { Env } from "../../config/env.js";

export interface AssistantAttachmentObjectStore {
  deleteObjects(keys: readonly string[]): Promise<string[]>;
}

export function createAssistantAttachmentObjectStore(
  env: Pick<Env, "R2_ACCOUNT_ID" | "R2_ACCESS_KEY_ID" | "R2_SECRET_ACCESS_KEY" | "R2_BUCKET">,
): AssistantAttachmentObjectStore {
  const client = new S3Client({
    region: "auto",
    endpoint: `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: env.R2_ACCESS_KEY_ID,
      secretAccessKey: env.R2_SECRET_ACCESS_KEY,
    },
  });

  return {
    async deleteObjects(keys: readonly string[]): Promise<string[]> {
      assertNoProtectedR2Keys(keys);
      if (keys.length === 0) return [];
      const result = await client.send(
        new DeleteObjectsCommand({
          Bucket: env.R2_BUCKET,
          Delete: { Objects: keys.map((Key) => ({ Key })) },
        }),
      );
      return (result.Deleted ?? []).flatMap((item) => (item.Key ? [item.Key] : []));
    },
  };
}
