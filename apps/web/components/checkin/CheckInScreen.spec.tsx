/**
 * `CheckInScreen` (DR D17, Plan F Task 4) — `/check-in/[sessionId]?t=<mã>`.
 *
 * ⚠️ ĐẶT NGOÀI `app/check-in/[sessionId]/` — CÙNG bẫy đã ghi ở
 * `app/lop-cua-toi/touch-targets.spec.tsx`/`lop-cua-toi.spec.tsx`: `node:test` (qua `tsx --test`)
 * diễn giải `[...]` trong ĐƯỜNG DẪN FILE SPEC làm glob, chạy 0 test ÂM THẦM. Trang thật
 * (`app/check-in/[sessionId]/page.tsx`) chỉ là một lớp mỏng đọc `sessionId` từ URL động rồi giao
 * hết cho component này — test Ở ĐÂY là test hành vi thật của trang.
 *
 * Acceptance Task 4: "jsdom các trạng thái; token không bị lưu vào localStorage".
 */

import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithRouter } from "../../test/kit.js";
import { CheckInScreen } from "./CheckInScreen.js";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** Đặt `window.location` (đường dẫn + query) TRƯỚC khi render — component đọc URL trong `useEffect`. */
function goTo(pathAndQuery: string) {
  window.history.pushState(null, "", pathAndQuery);
}

/** Ghi lại MỌI URL đã gọi, trả về CÙNG một response cho mọi lời gọi (đủ cho các test dưới đây — chỉ
 * đúng MỘT route được gọi trong toàn bộ vòng đời trang). */
function stubCheckIn(respond: () => Response): string[] {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return respond();
  }) as typeof fetch;
  return calls;
}

const loi = (code: string, status: number) =>
  json({ success: false, error: { code, message: "…", details: null, correlation_id: "c" } }, status);

test("thiếu ?t= trên URL: nói đúng việc thiếu mã, KHÔNG gọi mạng (không có gì để gửi)", async () => {
  goTo("/check-in/9");
  const calls = stubCheckIn(() => json({ success: true, data: { status: "present", checked_in_at: "2026-09-14T13:00:00.000Z" } }));
  renderWithRouter(<CheckInScreen sessionId={9} />);
  await waitFor(() => assert.ok(screen.getByText("Không tìm thấy mã check-in")));
  assert.equal(screen.getByText("Vui lòng quét lại mã QR đang hiển thị tại lớp.").textContent, "Vui lòng quét lại mã QR đang hiển thị tại lớp.");
  assert.equal(screen.queryAllByText("Không tải được dữ liệu").length, 0);
  assert.deepEqual(calls, [], "URL thiếu `t` thì KHÔNG được gọi API — không có gì hợp lệ để gửi");
  // Trạng thái này không có nút "Thử lại" — đọc lại URL không sửa được việc `?t=` đã vắng mặt.
  assert.equal(screen.queryAllByText("Thử lại").length, 0);
  cleanup();
});

test("?t= rỗng (chuỗi trắng): cùng xử như thiếu token, KHÔNG gọi mạng", async () => {
  goTo("/check-in/9?t=");
  const calls = stubCheckIn(() => json({ success: true, data: { status: "present", checked_in_at: "2026-09-14T13:00:00.000Z" } }));
  renderWithRouter(<CheckInScreen sessionId={9} />);
  await waitFor(() => assert.ok(screen.getByText("Không tìm thấy mã check-in")));
  assert.deepEqual(calls, []);
  cleanup();
});

test("check-in thành công, đúng giờ: 'Check-in thành công' + 'Có mặt đúng giờ'", async () => {
  goTo("/check-in/9?t=abc123");
  stubCheckIn(() => json({ success: true, data: { status: "present", checked_in_at: "2026-09-14T13:05:00.000Z" } }));
  renderWithRouter(<CheckInScreen sessionId={9} />);
  await waitFor(() => assert.ok(screen.getByText("Check-in thành công")));
  assert.ok(screen.getByText(/Có mặt đúng giờ/));
  const quayVeKhoaHoc = screen.getByRole("link", { name: "Quay về khoá học" });
  assert.equal(quayVeKhoaHoc.getAttribute("href"), "/lop-cua-toi");
  cleanup();
});

