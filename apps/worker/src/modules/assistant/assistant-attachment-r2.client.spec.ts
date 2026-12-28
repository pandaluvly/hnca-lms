import assert from "node:assert/strict";
import { test } from "node:test";
import { S3Client } from "@aws-sdk/client-s3";
import { createAssistantAttachmentObjectStore } from "./assistant-attachment-r2.client.js";

test("R2 attachment delete không dùng quiet response và không báo key lỗi là đã xoá", async () => {
  const originalSend = S3Client.prototype.send;
  const inputs: unknown[] = [];
  S3Client.prototype.send = (async (command: { input: unknown }) => {
    inputs.push(command.input);
    return { Errors: [{ Key: "tro-ly/1/a/failed.png" }] };
  }) as typeof S3Client.prototype.send;

  try {
    const store = createAssistantAttachmentObjectStore({
      R2_ACCOUNT_ID: "account",
      R2_ACCESS_KEY_ID: "key",
      R2_SECRET_ACCESS_KEY: "secret",
      R2_BUCKET: "bucket",
    });

    await assert.doesNotReject(async () => {
      assert.deepEqual(await store.deleteObjects(["tro-ly/1/a/failed.png"]), []);
    });
    assert.deepEqual(inputs, [
      {
        Bucket: "bucket",
        Delete: { Objects: [{ Key: "tro-ly/1/a/failed.png" }] },
      },
    ]);
  } finally {
    S3Client.prototype.send = originalSend;
  }
});

test("R2 attachment delete từ chối khoá zoom-recordings/ và không gọi mạng", async () => {
  const originalSend = S3Client.prototype.send;
  let calls = 0;
  S3Client.prototype.send = (async () => {
    calls += 1;
    return { Deleted: [] };
  }) as typeof S3Client.prototype.send;
  try {
    const store = createAssistantAttachmentObjectStore({ R2_ACCOUNT_ID: "account", R2_ACCESS_KEY_ID: "key", R2_SECRET_ACCESS_KEY: "secret", R2_BUCKET: "bucket" });
    await assert.rejects(store.deleteObjects(["tro-ly/1/a/ok.png", "zoom-recordings/1/2/abc/f.mp4"]), /zoom-recordings\//);
    assert.equal(calls, 0);
  } finally {
    S3Client.prototype.send = originalSend;
  }
});
