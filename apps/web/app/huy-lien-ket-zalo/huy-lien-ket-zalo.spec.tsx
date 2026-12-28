/**
 * `/huy-lien-ket-zalo?t=<token>` (DC-zalo-T1b Task 2) — trang công khai, không đăng nhập.
 *
 * §Nghiệm thu "GET trang hủy không gỡ | Test web: render trang không gọi POST | Trang tự POST
 * khi mount" — bài test QUAN TRỌNG NHẤT của file này là "render xong, chưa bấm gì -> 0 lời gọi
 * mạng", canh đúng mutation "tự POST khi mount" (khác hẳn `CheckInScreen` — trang đó CỐ Ý tự gọi
 * ngay khi mount, trang NÀY thì không).
 */

import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithRouter } from "../../test/kit.js";
import HuyLienKetZaloPage from "./page.js";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function goTo(pathAndQuery: string) {
  window.history.pushState(null, "", pathAndQuery);
}

function stubFetch(respond: () => Response): { calls: { url: string; body: unknown }[] } {
  const calls: { url: string; body: unknown }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });
    return respond();
  }) as typeof fetch;
  return { calls };
}

const loi = (code: string, status: number) =>
  json({ success: false, error: { code, message: "…", details: null, correlation_id: "c" } }, status);

test("thiếu ?t= trên URL: hiện câu 'thiếu mã', KHÔNG có nút, KHÔNG gọi mạng", async () => {
  goTo("/huy-lien-ket-zalo");
  const { calls } = stubFetch(() => json({ success: true, data: { unlinked: true } }));
  renderWithRouter(<HuyLienKetZaloPage />);
  await waitFor(() => assert.ok(screen.getByText(/Thiếu mã huỷ liên kết/)));
  assert.equal(screen.queryByRole("button"), null, "thiếu token thì không có gì để bấm");
  // Cùng thẻ lỗi `ErrorState` với các trang khác, không phải dòng chữ đỏ trơn.
  assert.match(screen.getByRole("alert").textContent ?? "", /^Không tìm thấy mã huỷ liên kết/);
  assert.match(screen.getByRole("alert").className, /bg-danger-fill/);
  assert.deepEqual(calls, []);
  cleanup();
});

test("?t= rỗng: cùng xử như thiếu token", async () => {
  goTo("/huy-lien-ket-zalo?t=");
  const { calls } = stubFetch(() => json({ success: true, data: { unlinked: true } }));
  renderWithRouter(<HuyLienKetZaloPage />);
  await waitFor(() => assert.ok(screen.getByText(/Thiếu mã huỷ liên kết/)));
  assert.deepEqual(calls, []);
  cleanup();
});

test("có ?t= hợp lệ: render nút, KHÔNG gọi mạng cho tới khi người dùng bấm (GET không có tác dụng phụ)", async () => {
  goTo("/huy-lien-ket-zalo?t=abc.def");
  const { calls } = stubFetch(() => json({ success: true, data: { unlinked: true } }));
  renderWithRouter(<HuyLienKetZaloPage />);
  await screen.findByRole("button", { name: /huỷ liên kết/i });
  // Chờ thêm một nhịp effect nữa để chắc chắn không có lời gọi mạng nào chạy ngầm sau mount.
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(calls, [], "render xong mà chưa bấm gì thì KHÔNG được có lời gọi mạng nào");
  cleanup();
});

test("bấm nút: POST đúng một lần, đúng body { token }, thành công hiện câu 'đã huỷ liên kết'", async () => {
  goTo("/huy-lien-ket-zalo?t=abc.def");
  const { calls } = stubFetch(() => json({ success: true, data: { unlinked: true } }));
  renderWithRouter(<HuyLienKetZaloPage />);
  const nut = await screen.findByRole("button", { name: /huỷ liên kết/i });
  await userEvent.click(nut);
  await waitFor(() => assert.ok(screen.getByText(/Đã huỷ liên kết Zalo/)));
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, "/v1/zalo-links/unlink-by-token");
  assert.deepEqual(calls[0]!.body, { token: "abc.def" });
  cleanup();
});

