import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { toNodeHandler } from "better-auth/node";

/**
 * Khoá lại GIẢ ĐỊNH mà cả thiết kế mount đang dựa vào
 * (`.ai/PLAN-auth-google-oauth.md` §4 Q2).
 *
 * Bối cảnh: gói tích hợp NestJS chính thống bắt đặt `bodyParser: false` toàn
 * ứng dụng. Ta KHÔNG làm vậy, vì
 * `IdempotencyPreReservationInterceptor` đọc `req.body` để dựng Canonical
 * Request Hash — tắt body parser sẽ làm hash SAI trên cả 21 route Bot Gateway,
 * âm thầm, không có tín hiệu nào.
 *
 * Thay vào đó `main.ts` mount `toNodeHandler` SAU body parser mặc định, dựa
 * vào nhánh dự phòng của `better-call` (`getRequest`: stream đã bị đọc hết ⇒
 * dựng lại body từ `req.body` đã parse).
 *
 * Nếu bản `better-auth`/`better-call` sau này bỏ nhánh dự phòng đó, test này
 * PHẢI đỏ — chứ không phải để production phát hiện hộ. Đó là lý do nó tồn tại.
 */
describe("Better Auth mount — không phá body parser của route khác", () => {
  let server: http.Server;
  let baseUrl: string;
  let seenBodyOnNormalRoute: unknown;

  beforeAll(async () => {
    const app = express();

    // Dựng LẠI thứ tự middleware mà `main.ts` dùng (body parser chạy TRƯỚC,
    // rồi mới tới handler Better Auth). Test này KHÔNG import `main.ts` —
    // nó khoá hành vi của `better-call` dưới thứ tự đó, không khoá việc
    // `main.ts` có giữ đúng thứ tự hay không. Đổi thứ tự trong `main.ts` thì
    // test này vẫn xanh; phần đó do boot container thật kiểm.
    app.use(express.json());

    // Handler giả đóng vai Better Auth: đọc body từ Request chuẩn web và trả
    // lại nguyên văn. Nếu body bị mất vì `express.json()` đã hút hết stream,
    // chỗ này sẽ trả rỗng và test đỏ.
    app.use(
      "/api/auth",
      toNodeHandler(async (request: Request) => {
        const raw = await request.text();
        return new Response(raw, {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }),
    );

    app.post("/normal", (req, res) => {
      seenBodyOnNormalRoute = req.body;
      res.json({ ok: true });
    });

    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("route Better Auth VẪN nhận được body dù express.json() đã parse trước", async () => {
    const res = await fetch(`${baseUrl}/api/auth/sign-in/social`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "google" }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ provider: "google" });
  });

  it("route thường VẪN có req.body — Canonical Request Hash không bị đụng", async () => {
    seenBodyOnNormalRoute = undefined;

    const res = await fetch(`${baseUrl}/normal`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cohort_id: 7 }),
    });

    expect(res.status).toBe(200);
    // Đây là khẳng định thật sự quan trọng: `undefined` ở đây nghĩa là
    // idempotency đã hỏng âm thầm.
    expect(seenBodyOnNormalRoute).toEqual({ cohort_id: 7 });
  });
});
