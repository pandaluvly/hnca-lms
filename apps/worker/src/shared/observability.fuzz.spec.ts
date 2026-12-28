import { test } from "node:test";
import assert from "node:assert/strict";
import type * as Sentry from "@sentry/node";
import { buildSentryOptions } from "./observability.js";

/**
 * FUZZ — thay vì chờ reviewer tìm từng kênh một, SINH CÓ HỆ THỐNG cả không
 * gian đó.
 *
 * Mười hai vòng review đều tìm ra lỗi ở đúng một tích chéo:
 *     VỊ TRÍ (secret nằm ở đâu trong event) × HÌNH DẠNG (nó trông thế nào).
 * Mỗi vòng bịt được vài ô, rồi vòng sau tìm ra ô khác. Bộ này quét cả lưới.
 *
 * Xác định: dùng LCG với seed cố định, KHÔNG `Math.random`. Test fuzz mà
 * không tái lập được thì mỗi lần đỏ là một cuộc điều tra mới — và người ta
 * sẽ chạy lại cho tới khi xanh.
 */

const CANARY = "CANARY7f3a91";

/** LCG — đủ cho việc rải vị trí, và tái lập được 100%. */
function makeRng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 0x100000000);
}

/**
 * HÌNH DẠNG có DẤU HIỆU nhận biết — tất cả PHẢI bị redact ở mọi vị trí.
 *
 * ⚠️ KHÔNG có shape "trần" (token trơ trọi) ở đây, và đó là chủ đích.
 * Bản đầu của fuzzer này CÓ, và nó báo "16 ô rò" — TOÀN BỘ là báo động giả:
 * một chuỗi trơ trong message không phân biệt được với một từ bình thường,
 * redact hết thì xoá sạch chẩn đoán. Bất biến đúng cho token trơ nằm ở test
 * riêng bên dưới: nó chỉ phải biến mất ở những chỗ bị xoá THEO CẤU TRÚC.
 *
 * Ghi lại vì đây đúng bài học đã lặp cả phiên: kiểm phép đo có hợp lệ không
 * TRƯỚC khi tin kết quả của nó — kể cả khi kết quả là "tìm ra 16 lỗi".
 */
const SHAPES: Array<[string, (c: string) => string]> = [
  ["bearer", (c) => `Bearer ${c}`],
  ["path url tuyệt đối", (c) => `https://s.test/api/push/${c}`],
  ["path url tương đối", (c) => `/reset/${c}`],
  ["query param", (c) => `/x?token=${c}`],
  ["connection string", (c) => `postgresql://u:${c}@h/db`],
  ["redis", (c) => `redis://d:${c}@h:6379`],
  ["jwt", (c) => `${"a".repeat(24)}.${c}${"b".repeat(24)}.${"c".repeat(24)}`],
];

/** KHOÁ tố cáo — giá trị dưới các khoá này phải bị redact bất kể hình dạng. */
const SENSITIVE_KEYS = ["password", "botToken", "BOT_SERVICE_SECRET", "apiKey", "sessionId", "x-hnca-signature"];

/** VỊ TRÍ: nơi Sentry có thể mang chuỗi tự do. */
function placements(payload: string): Array<[string, Record<string, unknown>]> {
  return [
    ["exception.value", { exception: { values: [{ value: `loi: ${payload}` }] } }],
    ["exception.mechanism.data", { exception: { values: [{ value: "x", mechanism: { type: "generic", data: { u: payload } } }] } }],
    ["frame.context_line", { exception: { values: [{ value: "x", stacktrace: { frames: [{ filename: "a.ts", context_line: payload }] } }] } }],
    ["frame.pre_context", { exception: { values: [{ value: "x", stacktrace: { frames: [{ filename: "a.ts", pre_context: [payload] }] } }] } }],
    ["frame.vars", { exception: { values: [{ value: "x", stacktrace: { frames: [{ filename: "a.ts", vars: { v: payload } }] } }] } }],
    ["threads frame.vars", { threads: { values: [{ stacktrace: { frames: [{ filename: "t.ts", vars: { v: payload } }] } }] } }],
    ["message", { message: payload }],
    ["logentry.params", { logentry: { message: "%s", params: [payload] } }],
    ["fingerprint", { fingerprint: [payload] }],
    ["extra nông", { extra: { v: payload } }],
    ["extra lồng sâu", { extra: { a: { b: { c: { d: payload } } } } }],
    ["extra trong mảng", { extra: { arr: [{ v: payload }] } }],
    ["tags", { tags: { t: payload } }],
    ["contexts", { contexts: { c: { v: payload } } }],
    ["user", { user: { note: payload } }],
    ["breadcrumb.message", { breadcrumbs: [{ message: payload }] }],
    ["breadcrumb.data lồng", { breadcrumbs: [{ data: { req: { h: payload } } }] }],
    // Thiếu ô này ở bản đầu: mutation "bỏ scrubHttpBreadcrumb" KHÔNG bị
    // fuzzer bắt, vì không placement nào có `category:"http"` + khoá `url`.
    ["breadcrumb HTTP có url", { breadcrumbs: [{ category: "http", data: { url: `https://s.test/api/push/${CANARY}`, "http.query": `?token=${CANARY}` } }] }],
    ["request.url", { request: { url: `https://s.test/p/${CANARY}` } }],
    ["request.env", { request: { env: { X: payload } } }],
    ["trường lạ tương lai", { some_future_field: { v: payload } }],
  ];
}

