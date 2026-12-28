import {
  BETTER_AUTH_CONNECTION_TIMEOUT_MS,
  BETTER_AUTH_QUERY_TIMEOUT_MS,
  BETTER_AUTH_SCHEMA,
  BETTER_AUTH_STATEMENT_TIMEOUT_MS,
  betterAuthPoolOptions,
  createBetterAuthPool,
  defaultPoolErrorHandler,
} from "./auth.pool";

const DSN = "postgresql://u:p@127.0.0.1:1/none";

/**
 * Regression gate cho những mảnh ĐÃ TỪNG có bug thật, do review độc lập bắt
 * (Claude Opus qua Fleet, 2026-09-03, vòng 3 → 6). File này KHÔNG import
 * `better-auth` chính vì lý do đó: `better-auth` là ESM-only, kéo vào jest
 * phải nới `transformIgnorePatterns` dùng chung cho toàn suite.
 */
describe("betterAuthPoolOptions — thứ THỰC SỰ gửi cho Postgres", () => {
  /**
   * Vòng 6 bắt: test cũ tên là "dùng đúng schema auth" nhưng chỉ assert một
   * hằng chuỗi — xoá `search_path` khỏi Pool thì test vẫn xanh. Nay assert
   * đúng chuỗi `options` được truyền vào `new Pool`.
   */
  it("chuỗi options gồm CẢ search_path lẫn statement_timeout", () => {
    const opts = betterAuthPoolOptions();
    expect(opts).toContain(`search_path=${BETTER_AUTH_SCHEMA}`);
    expect(opts).toContain(`statement_timeout=${BETTER_AUTH_STATEMENT_TIMEOUT_MS}`);
  });

  it("pool thật sự NHẬN chuỗi options đó (không chỉ là hằng nằm chơi)", async () => {
    const pool = createBetterAuthPool(DSN);
    try {
      expect((pool.options as { options?: string }).options).toBe(
        betterAuthPoolOptions(),
      );
    } finally {
      await pool.end().catch(() => undefined);
    }
  });

  it("statement_timeout (server, huỷ thật) phải THẤP HƠN query_timeout (client, chỉ bỏ chờ)", () => {
    // Ngược lại thì client bỏ chờ trước, còn câu lệnh vẫn chạy giữ khoá trên
    // server — đúng thứ đặt statement_timeout để tránh.
    expect(BETTER_AUTH_STATEMENT_TIMEOUT_MS).toBeLessThan(
      BETTER_AUTH_QUERY_TIMEOUT_MS,
    );
  });

  it("pool nhận cả connectionTimeoutMillis và query_timeout", async () => {
    const pool = createBetterAuthPool(DSN);
    try {
      const o = pool.options as {
        connectionTimeoutMillis?: number;
        query_timeout?: number;
      };
      expect(o.connectionTimeoutMillis).toBe(BETTER_AUTH_CONNECTION_TIMEOUT_MS);
      expect(o.query_timeout).toBe(BETTER_AUTH_QUERY_TIMEOUT_MS);
    } finally {
      await pool.end().catch(() => undefined);
    }
  });
});

describe("createBetterAuthPool — listener error là BẮT BUỘC", () => {
  /**
   * `pg-pool` phát `"error"` vô điều kiện khi client RẢNH bị rớt (Postgres
   * restart / Coolify redeploy). `Pool` là `EventEmitter`: phát `"error"` mà
   * không có listener ⇒ Node NÉM ⇒ uncaught exception ⇒ sập cả `hnca-api`.
   *
   * Gỡ dòng `pool.on("error", ...)` ⇒ hai test này đỏ.
   */
  it("pool có đăng ký listener 'error'", async () => {
    const pool = createBetterAuthPool(DSN);
    try {
      expect(pool.listenerCount("error")).toBeGreaterThan(0);
    } finally {
      await pool.end().catch(() => undefined);
    }
  });

  it("phát 'error' KHÔNG làm ném lỗi ra ngoài — tiến trình sống sót", async () => {
    const seen: Error[] = [];
    const pool = createBetterAuthPool(DSN, (err) => seen.push(err));
    try {
      expect(() =>
        pool.emit("error", new Error("client rảnh bị rớt"), undefined as never),
      ).not.toThrow();
      expect(seen).toHaveLength(1);
    } finally {
      await pool.end().catch(() => undefined);
    }
  });
});

describe("defaultPoolErrorHandler — tuân §11.4 Zero-Sensitive Logging", () => {
  /**
   * Vòng 5 bắt: bản trước gọi `console.error("...", err)` in NGUYÊN stack ra
   * log ứng dụng, đúng thứ §11.4 cấm — trong khi comment ngay cạnh lại khẳng
   * định là không in. Test này khoá hành vi thật, không khoá lời khai.
   */
  it("log ứng dụng CHỈ ghi logId — không có message, không có stack", () => {
    const spy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const err = new Error("mat-khau-bi-mat-khong-duoc-lot-ra-log");
      defaultPoolErrorHandler(err);

      expect(spy).toHaveBeenCalledTimes(1);
      const logged = spy.mock.calls[0]?.join(" ") ?? "";
      expect(logged).toMatch(/logId=[0-9a-f-]{36}/);
      expect(logged).not.toContain("mat-khau-bi-mat-khong-duoc-lot-ra-log");
      expect(logged).not.toContain("Error:");
      // Chỉ MỘT tham số: truyền thêm `err` là stack lọt vào log ứng dụng.
      expect(spy.mock.calls[0]).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });
});
