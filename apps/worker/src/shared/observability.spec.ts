import { test } from "node:test";
import assert from "node:assert/strict";
import type * as Sentry from "@sentry/node";
import { buildSentryOptions, initObservability, resetObservabilityForTest } from "./observability.js";

/**
 * Bộ test này sinh ra TỪ MỘT LỖ RÒ THẬT, không phải từ suy đoán.
 *
 * Buổi diễn tập §V9 2026-08-31: bắn một lỗi có nhồi connection string vào
 * GlitchTip production và thấy mật khẩu hiện NGUYÊN VĂN — vì `Sentry.init`
 * của worker thiếu `beforeSend` (api có, worker không). Không review nào và
 * không unit test nào bắt được, vì lúc đó KHÔNG CÓ test nào chấm thứ đi RA
 * KHỎI process.
 *
 * Nên test chấm `beforeSend` lấy từ tham số `Sentry.init` THẬT — gỡ nó khỏi
 * config là đỏ ngay.
 */

function noopLogger() {
  return { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } as unknown as import("pino").Logger;
}

type BeforeSend = (e: Sentry.ErrorEvent) => Sentry.ErrorEvent;

/** Lấy `beforeSend` từ ĐÚNG object cấu hình mà `initObservability` truyền vào `Sentry.init`. */
function beforeSend(): BeforeSend {
  const options = buildSentryOptions({ dsn: "https://key@glitchtip.example.invalid/1" });
  assert.ok(options.beforeSend, "cấu hình KHÔNG có beforeSend — đường rò đang mở (đúng bug 2026-08-31)");
  return options.beforeSend as BeforeSend;
}

function ev(partial: Record<string, unknown>): Sentry.ErrorEvent {
  return { type: undefined, ...partial } as Sentry.ErrorEvent;
}

test("cấu hình có beforeSend — gỡ ra là lỗ rò, nên assert riêng", () => {
  assert.ok(beforeSend());
});

test("cấu hình giữ đúng 2 cờ quyết định: tracesSampleRate=0, sendDefaultPii=false", () => {
  const o = buildSentryOptions({ dsn: "https://key@glitchtip.example.invalid/1" });
  assert.equal(o.tracesSampleRate, 0);
  assert.equal(o.sendDefaultPii, false);
});

test("scrub connection string Postgres trong exception.value — ĐÚNG ca đã rò thật ở GlitchTip", () => {
  const out = beforeSend()(
    ev({ exception: { values: [{ value: "worker that bai: postgresql://hnca_worker_user:MAT_KHAU@100.64.0.10:5433/hnca" }] } }),
  );
  assert.ok(!JSON.stringify(out).includes("MAT_KHAU"), "mật khẩu KHÔNG được rời process");
  assert.ok(JSON.stringify(out).includes("that bai"), "phần chẩn đoán phải còn, scrub không được làm mù stack");
});

test("scrub connection string Redis — pattern worker TỪNG THIẾU so với @hnca/shared", () => {
  const out = beforeSend()(ev({ exception: { values: [{ value: "redis://default:REDIS_PASS@10.0.0.5:6379" }] } }));
  assert.ok(!JSON.stringify(out).includes("REDIS_PASS"));
});

test("xoá frame.vars — biến cục bộ là chỗ giá trị thật dễ nằm nhất", () => {
  const out = beforeSend()(
    ev({ exception: { values: [{ value: "boom", stacktrace: { frames: [{ filename: "a.ts", vars: { botToken: "GIA_TRI_THAT" } }] } }] } }),
  );
  assert.ok(!JSON.stringify(out).includes("GIA_TRI_THAT"));
  assert.equal(out.exception?.values?.[0]?.stacktrace?.frames?.[0]?.filename, "a.ts", "filename phải còn");
});

test("scrub event.message và breadcrumb, giữ nguyên giá trị không phải chuỗi", () => {
  const out = beforeSend()(
    ev({
      message: "Bearer TOKEN_MAT",
      breadcrumbs: [{ message: "postgresql://u:PASS_BREADCRUMB@h/db", data: { url: "Bearer TOKEN_DATA", attempts: 3 } }],
    }),
  );
  const dumped = JSON.stringify(out);
  assert.ok(!dumped.includes("TOKEN_MAT"));
  assert.ok(!dumped.includes("PASS_BREADCRUMB"));
  assert.ok(!dumped.includes("TOKEN_DATA"));
  assert.equal(out.breadcrumbs?.[0]?.data?.attempts, 3, "giá trị không phải chuỗi giữ nguyên kiểu");
});

