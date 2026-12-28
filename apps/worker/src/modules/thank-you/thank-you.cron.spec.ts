import assert from "node:assert/strict";
import { test } from "node:test";
import type { Pool, PoolClient } from "pg";
import type { Logger } from "pino";
import { startThankYou } from "./thank-you.cron.js";

test("thank-you cron: thiếu Kuma URL cảnh báo một lần nhưng cron vẫn được đăng ký", () => {
  const warnings: unknown[] = [];
  const logger = { info: () => {}, error: () => {}, warn: (...args: unknown[]) => warnings.push(args) } as unknown as Logger;
  const client = { query: async () => ({ rows: [], rowCount: 0 }), release: () => {} } as unknown as PoolClient;
  const handle = startThankYou({}, { connect: async () => client } as unknown as Pool, logger);
  try {
    assert.equal(handle.name, "cohort_thank_you");
    assert.equal(handle.intervalMs, 60_000);
    assert.equal(warnings.length, 1);
    assert.match(String(warnings[0]), /KUMA_COHORT_THANK_YOU_PUSH_URL/);
  } finally {
    handle.stop();
  }
});
