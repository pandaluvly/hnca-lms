/**
 * Nút "Bắt đầu dạy" (`.ai/DC-zoom-buoc-1.md` QĐ6, QĐ9, QĐ10): chỉ hiện khi API nói người này phụ trách buổi và buổi
 * có phòng Zoom do LMS tạo; trước giờ mở thì tắt kèm giờ mở; vào trang dạy bằng `<a href>` (full page load).
 * Stub ở tầng mạng, không mock `lib/api`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { render, screen, waitFor } from "@testing-library/react";
import { StartTeachingButton, teachingPageHref } from "./StartTeachingButton.js";

const TZ = "Asia/Ho_Chi_Minh";
// Buổi 20:00–22:00 giờ Việt Nam; phòng mở từ 19:30.
const OPENS = "2026-09-14T12:30:00.000Z";
const CLOSES = "2026-09-14T15:00:00.000Z";

function stubHostState(response: { status?: number; data?: unknown }) {
  const calls: Array<{ url: string; method: string }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? "GET" });
    return new Response(JSON.stringify(response.status && response.status >= 400 ? { success: false, error: { code: "NOT_ASSIGNED", message: "x" } } : { success: true, data: response.data }), {
      status: response.status ?? 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  return calls;
}

const enabled = { enabled: true, opensAt: OPENS, closesAt: CLOSES, mode: "host" };
const participant = { ...enabled, mode: "participant" };

test("trong khung giờ: là liên kết <a href> thường tới trang dạy, không phải nút next/link", async () => {
  const calls = stubHostState({ data: enabled });
  render(<StartTeachingButton sessionId={5} now={new Date("2026-09-14T13:00:00.000Z")} timeZone={TZ} />);
  const link = await screen.findByRole("link", { name: "Bắt đầu dạy" });
  assert.equal(link.getAttribute("href"), "/zoom/day.html?buoi=5");
  assert.equal(link.tagName, "A");
  assert.deepEqual(calls, [{ url: "/v1/cohort-sessions/5/host-state", method: "GET" }]);
});

test("đúng giờ mở và đúng giờ kết thúc vẫn bấm được (khung kín hai đầu)", async () => {
  stubHostState({ data: enabled });
  render(<StartTeachingButton sessionId={5} now={new Date(OPENS)} timeZone={TZ} />);
  await screen.findByRole("link", { name: "Bắt đầu dạy" });
});

test("trước giờ mở: nút tắt kèm giờ mở theo múi giờ của lớp, không có liên kết", async () => {
  stubHostState({ data: enabled });
  render(<StartTeachingButton sessionId={5} now={new Date("2026-09-14T12:29:59.000Z")} timeZone={TZ} />);
  const button = await screen.findByRole("button", { name: "Bắt đầu dạy" });
  assert.equal(button.getAttribute("aria-disabled"), "true");
  assert.equal((button as HTMLButtonElement).disabled, false, "aria-disabled, không phải disabled: còn nhận focus để đọc lý do");
  const lyDo = screen.getByText("Phòng mở lúc 19:30.");
  assert.equal(button.getAttribute("aria-describedby"), lyDo.id);
  button.focus();
  assert.equal(document.activeElement, button);
  assert.equal(screen.queryAllByRole("link").length, 0);
});

test("sau giờ kết thúc: không hiện gì", async () => {
  const calls = stubHostState({ data: enabled });
  const { container } = render(<StartTeachingButton sessionId={5} now={new Date("2026-09-14T15:00:01.000Z")} timeZone={TZ} />);
  await waitFor(() => assert.equal(calls.length, 1));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(container.textContent, "");
});

test("lớp chưa bật zoom_auto hoặc buổi chưa có phòng (enabled=false): không hiện gì (nghiệm thu 13)", async () => {
  const calls = stubHostState({ data: { ...enabled, enabled: false } });
  const { container } = render(<StartTeachingButton sessionId={5} now={new Date("2026-09-14T13:00:00.000Z")} timeZone={TZ} />);
  await waitFor(() => assert.equal(calls.length, 1));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(container.textContent, "");
});

test("403 (không phụ trách buổi này) hoặc 500: không hiện nút, không hiện lỗi", async () => {
  for (const status of [403, 500]) {
    const calls = stubHostState({ status });
    const { container, unmount } = render(<StartTeachingButton sessionId={5} now={new Date("2026-09-14T13:00:00.000Z")} timeZone={TZ} />);
    await waitFor(() => assert.equal(calls.length, 1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(container.textContent, "");
    unmount();
  }
});

test("đường dẫn trang dạy mã hoá mã buổi", () => {
  assert.equal(teachingPageHref(12), "/zoom/day.html?buoi=12");
});

test("trợ giảng/kỹ thuật viên (mode participant): nút 'Vào phòng hỗ trợ' tới trang vào học với vai nhân sự, KHÔNG có 'Bắt đầu dạy'", async () => {
  stubHostState({ data: participant });
  render(<StartTeachingButton sessionId={5} now={new Date("2026-09-14T13:00:00.000Z")} timeZone={TZ} />);
  const link = await screen.findByRole("link", { name: "Vào phòng hỗ trợ" });
  assert.equal(link.getAttribute("href"), "/zoom/hoc.html?buoi=5&vai=nhan-su");
  assert.equal(link.tagName, "A");
  assert.ok(screen.queryByRole("link", { name: "Bắt đầu dạy" }) === null, "trợ giảng không được nút Bắt đầu dạy");
});

test("mode participant trước giờ mở: nút tắt 'Vào phòng hỗ trợ' kèm giờ mở", async () => {
  stubHostState({ data: participant });
  render(<StartTeachingButton sessionId={5} now={new Date("2026-09-14T12:29:59.000Z")} timeZone={TZ} />);
  const button = await screen.findByRole("button", { name: "Vào phòng hỗ trợ" });
  assert.equal(button.getAttribute("aria-disabled"), "true");
  assert.ok(screen.getByText("Phòng mở lúc 19:30."));
});
