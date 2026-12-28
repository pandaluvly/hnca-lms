/**
 * `SessionCheckin` (DR D17, Plan F Task 5 + remediation `c39b542`).
 *
 * Acceptance row (PLAN-web-hoc-vien-F-offline.md): "Màn staff thấy ai đã check-in (T5) | jsdom |
 * Chỉ hiện QR, không danh sách" — test đầu tiên dưới đây khẳng định CẢ QR LẪN {count, names} cùng
 * hiện; đã tự mutation-test bằng cách bỏ khối danh sách tên trong `SessionCheckin.tsx` và quan sát
 * ĐÚNG assertion `within(dialog).getByText("Nguyễn Văn A")` ném đỏ trước khi phục hồi code đúng
 * (xem handoff gốc `handoff-F-T5.md`).
 *
 * ── REMEDIATION `c39b542` — review độc lập CHANGES_REQUESTED ──
 *
 * Finding: lỗi polling bị NUỐT một khi đã có QR đang chiếu, kể cả 401/403; `expires_at` không bao
 * giờ được đọc nên QR có thể đứng nguyên QUÁ HẠN vô thời hạn. Các test dùng `node:test`'s
 * `mock.timers` để MÔ PHỎNG lượt tải THỨ HAI trở đi (qua chính `setInterval` của component, không
 * phải bấm lại nút) — khác NĂM test đầu (giữ nguyên từ bản trước, chỉ sửa `expires_at` mặc định
 * sang tương lai xa để không vô tình "hết hạn" ngay khi vừa vẽ): những test đó chỉ cần LƯỢT TẢI ĐẦU
 * TIÊN, không cần giả đồng hồ.
 *
 * ── REMEDIATION VÒNG 3 — review độc lập bắt tiếp trên chính bản vá vòng 2 (`828ccea`) ──
 *
 * Finding: canh hạn dùng bằng tick mỗi 1 giây không đúng "không bao giờ hiện mã hết hạn" — một mã
 * hết hạn ở `t = 2.5s` mà đồng hồ chỉ tick ở `t = 1s/2s/3s` thì vẫn hiện QR đã hết hạn tới GẦN MỘT
 * GIÂY. Sửa sang hẹn giờ CHÍNH XÁC bằng MỘT `setTimeout` qua seam `checkinClock` (xem docstring
 * `SessionCheckin.tsx`). Test "mã hết hạn ĐÚNG THỜI ĐIỂM" ở cuối file dùng hạn KHÔNG THẲNG HÀNG với
 * bất kỳ chu kỳ nào (2.5s) và kiểm ở CẢ HAI PHÍA của mốc đó (2.49s vẫn hiện, 2.5s đã ẩn) — phép đo
 * đúng loại review độc lập yêu cầu, khác test "mã hết hạn..." cũ chỉ tick một phát 3 giây (không
 * phân biệt được cơ chế tick 1s hay hẹn giờ chính xác, vì cả hai đều đã cán qua mốc 2 giây trong
 * một cú nhảy).
 *
 * ⚠️ TEST CANH HẠN DÙNG (hai test cuối file) KHÔNG dùng `node:test`'s `mock.timers` cho `Date`/
 * `setTimeout` — đo được: giả `globalThis.setTimeout` làm CHÍNH REACT (bộ lập lịch effect bên
 * trong `act()`) treo vô hạn ngay ở bước `userEvent.click`, không liên quan gì tới code của
 * `SessionCheckin`. Hai test đó tự thay `checkinClock` (một object export riêng, KHÔNG phải global)
 * bằng `fakeCheckinClock()` — một đồng hồ giả THỦ CÔNG, không đụng `globalThis.setTimeout`/`Date`
 * chút nào nên React/`userEvent` vẫn chạy với timer THẬT xuyên suốt.
 *
 * `qrcode` KHÔNG bị mock — bản Node của thư viện (`lib/server.js`) dựng PNG bằng `pngjs` (thuần
 * JS, không cần `canvas` gốc), nên `QRCode.toDataURL(...)` chạy thật được ngay trong `node:test`.
 */

import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithRouter, type RouterCalls } from "../../test/kit.js";
import { checkinClock, SessionCheckin } from "./SessionCheckin.js";
import type { StaffCohortSession } from "@/lib/schemas";

