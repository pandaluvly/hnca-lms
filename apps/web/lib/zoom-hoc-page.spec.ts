/**
 * Trang vào học tĩnh `public/zoom/hoc.html` + `hoc.js` (`.ai/DC-zoom-t6-vao-hoc-web.md`). Chạy đúng file thật trong một
 * JSDOM riêng: `fetch` và `ZoomMtg` là bản giả ghi lại lời gọi; `HNCA_ZOOM_HOC_MANUAL_START` để test tự gọi `start`.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const PUBLIC_ZOOM = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "zoom");
const HTML = readFileSync(join(PUBLIC_ZOOM, "hoc.html"), "utf8");
const SCRIPT = readFileSync(join(PUBLIC_ZOOM, "hoc.js"), "utf8");

interface Call { method: string; path: string }
type Reply = { status: number; body: unknown };

const GRANT = {
  meetingNumber: "81234567890",
  password: "pw-1",
  tk: "TK-SECRET",
  sdkKey: "sdk-key",
  signature: "sig.value.here",
  userName: "Học Viên A",
  userEmail: "a@example.test",
  expiresAt: "2026-10-30T14:00:00.000Z",
};
const STAFF_GRANT = { ...GRANT, userName: "Trợ Giảng", customerKey: "hnSTAFFKEY", joinUrl: "https://us02web.zoom.us/w/81234567890?tk=TK-SECRET" };

function ok(data: unknown): Reply { return { status: 200, body: { success: true, data } }; }
function fail(status: number, code: string): Reply { return { status, body: { success: false, error: { code, message: "x" } } }; }

const IPHONE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7 Mobile/15E148 Safari/604.1";
const ZALO_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Zalo/24.9.1";

function setup(routes: Record<string, Reply | (() => Reply)>, options: { search?: string; isolated?: boolean; withZoom?: boolean; userAgent?: string } = {}) {
  const dom = new JSDOM(HTML, { url: `https://app.test/zoom/hoc.html${options.search ?? "?buoi=77"}`, runScripts: "outside-only" });
  const { window } = dom;
  const calls: Call[] = [];
  const zoomCalls: Array<{ name: string; arg?: Record<string, unknown> }> = [];
  const fetchFn = async (path: string, init?: { method?: string }) => {
    const method = init?.method ?? "GET";
    calls.push({ method, path });
    const route = routes[`${method} ${path}`];
    const reply = route === undefined ? fail(404, "NOT_FOUND") : typeof route === "function" ? route() : route;
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "content-type": "application/json" } });
  };
  const ZoomMtg = {
    setZoomJSLib: (...args: unknown[]) => zoomCalls.push({ name: "setZoomJSLib", arg: { args } }),
    preLoadWasm: () => zoomCalls.push({ name: "preLoadWasm" }),
    prepareWebSDK: () => zoomCalls.push({ name: "prepareWebSDK" }),
    init: (arg: { success: () => void }) => { zoomCalls.push({ name: "init", arg: arg as unknown as Record<string, unknown> }); arg.success(); },
    join: (arg: { success: () => void }) => { zoomCalls.push({ name: "join", arg: arg as unknown as Record<string, unknown> }); arg.success(); },
  };
  (window as unknown as { HNCA_ZOOM_HOC_MANUAL_START: boolean }).HNCA_ZOOM_HOC_MANUAL_START = true;
  window.eval(SCRIPT);
  const api = (window as unknown as { HncaZoomHoc: { start: (env: unknown) => Promise<void> | undefined; messageForResponse: (s: number, c: string | null, staff?: boolean) => string; sessionIdFromSearch: (s: string) => string | null; isZaloInApp: (ua: string) => boolean; isStaffEntry: (s: string) => boolean } }).HncaZoomHoc;
  const env = {
    document: window.document,
    fetch: fetchFn,
    ZoomMtg: options.withZoom === false ? undefined : ZoomMtg,
    location: window.location,
    isolated: options.isolated ?? true,
    userAgent: options.userAgent ?? IPHONE_UA,
  };
  const el = (id: string) => window.document.getElementById(id)!;
  return { window, api, env, calls, zoomCalls, el };
}

async function settle() { await new Promise((resolve) => setTimeout(resolve, 10)); }

const LEARNER_TOKEN = "POST /v1/me/cohort-sessions/77/join-token";
const STAFF_TOKEN = "POST /v1/cohort-sessions/77/staff-join-token";

test("bảng chữ báo lỗi học viên: tiếng Việt, xưng anh/chị, đúng lý do theo status và mã", () => {
  const { api } = setup({});
  const rows: Array<[number, string | null, RegExp]> = [
    [0, null, /kết nối/],
    [401, null, /đăng nhập lại/],
    [403, "NOT_ENROLLED", /chưa được ghi danh/],
    [404, null, /Không tìm thấy buổi/],
    [409, "ZOOM_OUTSIDE_WINDOW", /Chưa đến giờ mở phòng hoặc buổi đã kết thúc/],
    [409, "ZOOM_MEETING_NOT_READY", /chưa có phòng Zoom/],
    [409, "ZOOM_REGISTRANT_NOT_READY", /Chưa có link vào lớp riêng/],
    [503, "SERVICE_UNAVAILABLE", /Zoom tạm thời chưa sẵn sàng/],
    [500, null, /Có lỗi khi chuẩn bị phòng/],
  ];
  const seen = new Set<string>();
  for (const [status, code, pattern] of rows) {
    const text = api.messageForResponse(status, code);
    assert.match(text, pattern, `${status} ${code}`);
    seen.add(text);
  }
  assert.equal(seen.size, rows.length, "mỗi tình huống một câu riêng");
  for (const text of seen) assert.doesNotMatch(text, /\bbạn\b/i);
});

test("bảng chữ báo lỗi nhân sự: chỉ đường cho giảng viên chính, không đòi 'ghi danh'", () => {
  const { api } = setup({});
  // Server trả cùng một mã NOT_ASSIGNED cho giảng viên chính và cho người không được phân công: câu phải đúng cho cả hai.
  assert.match(api.messageForResponse(403, "NOT_ASSIGNED", true), /không được phân công trợ giảng hoặc kỹ thuật viên/);
  assert.match(api.messageForResponse(403, "NOT_ASSIGNED", true), /Giảng viên chính vào phòng bằng nút Bắt đầu dạy/);
  assert.match(api.messageForResponse(403, "FORBIDDEN", true), /không được phân công/);
  assert.match(api.messageForResponse(409, "ZOOM_OUTSIDE_WINDOW", true), /trước giờ học 30 phút/);
  assert.doesNotMatch(api.messageForResponse(403, "NOT_ASSIGNED", true), /ghi danh/);
});

test("mã buổi chỉ nhận số nguyên dương; vai nhân sự chỉ nhận đúng ?vai=nhan-su", () => {
  const { api } = setup({});
  assert.equal(api.sessionIdFromSearch("?buoi=77"), "77");
  for (const bad of ["", "?buoi=", "?buoi=0", "?buoi=-1", "?buoi=7a", "?buoi=../x", "?x=1", "?buoi=1234567890123456789"]) {
    assert.equal(api.sessionIdFromSearch(bad), null, bad);
  }
  assert.equal(api.isStaffEntry("?buoi=1&vai=nhan-su"), true);
  for (const other of ["?buoi=1", "?buoi=1&vai=", "?buoi=1&vai=host", "?buoi=1&vai=NHAN-SU"]) assert.equal(api.isStaffEntry(other), false, other);
});

test("nhận ra trình duyệt trong Zalo, không nhầm Safari/Chrome thường", () => {
  const { api } = setup({});
  assert.equal(api.isZaloInApp(ZALO_UA), true);
  assert.equal(api.isZaloInApp("Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/130 Mobile Safari/537.36 ZaloApp"), true);
  assert.equal(api.isZaloInApp(IPHONE_UA), false);
  assert.equal(api.isZaloInApp("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18 Safari/605.1.15"), false);
  assert.equal(api.isZaloInApp(""), false);
});

test("đường dẫn sai ⇒ báo lỗi, không gọi API, không đụng Zoom", async () => {
  const t = setup({}, { search: "?buoi=abc" });
  await t.api.start(t.env);
  assert.match(t.el("status").textContent!, /Đường dẫn buổi học không đúng/);
  assert.deepEqual(t.calls, []);
  assert.deepEqual(t.zoomCalls, []);
});

test("Zalo in-app ⇒ không gọi API (không tiêu token), không đụng SDK, hướng dẫn mở trình duyệt hoặc app Zoom", async () => {
  const t = setup({ [LEARNER_TOKEN]: ok(GRANT) }, { userAgent: ZALO_UA });
  await t.api.start(t.env);
  await settle();
  assert.deepEqual(t.calls, []);
  assert.deepEqual(t.zoomCalls, []);
  assert.match(t.el("status").textContent!, /Zalo không mở được phòng học trên web/);
  assert.match(t.el("hint").textContent!, /Mở bằng trình duyệt/);
  assert.match(t.el("hint").textContent!, /Mở bằng app Zoom/);
});

test("học viên vào phòng: POST join-token một lần, init rồi join bằng tk, KHÔNG có zak; leaveUrl về lớp của tôi", async () => {
  const t = setup({ [LEARNER_TOKEN]: ok(GRANT) });
  await t.api.start(t.env);
  await settle();
  assert.deepEqual(t.calls, [{ method: "POST", path: "/v1/me/cohort-sessions/77/join-token" }]);
  assert.deepEqual(t.zoomCalls.map((c) => c.name), ["setZoomJSLib", "preLoadWasm", "prepareWebSDK", "init", "join"]);
  assert.deepEqual((t.zoomCalls[0]!.arg as { args: unknown[] }).args, ["/zoom/sdk/lib", "/av"]);
  assert.equal(t.zoomCalls[3]!.arg!.leaveUrl, "/lop-cua-toi");
  const join = t.zoomCalls[4]!.arg!;
  assert.equal(join.tk, "TK-SECRET");
  assert.equal(join.signature, "sig.value.here");
  assert.equal(join.sdkKey, "sdk-key");
  assert.equal(join.meetingNumber, "81234567890");
  assert.equal(join.passWord, "pw-1");
  assert.equal(join.userName, "Học Viên A");
  assert.equal(join.userEmail, "a@example.test");
  assert.equal("zak" in join, false);
  assert.equal("customerKey" in join, false);
  assert.equal(t.el("zoom-hoc-root").classList.contains("in-meeting"), true);
  assert.equal(t.el("status").textContent, "");
});

test("nhân sự (?vai=nhan-su): POST staff-join-token, join bằng tk + customerKey do server cấp; leaveUrl về trang giảng viên", async () => {
  const t = setup({ [STAFF_TOKEN]: ok(STAFF_GRANT) }, { search: "?buoi=77&vai=nhan-su" });
  await t.api.start(t.env);
  await settle();
  assert.deepEqual(t.calls, [{ method: "POST", path: "/v1/cohort-sessions/77/staff-join-token" }]);
  assert.equal(t.zoomCalls[3]!.arg!.leaveUrl, "/giang-vien");
  const join = t.zoomCalls[4]!.arg!;
  assert.equal(join.tk, "TK-SECRET");
  assert.equal(join.customerKey, "hnSTAFFKEY");
  assert.equal("zak" in join, false);
  assert.equal(t.el("back-link").getAttribute("href"), "/giang-vien");
  assert.equal(t.el("back-link").textContent, "Về trang giảng viên");
});

test("học viên không bao giờ gắn customerKey, kể cả khi API lỡ trả", async () => {
  const t = setup({ [LEARNER_TOKEN]: ok({ ...GRANT, customerKey: "hnINJECTED" }) });
  await t.api.start(t.env);
  await settle();
  assert.equal("customerKey" in t.zoomCalls[4]!.arg!, false);
});

test("không lưu tk/chữ ký/mật khẩu ở đâu: localStorage, sessionStorage, cookie, DOM đều không có", async () => {
  const t = setup({ [LEARNER_TOKEN]: ok(GRANT) });
  await t.api.start(t.env);
  await settle();
  const w = t.window;
  assert.equal(w.localStorage.length, 0);
  assert.equal(w.sessionStorage.length, 0);
  assert.equal(w.document.cookie, "");
  const page = w.document.documentElement.outerHTML;
  for (const secret of ["TK-SECRET", "sig.value.here", "pw-1"]) assert.equal(page.includes(secret), false, secret);
});

test("lỗi join-token: hiện câu đúng lý do, không gọi Zoom; 401 có nút đăng nhập, 503 và mất mạng có nút thử lại", async () => {
  const cases: Array<[Reply, RegExp, { retry: boolean; login: boolean }]> = [
    [fail(401, "UNAUTHORIZED"), /đăng nhập lại/, { retry: false, login: true }],
    [fail(403, "NOT_ENROLLED"), /chưa được ghi danh/, { retry: false, login: false }],
    [fail(409, "ZOOM_OUTSIDE_WINDOW"), /Chưa đến giờ mở phòng/, { retry: false, login: false }],
    [fail(409, "ZOOM_REGISTRANT_NOT_READY"), /Chưa có link vào lớp riêng/, { retry: false, login: false }],
    [fail(503, "UPSTREAM_UNAVAILABLE"), /Zoom tạm thời/, { retry: true, login: false }],
  ];
  for (const [reply, pattern, buttons] of cases) {
    const t = setup({ [LEARNER_TOKEN]: reply });
    await t.api.start(t.env);
    await settle();
    assert.match(t.el("status").textContent!, pattern);
    assert.equal(t.el("status").className, "error");
    assert.equal((t.el("retry") as HTMLElement).hidden, !buttons.retry);
    assert.equal((t.el("login-link") as HTMLElement).hidden, !buttons.login);
    assert.deepEqual(t.zoomCalls, []);
  }
});

test("bấm Thử lại gọi join-token lần nữa và vào phòng khi Zoom đã sẵn sàng", async () => {
  let attempt = 0;
  const t = setup({ [LEARNER_TOKEN]: () => (++attempt === 1 ? fail(503, "UPSTREAM_UNAVAILABLE") : ok(GRANT)) });
  await t.api.start(t.env);
  await settle();
  assert.equal((t.el("retry") as HTMLElement).hidden, false);
  (t.el("retry") as HTMLElement).click();
  await settle();
  assert.equal(t.calls.length, 2);
  assert.ok(t.zoomCalls.some((c) => c.name === "join"));
  assert.equal((t.el("retry") as HTMLElement).hidden, true);
});

test("SDK không nạp được ⇒ báo, không ném; trình duyệt chưa cách ly ⇒ cảnh báo nhưng vẫn thử vào", async () => {
  const noSdk = setup({ [LEARNER_TOKEN]: ok(GRANT) }, { withZoom: false });
  await noSdk.api.start(noSdk.env);
  await settle();
  assert.match(noSdk.el("status").textContent!, /Không nạp được Zoom/);
  const notIsolated = setup({ [LEARNER_TOKEN]: ok(GRANT) }, { isolated: false });
  await notIsolated.api.start(notIsolated.env);
  await settle();
  assert.match(notIsolated.el("notice").textContent!, /chế độ an toàn/);
  assert.ok(notIsolated.zoomCalls.some((c) => c.name === "join"));
});

test("join thất bại ⇒ báo và hiện nút Thử lại", async () => {
  const t = setup({ [LEARNER_TOKEN]: ok(GRANT) });
  (t.env.ZoomMtg as unknown as { join: (arg: { error: () => void }) => void }).join = (arg) => arg.error();
  await t.api.start(t.env);
  await settle();
  assert.match(t.el("status").textContent!, /Không vào được phòng Zoom/);
  assert.equal((t.el("retry") as HTMLElement).hidden, false);
});

test("trang tĩnh: SDK và script chỉ nạp cùng origin, không có script nội tuyến, thứ tự vendor → SDK → hoc.js", () => {
  const dom = new JSDOM(HTML);
  const scripts = [...dom.window.document.querySelectorAll("script")];
  assert.ok(scripts.length >= 7);
  for (const script of scripts) {
    const src = script.getAttribute("src");
    assert.ok(src !== null && src.startsWith("/zoom/"), `script nội tuyến hoặc ngoài origin: ${script.outerHTML}`);
  }
  const srcs = scripts.map((script) => script.getAttribute("src")!);
  assert.ok(srcs.indexOf("/zoom/sdk/lib/vendor/react.min.js") < srcs.indexOf("/zoom/sdk/lib/vendor/react-dom.min.js"));
  assert.ok(srcs.indexOf("/zoom/sdk/lib/vendor/lodash.min.js") < srcs.indexOf("/zoom/sdk/zoom-meeting-6.5.0.min.js"));
  assert.equal(srcs.at(-1), "/zoom/hoc.js");
  assert.equal(dom.window.document.querySelector("meta[name=robots]")?.getAttribute("content"), "noindex");
  assert.equal(dom.window.document.querySelectorAll("link[rel=stylesheet]").length, 0);
});

test("hoc.js không ghi bí mật vào kho lưu trữ hay log", () => {
  for (const forbidden of ["localStorage", "sessionStorage", "document.cookie", "console.", "zak"]) {
    assert.equal(SCRIPT.includes(forbidden), false, forbidden);
  }
});
