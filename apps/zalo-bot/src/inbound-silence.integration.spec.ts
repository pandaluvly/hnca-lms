import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import http from "node:http";
import { after, afterEach, before, describe, it } from "node:test";
import pg from "pg";
import { bootstrap, type BootstrapResult } from "./bootstrap.js";

const { Pool } = pg;
const SECRET = "zalo-inbound-silence-integration-secret";
const runId = randomUUID().slice(0, 8);
const migration = (name: string) => readFileSync(new URL(`../../../db/migrations/${name}`, import.meta.url), "utf8");

describe("Zalo im lặng + log 401 qua bootstrap thật (Postgres thật, Kuma giả)", () => {
  let pool: pg.Pool;
  let createdRole = false;
  let kuma: http.Server;
  let kumaUrl: string;
  const pushes: { at: number; url: URL }[] = [];
  let app: BootstrapResult | undefined;

  before(async () => {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) throw new Error("DATABASE_URL is required for inbound silence integration");
    pool = new Pool({ connectionString: databaseUrl });
    const database = await pool.query<{ db: string }>("SELECT current_database() AS db");
    if (!database.rows[0].db.endsWith("_test")) {
      throw new Error("refusing non-test database");
    }
    // Bot chạy bằng hnca_zalobot_user với đúng quyền theo cột của 014 + 050 — superuser che mất lỗi quyền.
    createdRole = (await pool.query("SELECT 1 FROM pg_roles WHERE rolname = 'hnca_zalobot_user'")).rowCount === 0;
    if (createdRole) await pool.query("CREATE ROLE hnca_zalobot_user");
    await pool.query(migration("014_zalo_inbox_least_privilege.sql"));
    await pool.query(migration("050_zalo_inbox_received_at_zalobot.sql"));
    kuma = http.createServer((req, res) => {
      pushes.push({ at: Date.now(), url: new URL(req.url ?? "/", "http://kuma.local") });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((resolve) => kuma.listen(0, "127.0.0.1", resolve));
    kumaUrl = `http://127.0.0.1:${(kuma.address() as { port: number }).port}/api/push/inbound`;
  });

  afterEach(async () => {
    if (app) await app.shutdown();
    app = undefined;
  });

  after(async () => {
    await pool.query("DELETE FROM he_thong.zalo_inbox_events WHERE message_id LIKE $1", [`silence-${runId}-%`]);
    await new Promise<void>((resolve) => {
      kuma.close(() => resolve());
      kuma.closeAllConnections?.();
    });
    if (createdRole) {
      await pool.query("DROP OWNED BY hnca_zalobot_user");
      await pool.query("DROP ROLE hnca_zalobot_user");
    }
    await pool.end();
  });

  async function start(extraEnv: NodeJS.ProcessEnv): Promise<string> {
    const botPool = new Pool({ connectionString: process.env.DATABASE_URL });
    botPool.on("connect", (client) => {
      void client.query("SET ROLE hnca_zalobot_user");
    });
    app = await bootstrap({
      pool: botPool,
      listen: true,
      env: { PORT: "0", ZALO_WEBHOOK_SECRET: SECRET, ZALO_PRIVACY_NOTICE: "false", ...extraEnv },
    });
    const server = app.server;
    if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
    return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  }

  function webhook(url: string, suffix: string, headers: Record<string, string>): Promise<Response> {
    const id = `silence-${runId}-${suffix}`;
    return fetch(`${url}/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({
        event_name: "message.text.received",
        message: {
          message_id: id,
          chat: { id, chat_type: "PRIVATE" },
          from: { id: `user-${suffix}`, is_bot: false, display_name: "Hoc vien" },
          text: "xin chao",
        },
      }),
    });
  }

  /** Các nhịp đẩy rơi vào [fromMs, toMs] tính từ `t0`. */
  async function pushesBetween(t0: number, fromMs: number, toMs: number): Promise<string[]> {
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, t0 + toMs - Date.now())));
    return pushes.filter((p) => p.at >= t0 + fromMs && p.at <= t0 + toMs).map((p) => p.url.searchParams.get("status") ?? "");
  }

  it("webhook hợp lệ ⇒ up; quá cửa sổ không có tin ⇒ down; tin mới ⇒ up lại", async () => {
    // Cửa sổ 0.0005h ≈ 1.8s để đi trọn chu trình trong một test; nhịp 50ms.
    const url = await start({
      KUMA_ZALO_INBOUND_PUSH_URL: kumaUrl,
      KUMA_ZALO_INBOUND_PUSH_INTERVAL_MS: "50",
      ZALO_INBOUND_SILENCE_HOURS: "0.0005",
    });
    // Tin cũ còn trong DB test đã quá 1.8s ⇒ trước webhook phải là down.
    await new Promise((resolve) => setTimeout(resolve, 1_900));
    const before = await pushesBetween(Date.now() - 300, 0, 300);
    assert.ok(before.length > 0 && before.every((s) => s === "down"), `truoc webhook: ${before.join(",")}`);

    assert.equal((await webhook(url, "a", { "X-Secret-Token": SECRET })).status, 200);
    const t0 = Date.now();
    const fresh = await pushesBetween(t0, 150, 1_000);
    assert.ok(fresh.length > 0 && fresh.every((s) => s === "up"), `sau webhook: ${fresh.join(",")}`);
    const msg = pushes.filter((p) => p.at >= t0 + 150).at(-1)?.url.searchParams.get("msg") ?? "";
    assert.match(msg, /^OK/);

    const stale = await pushesBetween(t0, 2_300, 2_700);
    assert.ok(stale.length > 0 && stale.every((s) => s === "down"), `khi im lang: ${stale.join(",")}`);
    const downMsg = pushes.at(-1)?.url.searchParams.get("msg") ?? "";
    assert.match(downMsg, /ZALO IM LANG/);

    assert.equal((await webhook(url, "b", { "X-Secret-Token": SECRET })).status, 200);
    const again = await pushesBetween(Date.now(), 150, 600);
    assert.ok(again.length > 0 && again.every((s) => s === "up"), `tin moi: ${again.join(",")}`);
  });

  it("webhook 401 không tính là có tin: chỉ request bị từ chối ⇒ vẫn down", async () => {
    const url = await start({
      KUMA_ZALO_INBOUND_PUSH_URL: kumaUrl,
      KUMA_ZALO_INBOUND_PUSH_INTERVAL_MS: "50",
      ZALO_INBOUND_SILENCE_HOURS: "0.0005",
    });
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    const mark = pushes.length;
    assert.equal((await webhook(url, "c", { "X-Secret-Token": "sai" })).status, 401);
    await new Promise((resolve) => setTimeout(resolve, 200));
    const after401 = pushes.slice(mark);
    assert.ok(after401.length > 0, "loop vẫn đẩy");
    assert.ok(after401.every((p) => p.url.searchParams.get("status") === "down"));
  });

  it("thiếu KUMA_ZALO_INBOUND_PUSH_URL ⇒ không dựng loop, cảnh báo lúc khởi động", async () => {
    const warns: string[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => { warns.push(args.join(" ")); };
    try {
      await start({});
    } finally {
      console.warn = original;
    }
    assert.equal(app?.stopInboundSilenceKuma, undefined);
    assert.ok(warns.includes("[zalo-bot] inbound_silence_kuma_disabled_missing_env"));
  });

  it("401 log đúng enum, không lộ giá trị token", async () => {
    const url = await start({});
    const warns: string[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => { warns.push(args.join(" ")); };
    try {
      assert.equal((await webhook(url, "d", {})).status, 401);
      assert.equal((await webhook(url, "e", { "X-Secret-Token": "token-bi-mat-cua-ke-la" })).status, 401);
    } finally {
      console.warn = original;
    }
    const lines = warns.filter((w) => w.includes("webhook_unauthorized"));
    assert.deepEqual(lines, [
      "[zalo-bot] webhook_unauthorized missing_token",
      "[zalo-bot] webhook_unauthorized invalid_token",
    ]);
    assert.ok(warns.every((w) => !w.includes("token-bi-mat-cua-ke-la")));
  });
});