function session(over: Partial<StaffCohortSession> = {}): StaffCohortSession {
  return {
    id: 501,
    session_date: "2020-01-01T13:00:00.000Z",
    duration_minutes: 120,
    end_time: "2020-01-01T15:00:00.000Z",
    status: "scheduled",
    is_released: true,
    lesson: { id: 501, order_index: 5, title: "Buổi 5" },
    assignment_deadline: null,
    meeting_provider: null,
    meeting_url: null,
    meeting_passcode: null,
    meeting_recording_id: null,
    bai_tap_bat_buoc: true,
    co_bai_tap: false,
    location: null,
    staffing: { lead: null, assistant: null, technician: null, missingLead: true, missingAssistant: true },
    ...over,
  };
}

/** Lỗi theo Canonical Error Format (`SPEC-web §8b.1`), cùng khuôn `SessionRecordingForm.spec.tsx`. */
function loi(code: string) {
  return { success: false, error: { code, message: "…", details: null, correlation_id: "c1" } };
}

type Stubbed = { status: number; body: unknown };

/**
 * `fetch` phân theo ĐUÔI đường dẫn — `openStaffCheckin` (POST) và `getStaffCheckinCode`/
 * `getStaffCheckinAttendees` (GET, chạy SONG SONG qua `Promise.all`) gọi đúng ba route khác nhau,
 * không phân biệt được bằng thứ tự lời gọi.
 *
 * `setCode`/`setAttendees` (remediation `c39b542`) — đổi response GIỮA CHỪNG một test, để mô phỏng
 * "lượt tải ĐẦU thành công, lượt SAU (qua `setInterval` thật của component) mới lỗi" — khác việc
 * dựng lại toàn bộ component với stub cố định.
 *
 * `expires_at` mặc định tính từ `Date.now()` TẠI THỜI ĐIỂM GỌI `stubApi()` — nếu gọi SAU khi bật
 * đồng hồ giả (`fakeClock`), `Date.now()` đọc đúng epoch giả (khớp `now` của component); nếu gọi
 * với đồng hồ THẬT, vẫn luôn là "tương lai" so với đồng hồ thật của test. Một biểu thức, đúng cho
 * cả hai kiểu test trong file này — không cần hai nhánh tính ngày khác nhau.
 */
