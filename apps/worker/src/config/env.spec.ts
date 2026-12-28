import assert from "node:assert/strict";
import { test } from "node:test";
import { EnvValidationError, enrollmentEmailConfig, envSchema, loadEnv } from "./env.js";

const VALID_ENV: Record<string, string> = {
  DATABASE_URL: "postgresql://postgres:postgres@localhost:5432/hnca_test",
  REDIS_URL: "redis://localhost:6379",
  TELEGRAM_BOT_TOKEN: "fake-bot-token",
  TELEGRAM_STAFF_CHAT_ID: "-1000000000000",
  N8N_WEBHOOK_URL: "https://n8n.example.invalid/webhook/hnca",
  N8N_SHARED_SECRET: "fake-n8n-shared-secret-min32-characters-long",
  R2_ACCOUNT_ID: "fake-account-id",
  R2_ACCESS_KEY_ID: "fake-access-key",
  R2_SECRET_ACCESS_KEY: "fake-secret-key",
  R2_BUCKET: "fake-bucket",
  // Phase 2 (§0.4 PLAN-worker-phase2.md) — bắt buộc, không default.
  NOTIFICATION_FANOUT_MIN_OCCURRED_AT: "2026-01-01T00:00:00Z",
  ZALO_BOT_CHAT_URL: "https://zalo.me/1000000000000000000",
};

test("WRK-CONFIG-01: đủ biến bắt buộc -> parse thành công", () => {
  const parsed = loadEnv(VALID_ENV);
  assert.equal(parsed.DATABASE_URL, VALID_ENV.DATABASE_URL);
  assert.equal(parsed.TELEGRAM_STAFF_CHAT_ID, -1000000000000);
});

test("WRK-CONFIG-02: thiếu 1 biến bắt buộc -> throw EnvValidationError kèm tên biến", () => {
  const { DATABASE_URL, ...missingDbUrl } = VALID_ENV;
  assert.throws(
    () => loadEnv(missingDbUrl),
    (err: unknown) => {
      assert.ok(err instanceof EnvValidationError);
      assert.ok(err.issues.some((issue) => issue.startsWith("DATABASE_URL")));
      return true;
    },
  );
});

test("WRK-CONFIG-03: .default() áp đúng giá trị mặc định khi vắng mặt", () => {
  const parsed = loadEnv(VALID_ENV);
  assert.equal(parsed.DATABASE_POOL_MAX, 10);
  assert.equal(parsed.SHUTDOWN_GRACE_MS, 30_000);
  assert.equal(parsed.WORKER_HEALTH_PORT, 3002);
  assert.equal(parsed.LOG_LEVEL, "info");
  assert.equal(parsed.TELEGRAM_TRIAGE_THREAD_ID, 0);
});

test("WRK-CONFIG-04: SENTRY_DSN vắng mặt vẫn parse OK (optional, deviation §0.2)", () => {
  const parsed = loadEnv(VALID_ENV);
  assert.equal(parsed.SENTRY_DSN, undefined);
});

test("WRK-CONFIG-05: SENTRY_DSN có giá trị hợp lệ -> giữ nguyên", () => {
  const parsed = loadEnv({ ...VALID_ENV, SENTRY_DSN: "https://glitchtip.example.invalid/1" });
  assert.equal(parsed.SENTRY_DSN, "https://glitchtip.example.invalid/1");
});

test("envSchema export riêng dùng được trực tiếp (không chỉ qua loadEnv)", () => {
  const result = envSchema.safeParse(VALID_ENV);
  assert.equal(result.success, true);
});

test("mail config is optional at bootstrap and preserves configured values", () => {
  const withoutMail = loadEnv(VALID_ENV);
  assert.equal(withoutMail.BREVO_API_KEY, undefined);
  assert.equal(withoutMail.MAIL_FROM, undefined);
  assert.equal(withoutMail.HNCA_WEB_BASE_URL, undefined);

  const withMail = loadEnv({
    ...VALID_ENV,
    BREVO_API_KEY: "test-key",
    MAIL_FROM: "no-reply@hungnghiepcungai.com",
    MAIL_FROM_NAME: "Hưng Nghiệp Cùng AI",
    HNCA_WEB_BASE_URL: "https://app.hungnghiepcungai.com",
  });
  assert.equal(withMail.BREVO_API_KEY, "test-key");
  assert.equal(withMail.MAIL_FROM, "no-reply@hungnghiepcungai.com");
  assert.equal(withMail.HNCA_WEB_BASE_URL, "https://app.hungnghiepcungai.com");
});

// --- NOTIFICATION_FANOUT_MIN_OCCURRED_AT (Phase 2, §0.4) --------------------