const beforeSend = () => {
  const o = buildSentryOptions({ dsn: "https://k@x.invalid/1" });
  assert.ok(o.beforeSend, "không có beforeSend");
  return o.beforeSend as (e: Sentry.ErrorEvent) => Sentry.ErrorEvent;
};

test("FUZZ: canary KHÔNG được sống sót ở bất kỳ (vị trí × hình dạng) nào", () => {
  const f = beforeSend();
  const failures: string[] = [];

  for (const [shapeName, shape] of SHAPES) {
    for (const [placeName, event] of placements(shape(CANARY))) {
      const out = f({ type: undefined, ...event } as Sentry.ErrorEvent);
      if (JSON.stringify(out).includes(CANARY)) failures.push(`${placeName} × ${shapeName}`);
    }
  }

  assert.deepEqual(failures, [], `canary LỌT ở ${failures.length} ô:\n  - ${failures.join("\n  - ")}`);
});

test("FUZZ: giá trị dưới KHOÁ tố cáo không sống sót, ở mọi vị trí lồng nhau", () => {
  const f = beforeSend();
  const rng = makeRng(20260901);
  const failures: string[] = [];

  for (const key of SENSITIVE_KEYS) {
    for (let depth = 0; depth < 6; depth++) {
      let node: Record<string, unknown> = { [key]: CANARY };
      for (let d = 0; d < depth; d++) node = rng() < 0.5 ? { nest: node } : { arr: [node] } as Record<string, unknown>;
      const out = f({ type: undefined, extra: node } as Sentry.ErrorEvent);
      if (JSON.stringify(out).includes(CANARY)) failures.push(`${key} @ độ sâu ${depth}`);
    }
  }

  assert.deepEqual(failures, [], `canary LỌT:\n  - ${failures.join("\n  - ")}`);
});

test("FUZZ: token TRƠ vẫn phải biến mất ở những chỗ xoá THEO CẤU TRÚC", () => {
  // Đây là bất biến đúng cho token không có dấu hiệu nhận biết: không detect
  // được bằng nội dung, nên phải chặn bằng cấu trúc — xoá cả cụm, bất kể
  // giá trị trông thế nào.
  const f = beforeSend();
  const structural: Array<[string, Record<string, unknown>]> = [
    ["frame.vars", { exception: { values: [{ value: "x", stacktrace: { frames: [{ filename: "a.ts", vars: { v: CANARY } }] } }] } }],
    ["threads frame.vars", { threads: { values: [{ stacktrace: { frames: [{ filename: "t.ts", vars: { v: CANARY } }] } }] } }],
    ["request.env", { request: { env: { X: CANARY } } }],
    ["request.headers", { request: { headers: { a: CANARY } } }],
    ["request.cookies", { request: { cookies: { s: CANARY } } }],
    ["headers ngoài request", { contexts: { response: { headers: { "x-hnca-signature": CANARY } } } }],
    // Tên header KHÔNG khớp mảnh nhạy cảm nào — ô này mới thật sự chấm
    // `isHeaderBag`. Bản đầu chỉ dùng `x-hnca-signature` (khớp "signature")
    // nên mutation bỏ `isHeaderBag` vẫn xanh.
    ["header tên trung tính", { contexts: { response: { headers: { "x-trace-id": CANARY } } } }],
    ["cookies trong extra", { extra: { cookies: { s: CANARY } } }],
  ];
  const failures: string[] = [];
  for (const [name, event] of structural) {
    const out = f({ type: undefined, ...event } as Sentry.ErrorEvent);
    if (JSON.stringify(out).includes(CANARY)) failures.push(name);
  }
  assert.deepEqual(failures, [], `token trơ LỌT ở chỗ đáng lẽ xoá theo cấu trúc:\n  - ${failures.join("\n  - ")}`);
});