function stubApi(over: { open?: Stubbed; code?: Stubbed; attendees?: Stubbed } = {}) {
  const original = globalThis.fetch;
  const urls: string[] = [];
  const open: Stubbed = over.open ?? {
    status: 200,
    body: { success: true, data: { id: "501", cohortId: "12", checkinOpenedAt: "2020-01-01T12:00:00.000Z" } },
  };
  let code: Stubbed = over.code ?? {
    status: 200,
    body: { success: true, data: { code: "deadbeef", expires_at: new Date(Date.now() + 30_000).toISOString() } },
  };
  let attendees: Stubbed = over.attendees ?? {
    status: 200,
    body: { success: true, data: { count: 2, names: ["Nguyễn Văn A", "Trần Thị B"] } },
  };
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    const chon = url.endsWith("/check-in/open") ? open : url.endsWith("/check-in/code") ? code : attendees;
    return new Response(JSON.stringify(chon.body), {
      status: chon.status,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  return {
    urls,
    countCode: () => urls.filter((u) => u.endsWith("/check-in/code")).length,
    setCode: (next: Stubbed) => {
      code = next;
    },
    setAttendees: (next: Stubbed) => {
      attendees = next;
    },
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

/**
 * Đồng hồ giả cho POLLING — `apis: ["setInterval", "Date"]` (KHÔNG `setTimeout`, xem docstring đầu
 * file: giả `setTimeout` toàn cục làm chính React treo). Đủ để điều khiển `CHECKIN_REFRESH_MS`
 * (`setInterval`) và làm `expires_at` mặc định (tính từ `Date.now()`) khớp epoch giả.
 *
 * ⚠️ `waitFor` (`@testing-library/dom`) tự dùng `setInterval` làm bộ đếm dự phòng NHƯNG cũng gắn
 * `MutationObserver` (không lệ thuộc timer nào) — giả `setInterval` không làm `waitFor` hỏng vì
 * `MutationObserver` vẫn báo được khi DOM đổi thật. Vẫn phải dùng `tickAndFlush` (không phải
 * `waitFor`) cho thay đổi KHÔNG chạm DOM như `router.replace` (chỉ đẩy vào một mảng JS) — bộ đếm dự
 * phòng của `waitFor` bị giả đứng yên, và không có mutation nào cho `MutationObserver` bắt.
 */
function fakeClock(startMs = 0) {
  mock.timers.enable({ apis: ["setInterval", "Date"], now: startMs });
  return { restore: () => mock.timers.reset() };
}

/**
 * Đo được lúc soạn remediation vòng 2: `mock.timers.tick(ms)` chạy các callback `setInterval` ĐANG
 * ĐẾN HẠN đồng bộ, nhưng bản thân các callback đó gọi một hàm ASYNC (`lamMoi`/`void lamMoi()`) —
 * phần SAU lệnh `await` đầu tiên chỉ chạy khi vòng lặp sự kiện được nhường lại. `setTimeout` KHÔNG
 * bị giả (xem docstring `fakeClock`), nên vài vòng `setTimeout(resolve, 0)` THẬT ở đây nhường event
 * loop đủ để chuỗi Promise bên trong `lamMoi()` (fetch → `.json()` → dựng URL → `import("qrcode")`
 * → `toDataURL`) chạy hết, TRƯỚC khi test đọc lại state/DOM.
 */
async function tickAndFlush(ms: number): Promise<void> {
  act(() => {
    mock.timers.tick(ms);
  });
  await flushAsync();
}

/**
 * Nhường event loop vài vòng bằng `setTimeout(resolve, 0)` THẬT — KHÔNG gọi `mock.timers` (khác
 * `tickAndFlush`), nên dùng được cả trong hai test cuối file (canh hạn dùng bằng `fakeCheckinClock`)
 * vốn KHÔNG bật `mock.timers` chút nào. Dùng ngay sau lượt tải ĐẦU TIÊN (gọi trực tiếp lúc mount,
 * không qua `setInterval`) ở MỌI test — không có "thời gian" nào cần trôi ở bước đó, chỉ cần nhường
 * event loop cho chuỗi Promise đã khởi động chạy xong.
 */
async function flushAsync(rounds = 5): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    // CỐ Ý tuần tự (không `Promise.all`): mỗi vòng nhường MỘT macrotask, càng nhiều vòng thì chuỗi
    // Promise càng có cơ hội tiến thêm một bước.
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

type FakeTimeoutEntry = { id: number; due: number; fn: () => void };

/**
 * Đồng hồ giả THỦ CÔNG cho HẸN GIỜ HẾT HẠN (remediation vòng 3) — thay TRỰC TIẾP ba hàm của
 * `checkinClock` (export riêng của `SessionCheckin.tsx`, KHÔNG phải `globalThis`), nên KHÔNG đụng
 * `setTimeout`/`Date` toàn cục — React và `userEvent` chạy với timer THẬT xuyên suốt (xem cảnh báo ở
 * đầu file). `advance(ms)` là phép "cho thời gian trôi" CỦA RIÊNG đồng hồ này — độc lập với
 * `mock.timers` (`fakeClock`) ở trên; hai test cuối file gọi CẢ HAI khi cần cả polling lẫn hẹn giờ
 * hết hạn cùng lúc.
 */
function fakeCheckinClock(startMs = 0) {
  let currentMs = startMs;
  let timers: FakeTimeoutEntry[] = [];
  let nextId = 1;
  const original = { now: checkinClock.now, setTimeout: checkinClock.setTimeout, clearTimeout: checkinClock.clearTimeout };

  checkinClock.now = () => currentMs;
  checkinClock.setTimeout = ((fn: () => void, ms: number) => {
    const id = nextId;
    nextId += 1;
    timers.push({ id, due: currentMs + ms, fn });
    return id as unknown as ReturnType<typeof globalThis.setTimeout>;
  }) as typeof checkinClock.setTimeout;
  checkinClock.clearTimeout = ((id: unknown) => {
    timers = timers.filter((t) => t.id !== id);
  }) as typeof checkinClock.clearTimeout;

  return {
    advance(ms: number) {
      const target = currentMs + ms;
      // Bắn TỪNG hẹn giờ theo ĐÚNG thứ tự thời gian, đưa `currentMs` tới ĐÚNG mốc của hẹn giờ đó
      // TRƯỚC khi gọi nó — KHÔNG nhảy thẳng `currentMs` tới `target` rồi mới bắn (khác bản đầu của
      // hàm này, đã tự bắt lỗi khi soạn mutation test: một hẹn giờ tự đặt lại chính nó — như một
      // tick định kỳ — mà đọc `now()` TRONG LÚC đang bắn sẽ thấy `target` thay vì mốc THẬT của
      // chính nó, làm sai lệch mọi phép đo dựa trên "đồng hồ tick trễ tới đâu"). Cùng ngữ nghĩa
      // `mock.timers.tick()` của `node:test`.
      for (;;) {
        let ketQua: FakeTimeoutEntry | null = null;
        for (const t of timers) {
          if (t.due > target) continue;
          if (ketQua === null || t.due < ketQua.due) ketQua = t;
        }
        if (ketQua === null) break;
        timers = timers.filter((t) => t.id !== ketQua.id);
        currentMs = ketQua.due;
        ketQua.fn();
      }
      currentMs = target;
    },
    restore() {
      checkinClock.now = original.now;
      checkinClock.setTimeout = original.setTimeout;
      checkinClock.clearTimeout = original.clearTimeout;
    },
  };
}

async function render(session_: StaffCohortSession): Promise<RouterCalls> {
  let calls!: RouterCalls;
  await act(async () => {
    calls = renderWithRouter(<SessionCheckin session={session_} />);
  });
  return calls;
}

async function moCheckin(): Promise<HTMLElement> {
  await act(async () => {
    await userEvent.click(screen.getByRole("button", { name: "Mở check-in" }));
  });
  await waitFor(() => assert.ok(screen.getByRole("dialog", { name: "Check-in buổi học" })));
  return screen.getByRole("dialog", { name: "Check-in buổi học" });
}

test("bấm Mở check-in → gọi open rồi code+attendees, hiện CẢ QR LẪN số+danh sách tên", async () => {
  const { urls, restore } = stubApi();
  try {
    await render(session());
    const dialog = await moCheckin();
    await waitFor(() => assert.ok(within(dialog).getByRole("img", { name: /Mã QR check-in/ })));
    assert.ok(within(dialog).getByText(/Đã check-in:/));
    assert.ok(within(dialog).getByText("2"));
    assert.ok(within(dialog).getByText("Nguyễn Văn A"));
    assert.ok(within(dialog).getByText("Trần Thị B"));
    assert.ok(urls.some((u) => u === "/v1/cohort-sessions/501/check-in/open"));
    assert.ok(urls.some((u) => u === "/v1/cohort-sessions/501/check-in/code"));
    assert.ok(urls.some((u) => u === "/v1/cohort-sessions/501/check-in/attendees"));
  } finally {
    restore();
    cleanup();
  }
});

test("chưa có ai check-in → nói RÕ 'Chưa có ai check-in', không phải danh sách rỗng câm lặng", async () => {
  const { restore } = stubApi({ attendees: { status: 200, body: { success: true, data: { count: 0, names: [] } } } });
  try {
    await render(session());
    const dialog = await moCheckin();
    await waitFor(() => assert.ok(within(dialog).getByText("Chưa có ai check-in.")));
  } finally {
    restore();
    cleanup();
  }
});

test("403 lúc mở check-in → câu về QUYỀN, không có nút Thử lại", async () => {
  const { restore } = stubApi({ open: { status: 403, body: loi("NOT_ASSIGNED") } });
  try {
    await render(session());
    const dialog = await moCheckin();
    await waitFor(() =>
      assert.ok(within(dialog).getByText("Tài khoản này không có quyền mở check-in cho buổi này.")),
    );
    assert.equal(within(dialog).queryAllByText("Thử lại").length, 0);
  } finally {
    restore();
    cleanup();
  }
});

test("401 lúc mở check-in → điều hướng /dang-nhap", async () => {
  const { restore } = stubApi({ open: { status: 401, body: loi("UNAUTHORIZED") } });
  try {
    const calls = await render(session());
    await moCheckin();
    await waitFor(() => assert.deepEqual(calls.replaced, ["/dang-nhap"]));
  } finally {
    restore();
    cleanup();
  }
});

test("5xx lúc mở check-in → câu lỗi hệ thống chung, CÓ nút Thử lại", async () => {
  const { restore } = stubApi({ open: { status: 500, body: { success: false, error: { code: "INTERNAL", message: "…", details: null, correlation_id: "c1" } } } });
  try {
    await render(session());
    const dialog = await moCheckin();
    await waitFor(() =>
      assert.ok(within(dialog).getByText("Lỗi từ hệ thống, chưa mở được check-in — thử lại.")),
    );
    assert.ok(within(dialog).getByText("Thử lại"));
  } finally {
    restore();
    cleanup();
  }
});

test("bấm Đóng → gỡ màn QR khỏi cây, nút Mở check-in hiện lại", async () => {
  const { restore } = stubApi();
  try {
    await render(session());
    const dialog = await moCheckin();
    await waitFor(() => assert.ok(within(dialog).getByRole("img", { name: /Mã QR check-in/ })));
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Đóng" }));
    });
    assert.equal(screen.queryAllByRole("dialog", { name: "Check-in buổi học" }).length, 0);
    assert.ok(screen.getByRole("button", { name: "Mở check-in" }));
  } finally {
    restore();
    cleanup();
  }
});

test("Escape đóng màn QR và trả focus về nút Mở check-in; mở thì nền ngoài bị khoá cuộn", async () => {
  const { restore } = stubApi();
  try {
    await render(session());
    const nutMo = screen.getByRole("button", { name: "Mở check-in" });
    const dialog = await moCheckin();
    assert.equal(document.body.style.overflow, "hidden");
    // Click đã để focus sẵn trên nút mở ⇒ đưa focus vào hộp rồi mới Escape.
    await act(async () => { within(dialog).getByRole("button", { name: "Đóng" }).focus(); });
    await act(async () => { await userEvent.keyboard("{Escape}"); });
    assert.equal(screen.queryAllByRole("dialog", { name: "Check-in buổi học" }).length, 0);
    assert.equal(document.body.style.overflow, "");
    assert.ok(document.activeElement === nutMo, "focus về nút Mở check-in");
  } finally {
    restore();
    cleanup();
  }
});

// ---------------------------------------------------------------------------
// Remediation `c39b542` — bốn test dưới đây dùng đồng hồ GIẢ để mô phỏng lượt tải THỨ HAI trở đi
// (qua chính `setInterval` của component), điều năm test trên KHÔNG chạm tới.
// ---------------------------------------------------------------------------

test("đếm đúng số lượt tải theo thời gian — đóng màn DỪNG NGAY, không âm thầm tiếp tục poll", async () => {
  const clock = fakeClock(0);
  const { countCode, restore } = stubApi({
    code: { status: 200, body: { success: true, data: { code: "deadbeef", expires_at: new Date(999_999).toISOString() } } },
  });
  try {
    await render(session());
    await moCheckin();
    await flushAsync();
    assert.equal(countCode(), 1); // lượt tải ĐẦU, gọi trực tiếp lúc mount, không qua interval

    // "3 polls in ~75s" — tick 74s (< 75s) đi qua ĐÚNG hai lần interval 25s (t=25000, t=50000),
    // CHƯA chạm mốc thứ ba (t=75000). Tổng: 1 (đầu) + 2 (interval) = 3.
    await tickAndFlush(74_000);
    assert.equal(countCode(), 3);

    // Đóng màn — effect cleanup phải `clearInterval` NGAY, không đợi hết chu kỳ hiện tại.
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Đóng" }));
    });

    // Tick xa hơn NHIỀU so với vài chu kỳ 25s nữa — nếu `clearInterval` bị mutate/gỡ khỏi cleanup,
    // số lượt tải sẽ tăng tiếp (mutation test đã đo: bỏ `clearInterval` ở SessionCheckin.tsx →
    // countCode() nhảy lên 7 tại đây thay vì đứng ở 3, xem ghi chú trong handoff).
    await tickAndFlush(200_000);
    assert.equal(countCode(), 3);
  } finally {
    restore();
    clock.restore();
    cleanup();
  }
});

