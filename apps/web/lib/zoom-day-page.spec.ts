/**
 * Trang dạy tĩnh `public/zoom/day.html` + `day.js` (`.ai/DC-zoom-buoc-1.md` QĐ6, QĐ7, QĐ9). Chạy đúng file thật trong
 * một JSDOM riêng: `fetch` và `ZoomMtg` là bản giả ghi lại lời gọi; `HNCA_ZOOM_DAY_MANUAL_START` để test tự gọi `start`.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const PUBLIC_ZOOM = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "zoom");
const HTML = readFileSync(join(PUBLIC_ZOOM, "day.html"), "utf8");
const SCRIPT = readFileSync(join(PUBLIC_ZOOM, "day.js"), "utf8");

interface Call { method: string; path: string }
type Reply = { status: number; body: unknown };

const GRANT = {
  meetingNumber: "81234567890",
  password: "pw-1",
  zak: "ZAK-VALUE",
  sdkKey: "sdk-key",
  signature: "sig.value.here",
  userName: "Cô A",
  userEmail: "gv@example.test",
  expiresAt: "2026-09-14T14:00:00.000Z",
};
const EMPTY_PRESENCE = { inRoomCount: 0, participants: [], unmatched: [] };

function ok(data: unknown): Reply { return { status: 200, body: { success: true, data } }; }
function fail(status: number, code: string): Reply { return { status, body: { success: false, error: { code, message: "x" } } }; }

function setup(routes: Record<string, Reply | (() => Reply)>, options: { search?: string; isolated?: boolean; withZoom?: boolean } = {}) {
  const dom = new JSDOM(HTML, { url: `https://app.test/zoom/day.html${options.search ?? "?buoi=77"}`, runScripts: "outside-only" });
  const { window } = dom;
  const calls: Call[] = [];
  const zoomCalls: Array<{ name: string; arg?: Record<string, unknown> }> = [];
  const intervals: Array<{ fn: () => void; ms: number }> = [];
  const listeners: Array<{ name: string; fn: () => void }> = [];
  const coHostCalls: number[] = [];
  const room = { attendees: [] as Array<Record<string, unknown>>, coHostOk: true };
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
    inMeetingServiceListener: (name: string, fn: () => void) => { listeners.push({ name, fn }); },
    getAttendeeslist: (arg: { success: (res: unknown) => void }) => arg.success({ result: { attendeesList: room.attendees } }),
    makeCoHost: (arg: { userId: number; success: () => void; error: () => void }) => {
      coHostCalls.push(arg.userId);
      if (room.coHostOk) arg.success();
      else arg.error();
    },
  };
  (window as unknown as { HNCA_ZOOM_DAY_MANUAL_START: boolean }).HNCA_ZOOM_DAY_MANUAL_START = true;
  window.eval(SCRIPT);
  const api = (window as unknown as { HncaZoomDay: { start: (env: unknown) => Promise<void> | undefined; messageForResponse: (s: number, c: string | null) => string; sessionIdFromSearch: (s: string) => string | null; renderPresence: (d: Document, data: unknown) => void; POLL_MS: number; COHOST_POLL_MS: number } }).HncaZoomDay;
  const env = {
    document: window.document,
    fetch: fetchFn,
    ZoomMtg: options.withZoom === false ? undefined : ZoomMtg,
    location: window.location,
    isolated: options.isolated ?? true,
    setInterval: (fn: () => void, ms: number) => { intervals.push({ fn, ms }); return intervals.length; },
    delay: async () => undefined,
  };
  const el = (id: string) => window.document.getElementById(id)!;
  return { window, api, env, calls, zoomCalls, intervals, el, listeners, coHostCalls, room };
}

async function settle() { await new Promise((resolve) => setTimeout(resolve, 10)); }

const HOST_TOKEN = "POST /v1/cohort-sessions/77/host-token";
const PRESENCE = "GET /v1/cohort-sessions/77/presence";
const HOST_KEY = "GET /v1/cohort-sessions/77/host-key";
const CANDIDATES = "GET /v1/cohort-sessions/77/cohost-candidates";

const CAND_ASSISTANT = { customerKey: "hnASSISTANTKEY", hoTen: "Trợ Giảng Một", role: "assistant" };
const CAND_ASSISTANT_2 = { customerKey: "hnASSISTANT2KEY", hoTen: "Trợ Giảng Ba", role: "assistant" };
const CAND_TECH = { customerKey: "hnTECHNICIANKEY", hoTen: "Kỹ Thuật Hai", role: "technician" };
const attendee = (userId: number, extra: Record<string, unknown> = {}) => ({ userId, userName: `Người ${userId}`, isHost: false, isCoHost: false, ...extra });

test("bảng chữ báo lỗi: nói tiếng Việt, xưng anh/chị, đúng lý do theo status và mã", () => {
  const { api } = setup({});
  const rows: Array<[number, string | null, RegExp]> = [
    [0, null, /kết nối/],
    [401, null, /đăng nhập lại/],
    [403, null, /không phụ trách buổi này/],
    [404, null, /Không tìm thấy buổi/],
    [409, "ZOOM_OUTSIDE_WINDOW", /Chưa đến giờ mở phòng hoặc buổi đã kết thúc/],
    [409, "ZOOM_MEETING_NOT_READY", /chưa có phòng Zoom/],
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

test("mã buổi chỉ nhận số nguyên dương trong ?buoi=", () => {
  const { api } = setup({});
  assert.equal(api.sessionIdFromSearch("?buoi=77"), "77");
  for (const bad of ["", "?buoi=", "?buoi=0", "?buoi=-1", "?buoi=7a", "?buoi=1e3", "?buoi=../x", "?x=1", "?buoi=1234567890123456789"]) {
    assert.equal(api.sessionIdFromSearch(bad), null, bad);
  }
});

test("đường dẫn sai ⇒ báo lỗi, không gọi API, không đụng Zoom", async () => {
  const t = setup({}, { search: "?buoi=abc" });
  await t.api.start(t.env);
  assert.match(t.el("status").textContent!, /Đường dẫn buổi dạy không đúng/);
  assert.deepEqual(t.calls, []);
  assert.deepEqual(t.zoomCalls, []);
});

test("vào phòng: POST host-token một lần, SDK tự host, init rồi join bằng ZAK; ẩn danh sách vào ngăn kéo", async () => {
  const t = setup({ [HOST_TOKEN]: ok(GRANT), [PRESENCE]: ok(EMPTY_PRESENCE) });
  await t.api.start(t.env);
  await settle();
  assert.equal(t.calls.filter((c) => c.path.endsWith("/host-token")).length, 1);
  assert.equal(t.calls.find((c) => c.path.endsWith("/host-token"))!.method, "POST");
  const names = t.zoomCalls.map((c) => c.name);
  assert.deepEqual(names, ["setZoomJSLib", "preLoadWasm", "prepareWebSDK", "init", "join"]);
  assert.deepEqual((t.zoomCalls[0]!.arg as { args: unknown[] }).args, ["/zoom/sdk/lib", "/av"]);
  const init = t.zoomCalls[3]!.arg!;
  assert.equal(init.leaveUrl, "/giang-vien");
  const join = t.zoomCalls[4]!.arg!;
  assert.equal(join.zak, "ZAK-VALUE");
  assert.equal(join.signature, "sig.value.here");
  assert.equal(join.sdkKey, "sdk-key");
  assert.equal(join.meetingNumber, "81234567890");
  assert.equal(join.passWord, "pw-1");
  assert.equal(join.userName, "Cô A");
  assert.equal(t.el("zoom-day-root").classList.contains("in-meeting"), true);
  assert.equal(t.el("status").textContent, "");
});

test("không lưu ZAK/chữ ký/mật khẩu ở đâu: localStorage, sessionStorage, cookie, DOM đều không có", async () => {
  const t = setup({ [HOST_TOKEN]: ok(GRANT), [PRESENCE]: ok(EMPTY_PRESENCE) });
  await t.api.start(t.env);
  await settle();
  const w = t.window;
  assert.equal(w.localStorage.length, 0);
  assert.equal(w.sessionStorage.length, 0);
  assert.equal(w.document.cookie, "");
  const page = w.document.documentElement.outerHTML;
  for (const secret of ["ZAK-VALUE", "sig.value.here", "pw-1"]) assert.equal(page.includes(secret), false, secret);
});

test("lỗi host-token: hiện câu đúng lý do, không gọi Zoom; 401 và 403 có nút đăng nhập, 503 và mất mạng có nút thử lại", async () => {
  const cases: Array<[Reply, RegExp, { retry: boolean; login: boolean }]> = [
    [fail(401, "UNAUTHORIZED"), /đăng nhập lại/, { retry: false, login: true }],
    [fail(403, "FORBIDDEN"), /không phụ trách/, { retry: false, login: true }],
    [fail(409, "ZOOM_OUTSIDE_WINDOW"), /Chưa đến giờ mở phòng/, { retry: false, login: false }],
    [fail(409, "ZOOM_MEETING_NOT_READY"), /chưa có phòng Zoom/, { retry: false, login: false }],
    [fail(503, "UPSTREAM_UNAVAILABLE"), /Zoom tạm thời/, { retry: true, login: false }],
  ];
  for (const [reply, pattern, buttons] of cases) {
    const t = setup({ [HOST_TOKEN]: reply, [PRESENCE]: ok(EMPTY_PRESENCE) });
    await t.api.start(t.env);
    await settle();
    assert.match(t.el("status").textContent!, pattern);
    assert.equal(t.el("status").className, "error");
    assert.equal((t.el("retry") as HTMLElement).hidden, !buttons.retry);
    assert.equal((t.el("login-link") as HTMLElement).hidden, !buttons.login);
    assert.deepEqual(t.zoomCalls, []);
  }
});

test("bấm Thử lại gọi host-token lần nữa và vào phòng khi Zoom đã sẵn sàng", async () => {
  let attempt = 0;
  const t = setup({ [HOST_TOKEN]: () => (++attempt === 1 ? fail(503, "UPSTREAM_UNAVAILABLE") : ok(GRANT)), [PRESENCE]: ok(EMPTY_PRESENCE) });
  await t.api.start(t.env);
  await settle();
  assert.equal((t.el("retry") as HTMLElement).hidden, false);
  (t.el("retry") as HTMLElement).click();
  await settle();
  assert.equal(t.calls.filter((c) => c.path.endsWith("/host-token")).length, 2);
  assert.ok(t.zoomCalls.some((c) => c.name === "join"));
  assert.equal((t.el("retry") as HTMLElement).hidden, true);
});

test("SDK không nạp được ⇒ báo, không ném", async () => {
  const t = setup({ [HOST_TOKEN]: ok(GRANT), [PRESENCE]: ok(EMPTY_PRESENCE) }, { withZoom: false });
  await t.api.start(t.env);
  await settle();
  assert.match(t.el("status").textContent!, /Không nạp được Zoom/);
});

test("trình duyệt chưa cách ly (crossOriginIsolated=false) ⇒ hiện cảnh báo nhưng vẫn thử vào phòng", async () => {
  const t = setup({ [HOST_TOKEN]: ok(GRANT), [PRESENCE]: ok(EMPTY_PRESENCE) }, { isolated: false });
  await t.api.start(t.env);
  await settle();
  assert.match(t.el("notice").textContent!, /chế độ an toàn/);
  assert.ok(t.zoomCalls.some((c) => c.name === "join"));
});

test("host key ẩn mặc định: không gọi API cho tới khi bấm; bấm lần hai xoá khỏi trang", async () => {
  const t = setup({ [HOST_TOKEN]: ok(GRANT), [PRESENCE]: ok(EMPTY_PRESENCE), [HOST_KEY]: ok({ hostKey: "834512" }) });
  await t.api.start(t.env);
  await settle();
  assert.equal(t.calls.some((c) => c.path.endsWith("/host-key")), false);
  assert.equal((t.el("host-key-value") as HTMLElement).hidden, true);
  assert.match(t.el("host-key-note").textContent!, /Participants → Claim host/);
  assert.equal(t.window.document.documentElement.outerHTML.includes("834512"), false);

  (t.el("host-key-toggle") as HTMLElement).click();
  await settle();
  assert.equal((t.el("host-key-value") as HTMLElement).hidden, false);
  assert.equal(t.el("host-key-value").textContent, "834512");
  assert.equal(t.el("host-key-toggle").textContent, "Ẩn host key");

  (t.el("host-key-toggle") as HTMLElement).click();
  await settle();
  assert.equal((t.el("host-key-value") as HTMLElement).hidden, true);
  assert.equal(t.window.document.documentElement.outerHTML.includes("834512"), false);
  assert.equal(t.window.localStorage.length + t.window.sessionStorage.length, 0);
});

test("host key lỗi (ngoài khung giờ) ⇒ hiện câu lỗi thay vì khoá", async () => {
  const t = setup({ [HOST_TOKEN]: ok(GRANT), [PRESENCE]: ok(EMPTY_PRESENCE), [HOST_KEY]: fail(409, "ZOOM_OUTSIDE_WINDOW") });
  await t.api.start(t.env);
  await settle();
  (t.el("host-key-toggle") as HTMLElement).click();
  await settle();
  assert.match(t.el("host-key-value").textContent!, /Chưa đến giờ mở phòng/);
});

test("danh sách có mặt: đã khớp hiện tên LMS, chưa khớp ở nhóm riêng; tên người ngoài chỉ là chữ, không thành thẻ HTML", async () => {
  const evil = `<img src=x onerror="window.pwned=1">Khách`;
  const presence = {
    inRoomCount: 2,
    participants: [{ enrollmentId: "5", hoTen: "Nguyễn Văn A", inRoom: true, firstJoinAt: "2026-09-14T13:00:00.000Z" }],
    unmatched: [
      { displayName: evil, inRoom: true, firstJoinAt: "2026-09-14T13:01:00.000Z" },
      { displayName: null, inRoom: false, firstJoinAt: "2026-09-14T13:02:00.000Z" },
    ],
  };
  const t = setup({ [HOST_TOKEN]: ok(GRANT), [PRESENCE]: ok(presence) });
  await t.api.start(t.env);
  await settle();
  assert.equal(t.el("presence-count").textContent, "2");
  const matched = [...t.el("presence-matched").querySelectorAll("li")];
  assert.equal(matched.length, 1);
  assert.match(matched[0]!.textContent!, /Nguyễn Văn A · đang trong phòng/);
  assert.equal((t.el("presence-unmatched-block") as HTMLElement).hidden, false);
  const unmatched = [...t.el("presence-unmatched").querySelectorAll("li")];
  assert.equal(unmatched.length, 2);
  assert.ok(unmatched[0]!.textContent!.includes(evil));
  assert.equal(t.el("presence-unmatched").querySelector("img"), null);
  assert.equal((t.window as unknown as { pwned?: number }).pwned, undefined);
  assert.match(unmatched[1]!.textContent!, /\(không có tên\) · đã rời/);
});

test("không ai chưa khớp ⇒ ẩn nhóm 'Chưa khớp ghi danh'", async () => {
  const t = setup({ [HOST_TOKEN]: ok(GRANT), [PRESENCE]: ok(EMPTY_PRESENCE) });
  await t.api.start(t.env);
  await settle();
  assert.equal((t.el("presence-unmatched-block") as HTMLElement).hidden, true);
});

test("tự tải lại danh sách mỗi 30 giây, và mỗi lần là một GET presence", async () => {
  const t = setup({ [HOST_TOKEN]: ok(GRANT), [PRESENCE]: ok(EMPTY_PRESENCE) });
  await t.api.start(t.env);
  await settle();
  assert.equal(t.intervals.length, 1);
  assert.equal(t.intervals[0]!.ms, 30_000);
  const before = t.calls.filter((c) => c.path.endsWith("/presence")).length;
  t.intervals[0]!.fn();
  await settle();
  assert.equal(t.calls.filter((c) => c.path.endsWith("/presence")).length, before + 1);
});

test("trang tĩnh: SDK và script chỉ nạp cùng origin, không có script nội tuyến, thứ tự vendor → SDK → day.js", () => {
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
  assert.equal(srcs.at(-1), "/zoom/day.js");
  assert.equal(dom.window.document.querySelector("meta[name=robots]")?.getAttribute("content"), "noindex");
  assert.equal(dom.window.document.querySelectorAll("link[rel=stylesheet]").length, 0);
});

test("day.js không ghi bí mật vào kho lưu trữ hay log", () => {
  for (const forbidden of ["localStorage", "sessionStorage", "document.cookie", "console."]) {
    assert.equal(SCRIPT.includes(forbidden), false, forbidden);
  }
  assert.equal(SCRIPT.includes("innerHTML"), false, "chữ của người ngoài chỉ được đưa vào bằng textContent");
});

async function joinedWithCandidates(candidates: unknown[], presence: unknown = EMPTY_PRESENCE) {
  const t = setup({ [HOST_TOKEN]: ok(GRANT), [PRESENCE]: ok(presence), [CANDIDATES]: ok({ candidates }) });
  await t.api.start(t.env);
  await settle();
  return t;
}

test("đồng chủ trì: người mang customerKey do server cấp được nâng khi vào phòng, người khác thì không", async () => {
  const t = await joinedWithCandidates([CAND_ASSISTANT, CAND_TECH]);
  assert.equal(t.calls.filter((c) => c.path.endsWith("/cohost-candidates")).length, 1);
  assert.deepEqual(t.listeners.map((l) => l.name).sort(), ["onUserJoin", "onUserUpdate"]);
  t.room.attendees = [attendee(1, { isHost: true }), attendee(11, { userKey: CAND_ASSISTANT.customerKey }), attendee(12), attendee(13, { userKey: "hnKEYLA" })];
  t.listeners[0]!.fn();
  await settle();
  assert.deepEqual(t.coHostCalls, [11]);
  const items = [...t.el("cohost-list").querySelectorAll("li")].map((li) => li.textContent);
  assert.match(items[0]!, /Trợ Giảng Một \(Trợ giảng\) · Đã là đồng chủ trì/);
  assert.match(items[1]!, /Kỹ Thuật Hai \(Kỹ thuật viên\) · Chưa vào phòng/);
  assert.equal((t.el("cohost-panel") as HTMLElement).hidden, false);
});

test("đồng chủ trì: KHÔNG khớp theo tên hiển thị, kể cả khi trùng tên nhân sự", async () => {
  const t = await joinedWithCandidates([CAND_ASSISTANT]);
  t.room.attendees = [attendee(1, { isHost: true }), attendee(21, { userName: "Trợ Giảng Một" }), attendee(22, { displayName: "Trợ Giảng Một", userKey: "" })];
  t.listeners[0]!.fn();
  await settle();
  assert.deepEqual(t.coHostCalls, []);
});

test("đồng chủ trì: hai người mang cùng mã ⇒ không nâng ai, báo để nâng tay", async () => {
  const t = await joinedWithCandidates([CAND_ASSISTANT]);
  t.room.attendees = [attendee(1, { isHost: true }), attendee(31, { userKey: CAND_ASSISTANT.customerKey }), attendee(32, { userKey: CAND_ASSISTANT.customerKey })];
  t.listeners[0]!.fn();
  await settle();
  assert.deepEqual(t.coHostCalls, []);
  assert.match(t.el("cohost-list").textContent!, /hơn một người mang cùng mã/);
});

test("đồng chủ trì: đã là đồng chủ trì thì không nâng lại; quét định kỳ 10 giây", async () => {
  const t = await joinedWithCandidates([CAND_ASSISTANT]);
  const poll = t.intervals.find((i) => i.ms === t.api.COHOST_POLL_MS);
  assert.ok(poll, "có vòng quét định kỳ");
  t.room.attendees = [attendee(41, { userKey: CAND_ASSISTANT.customerKey, isCoHost: true })];
  poll!.fn();
  await settle();
  assert.deepEqual(t.coHostCalls, []);
  assert.match(t.el("cohost-list").textContent!, /Đã là đồng chủ trì/);
});

test("đồng chủ trì: nâng lỗi thì thử tối đa 3 lần rồi hiện nút bấm tay; bấm nút thử lại", async () => {
  const t = await joinedWithCandidates([CAND_ASSISTANT]);
  t.room.coHostOk = false;
  t.room.attendees = [attendee(51, { userKey: CAND_ASSISTANT.customerKey })];
  for (let i = 0; i < 5; i += 1) {
    t.listeners[0]!.fn();
    await settle();
  }
  assert.deepEqual(t.coHostCalls, [51, 51, 51]);
  const button = t.el("cohost-list").querySelector("button") as HTMLElement;
  assert.ok(button, "có nút Cho làm đồng chủ trì");
  assert.equal(button.textContent, "Cho làm đồng chủ trì");
  t.room.coHostOk = true;
  button.click();
  await settle();
  assert.deepEqual(t.coHostCalls, [51, 51, 51, 51]);
  assert.match(t.el("cohost-list").textContent!, /Đã là đồng chủ trì/);
});

test("đồng chủ trì: nhân sự vào bằng app Zoom ⇒ khớp qua participantKey mà server gắn với registrant của chính họ (customerKey của nhân sự)", async () => {
  const presence = {
    inRoomCount: 1,
    participants: [],
    staff: [{ participantKey: "PUUID-STAFF", customerKey: CAND_ASSISTANT.customerKey, hoTen: "Trợ Giảng Một", role: "assistant", inRoom: true, firstJoinAt: "2026-09-14T13:00:00.000Z" }],
    unmatched: [],
  };
  const t = await joinedWithCandidates([CAND_ASSISTANT], presence);
  t.room.attendees = [attendee(1, { isHost: true }), attendee(61, { participantUUID: "PUUID-OTHER" }), attendee(62, { participantUUID: "PUUID-STAFF" })];
  t.listeners[0]!.fn();
  await settle();
  assert.deepEqual(t.coHostCalls, [62]);
  assert.equal([...t.el("presence-staff").querySelectorAll("li")].length, 1);
  assert.match(t.el("presence-staff").textContent!, /Trợ Giảng Một \(Trợ giảng\) · đang trong phòng/);
  assert.equal((t.el("presence-staff-block") as HTMLElement).hidden, false);
});

const staffEntry = (candidate: { customerKey: string; hoTen: string; role: string }, participantKey: string, inRoom = true) =>
  ({ participantKey, customerKey: candidate.customerKey, hoTen: candidate.hoTen, role: candidate.role, inRoom, firstJoinAt: "2026-09-14T13:00:00.000Z" });

test("đồng chủ trì: hai trợ giảng cùng vai, một người vào bằng app còn người kia vắng ⇒ chỉ người vào được nâng, người vắng vẫn 'Chưa vào phòng'", async () => {
  const presence = { inRoomCount: 1, participants: [], staff: [staffEntry(CAND_ASSISTANT, "PUUID-ONE")], unmatched: [] };
  const t = await joinedWithCandidates([CAND_ASSISTANT, CAND_ASSISTANT_2], presence);
  t.room.attendees = [attendee(1, { isHost: true }), attendee(81, { participantUUID: "PUUID-ONE" })];
  t.listeners[0]!.fn();
  await settle();
  assert.deepEqual(t.coHostCalls, [81]);
  const items = [...t.el("cohost-list").querySelectorAll("li")].map((li) => li.textContent!);
  assert.match(items[0]!, /Trợ Giảng Một .* Đã là đồng chủ trì/);
  assert.match(items[1]!, /Trợ Giảng Ba .* Chưa vào phòng/);
  assert.doesNotMatch(items[1]!, /Đã là đồng chủ trì|hơn một người/);
});

test("đồng chủ trì: hai trợ giảng cùng vai, một vào bằng web (mã) và một vào sau bằng app ⇒ mỗi người đúng một lần, không 'ambiguous'", async () => {
  const presence = {
    inRoomCount: 2,
    participants: [],
    staff: [staffEntry(CAND_ASSISTANT, "PUUID-WEB"), staffEntry(CAND_ASSISTANT_2, "PUUID-APP")],
    unmatched: [],
  };
  const t = await joinedWithCandidates([CAND_ASSISTANT, CAND_ASSISTANT_2], presence);
  t.room.attendees = [
    attendee(1, { isHost: true }),
    attendee(91, { userKey: CAND_ASSISTANT.customerKey, participantUUID: "PUUID-WEB" }),
    attendee(92, { participantUUID: "PUUID-APP" }),
  ];
  t.listeners[0]!.fn();
  await settle();
  assert.deepEqual([...t.coHostCalls].sort(), [91, 92]);
  const text = t.el("cohost-list").textContent!;
  assert.doesNotMatch(text, /hơn một người|Zoom không cho nhận ra/);
});

test("đồng chủ trì: người đã mang mã của nhân sự này không bị gán cho nhân sự cùng vai khác dù participantKey của nhân sự kia trùng", async () => {
  const presence = { inRoomCount: 1, participants: [], staff: [staffEntry(CAND_ASSISTANT_2, "PUUID-SHARED")], unmatched: [] };
  const t = await joinedWithCandidates([CAND_ASSISTANT, CAND_ASSISTANT_2], presence);
  t.room.attendees = [attendee(1, { isHost: true }), attendee(95, { userKey: CAND_ASSISTANT.customerKey, participantUUID: "PUUID-SHARED" })];
  t.listeners[0]!.fn();
  await settle();
  assert.deepEqual(t.coHostCalls, [95]);
  const items = [...t.el("cohost-list").querySelectorAll("li")].map((li) => li.textContent!);
  assert.match(items[0]!, /Đã là đồng chủ trì/);
  assert.doesNotMatch(items[1]!, /Đã là đồng chủ trì|hơn một người/);
});

test("đồng chủ trì: server báo nhân sự đang trong phòng mà SDK không nhận ra ai ⇒ báo nâng tay, không đoán", async () => {
  const presence = { inRoomCount: 1, participants: [], staff: [{ participantKey: "PUUID-X", customerKey: CAND_ASSISTANT.customerKey, hoTen: "Trợ Giảng Một", role: "assistant", inRoom: true, firstJoinAt: "2026-09-14T13:00:00.000Z" }], unmatched: [] };
  const t = await joinedWithCandidates([CAND_ASSISTANT], presence);
  t.room.attendees = [attendee(1, { isHost: true }), attendee(71, { userName: "Trợ Giảng Một" })];
  t.listeners[0]!.fn();
  await settle();
  assert.deepEqual(t.coHostCalls, []);
  assert.match(t.el("cohost-list").textContent!, /Zoom không cho nhận ra/);
});

test("đồng chủ trì: không có nhân sự hoặc API từ chối ⇒ ẩn khung, không đăng ký lắng nghe", async () => {
  const none = await joinedWithCandidates([]);
  assert.equal((none.el("cohost-panel") as HTMLElement).hidden, true);
  assert.deepEqual(none.listeners, []);
  const t = setup({ [HOST_TOKEN]: ok(GRANT), [PRESENCE]: ok(EMPTY_PRESENCE), [CANDIDATES]: fail(403, "ZOOM_HOST_LEAD_ONLY") });
  await t.api.start(t.env);
  await settle();
  assert.equal((t.el("cohost-panel") as HTMLElement).hidden, true);
  assert.deepEqual(t.listeners, []);
});

test("host-token 403 ZOOM_HOST_LEAD_ONLY ⇒ câu riêng chỉ đường cho trợ giảng/kỹ thuật viên", () => {
  const { api } = setup({});
  assert.match(api.messageForResponse(403, "ZOOM_HOST_LEAD_ONLY"), /Chỉ giảng viên chính/);
  assert.match(api.messageForResponse(403, "ZOOM_HOST_LEAD_ONLY"), /Vào phòng hỗ trợ/);
});

test("day.js: mã nhân sự không xuất hiện ở DOM hay kho lưu trữ", async () => {
  const t = await joinedWithCandidates([CAND_ASSISTANT]);
  const page = t.window.document.documentElement.outerHTML;
  assert.equal(page.includes(CAND_ASSISTANT.customerKey), false);
  assert.equal(t.window.localStorage.length + t.window.sessionStorage.length, 0);
});

test("CSS: thuộc tính hidden luôn thắng display của nút và liên kết dạng nút", () => {
  const css = [...new JSDOM(HTML).window.document.querySelectorAll("style")].map((style) => style.textContent).join("\n");
  assert.match(css, /\[hidden\]\s*\{\s*display:\s*none\s*!important/);
});

test("khung danh sách, đồng chủ trì và host key ẩn từ đầu, trước khi có kết quả host-token", () => {
  const { el } = setup({});
  for (const id of ["presence-panel", "cohost-panel", "hostkey-panel"]) assert.equal((el(id) as HTMLElement).hidden, true, id);
});

test("host-token lỗi ⇒ các khung dành cho host vẫn ẩn và không hỏi presence, host-key, cohost-candidates", async () => {
  const replies: Reply[] = [
    fail(401, "UNAUTHORIZED"),
    fail(403, "NOT_ASSIGNED"),
    fail(403, "ZOOM_HOST_LEAD_ONLY"),
    fail(404, "NOT_FOUND"),
    fail(409, "ZOOM_OUTSIDE_WINDOW"),
    fail(409, "ZOOM_MEETING_NOT_READY"),
    fail(503, "UPSTREAM_UNAVAILABLE"),
    fail(500, "INTERNAL"),
  ];
  for (const reply of replies) {
    const t = setup({ [HOST_TOKEN]: reply, [PRESENCE]: ok(EMPTY_PRESENCE) });
    await t.api.start(t.env);
    await settle();
    const label = `${reply.status} ${JSON.stringify(reply.body)}`;
    for (const id of ["presence-panel", "cohost-panel", "hostkey-panel"]) assert.equal((t.el(id) as HTMLElement).hidden, true, `${id} ${label}`);
    assert.deepEqual(t.calls.map((c) => c.path), ["/v1/cohort-sessions/77/host-token"], label);
    assert.deepEqual(t.intervals, [], label);
  }
});

test("mất mạng khi xin host-token ⇒ các khung dành cho host vẫn ẩn, có nút thử lại", async () => {
  const t = setup({});
  t.env.fetch = async () => { throw new TypeError("offline"); };
  await t.api.start(t.env);
  await settle();
  for (const id of ["presence-panel", "cohost-panel", "hostkey-panel"]) assert.equal((t.el(id) as HTMLElement).hidden, true, id);
  assert.deepEqual(t.intervals, []);
  assert.equal((t.el("retry") as HTMLElement).hidden, false);
});

test("đường dẫn sai ⇒ không nút nào hiện, các khung dành cho host vẫn ẩn", async () => {
  const t = setup({}, { search: "?buoi=abc" });
  await t.api.start(t.env);
  for (const id of ["retry", "login-link", "presence-panel", "cohost-panel", "hostkey-panel"]) assert.equal((t.el(id) as HTMLElement).hidden, true, id);
});

test("host-token thành công ⇒ hiện khung danh sách và host key, bắt đầu hỏi presence", async () => {
  const t = setup({ [HOST_TOKEN]: ok(GRANT), [PRESENCE]: ok(EMPTY_PRESENCE) });
  await t.api.start(t.env);
  await settle();
  assert.equal((t.el("presence-panel") as HTMLElement).hidden, false);
  assert.equal((t.el("hostkey-panel") as HTMLElement).hidden, false);
  assert.equal(t.calls.filter((c) => c.path.endsWith("/presence")).length, 1);
  assert.equal(t.intervals.length, 1);
});

test("host-token thành công nhưng Zoom web không vào được ⇒ khung host key vẫn hiện làm đường dự phòng", async () => {
  const t = setup({ [HOST_TOKEN]: ok(GRANT), [PRESENCE]: ok(EMPTY_PRESENCE) });
  (t.env.ZoomMtg as unknown as { init: (arg: { error: () => void }) => void }).init = (arg) => arg.error();
  await t.api.start(t.env);
  await settle();
  assert.match(t.el("status").textContent!, /Không vào được phòng Zoom/);
  assert.equal((t.el("presence-panel") as HTMLElement).hidden, false);
  assert.equal((t.el("hostkey-panel") as HTMLElement).hidden, false);
});

test("thử lại sau 503 rồi thành công ⇒ chỉ một vòng hỏi presence, không nhân đôi", async () => {
  let attempt = 0;
  const t = setup({ [HOST_TOKEN]: () => (++attempt === 1 ? fail(503, "UPSTREAM_UNAVAILABLE") : ok(GRANT)), [PRESENCE]: ok(EMPTY_PRESENCE) });
  await t.api.start(t.env);
  await settle();
  assert.equal(t.intervals.length, 0);
  (t.el("retry") as HTMLElement).click();
  await settle();
  assert.equal(t.intervals.length, 1);
  assert.equal((t.el("presence-panel") as HTMLElement).hidden, false);
});

test("403 không phụ trách ⇒ câu nói ai được host, nút 'Đăng nhập tài khoản khác', không có 'Thử lại'", async () => {
  const t = setup({ [HOST_TOKEN]: fail(403, "NOT_ASSIGNED"), [PRESENCE]: ok(EMPTY_PRESENCE) });
  await t.api.start(t.env);
  await settle();
  assert.match(t.el("status").textContent!, /giảng viên chính của buổi hoặc quản trị viên/);
  assert.match(t.el("status").textContent!, /tài khoản đúng/);
  assert.equal((t.el("login-link") as HTMLElement).hidden, false);
  assert.equal(t.el("login-link").textContent, "Đăng nhập tài khoản khác");
  assert.equal(t.el("login-link").getAttribute("href"), "/dang-nhap");
  assert.equal((t.el("retry") as HTMLElement).hidden, true);
});

test("401 ⇒ nút 'Đăng nhập lại', không có 'Thử lại'", async () => {
  const t = setup({ [HOST_TOKEN]: fail(401, "UNAUTHORIZED"), [PRESENCE]: ok(EMPTY_PRESENCE) });
  await t.api.start(t.env);
  await settle();
  assert.equal((t.el("login-link") as HTMLElement).hidden, false);
  assert.equal(t.el("login-link").textContent, "Đăng nhập lại");
  assert.equal((t.el("retry") as HTMLElement).hidden, true);
});

test("403 ZOOM_HOST_LEAD_ONLY và 404 ⇒ không nút 'Thử lại', không nút đăng nhập", async () => {
  for (const reply of [fail(403, "ZOOM_HOST_LEAD_ONLY"), fail(404, "NOT_FOUND")]) {
    const t = setup({ [HOST_TOKEN]: reply, [PRESENCE]: ok(EMPTY_PRESENCE) });
    await t.api.start(t.env);
    await settle();
    assert.equal((t.el("retry") as HTMLElement).hidden, true, String(reply.status));
    assert.equal((t.el("login-link") as HTMLElement).hidden, true, String(reply.status));
  }
});

test("token OK nhưng SDK không nạp được ⇒ báo sdkMissing, khung danh sách và host key vẫn hiện, đúng một vòng hỏi presence", async () => {
  const t = setup({ [HOST_TOKEN]: ok(GRANT), [PRESENCE]: ok(EMPTY_PRESENCE) }, { withZoom: false });
  await t.api.start(t.env);
  await settle();
  assert.match(t.el("status").textContent!, /Không nạp được Zoom/);
  assert.equal((t.el("presence-panel") as HTMLElement).hidden, false);
  assert.equal((t.el("hostkey-panel") as HTMLElement).hidden, false);
  assert.equal(t.intervals.length, 1);
  assert.equal(t.calls.filter((c) => c.path.endsWith("/presence")).length, 1);
});

test("token OK nhưng trình duyệt chưa cách ly ⇒ vẫn thử vào phòng, khung danh sách và host key hiện", async () => {
  const t = setup({ [HOST_TOKEN]: ok(GRANT), [PRESENCE]: ok(EMPTY_PRESENCE) }, { isolated: false });
  await t.api.start(t.env);
  await settle();
  assert.ok(t.zoomCalls.some((c) => c.name === "join"));
  assert.equal((t.el("presence-panel") as HTMLElement).hidden, false);
  assert.equal((t.el("hostkey-panel") as HTMLElement).hidden, false);
});

test("vào phòng lỗi rồi bấm Thử lại, token OK lần hai ⇒ vẫn chỉ một vòng hỏi presence", async () => {
  const t = setup({ [HOST_TOKEN]: ok(GRANT), [PRESENCE]: ok(EMPTY_PRESENCE) });
  (t.env.ZoomMtg as unknown as { init: (arg: { error: () => void }) => void }).init = (arg) => arg.error();
  await t.api.start(t.env);
  await settle();
  assert.equal((t.el("retry") as HTMLElement).hidden, false);
  assert.equal(t.intervals.length, 1);
  (t.el("retry") as HTMLElement).click();
  await settle();
  assert.equal(t.calls.filter((c) => c.path.endsWith("/host-token")).length, 2);
  assert.equal(t.intervals.length, 1);
  assert.equal(t.calls.filter((c) => c.path.endsWith("/presence")).length, 1);
});

async function inMeeting() {
  const t = setup({ [HOST_TOKEN]: ok(GRANT), [PRESENCE]: ok(EMPTY_PRESENCE) });
  await t.api.start(t.env);
  await settle();
  assert.equal(t.el("zoom-day-root").classList.contains("in-meeting"), true);
  return t;
}

test("ngăn kéo: CSS đặt ở góc trên bên phải, chừa góc dưới bên phải cho thanh công cụ Zoom", () => {
  const css = [...new JSDOM(HTML).window.document.querySelectorAll("style")].map((style) => style.textContent).join("\n");
  const rule = (selector: string) => {
    const match = css.match(new RegExp(`${selector.replace(/[.#[\]()]/g, "\\$&")}\\s*\\{([^}]*)\\}`));
    assert.ok(match, `thiếu quy tắc ${selector}`);
    return match[1]!;
  };
  const drawer = rule("#zoom-day-root.in-meeting");
  assert.match(drawer, /position:\s*fixed/);
  assert.match(drawer, /top:\s*0/);
  assert.match(drawer, /right:\s*0/);
  assert.doesNotMatch(drawer, /bottom:/);
  assert.match(drawer, /max-height:\s*70vh/);
  assert.match(drawer, /overflow:\s*auto/);
  assert.match(rule("#drawer-toggle"), /min-height:\s*44px/);
  const restore = rule("#drawer-restore");
  assert.match(restore, /position:\s*fixed/);
  assert.match(restore, /top:\s*0/);
  assert.match(restore, /right:\s*0/);
  assert.doesNotMatch(restore, /bottom:/);
});

test("ngăn kéo: nút Ẩn và nút khôi phục có tên đọc được, khôi phục ẩn từ đầu", () => {
  const { el } = setup({});
  assert.equal(el("drawer-hide").getAttribute("aria-label"), "Ẩn danh sách trong phòng và host key");
  assert.equal(el("drawer-restore").getAttribute("aria-label"), "Hiện danh sách trong phòng và host key");
  assert.equal((el("drawer-restore") as HTMLElement).hidden, true);
  assert.equal((el("zoom-day-root") as HTMLElement).hidden, false);
  assert.equal(el("zoom-day-root").contains(el("drawer-restore")), false, "nút khôi phục phải nằm ngoài ngăn kéo bị ẩn");
});

test("ngăn kéo: bấm tiêu đề mở rồi thu lại, aria-expanded theo đúng", async () => {
  const t = await inMeeting();
  const toggle = t.el("drawer-toggle") as HTMLElement;
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  toggle.click();
  assert.equal(t.el("zoom-day-root").classList.contains("open"), true);
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  toggle.click();
  assert.equal(t.el("zoom-day-root").classList.contains("open"), false);
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
});

test("ngăn kéo: Ẩn giấu cả ngăn kéo và hiện nút khôi phục; khôi phục đưa ngăn kéo về, không tải lại trang", async () => {
  const t = await inMeeting();
  (t.el("drawer-hide") as HTMLElement).click();
  assert.equal((t.el("zoom-day-root") as HTMLElement).hidden, true);
  assert.equal((t.el("drawer-restore") as HTMLElement).hidden, false);
  assert.equal(t.window.document.activeElement, t.el("drawer-restore"));
  (t.el("drawer-restore") as HTMLElement).click();
  assert.equal((t.el("zoom-day-root") as HTMLElement).hidden, false);
  assert.equal((t.el("drawer-restore") as HTMLElement).hidden, true);
  assert.equal(t.el("zoom-day-root").classList.contains("in-meeting"), true);
  assert.equal(t.calls.filter((c) => c.path.endsWith("/host-token")).length, 1);
});

test("ngăn kéo: Ẩn khi đang mở rồi khôi phục vẫn giữ trạng thái mở", async () => {
  const t = await inMeeting();
  (t.el("drawer-toggle") as HTMLElement).click();
  (t.el("drawer-hide") as HTMLElement).click();
  (t.el("drawer-restore") as HTMLElement).click();
  assert.equal(t.el("zoom-day-root").classList.contains("open"), true);
  assert.equal(t.el("drawer-toggle").getAttribute("aria-expanded"), "true");
});

test("ngăn kéo thu lại: nhãn nhìn thấy ngắn, tên đầy đủ nằm ở aria-label, bề rộng thu lại nhỏ hơn bề rộng khi mở", () => {
  const dom = new JSDOM(HTML);
  const toggle = dom.window.document.getElementById("drawer-toggle")!;
  assert.equal(toggle.textContent, "Danh sách");
  assert.equal(toggle.getAttribute("aria-label"), "Danh sách trong phòng và host key");
  const css = [...dom.window.document.querySelectorAll("style")].map((style) => style.textContent).join("\n");
  const collapsed = css.match(/#zoom-day-root\.in-meeting\s*\{([^}]*)\}/)![1]!;
  const maxWidth = Number(collapsed.match(/max-width:\s*(\d+)px/)?.[1]);
  assert.ok(maxWidth <= 200, `bề rộng tối đa khi thu lại phải <= 200px, hiện ${maxWidth}`);
  const open = css.match(/#zoom-day-root\.in-meeting\.open\s*\{([^}]*)\}/)![1]!;
  assert.match(open, /max-width:\s*min\(360px,\s*100vw\)/);
});
