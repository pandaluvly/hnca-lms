import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type pg from "pg";
import { bootstrap } from "./bootstrap.js";
import { createOutboundSender, startOutboundKumaAlert, ZALO_MONTHLY_CAP, ZALO_OUTBOUND_ALERT_THRESHOLD, type ZaloOutboundKind } from "./outbound.js";
import type { ZaloBotApi } from "./types.js";

describe("Zalo outbound counter", () => {
  const realFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  function makePool(initialCount = 0) {
    const rows: Array<{ chatId: string; kind: ZaloOutboundKind }> = [];
    const pool = {
      query: async (sql: string, values?: unknown[]) => {
        if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK" || sql.includes("pg_advisory_xact_lock")) {
          return { rows: [], rowCount: 0 };
        }
        if (sql.includes("SELECT count(*)::int")) return { rows: [{ count: initialCount + rows.length }], rowCount: 1 };
        if (sql.includes("INSERT INTO he_thong.zalo_outbound_messages")) {
          rows.push({ chatId: String(values?.[1]), kind: values?.[2] as ZaloOutboundKind });
          return { rows: [], rowCount: 1 };
        }
        throw new Error("unexpected SQL");
      },
      connect: async () => ({ query: pool.query, release: () => undefined }),
    } as unknown as pg.Pool;
    return { pool, rows };
  }

  function makeZalo(ok = true) {
    const sent: string[] = [];
    const zaloClient: ZaloBotApi = {
      getMe: async () => ({ ok: true }),
      sendMessage: async ({ text }) => {
        sent.push(text);
        return ok ? { ok: true } : { ok: false };
      },
    };
    return { zaloClient, sent };
  }

  it("stops before the Zalo send at the monthly cap", async () => {
    const { pool } = makePool(ZALO_MONTHLY_CAP);
    const { zaloClient, sent } = makeZalo();
    const send = createOutboundSender({ pool, zaloClient });

    assert.deepEqual(await send("chat", "reply", "reply"), { ok: false });
    assert.equal(sent.length, 0);
  });

  it("counts every successful send path and never counts ok:false", async () => {
    const successful = makePool();
    const sent = makeZalo();
    const send = createOutboundSender({ pool: successful.pool, zaloClient: sent.zaloClient });
    for (const kind of ["echo", "notice", "reply", "group_reply"] as const) {
      assert.equal((await send(`chat-${kind}`, kind, kind)).ok, true);
    }
    assert.deepEqual(successful.rows.map((row) => row.kind), ["echo", "notice", "reply", "group_reply"]);

    const rejected = makePool();
    const rejectedZalo = makeZalo(false);
    assert.equal((await createOutboundSender({ pool: rejected.pool, zaloClient: rejectedZalo.zaloClient })("chat", "no", "reply")).ok, false);
    assert.equal(rejected.rows.length, 0);
  });

  it("typing goes through the same counter: one 'typing' row per ok call, none for ok:false, none at 80 percent", async () => {
    const counted = makePool();
    const typed: string[] = [];
    const zaloClient: ZaloBotApi = {
      getMe: async () => ({ ok: true }),
      sendMessage: async () => ({ ok: true }),
      sendChatAction: async ({ chat_id }) => {
        typed.push(chat_id);
        return { ok: true };
      },
    };
    const send = createOutboundSender({ pool: counted.pool, zaloClient });
    assert.deepEqual(await send("chat-a", "", "typing"), { ok: true });
    assert.deepEqual(counted.rows, [{ chatId: "chat-a", kind: "typing" }]);
    assert.deepEqual(typed, ["chat-a"]);

    const rejected = makePool();
    const rejectedSend = createOutboundSender({
      pool: rejected.pool,
      zaloClient: { ...zaloClient, sendChatAction: async () => ({ ok: false }) },
    });
    assert.deepEqual(await rejectedSend("chat-b", "", "typing"), { ok: false });
    assert.equal(rejected.rows.length, 0);

    const noAction = makePool();
    assert.deepEqual(
      await createOutboundSender({ pool: noAction.pool, zaloClient: { getMe: async () => ({ ok: true }), sendMessage: async () => ({ ok: true }) } })("chat-c", "", "typing"),
      { ok: false },
    );
    assert.equal(noAction.rows.length, 0);

    const atThreshold = makePool(ZALO_OUTBOUND_ALERT_THRESHOLD);
    typed.length = 0;
    assert.deepEqual(await createOutboundSender({ pool: atThreshold.pool, zaloClient })("chat-d", "", "typing"), { ok: false });
    assert.equal(typed.length, 0, "no Zalo typing call at 80 percent");
    assert.equal(atThreshold.rows.length, 0);
    const reply = await createOutboundSender({ pool: atThreshold.pool, zaloClient })("chat-d", "tra loi", "reply");
    assert.equal(reply.ok, true, "a reply still goes at 80 percent");
  });

  it("a typing call that throws is reported as ok:false without a counter row", async () => {
    const counted = makePool();
    const send = createOutboundSender({
      pool: counted.pool,
      zaloClient: {
        getMe: async () => ({ ok: true }),
        sendMessage: async () => ({ ok: true }),
        sendChatAction: async () => {
          throw new Error("network down");
        },
      },
    });
    const warn = console.warn;
    console.warn = () => undefined;
    try {
      assert.deepEqual(await send("chat", "", "typing"), { ok: false });
    } finally {
      console.warn = warn;
    }
    assert.equal(counted.rows.length, 0);
  });
});

