/**
 * Nút vào phòng theo thiết bị (`.ai/DC-zoom-t6-vao-hoc-web.md`): vẽ ra DOM thật với `userAgent` tiêm vào.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, render, screen } from "@testing-library/react";
import { ZoomJoinActions } from "./ZoomJoinActions.js";

const REGISTRANT = "https://us02web.zoom.us/w/81234567890?tk=TOKEN&pwd=abc";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 Version/18.7 Mobile/15E148 Safari/604.1";
const ZALO = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Zalo/24.9.1";

function renderActions(meetingUrl: string, userAgent: string, provider = "zoom") {
  return render(<ZoomJoinActions sessionId={9} meetingUrl={meetingUrl} meetingProvider={provider} appLabel="Vào lớp học (Zoom)" userAgent={userAgent} />);
}

test("máy tính + link riêng: 'Vào học trên web' đứng trước, là <a> thường tới /zoom/hoc.html; 'Mở bằng app Zoom' là link riêng", () => {
  renderActions(REGISTRANT, MAC);
  const links = screen.getAllByRole("link");
  assert.deepEqual(links.map((a) => a.textContent), ["Vào học trên web", "Mở bằng app Zoom"]);
  assert.equal(links[0]!.getAttribute("href"), "/zoom/hoc.html?buoi=9");
  assert.equal(links[0]!.getAttribute("target"), null);
  assert.equal(links[1]!.getAttribute("href"), REGISTRANT);
  assert.equal(links[1]!.getAttribute("rel"), "noopener noreferrer");
  cleanup();
});

test("điện thoại + link riêng: app Zoom đứng trước, 'Vào học trên trình duyệt' là nút phụ", () => {
  renderActions(REGISTRANT, IPHONE);
  const links = screen.getAllByRole("link");
  assert.deepEqual(links.map((a) => a.textContent), ["Mở bằng app Zoom", "Vào học trên trình duyệt"]);
  assert.equal(links[1]!.getAttribute("href"), "/zoom/hoc.html?buoi=9");
  cleanup();
});

test("Zalo in-app + link riêng: không có link tới trang web; có hướng dẫn mở trình duyệt và nút app Zoom", () => {
  renderActions(REGISTRANT, ZALO);
  const links = screen.getAllByRole("link");
  assert.deepEqual(links.map((a) => a.textContent), ["Mở bằng app Zoom"]);
  assert.equal(links.some((a) => (a.getAttribute("href") ?? "").includes("/zoom/hoc.html")), false);
  assert.ok(screen.getByText(/Zalo không mở được phòng học trên web/));
  assert.ok(screen.getByText(/Mở bằng trình duyệt/));
  cleanup();
});

test("link nhập tay: đúng một nút với nhãn cũ trên mọi thiết bị, kể cả Zalo", () => {
  for (const ua of [MAC, IPHONE, ZALO, ""]) {
    renderActions("https://zoom.us/j/123?pwd=abc", ua);
    const links = screen.getAllByRole("link");
    assert.deepEqual(links.map((a) => a.textContent), ["Vào lớp học (Zoom)"], ua);
    assert.equal(links[0]!.getAttribute("href"), "https://zoom.us/j/123?pwd=abc");
    cleanup();
  }
});

test("chưa đọc được thiết bị (lần vẽ đầu): link riêng chỉ hiện nút app với nhãn cũ", () => {
  renderActions(REGISTRANT, "");
  const links = screen.getAllByRole("link");
  assert.deepEqual(links.map((a) => a.textContent), ["Vào lớp học (Zoom)"]);
  cleanup();
});