test("vắng DSN -> KHÔNG init, trả false (điều kiện để code sống chung với env chưa dựng)", () => {
  resetObservabilityForTest();
  assert.equal(initObservability({}, noopLogger()), false);
  resetObservabilityForTest();
});

// --- Các đường rò review độc lập 2026-08-31 chỉ ra (bịt ở CẢ HAI app) ------

test("scrub event.extra — hàng rào cuối, KHÔNG dựa vào kỷ luật của caller", () => {
  const out = beforeSend()(ev({ extra: { conn: "postgresql://u:PASS_EXTRA@h/db", attempts: 3 } }));
  assert.ok(!JSON.stringify(out).includes("PASS_EXTRA"));
  assert.equal((out.extra as Record<string, unknown>).attempts, 3, "giá trị không phải chuỗi giữ nguyên");
});

test("scrub event.tags / contexts / user", () => {
  const out = beforeSend()(
    ev({
      tags: { dsn: "Bearer TOKEN_TAG" },
      contexts: { custom: { conn: "redis://d:PASS_CTX@h:6379" } },
      user: { note: "Bearer TOKEN_USER" },
    }),
  );
  const d = JSON.stringify(out);
  assert.ok(!d.includes("TOKEN_TAG") && !d.includes("PASS_CTX") && !d.includes("TOKEN_USER"));
});

test("scrub mechanism.data — Sentry nhồi URL/ngữ cảnh cơ chế vào đây", () => {
  const out = beforeSend()(
    ev({ exception: { values: [{ value: "boom", mechanism: { type: "onunhandledrejection", data: { url: "Bearer TOKEN_MECH" } } }] } }),
  );
  assert.ok(!JSON.stringify(out).includes("TOKEN_MECH"));
});

test("breadcrumb.data LỒNG NHAU cũng bị scrub — bản cũ chỉ đi 1 tầng nên lọt", () => {
  const out = beforeSend()(
    ev({ breadcrumbs: [{ data: { req: { headers: { auth: "Bearer TOKEN_LONG" } } } }] }),
  );
  assert.ok(!JSON.stringify(out).includes("TOKEN_LONG"));
});

test("quá sâu -> BỎ giá trị, không trả nguyên vẹn (không chứng minh được là sạch thì không gửi)", () => {
  // Trần giờ là 12 (không phải 5) vì scrubber quét TOÀN BỘ event, mà
  // exception.values[0].stacktrace.frames[n].pre_context[i] đã sâu ~7.
  let deep: Record<string, unknown> = { f: "BI_MAT_RAT_SAU" };
  for (let i = 0; i < 14; i++) deep = { nest: deep };
  const out = beforeSend()(ev({ extra: deep }));
  const d = JSON.stringify(out);
  assert.ok(!d.includes("BI_MAT_RAT_SAU"));
  assert.ok(d.includes("[REDACTED:too-deep]"));
});

test("event.request bị XOÁ query/cookies/headers, url chỉ còn ORIGIN", () => {
  const out = beforeSend()(
    ev({ request: { url: "https://api.hnca/v1/x?token=abc123", query_string: "token=abc123", cookies: { s: "SESSION_BI_MAT" }, headers: { a: "Bearer X" }, method: "POST" } }),
  );
  const d = JSON.stringify(out);
  assert.ok(!d.includes("SESSION_BI_MAT") && !d.includes("abc123"), "query/cookie/header không được rời process");
  const req = out.request as Record<string, unknown>;
  // Chỉ ORIGIN, không giữ path: review vòng 3 chứng minh path cũng mang
  // token (`/reset/<TOKEN>`) mà regex không bắt được.
  assert.equal(req.url, "https://api.hnca/[REDACTED-PATH]", "giữ origin là đủ biết gọi đi đâu hỏng");
  assert.equal(req.method, "POST");
});

