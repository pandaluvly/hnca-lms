import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

test("bootstrap production khởi động cron cảm ơn sau khoá", async () => {
  const source = await readFile(new URL("../../main.ts", import.meta.url), "utf8");
  assert.match(source, /import \{ startThankYou \} from "\.\/modules\/thank-you\/thank-you\.cron\.js"/);
  assert.match(source, /cronHandles\.push\(startThankYou\(env, pool, logger\)\)/, "bootstrap phải giữ stop handle của cron cảm ơn sau khoá");
});
