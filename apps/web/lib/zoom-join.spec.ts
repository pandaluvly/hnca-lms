/**
 * Chọn nút vào phòng theo thiết bị và loại link (`.ai/DC-zoom-t6-vao-hoc-web.md`). Hàm thuần: không DOM, không mạng.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { classifyJoinDevice, isZoomRegistrantLink, planJoin, staffWebJoinPath, webJoinPath } from "./zoom-join.js";

const UA = {
  mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
  windows: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7 Mobile/15E148 Safari/604.1",
  android: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36",
  ipad: "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  zaloIphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Zalo/24.9.1",
  zaloAndroid: "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36 ZaloApp/24.9.1",
};
const REGISTRANT = "https://us02web.zoom.us/w/81234567890?tk=TOKEN&pwd=abc";

test("đường dẫn trang vào học: mã buổi được mã hoá; vai nhân sự thêm &vai=nhan-su", () => {
  assert.equal(webJoinPath(77), "/zoom/hoc.html?buoi=77");
  assert.equal(webJoinPath("7&x=1"), "/zoom/hoc.html?buoi=7%26x%3D1");
  assert.equal(staffWebJoinPath(77), "/zoom/hoc.html?buoi=77&vai=nhan-su");
});

test("phân loại thiết bị: Zalo thắng cả iPhone lẫn Android; máy tính; điện thoại/máy tính bảng; rỗng = chưa biết", () => {
  assert.equal(classifyJoinDevice(UA.mac), "desktop");
  assert.equal(classifyJoinDevice(UA.windows), "desktop");
  assert.equal(classifyJoinDevice(UA.iphone), "mobile");
  assert.equal(classifyJoinDevice(UA.android), "mobile");
  assert.equal(classifyJoinDevice(UA.ipad), "mobile");
  assert.equal(classifyJoinDevice(UA.zaloIphone), "zalo");
  assert.equal(classifyJoinDevice(UA.zaloAndroid), "zalo");
  assert.equal(classifyJoinDevice(""), "unknown");
  assert.equal(classifyJoinDevice("   "), "unknown");
});

test("chỉ link riêng của registrant Zoom (https, tên miền Zoom, có tk) mới có nút web", () => {
  assert.equal(isZoomRegistrantLink(REGISTRANT, "zoom"), true);
  assert.equal(isZoomRegistrantLink(REGISTRANT, null), true);
  assert.equal(isZoomRegistrantLink("https://zoom.us/j/123?pwd=abc", "zoom"), false);
  assert.equal(isZoomRegistrantLink("https://us02web.zoom.us/w/1?tk=", "zoom"), false);
  assert.equal(isZoomRegistrantLink("http://us02web.zoom.us/w/1?tk=T", "zoom"), false);
  assert.equal(isZoomRegistrantLink("https://zoom.us.evil.example/w/1?tk=T", "zoom"), false);
  assert.equal(isZoomRegistrantLink("https://meet.google.com/abc?tk=T", "google_meet"), false);
  assert.equal(isZoomRegistrantLink(REGISTRANT, "google_meet"), false);
  assert.equal(isZoomRegistrantLink("không phải url", "zoom"), false);
  assert.equal(isZoomRegistrantLink(null, "zoom"), false);
});

test("máy tính + link riêng: nút web là nút chính", () => {
  for (const ua of [UA.mac, UA.windows]) {
    const plan = planJoin({ sessionId: 9, meetingUrl: REGISTRANT, meetingProvider: "zoom", userAgent: ua });
    assert.deepEqual(plan, { device: "desktop", webHref: "/zoom/hoc.html?buoi=9", primary: "web", showZaloGuide: false });
  }
});

test("điện thoại + link riêng: app Zoom là nút chính, web là nút phụ", () => {
  for (const ua of [UA.iphone, UA.android, UA.ipad]) {
    const plan = planJoin({ sessionId: 9, meetingUrl: REGISTRANT, meetingProvider: "zoom", userAgent: ua });
    assert.deepEqual(plan, { device: "mobile", webHref: "/zoom/hoc.html?buoi=9", primary: "app", showZaloGuide: false });
  }
});

test("Zalo in-app + link riêng: KHÔNG có nút web (không mở SDK), hiện hướng dẫn mở trình duyệt, vẫn có nút app", () => {
  for (const ua of [UA.zaloIphone, UA.zaloAndroid]) {
    const plan = planJoin({ sessionId: 9, meetingUrl: REGISTRANT, meetingProvider: "zoom", userAgent: ua });
    assert.deepEqual(plan, { device: "zalo", webHref: null, primary: "app", showZaloGuide: true });
  }
});

test("link không phải link riêng của registrant (nhập tay, Meet): một nút như cũ, kể cả trong Zalo", () => {
  for (const ua of [UA.mac, UA.iphone, UA.zaloIphone, ""]) {
    const manual = planJoin({ sessionId: 9, meetingUrl: "https://zoom.us/j/123?pwd=abc", meetingProvider: "zoom", userAgent: ua });
    assert.equal(manual.webHref, null);
    assert.equal(manual.showZaloGuide, false);
    assert.equal(manual.primary, "app");
    const meet = planJoin({ sessionId: 9, meetingUrl: "https://meet.google.com/abc", meetingProvider: "google_meet", userAgent: ua });
    assert.equal(meet.webHref, null);
  }
});

test("chưa biết thiết bị (lần vẽ đầu): chỉ nút app, không nháy nút web", () => {
  const plan = planJoin({ sessionId: 9, meetingUrl: REGISTRANT, meetingProvider: "zoom", userAgent: "" });
  assert.deepEqual(plan, { device: "unknown", webHref: null, primary: "app", showZaloGuide: false });
});