test("worker KHÔNG được có bản copy SECRET_PATTERNS riêng — dùng chung @hnca/shared", async () => {
  // Trước 2026-08-31 worker giữ bản copy (PLAN-worker-phase0 §1.1 chốt không
  // phụ thuộc @hnca/shared). Ranh giới đó cắn BA LẦN trong một ngày — trùng
  // pattern, thiếu `redis://` ⇒ rò thật, thiếu redact theo khoá ⇒ rò thật —
  // nên Panda đảo quyết định và worker giờ dùng chung.
  // Test này canh không ai chép lại: một bản copy thứ hai là mầm trôi lệch,
  // và ghi nợ bằng comment ĐÃ CHỨNG MINH là không ngăn được gì.
  const fs = await import("node:fs/promises");
  const url = await import("node:url");
  const here = url.fileURLToPath(new URL(".", import.meta.url));
  const raw = await fs.readFile(here + "../runtime/retry.ts", "utf8");
  // Bỏ comment trước khi chấm — bản đầu của test này bắt nhầm chính dòng
  // comment giải thích lịch sử. Chấm chuỗi trong file thì phải loại comment,
  // nếu không nó đo văn xuôi chứ không đo code.
  const retry = raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

  assert.ok(!/SECRET_PATTERNS/.test(retry), "retry.ts đã định nghĩa lại SECRET_PATTERNS — dùng @hnca/shared thay vì chép");
  assert.ok(retry.includes('from "@hnca/shared"'), "retry.ts phải lấy redactSecretsInText từ @hnca/shared");
});

