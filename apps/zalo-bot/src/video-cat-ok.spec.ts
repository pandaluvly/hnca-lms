import assert from "node:assert/strict";
import http from "node:http";
import { afterEach, describe, it } from "node:test";
import { createWebhookServer, laTraLoiOk } from "./server.js";
import { createAssistantApiClient, type AssistantApiClient, type VideoCatOkOutcome } from "./assistant-api.js";
import type { ZaloBotApi } from "./types.js";

const SECRET = "video-cat-ok-secret";

type Outbound = { chatId: string; text: string; kind: string };

async function startServer(assistantApiClient: AssistantApiClient, outbound: Outbound[]) {
  const zaloClient: ZaloBotApi = {
    getMe: async () => ({ ok: true, result: { display_name: "Bot HNCA" } }),
    sendMessage: async () => ({ ok: true }),
  };
  const server = createWebhookServer({
    pool: {} as never,
    secretToken: SECRET,
    zaloClient,
    botDisplayName: "Bot HNCA",
    privacyNoticeEnabled: false,
    insertEventFn: async () => ({ inserted: true }),
    assistantApiClient,
    sendOutbound: async (chatId, text, kind) => {
      outbound.push({ chatId, text, kind });
      return { ok: true };
    },
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, url: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
}

async function post(url: string, text: string, chatType: "PRIVATE" | "GROUP" = "PRIVATE") {
  const response = await fetch(`${url}/webhook`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Secret-Token": SECRET },
    body: JSON.stringify({
      event_name: "message.text.received",
      message: {
        message_id: `m-${Math.random()}`,
        chat: { id: "chat-1", chat_type: chatType },
        from: { id: "user-1", is_bot: false },
        text,
      },
    }),
  });
  assert.equal(response.status, 200);
}

async function waitFor(condition: () => boolean, label: string) {
  const deadline = Date.now() + 1000;
  while (!condition()) {
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function fakeClient(okResult: () => Promise<VideoCatOkOutcome>) {
  const calls = { ok: [] as string[], ask: [] as string[] };
  const client: AssistantApiClient = {
    ask: async (input) => {
      calls.ask.push(input.message ?? "");
      return { kind: "reply", text: "tra loi Be Thong" };
    },
    unsupportedFile: async () => ({ kind: "reply", text: "fixed" }),
    linkByPhone: async () => "error",
    videoCatOk: async (input) => {
      calls.ok.push(input.zaloUserId);
      return okResult();
    },
  };
  return { client, calls };
}

describe("chặn \"ok\" duyệt cắt video", () => {
  const servers: http.Server[] = [];
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    })));
  });

  it("chuẩn hoá: nhận ok/oke kèm hoa thường, dấu câu, khoảng trắng hai đầu", () => {
    for (const text of ["ok", "OK", "Ok.", " ok! ", "oke", "OKE!!", "...ok"]) assert.equal(laTraLoiOk(text), true, text);
    for (const text of ["okay", "ok nhé", "o k", "không ok", ""]) assert.equal(laTraLoiOk(text), false, text);
  });

  it("da_nhan: trả lời xác nhận, không hỏi Bé Thông, không typing", async () => {
    const { client, calls } = fakeClient(async () => ({ kind: "da_nhan", cohortCode: "NC-K01", soBuoiHoc: 5, link: "https://x.test/l" }));
    const outbound: Outbound[] = [];
    const app = await startServer(client, outbound);
    servers.push(app.server);
    await post(app.url, "Ok.");
    await waitFor(() => outbound.length === 1, "reply");
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.deepEqual(calls.ok, ["user-1"]);
    assert.deepEqual(calls.ask, []);
    assert.deepEqual(outbound, [{ chatId: "chat-1", kind: "reply", text: "Đã nhận. Đang cắt video Buổi 5 · NC-K01; xong sẽ mở cho học viên." }]);
  });

  it("nhieu_buoi: trả số video và link", async () => {
    const { client, calls } = fakeClient(async () => ({ kind: "nhieu_buoi", soBuoi: 2, link: "https://x.test/quan-tri" }));
    const outbound: Outbound[] = [];
    const app = await startServer(client, outbound);
    servers.push(app.server);
    await post(app.url, "oke");
    await waitFor(() => outbound.length === 1, "reply");
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.deepEqual(calls.ask, []);
    assert.equal(outbound[0]?.text, "Đang có 2 video chờ duyệt, anh duyệt từng video trên trang quản trị: https://x.test/quan-tri");
  });

  it("khong_ap_dung và lỗi API: tin đi tiếp vào Bé Thông như thường", async () => {
    for (const okResult of [
      async (): Promise<VideoCatOkOutcome> => ({ kind: "khong_ap_dung" }),
      async (): Promise<VideoCatOkOutcome> => { throw new Error("mang loi"); },
    ]) {
      const { client, calls } = fakeClient(okResult);
      const outbound: Outbound[] = [];
      const app = await startServer(client, outbound);
      servers.push(app.server);
      const warn = console.warn;
      console.warn = () => undefined;
      try {
        await post(app.url, "OK");
        await waitFor(() => outbound.length === 2, "assistant reply");
      } finally {
        console.warn = warn;
      }
      assert.deepEqual(calls.ok, ["user-1"]);
      assert.deepEqual(calls.ask, ["OK"]);
      assert.deepEqual(outbound.map((item) => item.kind), ["typing", "reply"]);
      assert.equal(outbound[1]?.text, "tra loi Be Thong");
    }
  });

  it("tin thường và tin nhóm không gọi API duyệt", async () => {
    const { client, calls } = fakeClient(async () => ({ kind: "da_nhan", cohortCode: "X", soBuoiHoc: 1, link: "https://x.test" }));
    const outbound: Outbound[] = [];
    const app = await startServer(client, outbound);
    servers.push(app.server);
    await post(app.url, "@Bot HNCA ok", "GROUP");
    await waitFor(() => outbound.length === 2, "group reply");
    await post(app.url, "ok nhé");
    await waitFor(() => outbound.length === 4, "private reply");
    assert.deepEqual(calls.ok, []);
    assert.deepEqual(calls.ask, ["ok", "ok nhé"]);
    assert.deepEqual(outbound.map((item) => item.kind), ["typing", "group_reply", "typing", "reply"]);
  });
});