test("check-in thành công, trễ giờ: hiện 'Đến muộn' (giá trị status='late')", async () => {
  goTo("/check-in/9?t=abc123");
  stubCheckIn(() => json({ success: true, data: { status: "late", checked_in_at: "2026-09-14T13:20:00.000Z" } }));
  renderWithRouter(<CheckInScreen sessionId={9} />);
  await waitFor(() => assert.ok(screen.getByText(/Đến muộn/)));
  cleanup();
});

test("mã hết hạn (400 INVALID_CHECKIN_CODE): đúng tiêu đề/câu của MÃ ĐÓ, kèm nút Thử lại", async () => {
  goTo("/check-in/9?t=cu-roi");
  stubCheckIn(() => loi("INVALID_CHECKIN_CODE", 400));
  renderWithRouter(<CheckInScreen sessionId={9} />);
  await waitFor(() => assert.ok(screen.getByText("Mã check-in đã hết hạn")));
  assert.equal(screen.getByText("Vui lòng quét mã QR mới trên màn hình lớp.").textContent, "Vui lòng quét mã QR mới trên màn hình lớp.");
  assert.equal(screen.queryAllByText("Không tải được dữ liệu").length, 0);
  assert.ok(screen.getByText("Thử lại"));
  assert.equal(screen.queryAllByText("Check-in thành công").length, 0, "không phải màn thành công");
  cleanup();
});

test("ngoài khung giờ (409 CHECKIN_WINDOW_CLOSED): đúng câu tiếng Việt của MÃ ĐÓ", async () => {
  goTo("/check-in/9?t=abc");
  stubCheckIn(() => loi("CHECKIN_WINDOW_CLOSED", 409));
  renderWithRouter(<CheckInScreen sessionId={9} />);
  await waitFor(() => assert.ok(screen.getByText(/Ngoài khung giờ/)));
  assert.equal(screen.queryAllByText("Mã check-in đã hết hạn").length, 0);
  assert.equal(screen.queryAllByText("Check-in thành công").length, 0, "không phải màn thành công");
  cleanup();
});

test("chưa mở check-in (409 CHECKIN_NOT_OPENED): đúng câu tiếng Việt của MÃ ĐÓ", async () => {
  goTo("/check-in/9?t=abc");
  stubCheckIn(() => loi("CHECKIN_NOT_OPENED", 409));
  renderWithRouter(<CheckInScreen sessionId={9} />);
  await waitFor(() => assert.ok(screen.getByText(/chưa mở check-in/)));
  cleanup();
});

test("buổi không có địa điểm (409 SESSION_NO_LOCATION): đúng câu tiếng Việt của MÃ ĐÓ", async () => {
  goTo("/check-in/9?t=abc");
  stubCheckIn(() => loi("SESSION_NO_LOCATION", 409));
  renderWithRouter(<CheckInScreen sessionId={9} />);
  await waitFor(() => assert.ok(screen.getByText(/không có địa điểm/)));
  cleanup();
});

test("không thuộc lớp / buổi không tồn tại (404 NOT_FOUND): đúng câu riêng, KHÔNG rơi về câu 'lỗi hệ thống' chung", async () => {
  goTo("/check-in/9?t=abc");
  stubCheckIn(() => loi("NOT_FOUND", 404));
  renderWithRouter(<CheckInScreen sessionId={9} />);
  await waitFor(() => assert.ok(screen.getByText(/không có tên trong lớp/)));
  assert.equal(screen.queryAllByText(/Lỗi từ hệ thống/).length, 0);
  cleanup();
});

test("chưa đăng nhập (401): điều hướng /dang-nhap?next= mang ĐÚNG URL hiện tại (giữ nguyên ?t=)", async () => {
  goTo("/check-in/9?t=xyz789");
  stubCheckIn(() => loi("UNAUTHORIZED", 401));
  const calls = renderWithRouter(<CheckInScreen sessionId={9} />);
  await waitFor(() => assert.equal(calls.replaced.length, 1));
  assert.equal(calls.replaced[0], `/dang-nhap?next=${encodeURIComponent("/check-in/9?t=xyz789")}`);
  cleanup();
});

