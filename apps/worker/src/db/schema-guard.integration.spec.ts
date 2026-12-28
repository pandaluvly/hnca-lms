// Schema guard chạy ở bootstrap bằng chính connection của worker. `information_schema.columns` chỉ liệt cột mà role có
// một quyền nào đó trên cột đó, nên quyền theo cột của worker phải để mọi cột trong REQUIRED_COLUMNS hiện ra.

import assert from "node:assert/strict";
import { test } from "node:test";
import "dotenv/config";
import { Pool } from "pg";
import { checkSchemaGuard } from "./schema-guard.js";

test("dưới role hnca_worker_user thật: schema guard thấy đủ mọi cột bắt buộc", async (t) => {
  const workerUrl = process.env.TEST_HNCA_WORKER_USER_URL;
  if (!workerUrl) {
    t.skip("không có TEST_HNCA_WORKER_USER_URL");
    return;
  }
  const workerPool = new Pool({ connectionString: workerUrl });
  try {
    assert.deepEqual(await checkSchemaGuard(workerPool), { ok: true, missing: [] });
  } finally {
    await workerPool.end();
  }
});