test("401 khi ĐANG có QR đang chiếu → điều hướng /dang-nhap NGAY, không bị nuốt", async () => {
  const clock = fakeClock(0);
  const { setCode, restore } = stubApi({
    code: { status: 200, body: { success: true, data: { code: "deadbeef", expires_at: new Date(999_999).toISOString() } } },
  });
  try {
    const calls = await render(session());
    const dialog = await moCheckin();
    await flushAsync();
    assert.ok(within(dialog).getByRole("img", { name: /Mã QR check-in/ }));
    assert.deepEqual(calls.replaced, []); // chưa điều hướng gì — vẫn đang xem QR bình thường

    // Lượt tải THỨ HAI (qua interval, KHÔNG phải bấm lại) trả 401. `router.replace` chỉ đẩy vào một
    // mảng JS (`renderWithRouter`), KHÔNG mutate DOM — `waitFor` không dùng được ở đây (xem docstring
    // `fakeClock`), nên đọc `calls.replaced` TRỰC TIẾP sau khi `tickAndFlush` đã xả hết hàng đợi.
    setCode({ status: 401, body: loi("UNAUTHORIZED") });
    await tickAndFlush(25_000);
    assert.deepEqual(calls.replaced, ["/dang-nhap"]);
  } finally {
    restore();
    clock.restore();
    cleanup();
  }
});

