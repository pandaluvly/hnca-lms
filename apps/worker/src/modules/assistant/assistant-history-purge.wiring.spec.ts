// `main.ts` chạy cả bootstrap ngay khi nạp nên không import được trong test. Canh dây nối bằng cách
// đọc nguồn: job phải được khởi động và handle của nó phải nằm trong `cronHandles` (nơi liveness của
// heartbeat và SIGTERM đọc). Thiếu một trong hai là job chạy mà không ai canh, hoặc không dừng được.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const main = readFileSync(new URL("../../main.ts", import.meta.url), "utf8");

test("main.ts khởi động job quét lịch sử hội thoại với ASSISTANT_PURGE_JOB và đưa handle vào cronHandles", () => {
  assert.match(main, /cronHandles\.push\(\s*startAssistantHistoryPurge\(env,\s*ASSISTANT_PURGE_JOB,\s*pool,\s*logger\)\s*\)/);
});