test("FUZZ ngược: văn bản LÀNH không được bị phá (chống over-redact)", () => {
  const f = beforeSend();
  const keep = [
    "at apps/api/src/modules/auth/auth.service.ts:88",
    // Thiếu ô này ở bản đầu: mutation "đưa `auth` lại danh sách" KHÔNG bị
    // fuzzer worker bắt, vì `auth.service.ts` có dấu chấm nên lớp chặn thứ
    // hai cứu. Chỉ thư mục con KHÔNG có dấu chấm mới lộ ra.
    "at apps/api/src/modules/auth/dto/login.dto.ts:12",
    "at packages/shared/src/redact-text.util.ts:120",
    // Ô này thiếu ở bản đầu: mutation "bỏ lớp chặn tên file" KHÔNG bị bắt,
    // vì không mẫu nào có ĐOẠN NHẠY CẢM rồi tới TÊN FILE. Đây mới là ca mà
    // lớp chặn đó sinh ra để đỡ.
    "at src/modules/verify/verify.service.ts:31",
    "at src/push/push-notification.handler.ts:77",
    "at src/reset/reset-password.dto.ts:9",
    "at apps/worker/src/shared/observability.ts:42",
    "khong ket noi duoc toi may chu",
    "file.spec.ts",
    "/keyboard/layout",
    "TypeError: Cannot read properties of undefined",
  ];
  const failures: string[] = [];
  for (const text of keep) {
    const out = f({ type: undefined, exception: { values: [{ value: text }] } } as Sentry.ErrorEvent);
    if (!JSON.stringify(out).includes(text)) failures.push(text);
  }
  assert.deepEqual(failures, [], `văn bản lành BỊ PHÁ:\n  - ${failures.join("\n  - ")}`);
});

/**
 * CHIỀU THỨ BA: NHIỀU secret trong CÙNG một chuỗi.
 *
 * Bug JWT sống qua 13 vòng review chỉ vì mọi ca — unit lẫn fuzz — đều đặt
 * ĐÚNG MỘT secret mỗi chuỗi. Cả một chiều của không gian không ai chạm tới:
 * bộ quét có thể tiêu thụ con trỏ sai thứ tự và bỏ qua thứ đứng trước.
 *
 * Đây là loại lỗi mà lưới (vị trí × hình dạng) KHÔNG bắt được, vì nó không
 * nằm ở ô nào cả — nó nằm ở TƯƠNG TÁC giữa hai ô.
 */
test("FUZZ: hai secret trong cùng chuỗi — không cái nào được sống sót", () => {
  const f = beforeSend();
  const C2 = "CANARY2b8e04";
  const failures: string[] = [];

  for (const [n1, s1] of SHAPES) {
    for (const [n2, s2] of SHAPES) {
      // KHÔNG có joiner rỗng, và đó là chủ đích: nối hai secret không dấu
      // phân cách tạo ra chuỗi không tồn tại trong thực tế
      // (`Bearer XBearer Y`, `/reset/Xpostgresql://...`). Bản đầu có, và nó
      // báo rò ở những cặp đó — báo động giả. Ba joiner dưới đây phủ đúng
      // hình dạng message lỗi thật: ngăn bằng khoảng trắng, bằng dấu chấm
      // kết câu, bằng gạch đứng.
      for (const joiner of [" va ", ". ", " | "]) {
        const text = `${s1(CANARY)}${joiner}${s2(C2)}`;
        const out = f({ type: undefined, exception: { values: [{ value: text }] } } as Sentry.ErrorEvent);
        const d = JSON.stringify(out);
        if (d.includes(CANARY) || d.includes(C2)) {
          failures.push(`${n1} + ${n2} (nối bằng ${JSON.stringify(joiner)})`);
        }
      }
    }
  }

  assert.deepEqual(failures, [], `canary LỌT ở ${failures.length} cặp:\n  - ${failures.slice(0, 12).join("\n  - ")}`);
});

test("FUZZ: BA secret cùng chuỗi (đủ để lộ lỗi con trỏ tích luỹ)", () => {
  const f = beforeSend();
  const cs = [CANARY, "CANARY3c9f15", "CANARY4d0a26"];
  const failures: string[] = [];

  for (const [n1, s1] of SHAPES) {
    for (const [n2, s2] of SHAPES) {
      const text = `truoc ${s1(cs[0]!)} giua ${s2(cs[1]!)} roi ${s1(cs[2]!)} sau`;
      const out = f({ type: undefined, exception: { values: [{ value: text }] } } as Sentry.ErrorEvent);
      const d = JSON.stringify(out);
      const leaked = cs.filter((c) => d.includes(c));
      if (leaked.length) failures.push(`${n1} + ${n2}: lọt ${leaked.length}/3`);
    }
  }

  assert.deepEqual(failures, [], `LỌT ở ${failures.length} cặp:\n  - ${failures.slice(0, 12).join("\n  - ")}`);
});
