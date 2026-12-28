import assert from "node:assert/strict";
import type pg from "pg";
import { describe, it } from "node:test";
import { bootstrap } from "./bootstrap.js";
import { createCronLivenessCheck, type CronLivenessSource } from "./cron-liveness.js";
import { startZaloHeartbeat, type StopHeartbeat } from "./heartbeat.js";
import { ParseAlertTracker } from "./parse-alert.js";
import { startSessionReminderLoop } from "./session-reminder.js";
import { startThankYouLoop } from "./thank-you.js";
import type { ZaloBotApi } from "./types.js";

async function waitFor<T>(get: () => T | undefined, label: string, timeoutMs = 1_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = get();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`het gio cho: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("cron liveness", () => {
  it("qua 3 lan chu ky thi stale; 3 loi lien tiep thi failing; mot tick thanh cong thi het failing", () => {
    let lastTick = 100;
    let failures = 3;
    const source: CronLivenessSource = {
      name: "zalo_thank_you",
      intervalMs: 100,
      lastTickAt: () => lastTick,
      consecutiveFailures: () => failures,
    };
    const check = createCronLivenessCheck([source], () => 401);

    assert.deepEqual(check(), {
      ok: false,
      stale: [{ name: "zalo_thank_you", staleMs: 301, thresholdMs: 300 }],
      failing: [{ name: "zalo_thank_you", failures: 3, limit: 3 }],
    });

    lastTick = 401;
    failures = 0;
    assert.deepEqual(check(), { ok: true, stale: [], failing: [] });
  });

  it("quet rong van lam tuoi ca hai loop", async () => {
    const pool = {
      query: async () => ({ rows: [], rowCount: 0 }),
    } as unknown as pg.Pool;
    const send = async () => ({ ok: true as const });
    const session = startSessionReminderLoop({ pool, send, webBaseUrl: "https://app.test", intervalMs: 20 });
    const thankYou = startThankYouLoop({ pool, send, webBaseUrl: "https://app.test", intervalMs: 20 });
    try {
      const sessionInitial = session.lastTickAt();
      const thankYouInitial = thankYou.lastTickAt();
      await waitFor(() => session.lastTickAt() > sessionInitial || undefined, "session reminder tick rong");
      await waitFor(() => thankYou.lastTickAt() > thankYouInitial || undefined, "thank-you tick rong");
      assert.equal(session.consecutiveFailures(), 0);
      assert.equal(thankYou.consecutiveFailures(), 0);
    } finally {
      await session();
      await thankYou();
    }
  });

  it("ca hai loop dem 3 tick loi lien tiep va reset sau mot tick thanh cong", async () => {
    function poolWithThreeFailuresThenSuccess(): { pool: pg.Pool; releaseSuccess: () => void } {
      let calls = 0;
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const pool = {
        query: async () => {
          calls += 1;
          if (calls <= 3) throw new Error("tick failure");
          if (calls === 4) await gate;
          return { rows: [], rowCount: 0 };
        },
      } as unknown as pg.Pool;
      return { pool, releaseSuccess: release };
    }

    const send = async () => ({ ok: true as const });
    const sessionFixture = poolWithThreeFailuresThenSuccess();
    const session = startSessionReminderLoop({ pool: sessionFixture.pool, send, webBaseUrl: "https://app.test", intervalMs: 10 });
    try {
      await waitFor(() => session.consecutiveFailures() === 3 || undefined, "session reminder co 3 tick loi");
      sessionFixture.releaseSuccess();
      await waitFor(() => session.consecutiveFailures() === 0 || undefined, "session reminder reset sau tick thanh cong");
    } finally {
      sessionFixture.releaseSuccess();
      await session();
    }

    const thankYouFixture = poolWithThreeFailuresThenSuccess();
    const thankYou = startThankYouLoop({ pool: thankYouFixture.pool, send, webBaseUrl: "https://app.test", intervalMs: 10 });
    try {
      await waitFor(() => thankYou.consecutiveFailures() === 3 || undefined, "thank-you co 3 tick loi");
      thankYouFixture.releaseSuccess();
      await waitFor(() => thankYou.consecutiveFailures() === 0 || undefined, "thank-you reset sau tick thanh cong");
    } finally {
      thankYouFixture.releaseSuccess();
      await thankYou();
    }
  });

  it("tick dang treo khong lam tuoi lastTickAt gia", async () => {
    // Một nhịp có nhiều truy vấn nối tiếp (học viên rồi người đứng lớp): mở khoá cho truy vấn đang treo và mọi truy vấn sau đó.
    let released = false;
    const pending: Array<() => void> = [];
    const release = (): void => {
      released = true;
      for (const resolve of pending.splice(0)) resolve();
    };
    const pool = {
      query: async () => {
        if (!released) await new Promise<void>((resolve) => pending.push(resolve));
        return { rows: [], rowCount: 0 };
      },
    } as unknown as pg.Pool;
    const loop = startSessionReminderLoop({
      pool,
      send: async () => ({ ok: true }),
      webBaseUrl: "https://app.test",
      intervalMs: 10,
    });
    const initial = loop.lastTickAt();
    try {
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(loop.lastTickAt(), initial);
    } finally {
      release();
      await loop();
    }
  });

  it("heartbeat day stale va failing xuong Kuma, roi day up sau tick thanh cong", async () => {
    const realFetch = globalThis.fetch;
    const pushes: Array<{ status: string | null; msg: string | null }> = [];
    // Độ tươi tính theo đồng hồ lúc heartbeat đọc, không theo một mốc cố định: cron "tươi" luôn có tick vừa
    // xong, cron "cũ" luôn cũ hơn ngưỡng 30ms rất xa, dù nhịp heartbeat bị trễ bao lâu.
    let cronIsStale = true;
    let failures = 0;
    const source: CronLivenessSource = {
      name: "zalo_thank_you",
      intervalMs: 10,
      lastTickAt: () => (cronIsStale ? Date.now() - 1_000 : Date.now()),
      consecutiveFailures: () => failures,
    };
    const pool = { query: async () => ({ rows: [{ ok: 1 }], rowCount: 1 }) } as unknown as pg.Pool;
    const tracker = new ParseAlertTracker({ consecutiveThreshold: 1 });
    let stop: StopHeartbeat | undefined;
    globalThis.fetch = (async (url: URL | RequestInfo) => {
      const parsed = new URL(String(url));
      pushes.push({ status: parsed.searchParams.get("status"), msg: parsed.searchParams.get("msg") });
      return Response.json({ ok: true });
    }) as typeof fetch;

    try {
      stop = startZaloHeartbeat(pool, tracker, { kumaPushUrl: "https://kuma.test/push", intervalMs: 10 }, [source]);
      const stale = await waitFor(() => pushes.find((push) => push.status === "down" && /CRON STALE: zalo_thank_you/.test(push.msg ?? "")), "cron stale down");
      assert.match(stale.msg ?? "", /im \d+ms > 30ms/);

      cronIsStale = false;
      const up = await waitFor(() => pushes.find((push) => push.status === "up"), "up sau tick");
      assert.match(up.msg ?? "", /^OK/);

      failures = 3;
      const failing = await waitFor(() => pushes.find((push) => push.status === "down" && /CRON FAILING: zalo_thank_you \(3 loi lien tiep >= 3\)/.test(push.msg ?? "")), "cron failing down");
      assert.match(failing.msg ?? "", /CRON FAILING/);

      failures = 0;
      await waitFor(() => pushes.filter((push) => push.status === "up").length >= 2 || undefined, "up sau tick thanh cong");
    } finally {
      await stop?.();
      globalThis.fetch = realFetch;
    }
  });

  it("gop parse-fail va cron stale trong mot push down", async () => {
    const realFetch = globalThis.fetch;
    const pushes: Array<{ status: string | null; msg: string | null }> = [];
    let lastTick = Date.now() - 31;
    const source: CronLivenessSource = {
      name: "zalo_session_reminder",
      intervalMs: 10,
      lastTickAt: () => lastTick,
      consecutiveFailures: () => 0,
    };
    const pool = { query: async () => ({ rows: [{ ok: 1 }], rowCount: 1 }) } as unknown as pg.Pool;
    const tracker = new ParseAlertTracker({ consecutiveThreshold: 1 });
    tracker.recordFailure();
    let stop: StopHeartbeat | undefined;
    globalThis.fetch = (async (url: URL | RequestInfo) => {
      const parsed = new URL(String(url));
      pushes.push({ status: parsed.searchParams.get("status"), msg: parsed.searchParams.get("msg") });
      return Response.json({ ok: true });
    }) as typeof fetch;

    try {
      stop = startZaloHeartbeat(pool, tracker, { kumaPushUrl: "https://kuma.test/push", intervalMs: 10 }, [source]);
      const down = await waitFor(() => pushes.find((push) => push.status === "down"), "parse va stale down");
      assert.match(down.msg ?? "", /PARSE FAIL/);
      assert.match(down.msg ?? "", /CRON STALE: zalo_session_reminder/);
      lastTick = Date.now();
    } finally {
      await stop?.();
      globalThis.fetch = realFetch;
    }
  });
});

describe("cron liveness wiring qua bootstrap", () => {
  it("truyen dung 2 loop dang chay, va 0 loop khi thieu dieu kien khoi dong", async () => {
    const realFetch = globalThis.fetch;
    const realNow = Date.now;
    const pushes: Array<{ status: string | null; msg: string | null }> = [];
    let offset = 0;
    let app: Awaited<ReturnType<typeof bootstrap>> | undefined;
    let appWithoutLoops: Awaited<ReturnType<typeof bootstrap>> | undefined;
    const pool = {
      query: async () => ({ rows: [], rowCount: 0 }),
      end: async () => {},
    } as unknown as pg.Pool;
    const zaloClient: ZaloBotApi = {
      getMe: async () => ({ ok: true }),
      sendMessage: async () => ({ ok: true }),
    };
    globalThis.fetch = (async (url: URL | RequestInfo) => {
      const parsed = new URL(String(url));
      pushes.push({ status: parsed.searchParams.get("status"), msg: parsed.searchParams.get("msg") });
      return Response.json({ ok: true });
    }) as typeof fetch;
    Date.now = () => realNow() + offset;

    try {
      app = await bootstrap({
        pool,
        zaloClient,
        listen: true,
        env: {
          PORT: "0",
          ZALO_WEBHOOK_SECRET: "cron-liveness",
          HNCA_WEB_BASE_URL: "https://app.test",
          KUMA_PUSH_URL: "https://kuma.test/push",
          KUMA_PUSH_INTERVAL_MS: "10",
          ZALO_PRIVACY_NOTICE: "false",
        },
      });
      await waitFor(() => pushes.find((push) => push.status === "up"), "heartbeat up dau tien");

      offset = 180_001;
      const stale = await waitFor(
        () => pushes.find((push) => push.status === "down" && /zalo_session_reminder/.test(push.msg ?? "") && /zalo_thank_you/.test(push.msg ?? "")),
        "bootstrap truyen ca hai loop vao heartbeat",
      );
      assert.match(stale.msg ?? "", /CRON STALE/);
      offset = 0;
      await app.shutdown();
      app = undefined;

      const mark = pushes.length;
      appWithoutLoops = await bootstrap({
        pool,
        zaloClient,
        listen: true,
        env: {
          PORT: "0",
          ZALO_WEBHOOK_SECRET: "cron-liveness-no-loops",
          KUMA_PUSH_URL: "https://kuma.test/push",
          KUMA_PUSH_INTERVAL_MS: "10",
          ZALO_PRIVACY_NOTICE: "false",
        },
      });
      offset = 180_001;
      const up = await waitFor(() => pushes.slice(mark).find((push) => push.status === "up"), "heartbeat khong bao oan khi khong co loop");
      assert.match(up.msg ?? "", /^OK/);
    } finally {
      offset = 0;
      await app?.shutdown();
      await appWithoutLoops?.shutdown();
      Date.now = realNow;
      globalThis.fetch = realFetch;
      process.removeAllListeners("SIGTERM");
      process.removeAllListeners("SIGINT");
    }
  });
});