test("token sai/hết hạn (400 INVALID_OR_EXPIRED_TOKEN): hiện câu 'không còn dùng được', kèm nút bấm lại ĐÃ BẬT", async () => {
  goTo("/huy-lien-ket-zalo?t=het-han");
  stubFetch(() => loi("INVALID_OR_EXPIRED_TOKEN", 400));
  renderWithRouter(<HuyLienKetZaloPage />);
  const nut = await screen.findByRole("button", { name: /huỷ liên kết/i });
  await userEvent.click(nut);
  await waitFor(() => assert.ok(screen.getByText(/không còn dùng được/)));
  assert.match(screen.getByRole("alert").textContent ?? "", /^Chưa huỷ được liên kết/);
  assert.match(screen.getByRole("alert").className, /bg-danger-fill/);
  const nutSauLoi = screen.getByRole("button", { name: /huỷ liên kết/i }) as HTMLButtonElement;
  assert.equal(nutSauLoi.disabled, false, "vẫn còn nút để bấm lại, KHÔNG bị khoá vĩnh viễn");
  cleanup();
});

test("mất mạng (fetch reject): hiện câu lỗi chung, không phải màn trắng, nút bấm lại ĐÃ BẬT (lỗi có thể tạm thời)", async () => {
  goTo("/huy-lien-ket-zalo?t=abc");
  globalThis.fetch = (async () => {
    throw new Error("mất mạng");
  }) as typeof fetch;
  renderWithRouter(<HuyLienKetZaloPage />);
  const nut = await screen.findByRole("button", { name: /huỷ liên kết/i });
  await userEvent.click(nut);
  await waitFor(() => assert.ok(screen.getByText(/Lỗi từ hệ thống, chưa huỷ được/)));
  const nutSauLoi = screen.getByRole("button", { name: /huỷ liên kết/i }) as HTMLButtonElement;
  assert.equal(nutSauLoi.disabled, false, "lỗi chung/mất mạng có thể tạm thời — không khoá nút tới khi tải lại trang");
  cleanup();
});

test("mất mạng rồi bấm lại: retry thành công, POST đúng 2 lần cùng token", async () => {
  goTo("/huy-lien-ket-zalo?t=abc");
  let lanGoi = 0;
  const calls: { url: string; body: unknown }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    lanGoi += 1;
    calls.push({ url: String(input), body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });
    if (lanGoi === 1) throw new Error("mất mạng");
    return json({ success: true, data: { unlinked: true } });
  }) as typeof fetch;
  renderWithRouter(<HuyLienKetZaloPage />);
  const nut = await screen.findByRole("button", { name: /huỷ liên kết/i });
  await userEvent.click(nut);
  await waitFor(() => assert.ok(screen.getByText(/Lỗi từ hệ thống, chưa huỷ được/)));
  const nutBamLai = screen.getByRole("button", { name: /huỷ liên kết/i });
  await userEvent.click(nutBamLai);
  await waitFor(() => assert.ok(screen.getByText(/Đã huỷ liên kết Zalo/)));
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1]!.body, { token: "abc" });
  cleanup();
});

test("token KHÔNG BAO GIỜ được ghi vào localStorage", async () => {
  goTo("/huy-lien-ket-zalo?t=bi-mat-khong-duoc-luu");
  stubFetch(() => json({ success: true, data: { unlinked: true } }));
  const originalSetItem = Storage.prototype.setItem;
  let daGoiSetItem = false;
  Storage.prototype.setItem = function (this: Storage, ...args: Parameters<typeof originalSetItem>) {
    daGoiSetItem = true;
    return originalSetItem.apply(this, args);
  };
  try {
    renderWithRouter(<HuyLienKetZaloPage />);
    const nut = await screen.findByRole("button", { name: /huỷ liên kết/i });
    await userEvent.click(nut);
    await waitFor(() => assert.ok(screen.getByText(/Đã huỷ liên kết Zalo/)));
    assert.equal(daGoiSetItem, false);
  } finally {
    Storage.prototype.setItem = originalSetItem;
    cleanup();
  }
});
