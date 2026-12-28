import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

test("bootstrap production khởi động vòng nhắc lịch", async () => {
  const source = await readFile(new URL("../../main.ts", import.meta.url), "utf8");
  assert.match(source, /import \{ startSessionReminderLoop \} from "\.\/modules\/session-reminder\/session-reminder\.cron\.js"/);
  assert.match(source, /cronHandles\.push\(startSessionReminderLoop\(pool, logger\)\)/, "bootstrap phải trả stop handle của vòng nhắc lịch");
});
