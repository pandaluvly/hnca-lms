import type * as SentryTypes from "@sentry/node";

/**
 * Finding review 2026-08-31: `sendDefaultPii: false` chỉ chặn SDK TỰ ĐÍNH
 * KÈM header/body/IP — nó KHÔNG đụng gì tới `exception.message`, mà đó đúng
 * là đường leak đã được nêu tên (lỗi driver in cả connection string).
 * `beforeSend` là thứ chặn đường đó.
 *
 * Test chấm `beforeSend` THẬT được đăng ký qua `Sentry.init` (bắt lại từ
 * tham số init), KHÔNG gọi thẳng một hàm nội bộ — gỡ `beforeSend` khỏi
 * config là test phải đỏ.
 *
 * `@sentry/node` phải mock bằng `jest.mock`, không `jest.spyOn`: export của
 * nó là getter chỉ-đọc nên `spyOn` ném "not declared configurable".
 */
const initMock = jest.fn();
jest.mock("@sentry/node", () => ({
  init: (...args: unknown[]) => initMock(...args),
  captureException: jest.fn(),
  flush: jest.fn().mockResolvedValue(true),
}));

type BeforeSend = (event: SentryTypes.ErrorEvent) => SentryTypes.ErrorEvent;

const OLD_DSN = process.env.SENTRY_DSN;