test("NOTIFICATION_FANOUT_MIN_OCCURRED_AT: thiếu -> throw EnvValidationError (bắt buộc, không default — fail-fast §0.4)", () => {
  const { NOTIFICATION_FANOUT_MIN_OCCURRED_AT, ...missing } = VALID_ENV;
  assert.throws(
    () => loadEnv(missing),
    (err: unknown) => {
      assert.ok(err instanceof EnvValidationError);
      assert.ok(err.issues.some((issue) => issue.startsWith("NOTIFICATION_FANOUT_MIN_OCCURRED_AT")));
      return true;
    },
  );
});

test("NOTIFICATION_FANOUT_MIN_OCCURRED_AT: chuỗi date-only KHÔNG có offset ('2026-08-26') -> throw (N7, chặn lệch giờ VN)", () => {
  assert.throws(
    () => loadEnv({ ...VALID_ENV, NOTIFICATION_FANOUT_MIN_OCCURRED_AT: "2026-08-26" }),
    (err: unknown) => {
      assert.ok(err instanceof EnvValidationError);
      assert.ok(err.issues.some((issue) => issue.startsWith("NOTIFICATION_FANOUT_MIN_OCCURRED_AT")));
      return true;
    },
  );
});

test("NOTIFICATION_FANOUT_MIN_OCCURRED_AT: chuỗi ISO CÓ offset -> parse thành Date đúng giờ", () => {
  const parsed = loadEnv({ ...VALID_ENV, NOTIFICATION_FANOUT_MIN_OCCURRED_AT: "2026-08-26T00:00:00+07:00" });
  assert.ok(parsed.NOTIFICATION_FANOUT_MIN_OCCURRED_AT instanceof Date);
  assert.equal(parsed.NOTIFICATION_FANOUT_MIN_OCCURRED_AT.toISOString(), "2026-08-25T17:00:00.000Z");
});

test('SOURCE_COMMIT: thiếu ⇒ "unknown", KHÔNG làm bootstrap đỏ (thêm 2026-09-09)', () => {
  // Dấu vết build đứt là chuyện đáng BIẾT, không phải chuyện đáng CHẾT: worker
  // vẫn phải chạy, và `"unknown"` lộ ra ở `/healthz` chính là tín hiệu. Xếp
  // cùng nhóm với các biến có default an toàn, khác hẳn DATABASE_URL.
  assert.equal(loadEnv({ ...VALID_ENV, SOURCE_COMMIT: undefined }).SOURCE_COMMIT, "unknown");
  assert.equal(loadEnv({ ...VALID_ENV, SOURCE_COMMIT: "abc1234" }).SOURCE_COMMIT, "abc1234");
});

test("KUMA_ASSISTANT_PURGE_PUSH_URL: optional, phải là URL khi có", () => {
  assert.equal(loadEnv(VALID_ENV).KUMA_ASSISTANT_PURGE_PUSH_URL, undefined);
  assert.equal(
    loadEnv({ ...VALID_ENV, KUMA_ASSISTANT_PURGE_PUSH_URL: "https://status.example.test/api/push/abc" })
      .KUMA_ASSISTANT_PURGE_PUSH_URL,
    "https://status.example.test/api/push/abc",
  );
  assert.throws(
    () => loadEnv({ ...VALID_ENV, KUMA_ASSISTANT_PURGE_PUSH_URL: "khong-phai-url" }),
    (err: unknown) => err instanceof EnvValidationError && err.issues.some((i) => i.startsWith("KUMA_ASSISTANT_PURGE_PUSH_URL")),
  );
});

test("ZALO_BOT_CHAT_URL thiếu -> worker không khởi động", () => {
  const { ZALO_BOT_CHAT_URL: _omit, ...missing } = VALID_ENV;
  assert.throws(
    () => loadEnv(missing),
    (err: unknown) => err instanceof EnvValidationError && err.issues.some((issue) => issue.startsWith("ZALO_BOT_CHAT_URL")),
  );
});

test("ZALO_BOT_CHAT_URL không phải https://zalo.me/<id> -> lỗi", () => {
  for (const bad of ["http://zalo.me/1000000000000000000", "https://evil.example/1", "https://zalo.me/", "https://zalo.me.evil.test/1", "https://zalo.me/g/abc", "https://zalo.me//", "https://zalo.me:8443/1", "https://zalo.me:443/1", "HTTPS://zalo.me/1", "https://zalo.me/1?x=1", "https://u@zalo.me/1"]) {
    assert.throws(() => loadEnv({ ...VALID_ENV, ZALO_BOT_CHAT_URL: bad }), EnvValidationError, bad);
  }
});

