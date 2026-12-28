import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import type pg from "pg";
import { bootstrap } from "./bootstrap.js";
import type { ZaloBotApi } from "./types.js";

/** Pool giả: mọi câu trả rỗng, ghi lại SQL — đủ để `bootstrap` chạy các vòng nền mà không cần DB. */
function fakePool() {
  const statements: string[] = [];
  const query = async (sql: string) => {
    statements.push(sql);
    return { rows: [], rowCount: 0 };
  };
  const pool = { query, connect: async () => ({ query, release() {} }), end: async () => {} };
  return { pool: pool as unknown as pg.Pool, statements };
}

const zaloClient: ZaloBotApi = {
  async getMe() {
    return { ok: true };
  },
  async sendMessage() {
    return { ok: true };
  },
};

const BASE_ENV = { PORT: "0", ZALO_WEBHOOK_SECRET: "test-secret", HNCA_WEB_BASE_URL: "https://w.test" };

async function waitFor(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !condition(); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
}

describe("submission-alert: dây nối trong bootstrap", () => {
  it("bootstrap chạy vòng báo và đẩy Kuma riêng của vòng (KUMA_SUBMISSION_ALERT_PUSH_URL)", async () => {
    const pushed: URL[] = [];
    const fetchMock = mock.method(globalThis, "fetch", async (input: string | URL) => {
      pushed.push(new URL(String(input)));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    const { pool, statements } = fakePool();
    const app = await bootstrap({
      env: { ...BASE_ENV, KUMA_SUBMISSION_ALERT_PUSH_URL: "https://kuma.test/api/push/nop-bai" },
      pool,
      zaloClient,
    });
    try {
      const mine = () => pushed.filter((url) => url.pathname === "/api/push/nop-bai");
      await waitFor(() => mine().length > 0);
      assert.ok(app.stopSubmissionAlert, "bootstrap phải giữ hàm dừng vòng");
      assert.ok(statements.some((sql) => sql.includes("he_thong.zalo_staff_alerts")), "vòng phải đọc bảng sự kiện");
      assert.equal(mine()[0]?.searchParams.get("status"), "up");
    } finally {
      await app.shutdown();
      fetchMock.mock.restore();
    }
  });

  it("thiếu URL Kuma ⇒ cảnh báo lúc khởi động, vòng vẫn chạy", async () => {
    const warnings: string[] = [];
    const warnMock = mock.method(console, "warn", (message: string) => warnings.push(message));
    const { pool, statements } = fakePool();
    const app = await bootstrap({ env: { ...BASE_ENV }, pool, zaloClient });
    try {
      await waitFor(() => statements.some((sql) => sql.includes("he_thong.zalo_staff_alerts")));
      assert.ok(warnings.includes("[zalo-bot] submission_alert_kuma_disabled_missing_env"));
      assert.ok(app.stopSubmissionAlert);
      assert.ok(statements.some((sql) => sql.includes("he_thong.zalo_staff_alerts")));
    } finally {
      await app.shutdown();
      warnMock.mock.restore();
    }
  });
});