test("mất mạng (fetch reject, không đọc được error.code): hiện câu chung, không phải màn trắng", async () => {
  goTo("/check-in/9?t=abc");
  globalThis.fetch = (async () => {
    throw new Error("mất mạng");
  }) as typeof fetch;
  renderWithRouter(<CheckInScreen sessionId={9} />);
  await waitFor(() => assert.ok(screen.getByText(/Lỗi từ hệ thống, chưa check-in được/)));
  cleanup();
});

test("bấm 'Thử lại' gọi lại ĐÚNG một lời gọi mạng nữa (đọc lại token từ URL mỗi lần, không nhớ trong biến)", async () => {
  goTo("/check-in/9?t=abc");
  const calls = stubCheckIn(() => loi("INVALID_CHECKIN_CODE", 400));
  renderWithRouter(<CheckInScreen sessionId={9} />);
  await waitFor(() => assert.equal(calls.length, 1));
  const nut = await screen.findByText("Thử lại");
  await userEvent.click(nut);
  await waitFor(() => assert.equal(calls.length, 2));
  cleanup();
});

test("token KHÔNG BAO GIỜ được ghi vào localStorage — canh bằng Storage.prototype.setItem (cơ chế, không đoán qua UI)", async () => {
  goTo("/check-in/9?t=bi-mat-khong-duoc-luu");
  stubCheckIn(() => json({ success: true, data: { status: "present", checked_in_at: "2026-09-14T13:05:00.000Z" } }));
  const originalSetItem = Storage.prototype.setItem;
  let daGoiSetItem = false;
  Storage.prototype.setItem = function (this: Storage, ...args: Parameters<typeof originalSetItem>) {
    daGoiSetItem = true;
    return originalSetItem.apply(this, args);
  };
  try {
    renderWithRouter(<CheckInScreen sessionId={9} />);
    await waitFor(() => assert.ok(screen.getByText("Check-in thành công")));
    assert.equal(daGoiSetItem, false, "Storage.prototype.setItem KHÔNG được gọi trong toàn bộ vòng đời trang");
  } finally {
    Storage.prototype.setItem = originalSetItem;
    cleanup();
  }
});

test("màn lỗi (thiếu mã, mã hết hạn) vẫn có lối ra 'Quay về khoá học' như màn thành công", async () => {
  goTo("/check-in/9");
  renderWithRouter(<CheckInScreen sessionId={9} />);
  await waitFor(() => assert.ok(screen.getByRole("alert")));
  assert.equal(screen.getByRole("link", { name: "Quay về khoá học" }).getAttribute("href"), "/lop-cua-toi");
  cleanup();

  goTo("/check-in/9?t=cu-roi");
  stubCheckIn(() => loi("INVALID_CHECKIN_CODE", 400));
  renderWithRouter(<CheckInScreen sessionId={9} />);
  await waitFor(() => assert.ok(screen.getByText("Mã check-in đã hết hạn")));
  const link = screen.getByRole("link", { name: "Quay về khoá học" });
  assert.equal(link.getAttribute("href"), "/lop-cua-toi");
  assert.match(link.className, /\bmin-h-11\b/);
  cleanup();
});

test("buổi học bù: trang check-in gọi đúng buổi bù (không phải buổi gốc) kèm mã quét, rồi báo thành công", async () => {
  const BUOI_BU = 901;
  goTo(`/check-in/${BUOI_BU}?t=ma-buoi-bu`);
  const calls: Array<{ url: string; body: unknown }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, body: init?.body !== undefined ? JSON.parse(String(init.body)) : null });
    return url === `/v1/me/cohort-sessions/${BUOI_BU}/check-in`
      ? json({ success: true, data: { status: "present", checked_in_at: "2026-10-20T12:05:00.000Z" } })
      : loi("NOT_FOUND", 404);
  }) as typeof fetch;
  renderWithRouter(<CheckInScreen sessionId={BUOI_BU} />);
  await waitFor(() => assert.ok(screen.getByText("Check-in thành công")));
  // Sau khi báo thành công, trang còn tra tên buổi/lớp bằng các lời gọi GET; chỉ lời ghi (POST) mới mang mã quét.
  assert.deepEqual(
    calls.filter((call) => call.body !== null),
    [{ url: `/v1/me/cohort-sessions/${BUOI_BU}/check-in`, body: { token: "ma-buoi-bu" } }],
  );
  cleanup();
});