describe("Zalo outbound Kuma push (periodic)", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  function poolWithCount(count: () => number): pg.Pool {
    return { query: async () => ({ rows: [{ count: count() }], rowCount: 1 }) } as unknown as pg.Pool;
  }

  function captureKuma() {
    const pushes: Array<{ url: URL; headers: Headers }> = [];
    globalThis.fetch = (async (input: URL | RequestInfo, init?: RequestInit) => {
      pushes.push({ url: new URL(String(input)), headers: new Headers(init?.headers) });
      return Response.json({ ok: true });
    }) as typeof fetch;
    return pushes;
  }

  async function until(condition: () => boolean, label: string): Promise<void> {
    const deadline = Date.now() + 2_000;
    while (!condition()) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }

  it("pushes up below 80 percent and down at or above it, on every beat, with Cloudflare Access headers", async () => {
    const pushes = captureKuma();
    let count = 0;
    const stop = startOutboundKumaAlert({
      pool: poolWithCount(() => count),
      kumaPushUrl: "https://kuma.test/push/abc",
      intervalMs: 20,
      cfAccessClientId: "cf-id",
      cfAccessClientSecret: "cf-secret",
    });
    assert.ok(stop);
    try {
      await until(() => pushes.length >= 2, "two up beats");
      assert.ok(pushes.every((push) => push.url.searchParams.get("status") === "up"), "up while below the threshold, even with 0 sends");
      assert.match(pushes[0].url.searchParams.get("msg") ?? "", /^OK \(0\/3000\)$/);

      count = ZALO_OUTBOUND_ALERT_THRESHOLD;
      const before = pushes.length;
      await until(() => pushes.length >= before + 2 && pushes.slice(before).some((push) => push.url.searchParams.get("status") === "down"), "down beats");
      const down = pushes.find((push) => push.url.searchParams.get("status") === "down");
      assert.match(down?.url.searchParams.get("msg") ?? "", /2400\/3000/);

      count = ZALO_OUTBOUND_ALERT_THRESHOLD - 1;
      const afterDown = pushes.length;
      await until(() => pushes.slice(afterDown).some((push) => push.url.searchParams.get("status") === "up"), "recovery beat");
    } finally {
      await stop?.();
    }
    for (const push of pushes) {
      assert.equal(push.headers.get("CF-Access-Client-Id"), "cf-id");
      assert.equal(push.headers.get("CF-Access-Client-Secret"), "cf-secret");
    }
  });

  it("does nothing without a push URL, and stays silent when the counter cannot be read", async () => {
    const pushes = captureKuma();
    assert.equal(startOutboundKumaAlert({ pool: poolWithCount(() => 0), kumaPushUrl: undefined }), undefined);

    const warn = console.warn;
    console.warn = () => undefined;
    const stop = startOutboundKumaAlert({
      pool: { query: async () => { throw new Error("db down"); } } as unknown as pg.Pool,
      kumaPushUrl: "https://kuma.test/push/abc",
      intervalMs: 10,
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 60));
    } finally {
      await stop?.();
      console.warn = warn;
    }
    assert.equal(pushes.length, 0, "no push when the DB read fails: Kuma turns red on silence");
  });

  it("giữ fallback 60 giây và thông điệp Kuma của f1f1c2b cho interval sai, cả khi gọi thẳng lẫn qua bootstrap", async () => {
    const realSetInterval = globalThis.setInterval;
    const realClearInterval = globalThis.clearInterval;
    const delays: number[] = [];
    const pushes = captureKuma();
    globalThis.setInterval = ((_: TimerHandler, delay?: number) => {
      delays.push(Number(delay));
      return { unref: () => undefined } as unknown as ReturnType<typeof setInterval>;
    }) as unknown as typeof setInterval;
    globalThis.clearInterval = (() => undefined) as typeof clearInterval;

    const pool = poolWithCount(() => 0);
    try {
      for (const intervalMs of [0, -1, Number.NaN, "khong-phai-so" as unknown as number]) {
        const stop = startOutboundKumaAlert({ pool, kumaPushUrl: "https://kuma.test/push/abc", intervalMs });
        await stop?.();
      }

      for (const interval of ["0", "-1", "NaN", "khong-phai-so"]) {
        const app = await bootstrap({
          env: {
            PORT: "0",
            ZALO_WEBHOOK_SECRET: "outbound-interval-test",
            KUMA_ZALO_OUTBOUND_PUSH_URL: "https://kuma.test/push/abc",
            KUMA_ZALO_OUTBOUND_PUSH_INTERVAL_MS: interval,
          },
          pool: { ...pool, end: async () => undefined } as pg.Pool,
          listen: true,
        });
        await app.stopOutboundKuma?.();
        await app.shutdown();
      }

      assert.deepEqual(delays, Array(8).fill(60_000));
      assert.equal(pushes.length, 8);
      for (const push of pushes) {
        assert.equal(push.url.searchParams.get("status"), "up");
        assert.equal(push.url.searchParams.get("msg"), "OK (0/3000)");
      }
    } finally {
      globalThis.setInterval = realSetInterval;
      globalThis.clearInterval = realClearInterval;
    }
  });
});