test("ZALO_BOT_QR_URL trống hoặc vắng -> hợp lệ, undefined; có giá trị https -> giữ", () => {
  assert.equal(loadEnv(VALID_ENV).ZALO_BOT_QR_URL, undefined);
  assert.equal(loadEnv({ ...VALID_ENV, ZALO_BOT_QR_URL: "" }).ZALO_BOT_QR_URL, undefined);
  assert.equal(loadEnv({ ...VALID_ENV, ZALO_BOT_QR_URL: "https://cdn.example.test/qr.png" }).ZALO_BOT_QR_URL, "https://cdn.example.test/qr.png");
  assert.throws(() => loadEnv({ ...VALID_ENV, ZALO_BOT_QR_URL: "http://cdn.example.test/qr.png" }), EnvValidationError);
});

test("ZOOM_*: vắng mặt hoặc để trống ⇒ undefined, KHÔNG làm worker đỏ khi khởi động", () => {
  const absent = loadEnv(VALID_ENV);
  assert.equal(absent.ZOOM_ACCOUNT_ID, undefined);
  assert.equal(absent.ZOOM_CLIENT_ID, undefined);
  assert.equal(absent.ZOOM_CLIENT_SECRET, undefined);
  assert.equal(absent.ZOOM_HOST_USER_ID, undefined);
  assert.equal(absent.KUMA_ZOOM_MEETINGS_PUSH_URL, undefined);
  assert.equal(absent.KUMA_ZOOM_REGISTRANTS_PUSH_URL, undefined);
  assert.equal(absent.KUMA_ZOOM_RECORDING_COPY_PUSH_URL, undefined);

  const blank = loadEnv({ ...VALID_ENV, ZOOM_ACCOUNT_ID: "", ZOOM_CLIENT_ID: "  ", ZOOM_CLIENT_SECRET: "", ZOOM_HOST_USER_ID: "" });
  assert.equal(blank.ZOOM_ACCOUNT_ID, undefined);
  assert.equal(blank.ZOOM_CLIENT_ID, undefined);
  assert.equal(blank.ZOOM_CLIENT_SECRET, undefined);
  assert.equal(blank.ZOOM_HOST_USER_ID, undefined);
});

test("ZOOM_*: có giá trị ⇒ giữ nguyên; KUMA_ZOOM_MEETINGS_PUSH_URL phải là URL khi có", () => {
  const parsed = loadEnv({
    ...VALID_ENV,
    ZOOM_ACCOUNT_ID: "acc",
    ZOOM_CLIENT_ID: "cid",
    ZOOM_CLIENT_SECRET: "secret",
    ZOOM_HOST_USER_ID: "host@example.invalid",
    KUMA_ZOOM_MEETINGS_PUSH_URL: "https://status.example.invalid/api/push/zoom",
    KUMA_ZOOM_REGISTRANTS_PUSH_URL: "https://status.example.invalid/api/push/zoom-registrants",
  });
  assert.equal(parsed.ZOOM_ACCOUNT_ID, "acc");
  assert.equal(parsed.ZOOM_HOST_USER_ID, "host@example.invalid");
  assert.equal(parsed.KUMA_ZOOM_MEETINGS_PUSH_URL, "https://status.example.invalid/api/push/zoom");
  assert.equal(parsed.KUMA_ZOOM_REGISTRANTS_PUSH_URL, "https://status.example.invalid/api/push/zoom-registrants");
  assert.throws(() => loadEnv({ ...VALID_ENV, KUMA_ZOOM_MEETINGS_PUSH_URL: "not-a-url" }), EnvValidationError);
  assert.throws(() => loadEnv({ ...VALID_ENV, KUMA_ZOOM_REGISTRANTS_PUSH_URL: "not-a-url" }), EnvValidationError);
});