test("scrub context_line / pre_context / post_context — mã nguồn quanh dòng lỗi ĐI THEO event", () => {
  // Đo thật 2026-08-31 bằng probe: SDK gửi dòng lỗi + 5 dòng trước/sau, và
  // một `const conn = "postgresql://u:PASS@h/db"` cách đó vài dòng đi theo
  // NGUYÊN VĂN. Panda phát hiện khi thấy GlitchTip hiển thị source line.
  const out = beforeSend()(
    ev({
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
  assert.ok(!d.includes("PASS_PRE"), "pre_context phải được scrub");
  assert.ok(!d.includes("TOKEN_CTX"), "context_line phải được scrub");
  assert.ok(!d.includes("PASS_POST"), "post_context phải được scrub");
  // Phần mã không nhạy cảm phải còn — mất hết thì stack trace vô dụng.
  assert.ok(d.includes("const conn") && d.includes("const tok"), "cấu trúc dòng mã phải giữ được");
});

// --- Hai phản ví dụ của review độc lập codex/sol 2026-08-31 -----------------

test("P1: breadcrumb HTTP — token trong ĐƯỜNG DẪN URL (KUMA_PUSH_URL) không được rời process", () => {
  // KUMA_PUSH_URL = https://status.example.invalid/api/push/<TOKEN>. Worker gọi
  // mỗi 60s, httpIntegration ghi thành breadcrumb ⇒ mọi lỗi kéo token đi theo.
  // Regex hình dạng KHÔNG cứu được: token là chuỗi ngắn vô hình dạng trong path.
  const out = beforeSend()(
    ev({
      breadcrumbs: [
        { category: "http", data: { url: "https://status.example.invalid/api/push/KUMA_SHORT_TOKEN", "http.query": "?status=up&msg=ok", status_code: 200 } },
      ],
    }),
  );
  const d = JSON.stringify(out);
  assert.ok(!d.includes("KUMA_SHORT_TOKEN"), "push token trong path phải bị bỏ");
  assert.ok(!d.includes("status=up"), "http.query phải bị bỏ");
  assert.ok(d.includes("https://status.example.invalid"), "origin phải còn để biết gọi đi đâu hỏng");
  assert.equal((out.breadcrumbs?.[0]?.data as Record<string, unknown>).status_code, 200, "status_code giữ nguyên");
});

test("P2: redact theo TÊN KHOÁ — bắt secret NGẮN, VÔ HÌNH DẠNG mà regex bỏ lọt", () => {
  // Phản ví dụ nguyên văn của sol: cả 3 đều lọt qua bản chỉ-theo-hình-dạng.
  const out = beforeSend()(
    ev({ extra: { password: "abc123", token: "short-secret", email: "hocvien@example.com" }, user: { sdt: "0901234567" } }),
  );
  const d = JSON.stringify(out);
  assert.ok(!d.includes("abc123"), "password ngắn phải bị redact theo khoá");
  assert.ok(!d.includes("short-secret"), "token ngắn phải bị redact theo khoá");
  assert.ok(!d.includes("hocvien@example.com"), "email học viên là PII §6.3");
  assert.ok(!d.includes("0901234567"), "sdt là PII §6.3");
});

// --- 3 phản ví dụ vòng 3 (codex/sol) + canh kiến trúc mặc-định-chặn -------

test("P1a: request.env (mang DATABASE_URL) bị XOÁ, url chỉ còn origin", () => {
  const out = beforeSend()(
    ev({ request: { url: "https://api.hnca/reset/REAL_PATH_TOKEN", env: { DATABASE_URL: "postgresql://u:P@h/db" }, method: "GET" } }),
  );
  const d = JSON.stringify(out);
  assert.ok(!d.includes("REAL_PATH_TOKEN"), "token trong PATH phải bị bỏ (regex không bắt được)");
  assert.ok(!d.includes("DATABASE_URL") || !d.includes("postgresql://u:P@"), "request.env phải bị xoá");
  assert.equal((out.request as Record<string, unknown>).method, "GET", "method giữ lại");
});

test("P1b: logentry.params / fingerprint / threads[].frames — kênh bị bỏ sót", () => {
  const out = beforeSend()(
    ev({
      logentry: { message: "loi %s", params: ["Bearer TOKEN_PARAM"] },
      fingerprint: ["Bearer TOKEN_FP"],
      threads: { values: [{ stacktrace: { frames: [{ filename: "t.ts", vars: { pw: "PASS_THREAD" } }] } }] },
    }),
  );
  const d = JSON.stringify(out);
  assert.ok(!d.includes("TOKEN_PARAM"), "logentry.params");
  assert.ok(!d.includes("TOKEN_FP"), "fingerprint");
  assert.ok(!d.includes("PASS_THREAD"), "threads[].stacktrace.frames[].vars");
});

test("P1c: tên biến môi trường CỦA REPO NÀY — khớp theo chuỗi con, không phải bằng đúng", () => {
  const out = beforeSend()(
    ev({ extra: { BOT_SERVICE_SECRET: "s1", TELEGRAM_BOT_TOKEN: "s2", R2_SECRET_ACCESS_KEY: "s3", KUMA_PUSH_URL: "s4" } }),
  );
  const d = JSON.stringify(out);
  for (const v of ["s1", '"s2"', '"s3"']) assert.ok(!d.includes(v), "phải redact: " + v);
  // KUMA_PUSH_URL: bản đầu của test này TRUYỀN "s4" vào rồi QUÊN assert —
  // review vòng 5 bắt đúng chỗ đó. Một test trông như có phủ mà không phủ
  // còn tệ hơn không có test, vì nó tạo cảm giác an toàn giả.
  assert.ok(!d.includes('"s4"'), "KUMA_PUSH_URL phải bị xử lý, không đi qua nguyên vẹn");
});

test("khoá mang URL -> hạ xuống ORIGIN (token nằm trong PATH, tên khoá không tố cáo)", () => {
  const out = beforeSend()(
    ev({ extra: { KUMA_PUSH_URL: "https://status.example.invalid/api/push/SHORT_TOKEN", n8n_webhook: "https://n8n.test/hook/ABC?k=1" } }),
  );
  const d = JSON.stringify(out);
  assert.ok(!d.includes("SHORT_TOKEN"), "token trong path phải mất");
  assert.ok(!d.includes("/hook/ABC"), "path webhook phải mất");
  assert.ok(d.includes("https://status.example.invalid"), "origin giữ lại để còn biết gọi đi đâu");
});

test("account_number -> redact TOÀN PHẦN ở telemetry (siết chặt hơn §6.3)", () => {
  // §6.3 che một phần ("****1234") vì UI cần 4 số cuối. Telemetry không ai
  // cần điều đó. `12345678` chỉ 8 chữ số nên regex \\b\\d{9,16}\\b cũng không bắt.
  const out = beforeSend()(ev({ extra: { account_number: "12345678", accountNumber: "87654321" } }));
  const d = JSON.stringify(out);
  assert.ok(!d.includes("12345678"), "snake_case");
  assert.ok(!d.includes("87654321"), "camelCase");
});

test("KIẾN TRÚC: trường LẠ chưa ai nghĩ tới cũng bị scrub (mặc-định-chặn)", () => {
  // Đây là test quan trọng nhất của nhóm: ba vòng review liên tiếp đều tìm ra
  // thêm một kênh bị bỏ sót vì scrubber liệt kê trường. Test này chấm chính
  // cái đảo chiều đó — một trường Sentry CHƯA TỒN TẠI hôm nay vẫn phải sạch.
  const out = beforeSend()(
    ev({ some_future_sentry_field: { nested: { conn: "postgresql://u:PASS_TUONG_LAI@h/db", password: "ngan" } } } as Record<string, unknown>),
  );
  const d = JSON.stringify(out);
  assert.ok(!d.includes("PASS_TUONG_LAI"), "trường lạ vẫn phải qua scrub theo hình dạng");
  assert.ok(!d.includes('"ngan"'), "và qua scrub theo tên khoá");
});

test("trường CẤU TRÚC đi qua nguyên vẹn — scrub không được làm hỏng event", () => {
  const out = beforeSend()(
    ev({
      event_id: "abc123def4567890abc123def4567890",
      level: "error",
      platform: "node",
      exception: { values: [{ type: "TypeError", value: "boom", stacktrace: { frames: [{ filename: "a.ts", lineno: 42, function: "doThing", in_app: true }] } }] },
    }),
  );
  assert.equal(out.level, "error");
  assert.equal(out.platform, "node");
  assert.equal(out.exception?.values?.[0]?.type, "TypeError");
  const f = out.exception?.values?.[0]?.stacktrace?.frames?.[0];
  assert.equal(f?.filename, "a.ts");
  assert.equal(f?.lineno, 42);
  assert.equal(f?.function, "doThing");
  assert.equal(f?.in_app, true);
});

// --- Finding vòng 4 (codex/sol) --------------------------------------------

test("P1: PII trong CHUỖI TỰ DO — không có tên khoá nào tố cáo, chỉ pattern bắt được", () => {
  // vd message "khong tim thay user hocvien@example.com" — email nằm giữa
  // câu, không phải giá trị của khoá `email` nào.
  const out = beforeSend()(
    ev({ exception: { values: [{ value: "khong tim thay user hocvien@example.com sdt 0901234567" }] } }),
  );
  const d = JSON.stringify(out);
  assert.ok(!d.includes("hocvien@example.com"), "email trong chuỗi tự do là PII §6.3");
  assert.ok(!d.includes("0901234567"), "sdt trong chuỗi tự do");
  assert.ok(d.includes("khong tim thay user"), "phần chẩn đoán phải còn");
});

test("P2: vòng lặp tham chiếu -> CẮT, tuyệt đối KHÔNG ném (ném = mất event)", () => {
  // Lỗi tệ nhất của một lớp giám sát: nó im lặng làm mất chính thứ nó sinh
  // ra để báo. `beforeSend` ném ⇒ Sentry nuốt event gốc.
  const cyclic: Record<string, unknown> = { name: "vong" };
  cyclic.self = cyclic;
  let out: unknown;
  assert.doesNotThrow(() => { out = beforeSend()(ev({ extra: { cyclic } })); }, "beforeSend KHÔNG được ném");
  assert.ok(JSON.stringify(out).includes("[REDACTED:cycle]"), "phải cắt vòng lặp tường minh");
});

test("P2b: vòng lặp qua MẢNG cũng cắt được", () => {
  const arr: unknown[] = [1];
  arr.push(arr);
  assert.doesNotThrow(() => beforeSend()(ev({ extra: { arr } })));
});

test("HAI SCRUBBER (worker vs api) PHẢI GIỐNG HỆT — đây là lỗi GỐC của cả chuỗi", async () => {
  // Lỗ rò gốc ngày 2026-08-31 sinh ra vì `apps/api` có `beforeSend` còn
  // `apps/worker` thì không: review chấm diff của api, không nhìn worker.
  // Sau đó 5 vòng review liên tiếp đều phải nhắc "sửa CẢ HAI app".
  // Comment nhắc nhau đã CHỨNG MINH là không ngăn được gì (vụ pattern
  // `redis://`), nên khoá bằng test: so THÂN CODE, bỏ comment.
  //
  // Không gộp được thành một file vì hai app khác module system (worker ESM
  // + node:test, api CommonJS + jest) và khác tsconfig. Nên: hai bản, một
  // test bắt chúng bằng nhau.
  const fs = await import("node:fs/promises");
  const url = await import("node:url");
  const here = url.fileURLToPath(new URL(".", import.meta.url));

  const core = (s: string): string[] => {
    const start = s.indexOf("const MAX_SCRUB_DEPTH");
    // Kết ở cuối `scrubEventUnsafe`, KHÔNG phải cuối `scrubEvent`.
    //
    // Bản đầu dùng `indexOf("function scrubEvent")` -> khớp chính hàm bọc
    // try/catch, và `"\n}\n"` đầu tiên sau đó là dấu đóng của NÓ. Kết quả:
    // lát cắt DỪNG NGAY TRƯỚC `scrubEventUnsafe`, tức toàn bộ logic cấu trúc
    // (stripRequest, vòng breadcrumb, xoá frame.vars ở exception + threads,
    // `scrubDeep(event)`) nằm NGOÀI khoá parity — đúng vùng đã sinh ra ba
    // vòng finding liên tiếp. Xoá `threads` ở worker mà giữ ở api thì test
    // vẫn xanh. Review Opus tìm ra; đây là lần thứ NĂM lỗi "test trông như
    // có phủ mà không phủ" trong nhánh này.
    const end = s.indexOf("\n}\n", s.indexOf("function scrubEventUnsafe")) + 2;
    return s
      .slice(start, end)
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "")
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
  };

  const w = core(await fs.readFile(here + "observability.ts", "utf8"));
  const a = core(await fs.readFile(here + "../../../api/src/common/observability/sentry.ts", "utf8"));

  // Tự chấm LÁT CẮT trước khi chấm nội dung: một phép so sánh trên vùng sai
  // thì luôn xanh mà chẳng bảo đảm gì. Nếu mốc cắt lệch lần nữa, ĐỎ Ở ĐÂY.
  for (const [name, body] of [["worker", w], ["api", a]] as const) {
    const joined = body.join("\n");
    for (const must of ["stripRequest(event.request", "delete frame.vars", "return scrubDeep(event)", "scrubHttpBreadcrumb", "function scrubEventUnsafe"]) {
      assert.ok(joined.includes(must), `lát cắt parity của ${name} KHÔNG phủ "${must}" — mốc cắt sai`);
    }
  }

  assert.ok(w.length > 40, "không trích được thân scrubber của worker — kiểm lại mốc cắt");
  assert.ok(a.length > 40, "không trích được thân scrubber của api — kiểm lại mốc cắt");
  assert.deepEqual(w, a, "hai scrubber đã LỆCH NHAU — sửa một app thì phải sửa app kia");
});

// --- Finding vòng 8: URL trong CHUỖI TỰ DO và trong giá trị LỒNG ----------

test("vòng 8a: URL trong message lỗi — token trong PATH phải mất", () => {
  const out = beforeSend()(
    ev({ exception: { values: [{ value: "push that bai toi https://status.example.invalid/api/push/SHORT_PATH_TOKEN roi" }] } }),
  );
  const d = JSON.stringify(out);
  assert.ok(!d.includes("SHORT_PATH_TOKEN"), "token trong path của URL nằm giữa câu");
  assert.ok(d.includes("https://status.example.invalid"), "origin giữ lại");
  assert.ok(d.includes("push that bai"), "phần chẩn đoán còn nguyên");
});

test("vòng 8b: giá trị LỒNG / MẢNG dưới khoá URL cũng bị dọn", () => {
  const out = beforeSend()(
    ev({
      extra: {
        urls: ["https://status.example.invalid/api/push/TOK_ARR"],
        endpoint_config: { primary: "https://n8n.test/hook/TOK_NESTED" },
      },
    }),
  );
  const d = JSON.stringify(out);
  assert.ok(!d.includes("TOK_ARR"), "phần tử mảng dưới khoá `urls`");
  assert.ok(!d.includes("TOK_NESTED"), "chuỗi lồng dưới khoá `endpoint_config`");
});

test("vòng 8c: chuỗi KHÔNG phải URL không bị đụng (không dọn quá tay)", () => {
  const out = beforeSend()(ev({ exception: { values: [{ value: "khong ket noi duoc toi may chu noi bo" }] } }));
  assert.ok(JSON.stringify(out).includes("khong ket noi duoc toi may chu noi bo"));
});

// --- Finding review Opus (bản cuối) ---------------------------------------

test("Opus-P2a: tham chiếu DÙNG CHUNG không phải vòng lặp — không được báo cycle", () => {
  // `seen` phải nghĩa là "đang trên đường đi", không phải "đã từng thăm".
  // Bản đầu chỉ add mà không delete ⇒ `{a: X, b: X}` (X xuất hiện 2 lần,
  // KHÔNG có chu trình) làm `b` thành "[REDACTED:cycle]": mất dữ liệu chẩn
  // đoán VÀ báo sai bản chất. Test cũ chỉ chấm chu trình thật nên bỏ lọt.
  const shared = { note: "gia tri dung chung" };
  const out = beforeSend()(ev({ extra: { a: shared, b: shared } }));
  const extra = out.extra as Record<string, Record<string, unknown>>;
  assert.equal(extra.a?.note, "gia tri dung chung");
  assert.equal(extra.b?.note, "gia tri dung chung", "nhánh thứ hai KHÔNG được thành [REDACTED:cycle]");
});

test("Opus-P2a2: chu trình THẬT vẫn phải cắt (không nới tay quá đà)", () => {
  const c: Record<string, unknown> = { n: 1 };
  c.self = c;
  assert.ok(JSON.stringify(beforeSend()(ev({ extra: { c } }))).includes("[REDACTED:cycle]"));
});

test("Opus-P2b: túi headers/cookies NGOÀI event.request cũng bị xoá cả cụm", () => {
  // Tên header là tập MỞ: `x-hnca-signature`, `x-csrf` không khớp mảnh nào.
  // Đoán đúng từng tên là thua; xoá cả túi mới đóng được.
  const out = beforeSend()(
    ev({
      contexts: { response: { headers: { "x-hnca-signature": "CHU_KY_BI_MAT" } } },
      extra: { cookies: { sid: "SESSION_BI_MAT" } },
    }),
  );
  const d = JSON.stringify(out);
  assert.ok(!d.includes("CHU_KY_BI_MAT"), "headers trong contexts.response");
  assert.ok(!d.includes("SESSION_BI_MAT"), "cookies trong extra");
});

test("Opus-P3a: khoá khớp TỪ TRỌN — `security_context` KHÔNG được coi là khoá URL", () => {
  // `securitycontext` chứa chuỗi con "uri" -> bản `includes` biến cả cây con
  // thành [REDACTED-URL], xoá sạch chẩn đoán. Fail-closed nhưng vô dụng.
  const out = beforeSend()(ev({ extra: { security_context: { msg: "khong ket noi duoc" } } }));
  const extra = out.extra as Record<string, Record<string, unknown>>;
  assert.equal(extra.security_context?.msg, "khong ket noi duoc");
});

test("Opus-P3a2: khoá URL thật vẫn nhận đúng (không sửa hỏng chiều ngược lại)", () => {
  const out = beforeSend()(ev({ extra: { KUMA_PUSH_URL: "https://s.test/api/push/AAA111", n8n_webhook: "https://n.test/h/BBB222" } }));
  const d = JSON.stringify(out);
  // Bản đầu dùng `||` nên chỉ cần MỘT vế đúng là qua, và "TOK" lại là tiền
  // tố của "TOK2" nên phép chấm gần như vô nghĩa. Opus chỉ ra.
  assert.ok(!d.includes("AAA111"), "token thứ nhất");
  assert.ok(!d.includes("BBB222"), "token thứ hai");
  assert.ok(d.includes("https://s.test"), "origin giữ lại");
});

// --- Finding vòng cuối (codex/sol) ----------------------------------------

test("sol-cuối-P1a: URL TƯƠNG ĐỐI + query param nhạy cảm trong message", () => {
  // `GET /reset?token=abc123` lọt hoàn toàn: URL tương đối nên bộ dọn URL
  // (chỉ nhận http(s)://) không thấy, còn `abc123` quá ngắn cho mọi pattern.
  const out = beforeSend()(ev({ exception: { values: [{ value: "GET /reset?token=abc123 that bai" }] } }));
  const d = JSON.stringify(out);
  assert.ok(!d.includes("abc123"), "giá trị token phải bị thay");
  assert.ok(d.includes("token="), "GIỮ tên tham số để còn đọc được luồng");
  assert.ok(d.includes("that bai"), "phần chẩn đoán còn nguyên");
});

test("sol-cuối-P1b: khoá URL kiểu camelCase (`callbackUrl`) cũng phải nhận ra", () => {
  // Vòng trước tôi sửa over-redact (`includes`) thành tách theo dấu phân
  // cách -> swing sang THIẾU TAY: `callbackUrl` ra đúng một từ, không khớp
  // `url`. Đo thật lúc đó: `callback_url` bị dọn, `callbackUrl` thì không.
  const out = beforeSend()(ev({ extra: { callbackUrl: "/reset/SHORT_TOKEN", webhookUrl: "/h/TOK2", endpointConfig: "/e/TOK3" } }));
  const d = JSON.stringify(out);
  for (const t of ["SHORT_TOKEN", "TOK2", "TOK3"]) assert.ok(!d.includes(t), "phải dọn: " + t);
});

test("sol-cuối: KHÔNG tái phát over-redact — cả security_context lẫn securityContext", () => {
  const out = beforeSend()(ev({ extra: { security_context: { msg: "khong ket noi duoc" }, securityContext: { msg: "van con" } } }));
  const e = out.extra as Record<string, Record<string, unknown>>;
  assert.equal(e.security_context?.msg, "khong ket noi duoc");
  assert.equal(e.securityContext?.msg, "van con");
});

test("sol-cuối: chuỗi thường không có query param -> giữ nguyên", () => {
  const out = beforeSend()(ev({ exception: { values: [{ value: "loi binh thuong khong co gi" }] } }));
  assert.ok(JSON.stringify(out).includes("loi binh thuong khong co gi"));
});

test("Opus-P5b: `inUrlKey` KHÔNG lan vào object con — anh em cạnh URL phải còn nguyên", () => {
  const out = beforeSend()(ev({ extra: { webhookUrls: { name: "n8n-prod", url: "https://n.test/h/TOKX" } } }));
  const e = out.extra as Record<string, Record<string, unknown>>;
  assert.equal(e.webhookUrls?.name, "n8n-prod", "`name` KHÔNG được thành [REDACTED-URL]");
  assert.ok(!JSON.stringify(out).includes("TOKX"), "nhưng URL vẫn phải bị dọn");
});

test("vòng cuối: getter NÉM -> beforeSend KHÔNG được ném, và KHÔNG gửi payload chưa scrub", () => {
  // `scrubDeep` dùng Object.entries -> kích hoạt getter. Getter ném sẽ ném ra
  // khỏi beforeSend và Sentry NUỐT LUÔN event gốc. Trước đó mới phòng được
  // chu trình, chưa phòng đường ném chung.
  const bomb = { get boom(): string { throw new Error("getter nổ"); } };
  let out: Sentry.ErrorEvent | undefined;
  assert.doesNotThrow(() => {
    out = beforeSend()(ev({ event_id: "abc", level: "error", extra: { bomb, secret_o_day: "KHONG_DUOC_GUI" } }));
  }, "beforeSend KHÔNG được ném");
  const d = JSON.stringify(out);
  assert.ok(!d.includes("KHONG_DUOC_GUI"), "payload chưa scrub TUYỆT ĐỐI không được gửi");
  assert.ok(d.includes("SCRUB THẤT BẠI"), "phải nói rõ là đã bỏ payload");
  assert.equal(out?.event_id, "abc", "giữ khung tối thiểu để còn biết CÓ lỗi");
});

test("ContextLines PHẢI bị tắt — xoá vật mang của secret hardcode trong source", () => {
  // Không cố nhận diện nội dung: heuristic "trông giống token" đã đo -> chỉ
  // bắt 4/14 định dạng thật và BỎ LỌT cả hai token hnca đang dùng. Tắt hẳn
  // integration là cách duy nhất đóng dứt điểm.
  const o = buildSentryOptions({ dsn: "https://k@x.invalid/1" });
  assert.equal(typeof o.integrations, "function", "phải lọc integration, không để mặc định");
  const fake = [{ name: "ContextLines" }, { name: "Http" }, { name: "OnUncaughtException" }] as never;
  const kept = (o.integrations as (d: never) => Array<{ name: string }>)(fake);
  assert.ok(!kept.some((i) => i.name === "ContextLines"), "ContextLines phải bị loại");
  assert.ok(kept.some((i) => i.name === "Http"), "các integration khác GIỮ NGUYÊN, không tắt bừa");
});