describe("createAssistantApiClient.videoCatOk", () => {
  const servers: http.Server[] = [];
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  });

  async function api(status: number, body: unknown) {
    const seen: Array<{ path: string; key: string | undefined; body: string }> = [];
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        seen.push({ path: req.url ?? "", key: req.headers["x-service-key"] as string | undefined, body: Buffer.concat(chunks).toString() });
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(body));
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const client = createAssistantApiClient({ baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`, serviceSecret: "s3", timeoutMs: 2000 });
    return { client, seen };
  }

  it("gọi đúng route kèm khoá dịch vụ và đọc ba kết quả; lỗi/HTTP hỏng ⇒ khong_ap_dung", async () => {
    const daNhan = await api(200, { data: { ket_qua: "da_nhan", cohort_code: "NC-K01", so_buoi_hoc: 5, link: "https://w.test/a" } });
    assert.deepEqual(await daNhan.client.videoCatOk!({ zaloUserId: "z1" }), { kind: "da_nhan", cohortCode: "NC-K01", soBuoiHoc: 5, link: "https://w.test/a" });
    assert.deepEqual(daNhan.seen, [{ path: "/v1/channels/zalo/video-cat/ok", key: "s3", body: JSON.stringify({ zalo_user_id: "z1" }) }]);

    const nhieu = await api(200, { data: { ket_qua: "nhieu_buoi", so_buoi: 3, link: "https://w.test/b" } });
    assert.deepEqual(await nhieu.client.videoCatOk!({ zaloUserId: "z1" }), { kind: "nhieu_buoi", soBuoi: 3, link: "https://w.test/b" });

    const khong = await api(200, { data: { ket_qua: "khong_ap_dung" } });
    assert.deepEqual(await khong.client.videoCatOk!({ zaloUserId: "z1" }), { kind: "khong_ap_dung" });

    const warn = console.warn;
    console.warn = () => undefined;
    try {
      const loi = await api(500, { error: { code: "INTERNAL" } });
      assert.deepEqual(await loi.client.videoCatOk!({ zaloUserId: "z1" }), { kind: "khong_ap_dung" });
      const linkLa = await api(200, { data: { ket_qua: "nhieu_buoi", so_buoi: 3, link: "javascript:x" } });
      assert.deepEqual(await linkLa.client.videoCatOk!({ zaloUserId: "z1" }), { kind: "khong_ap_dung" });
    } finally {
      console.warn = warn;
    }
  });
});