test("KUMA_ZOOM_ATTENDANCE_PUSH_URL: vắng mặt ⇒ undefined; có thì phải là URL; .env.example nhắc tới biến", async () => {
  assert.equal(loadEnv(VALID_ENV).KUMA_ZOOM_ATTENDANCE_PUSH_URL, undefined);
  assert.equal(
    loadEnv({ ...VALID_ENV, KUMA_ZOOM_ATTENDANCE_PUSH_URL: "https://status.example.invalid/api/push/zoom-attendance" }).KUMA_ZOOM_ATTENDANCE_PUSH_URL,
    "https://status.example.invalid/api/push/zoom-attendance",
  );
  assert.throws(() => loadEnv({ ...VALID_ENV, KUMA_ZOOM_ATTENDANCE_PUSH_URL: "not-a-url" }), EnvValidationError);
  const { readFile } = await import("node:fs/promises");
  const example = await readFile(new URL("../../.env.example", import.meta.url), "utf8");
  assert.match(example, /^# KUMA_ZOOM_ATTENDANCE_PUSH_URL=https:\/\/\S+$/m);
});

test("KUMA_ZOOM_RECORDING_COPY_PUSH_URL: vắng mặt ⇒ undefined; có thì phải là URL; .env.example nhắc tới biến", async () => {
  assert.equal(loadEnv(VALID_ENV).KUMA_ZOOM_RECORDING_COPY_PUSH_URL, undefined);
  assert.equal(
    loadEnv({ ...VALID_ENV, KUMA_ZOOM_RECORDING_COPY_PUSH_URL: "https://status.example.invalid/api/push/zoom-copy" }).KUMA_ZOOM_RECORDING_COPY_PUSH_URL,
    "https://status.example.invalid/api/push/zoom-copy",
  );
  assert.throws(() => loadEnv({ ...VALID_ENV, KUMA_ZOOM_RECORDING_COPY_PUSH_URL: "not-a-url" }), EnvValidationError);
  const { readFile } = await import("node:fs/promises");
  const example = await readFile(new URL("../../.env.example", import.meta.url), "utf8");
  assert.match(example, /^# KUMA_ZOOM_RECORDING_COPY_PUSH_URL=https:\/\/\S+$/m);
});

test(".env.example khai đủ bốn biến ZOOM_* để trống", async () => {
  const { readFile } = await import("node:fs/promises");
  const example = await readFile(new URL("../../.env.example", import.meta.url), "utf8");
  for (const name of ["ZOOM_ACCOUNT_ID", "ZOOM_CLIENT_ID", "ZOOM_CLIENT_SECRET", "ZOOM_HOST_USER_ID"]) {
    assert.match(example, new RegExp(`^${name}=$`, "m"), `${name} phải có dòng trống trong .env.example`);
  }
});

test("SUPPORT_PHONE: vắng, rỗng hoặc sai dạng ⇒ undefined (worker vẫn khởi động); số có khoảng trắng, dấu chấm được viết liền và tới cấu hình email", () => {
  assert.equal(enrollmentEmailConfig(loadEnv(VALID_ENV)).supportPhone, undefined);
  assert.equal(loadEnv({ ...VALID_ENV, SUPPORT_PHONE: "" }).SUPPORT_PHONE, undefined);
  assert.equal(enrollmentEmailConfig(loadEnv({ ...VALID_ENV, SUPPORT_PHONE: "0900000000" })).supportPhone, "0900000000");
  for (const raw of ["0900 000 000", "0900.000.000", " 0900000000 "]) assert.equal(loadEnv({ ...VALID_ENV, SUPPORT_PHONE: raw }).SUPPORT_PHONE, "0900000000");
  for (const raw of ["12345", "+84900000000", "abc"]) assert.equal(loadEnv({ ...VALID_ENV, SUPPORT_PHONE: raw }).SUPPORT_PHONE, undefined);
});

test("WRK-CONFIG-WEB-01: có BREVO_API_KEY mà thiếu HNCA_WEB_BASE_URL -> throw, nêu tên biến, không in giá trị khoá", () => {
  assert.throws(
    () => loadEnv({ ...VALID_ENV, BREVO_API_KEY: "zz-no-print" }),
    (err: unknown) => {
      assert.ok(err instanceof EnvValidationError);
      assert.ok(err.issues.some((issue) => issue.startsWith("HNCA_WEB_BASE_URL")));
      assert.ok(!err.message.includes("zz-no-print"));
      return true;
    },
  );
});

test("WRK-CONFIG-WEB-02: có BREVO_API_KEY mà HNCA_WEB_BASE_URL rỗng hoặc toàn khoảng trắng -> throw", () => {
  for (const empty of ["", "   "]) {
    assert.throws(
      () => loadEnv({ ...VALID_ENV, BREVO_API_KEY: "fake-key", HNCA_WEB_BASE_URL: empty }),
      (err: unknown) => err instanceof EnvValidationError && err.issues.some((issue) => issue.startsWith("HNCA_WEB_BASE_URL")),
    );
  }
});

test("WRK-CONFIG-WEB-03: không BREVO_API_KEY thì HNCA_WEB_BASE_URL vẫn tuỳ chọn (vắng hoặc rỗng)", () => {
  assert.equal(loadEnv(VALID_ENV).HNCA_WEB_BASE_URL, undefined);
  assert.equal(loadEnv({ ...VALID_ENV, HNCA_WEB_BASE_URL: "" }).HNCA_WEB_BASE_URL, undefined);
});

test("WRK-CONFIG-WEB-04: đủ BREVO_API_KEY và HNCA_WEB_BASE_URL -> parse được", () => {
  const parsed = loadEnv({ ...VALID_ENV, BREVO_API_KEY: "fake-key", HNCA_WEB_BASE_URL: "https://app.example.invalid" });
  assert.equal(parsed.BREVO_API_KEY, "fake-key");
  assert.equal(parsed.HNCA_WEB_BASE_URL, "https://app.example.invalid");
});
