import { loadChaosDb01Env } from "./chaos-db-01-env";
import { validateEnv } from "./env.schema";

/**
 * `validateEnv()` phải boot được với ĐÚNG bộ biến môi trường mà job `api` của
 * `.github/workflows/ci.yml` dùng để khởi động `hnca-api` thật ở bước "CHAOS-DB-01 setup"
 * (không có `ANTHROPIC_API_KEY`) — route trợ lý tự trả 502 riêng, không kéo sập cả process.
 */
const CHAOS_DB_01_ENV = loadChaosDb01Env();

describe("validateEnv — CHAOS-DB-01 env block đọc trực tiếp từ ci.yml", () => {
  it("bộ env đọc được từ ci.yml có DATABASE_URL (job-level) VÀ các biến step-level, KHÔNG có ANTHROPIC_API_KEY", () => {
    // Xác nhận việc đọc/hợp nhất YAML tự nó đúng, TRƯỚC khi dùng bộ env này kiểm validateEnv —
    // nếu bước đọc sai (ví dụ chỉ lấy step-level, thiếu DATABASE_URL), test dưới vẫn có thể
    // "boot OK" một cách tình cờ mà không thật sự canh được block CHAOS-DB-01 thật.
    expect(CHAOS_DB_01_ENV.DATABASE_URL).toBe("postgresql://postgres:postgres@localhost:5432/hnca_test");
    expect(CHAOS_DB_01_ENV.GEMINI_API_KEY).toBeTruthy();
    expect(CHAOS_DB_01_ENV.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it("boot OK với đúng env block CHAOS-DB-01 của CI, KHÔNG có ANTHROPIC_API_KEY", () => {
    expect(() => validateEnv(CHAOS_DB_01_ENV)).not.toThrow();
    const config = validateEnv(CHAOS_DB_01_ENV);
    expect(config.ANTHROPIC_API_KEY).toBeUndefined();
    // ASSISTANT_LLM_MODEL vẫn có default dù thiếu ANTHROPIC_API_KEY — hai biến độc lập nhau.
    expect(config.ASSISTANT_LLM_MODEL).toBe("claude-sonnet-5");
  });

  it("ANTHROPIC_API_KEY có mặt và hợp lệ thì được giữ nguyên", () => {
    const fakeKey = "sk-ant-fake-for-test";
    const config = validateEnv({ ...CHAOS_DB_01_ENV, ANTHROPIC_API_KEY: fakeKey });
    expect(config.ANTHROPIC_API_KEY).toBe(fakeKey);
  });

  /**
   * Một biến CÓ MẶT nhưng rỗng/toàn khoảng trắng (`ANTHROPIC_API_KEY=` trong `.env`, hoặc biến
   * môi trường rỗng trên Coolify/compose) phải coi như VẮNG MẶT ở TẦNG VALIDATE — `undefined`,
   * không phải một chuỗi rỗng bị `z.string().min(1)` từ chối và làm sập boot. Xem `env.schema.ts`
   * cho lý do dùng `z.preprocess`. `ConfigService.get()` thật (NestJS) vẫn có thể trả `process.env`
   * thô khi giá trị validate là `undefined` — chỗ đó được canh riêng ở
   * `assistant.module.spec.ts` (factory `.trim()`), KHÔNG phải bằng `validateEnv()` trần.
   */
  it.each(["", "   ", "\t\n"])(
    "ANTHROPIC_API_KEY rỗng/toàn khoảng trắng (%j) ⇒ coi như vắng mặt, boot OK, key undefined",
    (blank) => {
      const config = validateEnv({ ...CHAOS_DB_01_ENV, ANTHROPIC_API_KEY: blank });
      expect(config.ANTHROPIC_API_KEY).toBeUndefined();
    },
  );

  it("ANTHROPIC_API_KEY hoàn toàn vắng mặt (không đặt biến) ⇒ vẫn boot OK, key undefined", () => {
    const config = validateEnv(CHAOS_DB_01_ENV);
    expect(config.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it("agy thiếu một biến bất kỳ ⇒ vẫn boot với Claude-only defaults", () => {
    const config = validateEnv({ ...CHAOS_DB_01_ENV, ASSISTANT_GEMINI_BASE_URL: "http://agy.test/v1", ASSISTANT_GEMINI_KEY: "key" });
    expect(config.ASSISTANT_GEMINI_MODEL).toBeUndefined();
    expect(config.ASSISTANT_GEMINI_DAILY_CAP).toBe(1000);
    expect(config.ASSISTANT_GEMINI_COOLDOWN_S).toBe(300);
    expect(config.ASSISTANT_QUESTION_DEADLINE_MS).toBe(55_000);
    expect(config.ASSISTANT_GEMINI_TIMEOUT_MS).toBe(35_000);
  });

  it("agy URL không hợp lệ ⇒ validateEnv ném", () => {
    expect(() => validateEnv({ ...CHAOS_DB_01_ENV, ASSISTANT_GEMINI_BASE_URL: "not-a-url" })).toThrow();
  });

  it.each([
    ["current Telegram and current Zalo", { BOT_SERVICE_SECRET: "shared-service-secret-that-is-longer-than-thirty-two", ZALO_BOT_SERVICE_SECRET: "shared-service-secret-that-is-longer-than-thirty-two" }],
    ["current Telegram and previous Zalo", { BOT_SERVICE_SECRET: "shared-service-secret-that-is-longer-than-thirty-two", ZALO_BOT_SERVICE_SECRET_PREVIOUS: "shared-service-secret-that-is-longer-than-thirty-two" }],
    ["previous Telegram and current Zalo", { BOT_SERVICE_SECRET_PREVIOUS: "shared-service-secret-that-is-longer-than-thirty-two", ZALO_BOT_SERVICE_SECRET: "shared-service-secret-that-is-longer-than-thirty-two" }],
    ["previous Telegram and previous Zalo", { BOT_SERVICE_SECRET_PREVIOUS: "shared-service-secret-that-is-longer-than-thirty-two", ZALO_BOT_SERVICE_SECRET_PREVIOUS: "shared-service-secret-that-is-longer-than-thirty-two" }],
  ])("rejects service-key values shared between %s", (_scenario, overrides) => {
    expect(() => validateEnv({
      ...CHAOS_DB_01_ENV,
      ...overrides,
    })).toThrow("BOT_SERVICE_SECRET* and ZALO_BOT_SERVICE_SECRET* must be distinct.");
  });

  /**
   * DC-zalo-T1b remediation — `HNCA_WEB_BASE_URL` bắt buộc (dựng link hủy liên kết Zalo trong
   * email báo chính chủ, `ZaloLinkService`). `CHAOS_DB_01_ENV` đã có biến này (2 boot block của
   * `ci.yml`) nên "boot OK" ở trên gián tiếp canh việc đó; hai test dưới canh TRỰC TIẾP, đỏ ngay
   * nếu ai lỡ gỡ dòng schema hoặc trả nó về optional.
   */
  it("thiếu HNCA_WEB_BASE_URL ⇒ validateEnv ném", () => {
    const { HNCA_WEB_BASE_URL: _omit, ...withoutWebBaseUrl } = CHAOS_DB_01_ENV;
    expect(() => validateEnv(withoutWebBaseUrl)).toThrow();
  });

  it("HNCA_WEB_BASE_URL không phải URL hợp lệ ⇒ validateEnv ném", () => {
    expect(() => validateEnv({ ...CHAOS_DB_01_ENV, HNCA_WEB_BASE_URL: "not-a-url" })).toThrow();
  });

  /**
   * `WEBSITE_WEBHOOK_SECRET` (`.ai/DR-website-paid-orders.md` §4) là optional: vắng hoặc rỗng thì app
   * vẫn boot, route đơn website trả 503 (canh ở `website-orders-disabled.integration.spec.ts`). Có
   * đặt thì phải >= 32 ký tự.
   */
  it("WEBSITE_WEBHOOK_SECRET vắng mặt ⇒ boot OK, giá trị undefined", () => {
    expect(validateEnv(CHAOS_DB_01_ENV).WEBSITE_WEBHOOK_SECRET).toBeUndefined();
  });

  it.each(["", "   "])("WEBSITE_WEBHOOK_SECRET rỗng (%j) ⇒ coi như vắng mặt", (blank) => {
    expect(validateEnv({ ...CHAOS_DB_01_ENV, WEBSITE_WEBHOOK_SECRET: blank }).WEBSITE_WEBHOOK_SECRET).toBeUndefined();
  });

  it("WEBSITE_WEBHOOK_SECRET ngắn hơn 32 ký tự ⇒ validateEnv ném", () => {
    expect(() => validateEnv({ ...CHAOS_DB_01_ENV, WEBSITE_WEBHOOK_SECRET: "short-secret" })).toThrow(
      "WEBSITE_WEBHOOK_SECRET must be >= 32 characters",
    );
  });

  it("WEBSITE_WEBHOOK_SECRET >= 32 ký tự ⇒ giữ nguyên", () => {
    const secret = "w".repeat(32);
    expect(validateEnv({ ...CHAOS_DB_01_ENV, WEBSITE_WEBHOOK_SECRET: secret }).WEBSITE_WEBHOOK_SECRET).toBe(secret);
  });

  /** `ZOOM_WEBHOOK_SECRET_TOKEN` (`.ai/DC-zoom-buoc-1.md` QĐ2): optional, vắng/rỗng ⇒ route 503; có đặt thì >= 16 ký tự. */
  it("ZOOM_WEBHOOK_SECRET_TOKEN vắng mặt ⇒ boot OK, giá trị undefined", () => {
    expect(validateEnv(CHAOS_DB_01_ENV).ZOOM_WEBHOOK_SECRET_TOKEN).toBeUndefined();
  });

  it.each(["", "   "])("ZOOM_WEBHOOK_SECRET_TOKEN rỗng (%j) ⇒ coi như vắng mặt", (blank) => {
    expect(validateEnv({ ...CHAOS_DB_01_ENV, ZOOM_WEBHOOK_SECRET_TOKEN: blank }).ZOOM_WEBHOOK_SECRET_TOKEN).toBeUndefined();
  });

  it("ZOOM_WEBHOOK_SECRET_TOKEN ngắn hơn 16 ký tự ⇒ validateEnv ném", () => {
    expect(() => validateEnv({ ...CHAOS_DB_01_ENV, ZOOM_WEBHOOK_SECRET_TOKEN: "short" })).toThrow(
      "ZOOM_WEBHOOK_SECRET_TOKEN must be >= 16 characters",
    );
  });

  it("ZOOM_WEBHOOK_SECRET_TOKEN 22 ký tự (độ dài Zoom tự phát) ⇒ giữ nguyên", () => {
    const secret = "z".repeat(22);
    expect(validateEnv({ ...CHAOS_DB_01_ENV, ZOOM_WEBHOOK_SECRET_TOKEN: secret }).ZOOM_WEBHOOK_SECRET_TOKEN).toBe(secret);
  });

  /** `STT_SERVICE_TOKEN` (`.ai/DC-zoom-buoc-1.md` T9a): optional, vắng/rỗng ⇒ bốn route `/v1/stt/jobs/*` 503; có đặt thì >= 32 ký tự. */
  it("STT_SERVICE_TOKEN vắng mặt ⇒ boot OK, giá trị undefined", () => {
    expect(validateEnv(CHAOS_DB_01_ENV).STT_SERVICE_TOKEN).toBeUndefined();
  });

  it.each(["", "   "])("STT_SERVICE_TOKEN rỗng (%j) ⇒ coi như vắng mặt", (blank) => {
    expect(validateEnv({ ...CHAOS_DB_01_ENV, STT_SERVICE_TOKEN: blank }).STT_SERVICE_TOKEN).toBeUndefined();
  });

  it("STT_SERVICE_TOKEN ngắn hơn 32 ký tự ⇒ validateEnv ném", () => {
    expect(() => validateEnv({ ...CHAOS_DB_01_ENV, STT_SERVICE_TOKEN: "s".repeat(31) })).toThrow(
      "STT_SERVICE_TOKEN must be >= 32 characters",
    );
  });

  it("STT_SERVICE_TOKEN >= 32 ký tự ⇒ giữ nguyên", () => {
    const token = "s".repeat(32);
    expect(validateEnv({ ...CHAOS_DB_01_ENV, STT_SERVICE_TOKEN: token }).STT_SERVICE_TOKEN).toBe(token);
  });

  /** `STT_DISPLAY_PROVIDER`: mặc định `openai`, rỗng coi như vắng, giá trị lạ làm boot thất bại. */
  it("STT_DISPLAY_PROVIDER vắng hoặc rỗng ⇒ openai", () => {
    expect(validateEnv(CHAOS_DB_01_ENV).STT_DISPLAY_PROVIDER).toBe("openai");
    expect(validateEnv({ ...CHAOS_DB_01_ENV, STT_DISPLAY_PROVIDER: "  " }).STT_DISPLAY_PROVIDER).toBe("openai");
  });

  it.each(["openai", "gemini"])("STT_DISPLAY_PROVIDER=%s ⇒ giữ nguyên", (provider) => {
    expect(validateEnv({ ...CHAOS_DB_01_ENV, STT_DISPLAY_PROVIDER: provider }).STT_DISPLAY_PROVIDER).toBe(provider);
  });

  it("STT_DISPLAY_PROVIDER ngoài openai|gemini ⇒ validateEnv ném", () => {
    expect(() => validateEnv({ ...CHAOS_DB_01_ENV, STT_DISPLAY_PROVIDER: "whisper" })).toThrow();
  });

  /** Zoom cho API (`.ai/DC-zoom-buoc-1.md` QĐ6/QĐ7, T7): bảy biến optional, vắng/rỗng ⇒ route 503, vẫn boot. */
  const ZOOM_HOST_KEYS = [
    "ZOOM_ACCOUNT_ID",
    "ZOOM_CLIENT_ID",
    "ZOOM_CLIENT_SECRET",
    "ZOOM_HOST_USER_ID",
    "ZOOM_SDK_KEY",
    "ZOOM_SDK_SECRET",
    "ZOOM_HOST_KEY",
  ] as const;

  it.each(ZOOM_HOST_KEYS)("%s vắng mặt ⇒ boot OK, giá trị undefined", (key) => {
    expect(validateEnv(CHAOS_DB_01_ENV)[key]).toBeUndefined();
  });

  it.each(ZOOM_HOST_KEYS)("%s rỗng hoặc toàn khoảng trắng ⇒ coi như vắng mặt", (key) => {
    expect(validateEnv({ ...CHAOS_DB_01_ENV, [key]: "" })[key]).toBeUndefined();
    expect(validateEnv({ ...CHAOS_DB_01_ENV, [key]: "   " })[key]).toBeUndefined();
  });

  it.each(ZOOM_HOST_KEYS)("%s có giá trị ⇒ giữ nguyên", (key) => {
    expect(validateEnv({ ...CHAOS_DB_01_ENV, [key]: "gia-tri-thu" })[key]).toBe("gia-tri-thu");
  });
});