describe("initSentry — beforeSend scrubber (§V9 + §11.4)", () => {
  beforeEach(() => {
    jest.resetModules();
    initMock.mockClear();
  });

  afterEach(() => {
    if (OLD_DSN === undefined) delete process.env.SENTRY_DSN;
    else process.env.SENTRY_DSN = OLD_DSN;
  });

  /** Init với DSN giả rồi trả về đúng `beforeSend` mà code thật đã đăng ký. */
  function initAndGetBeforeSend(): BeforeSend {
    process.env.SENTRY_DSN = "https://key@glitchtip.example.invalid/1";
    // require sau `resetModules()` — `initialized` là biến module-level, phải
    // nạp lại mỗi test, nếu không test thứ hai trở đi sẽ bị early-return.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require("./sentry") as typeof import("./sentry");

    expect(mod.initSentry()).toBe(true);
    const options = initMock.mock.calls[0]?.[0] as { beforeSend?: BeforeSend } | undefined;
    if (!options?.beforeSend) {
      throw new Error("Sentry.init được gọi mà KHÔNG có beforeSend — đường leak đang mở");
    }
    return options.beforeSend;
  }

  function deepNest(leaf: string, levels: number): Record<string, unknown> {
    let o: Record<string, unknown> = { f: leaf };
    for (let i = 0; i < levels; i++) o = { nest: o };
    return o;
  }

  function errorEvent(partial: Record<string, unknown>): SentryTypes.ErrorEvent {
    return { type: undefined, ...partial } as SentryTypes.ErrorEvent;
  }

  it("đăng ký beforeSend khi init (gỡ nó ra là leak, nên đây là assertion riêng)", () => {
    expect(initAndGetBeforeSend()).toBeDefined();
  });

  it("init với sendDefaultPii=false và tracesSampleRate=0 (hai cờ là quyết định, không phải mặc định)", () => {
    initAndGetBeforeSend();
    const options = initMock.mock.calls[0]?.[0] as Record<string, unknown>;

    expect(options.sendDefaultPii).toBe(false);
    expect(options.tracesSampleRate).toBe(0);
  });

  it("scrub connection string trong exception.value — ca lo ngại đã nêu đích danh", () => {
    const beforeSend = initAndGetBeforeSend();

    const out = beforeSend(
      errorEvent({
        exception: { values: [{ value: "connect ETIMEDOUT postgresql://hnca:sieu-bi-mat@10.0.0.9:5432/hnca" }] },
      }),
    );

    expect(JSON.stringify(out)).not.toContain("sieu-bi-mat");
    // Phần chẩn đoán phải còn — scrub không được làm stack trace vô dụng.
    expect(JSON.stringify(out)).toContain("ETIMEDOUT");
  });

  it("xoá `vars` của mọi stack frame — biến cục bộ là chỗ giá trị thật dễ nằm nhất", () => {
    const beforeSend = initAndGetBeforeSend();

    const out = beforeSend(
      errorEvent({
        exception: {
          values: [
            {
              value: "boom",
              stacktrace: { frames: [{ filename: "a.ts", vars: { botToken: "gia-tri-that-cua-token" } }] },
            },
          ],
        },
      }),
    );

    expect(JSON.stringify(out)).not.toContain("gia-tri-that-cua-token");
    expect(out.exception?.values?.[0]?.stacktrace?.frames?.[0]?.vars).toBeUndefined();
    expect(out.exception?.values?.[0]?.stacktrace?.frames?.[0]?.filename).toBe("a.ts");
  });

  it("scrub cả event.message (không chỉ exception)", () => {
    const beforeSend = initAndGetBeforeSend();

    const out = beforeSend(errorEvent({ message: "redis://default:mat-khau@10.0.0.5:6379 mất kết nối" }));

    expect(JSON.stringify(out)).not.toContain("mat-khau");
  });

  it("scrub breadcrumb.message và giá trị chuỗi trong breadcrumb.data (console/http integration bật mặc định)", () => {
    const beforeSend = initAndGetBeforeSend();

    const out = beforeSend(
      errorEvent({
        breadcrumbs: [
          { message: "GET postgresql://hnca:pass-trong-breadcrumb@db:5432/x" },
          { data: { url: "https://api.example/v1/x?token=Bearer sieu-bi-mat-query", status_code: 500 } },
        ],
      }),
    );

    const dumped = JSON.stringify(out);
    expect(dumped).not.toContain("pass-trong-breadcrumb");
    expect(dumped).not.toContain("sieu-bi-mat-query");
    // Giá trị KHÔNG phải chuỗi phải giữ nguyên kiểu — scrub không được làm hỏng shape.
    expect(out.breadcrumbs?.[1]?.data?.status_code).toBe(500);
  });

  it("event rỗng vẫn đi qua được, không throw", () => {
    const beforeSend = initAndGetBeforeSend();
    expect(() => beforeSend(errorEvent({}))).not.toThrow();
  });

  it("vắng SENTRY_DSN -> KHÔNG gọi Sentry.init (điều kiện để merge trước khi dựng DSN thật)", () => {
    delete process.env.SENTRY_DSN;
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require("./sentry") as typeof import("./sentry");

    expect(mod.initSentry()).toBe(false);
    expect(initMock).not.toHaveBeenCalled();
  });

  // --- Các đường rò review độc lập 2026-08-31 chỉ ra (bịt ở CẢ HAI app) ---

  it("scrub event.extra — hàng rào cuối, KHÔNG dựa vào kỷ luật của caller", () => {
    const out = initAndGetBeforeSend()(errorEvent({ extra: { conn: "postgresql://u:PASS_EXTRA@h/db", attempts: 3 } }));
    expect(JSON.stringify(out)).not.toContain("PASS_EXTRA");
    expect((out.extra as Record<string, unknown>).attempts).toBe(3);
  });

  it("scrub event.tags / contexts / user", () => {
    const out = initAndGetBeforeSend()(
      errorEvent({
        tags: { dsn: "Bearer TOKEN_TAG" },
        contexts: { custom: { conn: "redis://d:PASS_CTX@h:6379" } },
        user: { note: "Bearer TOKEN_USER" },
      }),
    );
    const d = JSON.stringify(out);
    expect(d).not.toContain("TOKEN_TAG");
    expect(d).not.toContain("PASS_CTX");
    expect(d).not.toContain("TOKEN_USER");
  });

  it("scrub mechanism.data", () => {
    const out = initAndGetBeforeSend()(
      errorEvent({ exception: { values: [{ value: "boom", mechanism: { type: "generic", data: { url: "Bearer TOKEN_MECH" } } }] } }),
    );
    expect(JSON.stringify(out)).not.toContain("TOKEN_MECH");
  });

  it("breadcrumb.data LỒNG NHAU cũng bị scrub — bản cũ chỉ đi 1 tầng nên lọt", () => {
    const out = initAndGetBeforeSend()(
      errorEvent({ breadcrumbs: [{ data: { req: { headers: { auth: "Bearer TOKEN_LONG" } } } }] }),
    );
    expect(JSON.stringify(out)).not.toContain("TOKEN_LONG");
  });

  it("quá sâu -> BỎ giá trị (không chứng minh được là sạch thì không gửi)", () => {
    const out = initAndGetBeforeSend()(errorEvent({ extra: deepNest("BI_MAT_RAT_SAU", 14) }));
    const d = JSON.stringify(out);
    expect(d).not.toContain("BI_MAT_RAT_SAU");
    expect(d).toContain("[REDACTED:too-deep]");
  });

  it("event.request bị XOÁ query/cookies/headers — sendDefaultPii:false KHÔNG cắt query string", () => {
    const out = initAndGetBeforeSend()(
      errorEvent({
        request: {
          url: "https://api.hnca/v1/x?token=abc123",
          query_string: "token=abc123",
          cookies: { s: "SESSION_BI_MAT" },
          headers: { a: "Bearer X" },
          method: "POST",
        },
      }),
    );
    const d = JSON.stringify(out);
    expect(d).not.toContain("SESSION_BI_MAT");
    expect(d).not.toContain("abc123");
    const req = out.request as Record<string, unknown>;
    expect(req.url).toBe("https://api.hnca/[REDACTED-PATH]");
    expect(req.method).toBe("POST");
  });

  it("scrub context_line / pre_context / post_context — mã nguồn quanh dòng lỗi ĐI THEO event", () => {
    const out = initAndGetBeforeSend()(
      errorEvent({
        exception: {
          values: [
            {
              value: "boom",
              stacktrace: {
                frames: [
                  {
                    filename: "a.ts",
                    pre_context: ['  const conn = "postgresql://u:PASS_PRE@h/db";'],
                    context_line: '  const tok = "Bearer TOKEN_CTX";',
                    post_context: ['  const r = "redis://d:PASS_POST@h:6379";'],
                  },
                ],
              },
            },
          ],
        },
      }),
    );
    const d = JSON.stringify(out);
    expect(d).not.toContain("PASS_PRE");
    expect(d).not.toContain("TOKEN_CTX");
    expect(d).not.toContain("PASS_POST");
    expect(d).toContain("const conn");
  });

  it("P1: breadcrumb HTTP — token trong ĐƯỜNG DẪN URL không được rời process", () => {
    const out = initAndGetBeforeSend()(
      errorEvent({
        breadcrumbs: [
          { category: "http", data: { url: "https://status.example.invalid/api/push/KUMA_SHORT_TOKEN", "http.query": "?status=up", status_code: 200 } },
        ],
      }),
    );
    const d = JSON.stringify(out);
    expect(d).not.toContain("KUMA_SHORT_TOKEN");
    expect(d).not.toContain("status=up");
    expect(d).toContain("https://status.example.invalid");
  });

  it("P2: redact theo TÊN KHOÁ — bắt secret NGẮN, VÔ HÌNH DẠNG mà regex bỏ lọt", () => {
    const out = initAndGetBeforeSend()(
      errorEvent({ extra: { password: "abc123", token: "short-secret", email: "hocvien@example.com" }, user: { sdt: "0901234567" } }),
    );
    const d = JSON.stringify(out);
    expect(d).not.toContain("abc123");
    expect(d).not.toContain("short-secret");
    expect(d).not.toContain("hocvien@example.com");
    expect(d).not.toContain("0901234567");
  });

  it("P1: PII trong CHUỖI TỰ DO — không có tên khoá nào tố cáo", () => {
    const out = initAndGetBeforeSend()(
      errorEvent({ exception: { values: [{ value: "khong tim thay user hocvien@example.com sdt 0901234567" }] } }),
    );
    const d = JSON.stringify(out);
    expect(d).not.toContain("hocvien@example.com");
    expect(d).not.toContain("0901234567");
    expect(d).toContain("khong tim thay user");
  });

  it("P2: vòng lặp tham chiếu -> CẮT, không ném (ném = Sentry nuốt mất event gốc)", () => {
    const cyclic: Record<string, unknown> = { name: "vong" };
    cyclic.self = cyclic;
    let out: unknown;
    expect(() => { out = initAndGetBeforeSend()(errorEvent({ extra: { cyclic } })); }).not.toThrow();
    expect(JSON.stringify(out)).toContain("[REDACTED:cycle]");
  });

  it("khoá mang URL -> hạ xuống ORIGIN; account_number redact toàn phần", () => {
    const out = initAndGetBeforeSend()(
      errorEvent({ extra: { KUMA_PUSH_URL: "https://status.example.invalid/api/push/SHORT_TOKEN", account_number: "12345678" } }),
    );
    const d = JSON.stringify(out);
    expect(d).not.toContain("SHORT_TOKEN");
    expect(d).not.toContain("12345678");
    expect(d).toContain("https://status.example.invalid");
  });

  it("vòng 8: URL trong chuỗi tự do + giá trị lồng dưới khoá URL", () => {
    const out = initAndGetBeforeSend()(
      errorEvent({
        exception: { values: [{ value: "goi https://status.example.invalid/api/push/SHORT_PATH_TOKEN that bai" }] },
        extra: { urls: ["https://n8n.test/hook/TOK_ARR"], cfg: { endpoint: "https://x.test/p/TOK_NESTED" } },
      }),
    );
    const d = JSON.stringify(out);
    expect(d).not.toContain("SHORT_PATH_TOKEN");
    expect(d).not.toContain("TOK_ARR");
    expect(d).not.toContain("TOK_NESTED");
    expect(d).toContain("https://status.example.invalid");
    expect(d).toContain("that bai");
  });

  it("Opus: tham chiếu dùng chung không báo cycle; headers ngoài request bị xoá; security_context không phải khoá URL", () => {
    const shared = { note: "gia tri dung chung" };
    const out = initAndGetBeforeSend()(
      errorEvent({
        extra: { a: shared, b: shared, security_context: { msg: "khong ket noi duoc" }, cookies: { sid: "SESSION_BI_MAT" } },
        contexts: { response: { headers: { "x-hnca-signature": "CHU_KY_BI_MAT" } } },
      }),
    );
    const extra = out.extra as Record<string, Record<string, unknown>>;
    expect(extra.b?.note).toBe("gia tri dung chung");
    expect(extra.security_context?.msg).toBe("khong ket noi duoc");
    const d = JSON.stringify(out);
    expect(d).not.toContain("CHU_KY_BI_MAT");
    expect(d).not.toContain("SESSION_BI_MAT");
  });

  it("sol-cuối: URL tương đối + query param nhạy cảm; khoá URL camelCase; không tái phát over-redact", () => {
    const out = initAndGetBeforeSend()(
      errorEvent({
        exception: { values: [{ value: "GET /reset?token=abc123 that bai" }] },
        extra: { callbackUrl: "/reset/SHORT_TOKEN", securityContext: { msg: "van con" } },
      }),
    );
    const d = JSON.stringify(out);
    expect(d).not.toContain("abc123");
    expect(d).not.toContain("SHORT_TOKEN");
    expect(d).toContain("token=");
    expect(d).toContain("that bai");
    expect((out.extra as Record<string, Record<string, unknown>>).securityContext?.msg).toBe("van con");
  });

  it("ContextLines PHẢI bị tắt (đối xứng với worker)", () => {
    initAndGetBeforeSend();
    const o = initMock.mock.calls[0]?.[0] as { integrations?: (d: unknown) => Array<{ name: string }> };
    expect(typeof o.integrations).toBe("function");
    const kept = o.integrations!([{ name: "ContextLines" }, { name: "Http" }]);
    expect(kept.some((i) => i.name === "ContextLines")).toBe(false);
    expect(kept.some((i) => i.name === "Http")).toBe(true);
  });
});
