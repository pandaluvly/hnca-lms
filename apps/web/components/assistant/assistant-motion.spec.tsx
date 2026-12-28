/**
 * Sheet trợ lý trên mobile: mở/đóng có animation, Escape và focus vẫn đúng
 * (`.ai/DC-web-hieu-ung-chuyen.md`, mục 3).
 */

import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { AssistantPanel } from "./AssistantPanel.js";
import { AssistantSlot } from "./AssistantSlot.js";
import { MOTION_BASE_MS } from "@/lib/motion";

const NO_ACTIONS = [] as const;

/** Timer gỡ sheet chạy bằng đồng hồ giả: test tự quyết lúc `--motion-duration-base` trôi qua, không phụ thuộc tải máy. */
function withFakeTimers(body: () => Promise<void> | void) {
  return async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      await body();
    } finally {
      mock.timers.reset();
    }
  };
}

async function elapse(ms: number) {
  await act(async () => mock.timers.tick(ms));
}

function openSheet() {
  render(<AssistantSlot quickActions={NO_ACTIONS} />);
  const opener = screen.getByRole("button", { name: "Mở Bé Thông" });
  fireEvent.click(opener);
  return { opener, dialog: screen.getByRole("dialog", { name: "Bé Thông" }) };
}

test("mở sheet: chạy animation vào, chưa bị đánh dấu đang đóng", () => {
  const { dialog } = openSheet();
  assert.match(dialog.className, /\bhn-panel-vao\b/);
  assert.doesNotMatch(dialog.className, /\bhn-panel-ra\b/);
  assert.equal(dialog.hasAttribute("inert"), false);
});

test("đóng bằng Escape: sheet ở lại chạy animation ra rồi mới bị gỡ, focus về nút mở ngay", withFakeTimers(async () => {
  const { opener } = openSheet();
  await act(async () => fireEvent.keyDown(window, { key: "Escape" }));

  const leaving = screen.getByRole("dialog", { hidden: true });
  assert.match(leaving.className, /\bhn-panel-ra\b/);
  assert.equal(leaving.getAttribute("aria-hidden"), "true");
  assert.equal(leaving.hasAttribute("inert"), true);
  assert.equal(screen.queryAllByRole("dialog", { name: "Bé Thông" }).length, 0, "sheet đang đóng không được còn là dialog truy cập được");
  assert.ok(document.activeElement === opener, "focus phải về nút mở");

  await elapse(MOTION_BASE_MS - 1);
  assert.equal(screen.queryAllByRole("dialog", { hidden: true }).length, 1, "chưa hết --motion-duration-base thì chưa được gỡ");
  await elapse(1);
  assert.equal(screen.queryAllByRole("dialog", { hidden: true }).length, 0);
  assert.ok(document.activeElement === opener, "focus phải về nút mở");
}));

test("đóng bằng nút X cũng chạy animation ra", withFakeTimers(() => {
  const { dialog } = openSheet();
  fireEvent.click(within(dialog).getByRole("button", { name: "Đóng Bé Thông" }));
  assert.match(screen.getByRole("dialog", { hidden: true }).className, /\bhn-panel-ra\b/);
}));

test("Escape lần hai giữa lúc đang đóng không kéo dài animation ra", withFakeTimers(async () => {
  openSheet();
  await act(async () => fireEvent.keyDown(window, { key: "Escape" }));
  await elapse(MOTION_BASE_MS / 2);
  await act(async () => fireEvent.keyDown(window, { key: "Escape" }));
  await elapse(MOTION_BASE_MS / 2);
  assert.equal(screen.queryAllByRole("dialog", { hidden: true }).length, 0);
}));

test("mở lại giữa lúc đang đóng: sheet mới, timer đóng cũ không gỡ nó", withFakeTimers(async () => {
  const { opener } = openSheet();
  await act(async () => fireEvent.keyDown(window, { key: "Escape" }));
  fireEvent.click(opener);
  const dialog = screen.getByRole("dialog", { name: "Bé Thông" });
  assert.match(dialog.className, /\bhn-panel-vao\b/);
  assert.equal(dialog.hasAttribute("inert"), false);
  await elapse(MOTION_BASE_MS * 2);
  assert.ok(screen.getByRole("dialog", { name: "Bé Thông" }));
}));

test("đóng, mở lại, đóng lại: timer của lần đóng đầu không cắt ngắn animation ra thứ hai", withFakeTimers(async () => {
  const { opener } = openSheet();
  await act(async () => fireEvent.keyDown(window, { key: "Escape" }));
  await elapse(MOTION_BASE_MS / 4);
  fireEvent.click(opener);
  await elapse(MOTION_BASE_MS / 4);
  await act(async () => fireEvent.keyDown(window, { key: "Escape" }));
  // Lần đóng đầu hết hạn ở MOTION_BASE_MS; lần đóng sau còn 3/4 thời gian.
  await elapse((MOTION_BASE_MS * 3) / 4);
  assert.equal(screen.queryAllByRole("dialog", { hidden: true }).length, 1, "sheet đang đóng lần hai bị gỡ sớm");
  await elapse(MOTION_BASE_MS / 4);
  assert.equal(screen.queryAllByRole("dialog", { hidden: true }).length, 0);
}));

test("tin nhắn mới trong panel hiện bằng hn-hien-len", async () => {
  // Panel tải lịch sử (GET /v1/me/assistant/sessions) trước khi cho gửi: mock trả "chưa có phiên nào" cho việc đó.
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    new Response(
      JSON.stringify({
        success: true,
        data: String(input) === "/v1/me/assistant/sessions" ? { sessions: [] } : { reply: "Trả lời", proposed_action: null },
      }),
      { headers: { "Content-Type": "application/json" } },
    )) as typeof fetch;
  render(<AssistantPanel quickActions={NO_ACTIONS} />);
  await waitFor(() => assert.ok(screen.queryByText("Đang tải cuộc trò chuyện…") === null));
  fireEvent.change(screen.getByPlaceholderText("Hỏi Bé Thông…"), { target: { value: "Xin giúp" } });
  fireEvent.click(screen.getByLabelText("Gửi câu hỏi"));
  await waitFor(() => screen.getByText("Trả lời"));
  const turn = screen.getByText("Trả lời").parentElement;
  assert.match(turn?.className ?? "", /\bhn-hien-len\b/);
});

test("sheet đang mở: khoá cuộn nền, Tab xoay vòng trong sheet, đóng thì trả cuộn", () => {
  document.body.style.overflow = "";
  const { dialog } = openSheet();
  assert.equal(document.body.style.overflow, "hidden");
  const muc = Array.from(dialog.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled])'));
  const cuoi = muc[muc.length - 1]!;
  cuoi.focus();
  const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
  window.dispatchEvent(tab);
  assert.equal(tab.defaultPrevented, true, "Tab từ phần tử cuối bị chặn để xoay về đầu");
  assert.ok(document.activeElement === muc[0], "focus về phần tử đầu của sheet");
  fireEvent.click(within(dialog).getByRole("button", { name: "Đóng Bé Thông" }));
  assert.equal(document.body.style.overflow, "");
});