test("403 khi ĐANG có QR đang chiếu → ẨN QR, hiện đúng lý do, không phải giữ QR cũ vô thời hạn", async () => {
  const clock = fakeClock(0);
  const { setAttendees, restore } = stubApi({
    code: { status: 200, body: { success: true, data: { code: "deadbeef", expires_at: new Date(999_999).toISOString() } } },
  });
  try {
    await render(session());
    const dialog = await moCheckin();
    await flushAsync();
    assert.ok(within(dialog).getByRole("img", { name: /Mã QR check-in/ }));

    // Lượt tải THỨ HAI: quyền vừa bị thu hồi (giả lập qua route attendees, cùng luật quyền route
    // code — cả hai đều `isTrainerAssignedToCohort`).
    setAttendees({ status: 403, body: loi("NOT_ASSIGNED") });
    await tickAndFlush(25_000);
    assert.ok(within(dialog).getByText("Tài khoản này không có quyền mở check-in cho buổi này."));
    assert.equal(within(dialog).queryAllByRole("img", { name: /Mã QR check-in/ }).length, 0);
    assert.equal(within(dialog).queryAllByText("Thử lại").length, 0);
  } finally {
    restore();
    clock.restore();
    cleanup();
  }
});

test("mã hết hạn mà chưa có mã mới về kịp → ẨN QR, nói rõ đang lấy mã mới; mã mới về → QR hiện lại", async () => {
  // Test này cần CẢ HAI: `setInterval` giả (đưa lượt tải kế tiếp lại gần) LẪN `checkinClock` giả
  // (canh đúng khoảnh khắc hết hạn) — hai cơ chế độc lập, advance() riêng cho từng cái ở mỗi bước.
  mock.timers.enable({ apis: ["setInterval"] });
  const checkinTimer = fakeCheckinClock(0);
  const { setCode, restore } = stubApi({
    // Hạn NGẮN — 2 giây từ epoch giả CỦA `checkinClock` (KHÔNG phải `Date` toàn cục — test này
    // không giả `Date`).
    code: { status: 200, body: { success: true, data: { code: "deadbeef", expires_at: new Date(2_000).toISOString() } } },
  });
  try {
    await render(session());
    const dialog = await moCheckin();
    await flushAsync();
    assert.ok(within(dialog).getByRole("img", { name: /Mã QR check-in/ }));

    // 3s trôi qua — QUA mốc hết hạn (2s) nhưng CHƯA tới lượt tải kế tiếp (interval 25s) — hẹn giờ
    // hết hạn (đặt riêng, tách khỏi lượt tải mạng) phải TỰ bắn, không cần chờ mạng.
    act(() => {
      checkinTimer.advance(3_000);
    });
    await tickAndFlush(3_000);
    assert.ok(within(dialog).getByText("Mã đã hết hạn — đang lấy mã mới…"));
    assert.equal(within(dialog).queryAllByRole("img", { name: /Mã QR check-in/ }).length, 0);
    // Danh sách người đã check-in VẪN hiện — hết hạn chỉ ẩn QR, không ẩn cả màn.
    assert.ok(within(dialog).getByText(/Đã check-in:/));

    // Mã mới, hạn xa, về đúng lúc lượt tải kế tiếp (t=25000) chạy — QR phải HIỆN LẠI, không kẹt ở
    // trạng thái "hết hạn" mãi mãi.
    setCode({ status: 200, body: { success: true, data: { code: "cafebabe", expires_at: new Date(999_999).toISOString() } } });
    act(() => {
      checkinTimer.advance(22_000); // tổng 25_000 từ lúc mở — đúng mốc interval kế tiếp
    });
    await tickAndFlush(22_000);
    await waitFor(() => {
      assert.ok(within(dialog).getByRole("img", { name: /Mã QR check-in/ }));
      assert.equal(within(dialog).queryAllByText("Mã đã hết hạn — đang lấy mã mới…").length, 0);
    });
  } finally {
    restore();
    checkinTimer.restore();
    mock.timers.reset();
    cleanup();
  }
});

