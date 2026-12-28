import assert from "node:assert/strict";
import type pg from "pg";
import { afterEach, describe, it } from "node:test";
import { bootstrap, type BootstrapResult } from "./bootstrap.js";
import { ParseAlertTracker } from "./parse-alert.js";

/**
 * TEST DÂY NỐI PRODUCTION — đi qua `bootstrap()`, KHÔNG tự lắp tay.
 *
 * Lịch sử của file này, ghi lại để người sau khỏi làm hỏng:
 *  - Vòng review 1 (codex/sol 2026-09-05) FAIL: unit test vẫn xanh dù dây
 *    server -> tracker -> heartbeat đứt.
 *  - Vòng review 2 FAIL tiếp, ĐÚNG: bản vá đầu tự `createWebhookServer` +
 *    `startZaloHeartbeat` bằng tay, nên bỏ `parseAlert` trong `bootstrap.ts`
 *    thì test VẪN xanh — tức chứng minh một cái dây KHÁC với cái chạy thật.
 * Nay đi qua đúng `bootstrap()` mà `main.ts` gọi. Chỉ giả lập 2 biên thật sự
 * ngoài tầm kiểm soát: pool Postgres và `fetch`.
 */
describe("DÂY NỐI PRODUCTION (qua bootstrap): parse-fail -> tracker -> Kuma push", () => {
  const realFetch = globalThis.fetch;
  let app: BootstrapResult | undefined;

  afterEach(async () => {
    // Dừng heartbeat TRƯỚC khi trả `fetch` về bản thật: `stop()` chạy một nhịp
    // flush cuối, và nhịp đó mà đi ra mạng thật thì mỗi test treo thêm 5s
    // (timeout của pushKuma) — chậm rồi hỏng, không phải lỗi của code production.
    await app?.stopHeartbeat?.();
    globalThis.fetch = realFetch;
    if (app?.server) {
      const server = app.server;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    app = undefined;
    // `bootstrap` gắn SIGTERM/SIGINT mỗi lần chạy — dọn để không rò listener
    // qua các test (Node cảnh báo ở lần thứ 11).
    process.removeAllListeners("SIGTERM");
    process.removeAllListeners("SIGINT");
  });

  const SECRET = "secret-dien-tap";

  const fakePool = {
    query: async (sql: string) => {
      if (typeof sql === "string" && sql.trim() === "select 1") {
        return { rows: [{ ok: 1 }], rowCount: 1 };
      }
      return { rows: [{ id: "row-gia" }], rowCount: 1 };
    },
    end: async () => {},
  } as unknown as pg.Pool;

  const BAD_PAYLOAD = JSON.stringify({ dien_tap: true, khong_co_chat_id: "co-y" });
  const goodPayload = (n: number) =>
    JSON.stringify({
      event_name: "dien_tap",
      message: {
        message_id: `m${n}`,
        chat: { id: "c1", chat_type: "PRIVATE" },
        from: { id: "u1", is_bot: false, display_name: "Hoc vien" },
        text: "xin chao",
      },
    });

  interface Push {
    status: string | null;
    msg: string | null;
  }

  /** Bắt request đi Kuma; mọi request khác đi `fetch` thật. */
  function captureKumaPushes(): Push[] {
    const pushes: Push[] = [];
    globalThis.fetch = (async (url: URL | RequestInfo, init?: RequestInit) => {
      const u = new URL(String(url));
      if (u.hostname === "kuma.test") {
        pushes.push({ status: u.searchParams.get("status"), msg: u.searchParams.get("msg") });
        return Response.json({ ok: true }, { status: 200 });
      }
      return realFetch(url as RequestInfo, init);
    }) as typeof fetch;
    return pushes;
  }

  async function start(extraEnv: NodeJS.ProcessEnv = {}): Promise<string> {
    app = await bootstrap({
      pool: fakePool,
      listen: true,
      env: {
        PORT: "0",
        ZALO_WEBHOOK_SECRET: SECRET,
        KUMA_PUSH_URL: "https://kuma.test/api/push/abc",
        KUMA_PUSH_INTERVAL_MS: "40",
        PARSE_ALERT_CONSECUTIVE: "3",
        ...extraEnv,
      },
    });
    const server = app.server;
    if (!server.listening) {
      await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    }
    const port = (server.address() as { port: number }).port;
    return `http://127.0.0.1:${port}`;
  }

  async function post(baseUrl: string, body: string): Promise<number> {
    const res = await fetch(`${baseUrl}/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Secret-Token": SECRET },
      body,
    });
    return res.status;
  }

  async function waitFor<T>(get: () => T | undefined, label: string, timeoutMs = 3_000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const value = get();
      if (value !== undefined) return value;
      if (Date.now() > deadline) throw new Error(`hết giờ chờ: ${label}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  it("bootstrap PHẢI tự nối tracker vào cả server lẫn heartbeat", async () => {
    captureKumaPushes();
    const baseUrl = await start();
    assert.ok(app?.parseAlert instanceof ParseAlertTracker, "bootstrap phải dựng tracker");
    assert.ok(app?.stopHeartbeat, "bootstrap phải dựng heartbeat khi có KUMA_PUSH_URL");

    await post(baseUrl, BAD_PAYLOAD);
    // Nếu `bootstrap` quên truyền `parseAlert` vào `createWebhookServer`,
    // request trên sẽ không được đếm và dòng dưới đỏ.
    assert.equal(app?.parseAlert.snapshot().totalFailures, 1);
  });

  it("3 tin sai ⇒ Kuma nhận status=down kèm lý do; 1 tin đúng ⇒ nhận status=up", async () => {
    const pushes = captureKumaPushes();
    const baseUrl = await start();

    const firstUp = await waitFor(() => pushes.find((p) => p.status === "up"), "nhịp up đầu");
    assert.match(firstUp.msg ?? "", /^OK/);

    for (let i = 0; i < 3; i += 1) {
      assert.equal(await post(baseUrl, BAD_PAYLOAD), 200, "payload không đọc được vẫn trả 2xx");
    }

    const down = await waitFor(() => pushes.find((p) => p.status === "down"), "push status=down");
    assert.match(down.msg ?? "", /PARSE FAIL/);

    const mark = pushes.length;
    assert.equal(await post(baseUrl, goodPayload(1)), 200, "payload đúng phải trả 200");
    const up = await waitFor(
      () => pushes.slice(mark).find((p) => p.status === "up"),
      "push status=up sau hồi phục",
    );
    assert.match(up.msg ?? "", /^OK/);
  });

  it("CA REVIEW BẮT: 3 fail RỒI 1 tin tốt lọt CÙNG giữa hai nhịp ⇒ VẪN phải réo", async () => {
    const pushes = captureKumaPushes();
    // Nhịp rất thưa để cả 4 request chắc chắn rơi vào cùng một khoảng giữa hai tick.
    const baseUrl = await start({ KUMA_PUSH_INTERVAL_MS: "60000" });

    await waitFor(() => pushes.find((p) => p.status === "up"), "nhịp up đầu");
    const mark = pushes.length;

    for (let i = 0; i < 3; i += 1) await post(baseUrl, BAD_PAYLOAD);
    await post(baseUrl, goodPayload(2)); // tin tốt XOÁ chuỗi C1 trước khi heartbeat kịp nhìn

    // Không đợi tick (60s) — đọc đúng thứ heartbeat đọc.
    const snap = app?.parseAlert.snapshot();
    assert.equal(
      snap?.alerting,
      true,
      "ngưỡng ĐÃ chạm giữa hai nhịp — lấy mẫu thưa không được phép nuốt cảnh báo",
    );
    assert.match(snap?.reason ?? "", /giua hai nhip/);

    // Và chốt chỉ được xoá SAU KHI push `down` thành công — không phải khi đọc.
    assert.equal(app?.parseAlert.snapshot().alerting, true, "đọc không được xoá chốt");
    app?.parseAlert.clearLatch(app.parseAlert.snapshot().latchId ?? 0);
    assert.equal(app?.parseAlert.snapshot().alerting, false, "xoá rồi thì nhịp sau hồi phục được");
    assert.equal(pushes.length, mark, "test này không phụ thuộc tick — đảm bảo chưa có nhịp nào xen vào");
  });

  it("1 tin sai LẺ ⇒ KHÔNG có push down nào (ca vô hại không được réo)", async () => {
    const pushes = captureKumaPushes();
    const baseUrl = await start();
    assert.equal(await post(baseUrl, BAD_PAYLOAD), 200);
    await waitFor(() => (pushes.length >= 4 ? true : undefined), "đủ vài nhịp heartbeat");
    assert.equal(
      pushes.some((p) => p.status === "down"),
      false,
      "1 tin lạ lẻ KHÔNG được réo",
    );
  });

  it("DB đứt ⇒ KHÔNG push gì cả (im lặng để Kuma tự đỏ) — không đẩy 'up' giả", async () => {
    const pushes = captureKumaPushes();
    const deadPool = {
      query: async () => {
        throw new Error("ECONNREFUSED");
      },
      end: async () => {},
    } as unknown as pg.Pool;

    app = await bootstrap({
      pool: deadPool,
      listen: true,
      env: {
        PORT: "0",
        ZALO_WEBHOOK_SECRET: SECRET,
        KUMA_PUSH_URL: "https://kuma.test/api/push/abc",
        KUMA_PUSH_INTERVAL_MS: "20",
      },
    });
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(pushes.length, 0, "DB chết mà vẫn push là monitor xanh giả — §V9.3 cấm");
  });

  it("CA REVIEW VÒNG 3: push `down` THẤT BẠI ⇒ chốt phải SỐNG, nhịp sau vẫn đẩy `down` (không nuốt)", async () => {
    const pushes: Push[] = [];
    let failNextDown = true;
    globalThis.fetch = (async (url: URL | RequestInfo, init?: RequestInit) => {
      const u = new URL(String(url));
      if (u.hostname === "kuma.test") {
        const status = u.searchParams.get("status");
        // Nhịp `down` ĐẦU TIÊN bị Cloudflare Access chặn: HTTP 200 + HTML.
        if (status === "down" && failNextDown) {
          failNextDown = false;
          pushes.push({ status: "down-that-bai", msg: null });
          return new Response("<html>Access login</html>", { status: 200 });
        }
        pushes.push({ status, msg: u.searchParams.get("msg") });
        return Response.json({ ok: true }, { status: 200 });
      }
      return realFetch(url as RequestInfo, init);
    }) as typeof fetch;

    const baseUrl = await start({ KUMA_PUSH_INTERVAL_MS: "40" });
    await waitFor(() => pushes.find((p) => p.status === "up"), "nhịp up đầu");

    for (let i = 0; i < 3; i += 1) await post(baseUrl, BAD_PAYLOAD);
    await post(baseUrl, goodPayload(9)); // hồi phục ngay ⇒ chỉ còn chốt giữ cảnh báo

    await waitFor(() => pushes.find((p) => p.status === "down-that-bai"), "nhịp down đầu bị chặn");
    // Nhịp kế PHẢI vẫn là `down` — chốt không được mất theo lần push hỏng.
    const retried = await waitFor(
      () => pushes.find((p) => p.status === "down"),
      "nhịp down thứ hai sau khi nhịp đầu thất bại",
    );
    assert.match(retried.msg ?? "", /PARSE FAIL/);
  });

  it("CA REVIEW VÒNG 4: nhịp chậm KHÔNG được chồng lên nhau (chống push đảo thứ tự)", async () => {
    const pushes: Push[] = [];
    let release: (() => void) | undefined;
    globalThis.fetch = (async (url: URL | RequestInfo, init?: RequestInit) => {
      const u = new URL(String(url));
      if (u.hostname === "kuma.test") {
        pushes.push({ status: u.searchParams.get("status"), msg: u.searchParams.get("msg") });
        // Giữ nhịp ĐẦU TIÊN treo lơ lửng để mô phỏng mạng lag.
        if (pushes.length === 1) {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        }
        return Response.json({ ok: true }, { status: 200 });
      }
      return realFetch(url as RequestInfo, init);
    }) as typeof fetch;

    await start({ KUMA_PUSH_INTERVAL_MS: "20" });
    await waitFor(() => (pushes.length >= 1 ? true : undefined), "nhịp đầu bắt đầu");

    // Nhiều chu kỳ 20ms đã trôi qua trong lúc nhịp đầu còn kẹt.
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(pushes.length, 1, "nhịp sau phải BỊ BỎ QUA khi nhịp trước chưa xong");

    release?.();
    await waitFor(() => (pushes.length >= 2 ? true : undefined), "nhịp tiếp tục sau khi giải phóng");
  });

  it("CA REVIEW VÒNG 4: chốt MỚI sinh trong lúc đang đẩy `down` ⇒ KHÔNG được xoá nhầm", async () => {
    const pushes: Push[] = [];
    let baseUrl = "";
    let injectedDuringDown = false;
    globalThis.fetch = (async (url: URL | RequestInfo, init?: RequestInit) => {
      const u = new URL(String(url));
      if (u.hostname === "kuma.test") {
        const status = u.searchParams.get("status");
        pushes.push({ status, msg: u.searchParams.get("msg") });
        // Trong lúc nhịp `down` ĐẦU TIÊN đang bay (đã đọc chốt #1), bơm thêm
        // 3 fail + 1 tin tốt ⇒ sinh chốt #2. Nếu code xoá chốt vô điều kiện
        // sau khi push xong, chốt #2 bị nuốt và sự cố thứ hai KHÔNG AI BIẾT.
        if (status === "down" && !injectedDuringDown) {
          injectedDuringDown = true;
          for (let i = 0; i < 3; i += 1) await post(baseUrl, BAD_PAYLOAD);
          await post(baseUrl, goodPayload(31));
        }
        return Response.json({ ok: true }, { status: 200 });
      }
      return realFetch(url as RequestInfo, init);
    }) as typeof fetch;

    baseUrl = await start({ KUMA_PUSH_INTERVAL_MS: "30" });
    await waitFor(() => pushes.find((p) => p.status === "up"), "nhịp up đầu");

    // Sự cố thứ nhất: 3 fail rồi hồi phục ngay ⇒ chốt #1.
    for (let i = 0; i < 3; i += 1) await post(baseUrl, BAD_PAYLOAD);
    await post(baseUrl, goodPayload(30));

    await waitFor(() => pushes.find((p) => p.status === "down"), "nhịp down thứ nhất");
    await waitFor(() => (injectedDuringDown ? true : undefined), "đã bơm sự cố thứ hai");

    // Sự cố thứ hai PHẢI được đẩy ở một nhịp `down` KHÁC.
    await waitFor(
      () => (pushes.filter((p) => p.status === "down").length >= 2 ? true : undefined),
      "nhịp down thứ hai cho chốt sinh trong lúc push",
      4_000,
    );
  });

  it("push `up` THẤT BẠI ⇒ không sập, nhịp sau đẩy lại (và không tự bịa ra `down`)", async () => {
    const pushes: Push[] = [];
    let failed = false;
    globalThis.fetch = (async (url: URL | RequestInfo, init?: RequestInit) => {
      const u = new URL(String(url));
      if (u.hostname === "kuma.test") {
        const status = u.searchParams.get("status");
        if (status === "up" && !failed) {
          failed = true;
          return new Response("<html>Access login</html>", { status: 200 });
        }
        pushes.push({ status, msg: u.searchParams.get("msg") });
        return Response.json({ ok: true }, { status: 200 });
      }
      return realFetch(url as RequestInfo, init);
    }) as typeof fetch;

    await start({ KUMA_PUSH_INTERVAL_MS: "30" });
    const up = await waitFor(() => pushes.find((p) => p.status === "up"), "nhịp up thành công sau lần hỏng");
    assert.match(up.msg ?? "", /^OK/);
    assert.equal(
      pushes.some((p) => p.status === "down"),
      false,
      "push hỏng KHÔNG được biến thành cảnh báo parse-fail giả",
    );
  });

  it("CA REVIEW VÒNG 5: shutdown giữa lúc đang đẩy `down` phải CHỜ push hạ cánh", async () => {
    const pushes: Push[] = [];
    const finished: string[] = [];
    let releaseDown: (() => void) | undefined;
    let heldDown = false;
    let baseUrl = "";

    globalThis.fetch = (async (url: URL | RequestInfo, init?: RequestInit) => {
      const u = new URL(String(url));
      if (u.hostname === "kuma.test") {
        const status = u.searchParams.get("status");
        pushes.push({ status, msg: u.searchParams.get("msg") });
        // Chỉ giữ nhịp `down` ĐẦU TIÊN — nhịp flush cuối của `stop()` phải đi
        // thoát, nếu không chính test này treo.
        if (status === "down" && !heldDown) {
          heldDown = true;
          // Giữ treo lơ lửng — mô phỏng mạng chậm đúng lúc SIGTERM.
          await new Promise<void>((resolve) => {
            releaseDown = resolve;
          });
        }
        finished.push(status ?? "");
        return Response.json({ ok: true }, { status: 200 });
      }
      return realFetch(url as RequestInfo, init);
    }) as typeof fetch;

    baseUrl = await start({ KUMA_PUSH_INTERVAL_MS: "30" });
    await waitFor(() => pushes.find((p) => p.status === "up"), "nhịp up đầu");

    for (let i = 0; i < 3; i += 1) await post(baseUrl, BAD_PAYLOAD);
    await waitFor(() => pushes.find((p) => p.status === "down"), "nhịp down bắt đầu bay");

    // QUAN TRỌNG (review vòng 6): để interval nổ VÀI LẦN trong lúc nhịp `down`
    // còn treo, rồi mới gọi stop(). Nhịp bị bỏ qua KHÔNG được phép thay thế
    // tham chiếu tới nhịp thật đang bay — nếu có, stop() sẽ trả về ngay.
    await new Promise((r) => setTimeout(r, 150));
    assert.ok(pushes.filter((p) => p.status === "down").length >= 1);

    let stopped = false;
    const stopping = app?.stopHeartbeat?.().then(() => {
      stopped = true;
    });

    await new Promise((r) => setTimeout(r, 100));
    assert.equal(stopped, false, "stop() KHÔNG được trả về khi push `down` còn đang bay");
    assert.equal(finished.includes("down"), false);

    releaseDown?.();
    await stopping;
    assert.equal(stopped, true);
    assert.equal(finished.includes("down"), true, "push `down` phải hoàn tất trước khi dừng");
  });

  it("CA REVIEW VÒNG 7: tin hỏng đến TRONG LÚC đang dừng ⇒ nhịp flush cuối vẫn phải đẩy `down`", async () => {
    const pushes: Push[] = [];
    let releaseFirstUp: (() => void) | undefined;
    let held = false;

    globalThis.fetch = (async (url: URL | RequestInfo, init?: RequestInit) => {
      const u = new URL(String(url));
      if (u.hostname === "kuma.test") {
        const status = u.searchParams.get("status");
        pushes.push({ status, msg: u.searchParams.get("msg") });
        // Giữ nhịp `up` đầu tiên treo — mô phỏng SIGTERM rơi vào giữa một nhịp.
        if (status === "up" && !held) {
          held = true;
          await new Promise<void>((resolve) => {
            releaseFirstUp = resolve;
          });
        }
        return Response.json({ ok: true }, { status: 200 });
      }
      return realFetch(url as RequestInfo, init);
    }) as typeof fetch;

    const baseUrl = await start({ KUMA_PUSH_INTERVAL_MS: "10000" });
    await waitFor(() => (held ? true : undefined), "nhịp up đầu đang treo");

    // Tin hỏng đến khi interval đặt 10s — sẽ KHÔNG có nhịp định kỳ nào kịp đẩy
    // chúng. Chỉ nhịp flush cuối của shutdown mới cứu được cảnh báo này.
    //
    // Cố ý gửi TRƯỚC khi gọi shutdown: sau `server.close()` + `closeAllConnections()`
    // thì kết quả của một request đang bay là không xác định (bị cắt giữa chừng),
    // nên bám vào nó sẽ ra test dở chứng chứ không phải test chặt hơn.
    for (let i = 0; i < 3; i += 1) {
      assert.equal(await post(baseUrl, BAD_PAYLOAD), 200);
    }
    assert.equal(
      pushes.some((p) => p.status === "down"),
      false,
      "chưa nhịp nào chạy — cảnh báo lúc này mới chỉ nằm trong chốt",
    );

    // SIGTERM: đi qua ĐÚNG trình tự shutdown production, không gọi tắt
    // `stopHeartbeat()` — gọi tắt thì đảo thứ tự server.close/stop vẫn xanh.
    let stopped = false;
    const stopping = app?.shutdown().then(() => {
      stopped = true;
    });
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(stopped, false, "shutdown() phải còn đang chờ nhịp treo");

    releaseFirstUp?.();
    await stopping;

    assert.ok(
      pushes.some((p) => p.status === "down" && /PARSE FAIL/.test(p.msg ?? "")),
      "chốt sinh trong lúc dừng phải được nhịp flush cuối đẩy đi",
    );
  });

  it("CA REVIEW VÒNG 8: hai signal gọi chồng nhau ⇒ CHỈ một lần dừng, không hai nhịp flush song song", async () => {
    let concurrent = 0;
    let maxConcurrent = 0;
    globalThis.fetch = (async (url: URL | RequestInfo, init?: RequestInit) => {
      const u = new URL(String(url));
      if (u.hostname === "kuma.test") {
        concurrent += 1;
        maxConcurrent = Math.max(maxConcurrent, concurrent);
        await new Promise((r) => setTimeout(r, 30));
        concurrent -= 1;
        return Response.json({ ok: true }, { status: 200 });
      }
      return realFetch(url as RequestInfo, init);
    }) as typeof fetch;

    await start({ KUMA_PUSH_INTERVAL_MS: "10000" });
    // SIGTERM rồi SIGINT ngay sau — cùng lúc, như lúc máy tắt thật.
    await Promise.all([app?.shutdown(), app?.shutdown(), app?.stopHeartbeat?.()]);
    assert.equal(maxConcurrent, 1, "không được có hai nhịp push chạy song song");
  });

  it("CA REVIEW VÒNG 8: nhịp flush cuối THẤT BẠI ⇒ thử lại, không nuốt chốt", async () => {
    const pushes: Push[] = [];
    let downAttempts = 0;
    globalThis.fetch = (async (url: URL | RequestInfo, init?: RequestInit) => {
      const u = new URL(String(url));
      if (u.hostname === "kuma.test") {
        const status = u.searchParams.get("status");
        if (status === "down") {
          downAttempts += 1;
          // Lần đẩy `down` đầu tiên hỏng (Access chặn: 200 + HTML).
          if (downAttempts === 1) return new Response("<html>login</html>", { status: 200 });
        }
        pushes.push({ status, msg: u.searchParams.get("msg") });
        return Response.json({ ok: true }, { status: 200 });
      }
      return realFetch(url as RequestInfo, init);
    }) as typeof fetch;

    const baseUrl = await start({ KUMA_PUSH_INTERVAL_MS: "10000" });
    for (let i = 0; i < 3; i += 1) await post(baseUrl, BAD_PAYLOAD);

    await app?.shutdown();
    assert.ok(downAttempts >= 2, "flush hỏng phải được THỬ LẠI, không bỏ cuộc sau 1 lần");
    assert.ok(
      pushes.some((p) => p.status === "down" && /PARSE FAIL/.test(p.msg ?? "")),
      "cảnh báo phải tới được Kuma ở lần thử sau",
    );
  });

  it("thiếu KUMA_PUSH_URL ⇒ không dựng heartbeat, và app vẫn chạy (có cảnh báo)", async () => {
    captureKumaPushes();
    app = await bootstrap({
      pool: fakePool,
      listen: true,
      env: { PORT: "0", ZALO_WEBHOOK_SECRET: SECRET },
    });
    assert.equal(app.stopHeartbeat, undefined, "không có URL thì không dựng interval vô ích");
  });

  it("bộ đếm lộ ra ở /health để tra ca B, nhưng /health VẪN 200 khi parse đang hỏng", async () => {
    captureKumaPushes();
    const baseUrl = await start();
    for (let i = 0; i < 3; i += 1) await post(baseUrl, BAD_PAYLOAD);

    const res = await fetch(`${baseUrl}/health`);
    assert.equal(res.status, 200, "/health phải xanh khi process còn sống");
    const body = (await res.json()) as {
      status: string;
      parseAlert?: { alerting: boolean; totalFailures: number };
    };
    assert.equal(body.status, "ok");
    assert.equal(body.parseAlert?.alerting, true);
    assert.equal(body.parseAlert?.totalFailures, 3);
    // `/health` KHÔNG được xoá chốt — chỉ heartbeat mới được.
    assert.equal(app?.parseAlert.snapshot().alerting, true);
  });
});