test("mã hết hạn ĐÚNG THỜI ĐIỂM, không phải 'trong vòng một giây' — hạn 2.5s KHÔNG thẳng hàng với chu kỳ nào", async () => {
  // Remediation vòng 3 (verbatim finding): "if expires_at falls between two ticks (e.g. 2.5s), the
  // expired QR stays up to almost 1 more second; the test uses a 2s expiry aligned with the tick so
  // it doesn't catch this." Test này CỐ Ý chọn 2.5s — không trùng bất kỳ mốc nào một đồng hồ tick
  // theo giây (1s/2s/3s…) từng dùng ở bản vá vòng 2 — và kiểm ĐÚNG hai phía của mốc hết hạn: còn
  // 10ms TRƯỚC hạn vẫn phải thấy QR, đúng lúc chạm hạn phải ẨN NGAY, không đợi thêm.
  //
  // KHÔNG cần `mock.timers` ở test này — không chờ lượt tải kế tiếp (25s) nào, chỉ cần
  // `fakeCheckinClock` canh đúng hẹn giờ hết hạn. `advance()` bắn hẹn giờ ĐỒNG BỘ trong `act()`, nên
  // không cần chờ thêm gì sau đó (không có lượt gọi mạng nào ở các bước advance).
  const checkinTimer = fakeCheckinClock(0);
  const { restore } = stubApi({
    code: { status: 200, body: { success: true, data: { code: "deadbeef", expires_at: new Date(2_500).toISOString() } } },
  });
  try {
    await render(session());
    const dialog = await moCheckin();
    await flushAsync();
    assert.ok(within(dialog).getByRole("img", { name: /Mã QR check-in/ }));

    // t = 2.49s — CÒN 10ms trước hạn. Đây là phép đo mutation test bắt được: cơ chế tick-mỗi-giây
    // cũ đứng ở lần tick GẦN NHẤT (t=2s ⇒ "chưa hết hạn", ĐÚNG ở mốc này — không phân biệt được);
    // hẹn giờ chính xác cũng phải cho ra "chưa hết hạn" ở đây — cả hai cách cài đặt đồng ý.
    act(() => {
      checkinTimer.advance(2_490);
    });
    assert.ok(within(dialog).getByRole("img", { name: /Mã QR check-in/ }));
    assert.equal(within(dialog).queryAllByText("Mã đã hết hạn — đang lấy mã mới…").length, 0);

    // t = 2.50s — ĐÚNG mốc hết hạn. Hẹn giờ chính xác PHẢI bắn NGAY tại đây. Cơ chế tick-mỗi-giây cũ
    // (mutate lại để kiểm — xem handoff) sẽ CHƯA tick lần kế tiếp cho tới t=3s, nên vẫn còn hiện QR
    // đã hết hạn tại đúng thời điểm này — đây là phép đo PHÂN BIỆT được hai cách cài đặt.
    act(() => {
      checkinTimer.advance(10);
    });
    assert.equal(within(dialog).queryAllByRole("img", { name: /Mã QR check-in/ }).length, 0);
    assert.ok(within(dialog).getByText("Mã đã hết hạn — đang lấy mã mới…"));
  } finally {
    restore();
    checkinTimer.restore();
    cleanup();
  }
});
