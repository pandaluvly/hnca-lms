/**
 * `/thong-bao` (DR D7, Plan B Task 5) — dựng CẢ CÂY (`AppShell` + `NotificationsPage`), vì đúng
 * Acceptance Task 5 hàng đầu cần canh chuông (sống trong `AppShell`, cây BỌC trang) đổi số SAU MỘT
 * hành động xảy ra trong trang con — không canh được nếu chỉ dựng `NotificationList` trơn.
 *
 * Acceptance Task 5:
 *  - "Số chưa đọc đúng sau khi đọc" — bấm MỘT thông báo chưa đọc ⇒ chuông giảm ĐÚNG 1. Counterexample
 *    plan nêu: "Tải lại danh sách nhưng không tải lại số chuông" — canh CHUÔNG, không chỉ dòng vừa bấm.
 *  - "`type` lạ không vỡ trang" — bấm thông báo có `type` không nằm trong `notificationTargetPath`
 *    ⇒ vẫn đánh dấu đọc được, KHÔNG điều hướng, trang không văng lỗi.
 *  - "lỗi đánh dấu đọc giữ nguyên trạng thái chưa đọc và nói lỗi" — `POST .../read` thất bại ⇒ dấu "Chưa đọc"
 *    còn nguyên (không lạc quan xoá), có câu lỗi cạnh dòng đó, chuông KHÔNG đổi số.
 *
 * Thêm ở review remediation B-T5-rem (findings "Blocking"/"Important", `.dely-dispatch/prompt-B-T5-rem.md`):
 *  - "Xem thêm" gộp trang kế theo `next_cursor`, dedupe theo `id`, ẩn nút khi hết trang.
 *  - Điều hướng CHỈ xảy ra SAU KHI `markNotificationRead` xong — không đảo thứ tự.
 *  - Đánh dấu đọc thất bại NHƯNG thông báo có đích ⇒ hiện liên kết dự phòng "Đi tới nơi này".
 *  - "Đánh dấu tất cả đã đọc" xoá "Chưa đọc" ở MỌI dòng, không chỉ ẩn nút/giảm chuông.
 *  - Race ở chuông (response trễ của lượt gọi cũ hơn không được đè lượt mới hơn) canh riêng ở
 *    `components/shell/AppShell.spec.tsx` (đúng file sở hữu logic đó).
 *
 * Remediation F-INT-REM (DR §7 D16, `.dely-dispatch/prompt-F-INT-REM.md`) — bấm thông báo
 * `session_location_changed` (đổi địa điểm buổi) phải điều hướng như `session_rescheduled`
 * ("web điều hướng như D14"). Bảng ID/type ở `lib/notification-target.spec.ts` canh hàm thuần;
 * ở đây canh QUA CÂY THẬT (nút bấm → markNotificationRead → router.push), cùng khuôn với test
 * `session_rescheduled` phía dưới.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderInShell, type RouterCalls } from "../../../test/kit.js";
import NotificationsPage from "./page.js";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const ME = {
  success: true,
  data: { id: 1, email: "a@b.c", ho_ten: "Panda", avatar_url: null, sdt: null, roles: ["student"] },
};

interface FakeNotification {
  id: number;
  type: string;
  title: string;
  body: string;
  data_json: unknown;
  created_at: string;
  read_at: string | null;
}

function notification(over: Partial<FakeNotification> = {}): FakeNotification {
  return {
    id: 1,
    type: "session_rescheduled",
    title: "Buổi học đã đổi lịch",
    body: "Một buổi học trong khoá của bạn vừa được dời lịch.",
    data_json: { cohort_id: 12, cohort_session_id: 90 },
    created_at: "2026-09-10T03:00:00.000Z",
    read_at: null,
    ...over,
  };
}

/**
 * `/v1/me` + R-08 CÓ TRẠNG THÁI (`unread_count` + `data[]` mutable trong closure) — cần thế để
 * canh "đánh dấu đọc xong thì GET lần sau trả số MỚI", đúng cách `AppShell`/`NotificationList` thật
 * sự tải lại từ server (không tự lật `read_at` ở client).
 *
 * `failIds`: id thông báo mà `POST .../:id/read` phải THẤT BẠI (500) — canh nhánh lỗi.
 *
 * `nextCursor`/`morePages` (review remediation B-T5-rem, "Xem thêm"): trang ĐẦU (`notifications`)
 * trả `next_cursor: nextCursor ?? null`; gọi lại với `?cursor=<key>` trả trang tương ứng trong
 * `morePages`. `unread_count` DÙNG CHUNG một biến `unreadCount` cho MỌI trang — đúng thật: R-08
 * tính tổng chưa đọc ĐỘC LẬP với trang đang xem (`me.controller.ts` docstring).
 */
function stubApp(initial: {
  notifications: FakeNotification[];
  unreadCount: number;
  failIds?: ReadonlySet<number>;
  nextCursor?: string | null;
  morePages?: Readonly<Record<string, { notifications: FakeNotification[]; nextCursor: string | null }>>;
}) {
  const original = globalThis.fetch;
  let unreadCount = initial.unreadCount;
  const items = initial.notifications.map((n) => ({ ...n }));
  const page1NextCursor = initial.nextCursor ?? null;
  const failIds = initial.failIds ?? new Set<number>();
  const morePages = initial.morePages ?? {};

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";

    if (url === "/v1/me") return json(ME);

    if (url === "/v1/me/notifications/read-all" && method === "POST") {
      const updated = items.filter((n) => n.read_at === null).length;
      for (const n of items) n.read_at = n.read_at ?? "2026-09-11T00:00:00.000Z";
      unreadCount = 0;
      return json({ success: true, data: { updated } });
    }

    const readMatch = /^\/v1\/me\/notifications\/(\d+)\/read$/.exec(url);
    if (readMatch !== null && method === "POST") {
      const id = Number(readMatch[1]);
      if (failIds.has(id)) {
        return json(
          { success: false, error: { code: "INTERNAL", message: "lỗi máy chủ", details: null, correlation_id: "c" } },
          500,
        );
      }
      const item = items.find((n) => n.id === id);
      if (item !== undefined && item.read_at === null) {
        item.read_at = "2026-09-11T00:00:00.000Z";
        unreadCount = Math.max(0, unreadCount - 1);
      }
      return json({ success: true, data: { id, read_at: item?.read_at ?? "2026-09-11T00:00:00.000Z" } });
    }

    if (url.startsWith("/v1/me/notifications") && method === "GET") {
      const cursor = new URL(url, "http://x").searchParams.get("cursor");
      const trang = cursor !== null ? morePages[cursor] : undefined;
      if (trang !== undefined) {
        return json({ success: true, next_cursor: trang.nextCursor, unread_count: unreadCount, data: trang.notifications });
      }
      return json({ success: true, next_cursor: page1NextCursor, unread_count: unreadCount, data: items });
    }

    return json({ success: true, next_cursor: null, data: [] });
  }) as typeof fetch;

  return () => {
    globalThis.fetch = original;
  };
}

async function renderPage(): Promise<RouterCalls> {
  let calls!: RouterCalls;
  await act(async () => {
    calls = renderInShell(<NotificationsPage />);
  });
  return calls;
}

function chuong() {
  return within(screen.getByRole("banner")).getByRole("link", { name: /Thông báo/ });
}

// ── "Số chưa đọc đúng sau khi đọc" ────────────────────────────────────────

test("bấm thông báo chưa đọc ⇒ chuông giảm ĐÚNG 1 (không chỉ danh sách tải lại)", async () => {
  const restore = stubApp({ notifications: [notification({ id: 1 })], unreadCount: 1 });
  try {
    await renderPage();

    await waitFor(() => assert.equal(chuong().textContent?.trim(), "1"));

    const dong = await screen.findByRole("button", { name: /Buổi học đã đổi lịch/ });
    await act(async () => {
      await userEvent.click(dong);
    });

    // Đây là chốt của Acceptance — counterexample nêu đúng: một bản chỉ `reload()` danh sách mà
    // quên báo chuông sẽ để `chuong()` đứng nguyên "1" sau bước này.
    await waitFor(() => assert.equal(chuong().textContent?.trim(), ""));
    assert.equal(chuong().getAttribute("aria-label"), "Thông báo");
  } finally {
    restore();
    cleanup();
  }
});

// ── "type lạ không vỡ trang" ─────────────────────────────────────────────

test("type lạ ⇒ đánh dấu đọc được, KHÔNG điều hướng, trang không vỡ", async () => {
  const restore = stubApp({
    notifications: [
      // `data_json` CỐ Ý trùng hình `{cohort_id, cohort_session_id}` của `session_rescheduled` — canh
      // đúng bug "đoán đường dẫn theo field có sẵn, không gate theo `type`" (xem
      // `lib/notification-target.spec.ts` để đo mutation đầy đủ).
      notification({
        id: 2,
        type: "mot_loai_chua_tung_thay",
        title: "Thông báo loại mới",
        data_json: { cohort_id: 12, cohort_session_id: 90 },
      }),
    ],
    unreadCount: 1,
  });
  try {
    const calls = await renderPage();
    const dong = await screen.findByRole("button", { name: /Thông báo loại mới/ });
    await act(async () => {
      await userEvent.click(dong);
    });

    // Đã đánh dấu đọc (chuông về 0) — trang vẫn còn nguyên, KHÔNG có lệnh điều hướng nào được gọi.
    await waitFor(() => assert.equal(chuong().textContent?.trim(), ""));
    assert.deepEqual(calls.pushed, []);
    assert.deepEqual(calls.replaced, []);
    assert.ok(screen.getByRole("heading", { name: "Thông báo" }));
  } finally {
    restore();
    cleanup();
  }
});

// ── "lỗi đánh dấu đọc giữ nguyên trạng thái chưa đọc và nói lỗi" ────────────

test("POST .../read thất bại ⇒ 'Chưa đọc' còn nguyên, có câu lỗi, chuông KHÔNG đổi", async () => {
  const restore = stubApp({
    notifications: [notification({ id: 3 })],
    unreadCount: 1,
    failIds: new Set([3]),
  });
  try {
    await renderPage();
    await waitFor(() => assert.equal(chuong().textContent?.trim(), "1"));

    const dong = await screen.findByRole("button", { name: /Buổi học đã đổi lịch/ });
    // "Chưa đọc" hiện TRƯỚC khi bấm.
    assert.ok(within(dong).getByText("Chưa đọc"));
    assert.equal(dong.querySelectorAll("[data-unread-dot]").length, 1);
    assert.equal(within(dong).queryAllByText("Mới").length, 0);

    await act(async () => {
      await userEvent.click(dong);
    });

    await waitFor(() => assert.ok(screen.getByRole("alert")));
    assert.equal(screen.getByRole("alert").textContent, "Chưa đánh dấu đã đọc được — thử lại.");
    // "Chưa đọc" KHÔNG bị xoá lạc quan — dòng vẫn còn nguyên như trước khi bấm.
    assert.ok(within(dong).getByText("Chưa đọc"));
    assert.equal(dong.querySelectorAll("[data-unread-dot]").length, 1);
    // Chuông vẫn "1" — không có gì thành công để báo tải lại.
    assert.equal(chuong().textContent?.trim(), "1");
  } finally {
    restore();
    cleanup();
  }
});

// ── "Đánh dấu tất cả đã đọc" — cùng cầu nối chuông, canh thêm cho đủ Behaviour Task 5 ─────

test("Đánh dấu tất cả đã đọc ⇒ chuông về 0, nút biến mất khi hết chưa đọc", async () => {
  const restore = stubApp({
    notifications: [notification({ id: 4 }), notification({ id: 5, title: "Bài đã được chấm" })],
    unreadCount: 2,
  });
  try {
    await renderPage();
    await waitFor(() => assert.equal(chuong().textContent?.trim(), "2"));

    const nut = await screen.findByRole("button", { name: "Đánh dấu tất cả đã đọc" });
    await act(async () => {
      await userEvent.click(nut);
    });

    await waitFor(() => assert.equal(chuong().textContent?.trim(), ""));
    assert.equal(screen.queryAllByRole("button", { name: "Đánh dấu tất cả đã đọc" }).length, 0);
    // "Chưa đọc" phải biến mất ở MỌI dòng, không chỉ ẩn nút/giảm chuông —
    // một bản chỉ đổi `unread_count` mà quên tải lại `data[]` (hoặc chỉ xoá "Chưa đọc" của dòng đầu) sẽ
    // để lọt trường hợp này.
    assert.equal(screen.queryAllByText("Chưa đọc").length, 0);
    assert.equal(document.querySelectorAll("[data-unread-dot]").length, 0);
  } finally {
    restore();
    cleanup();
  }
});

// ── "Xem thêm" — pagination (review remediation B-T5-rem, finding "Blocking") ────────────

test("Xem thêm: gộp trang kế theo next_cursor, dedupe theo id, ẩn nút khi hết trang", async () => {
  const restore = stubApp({
    notifications: [notification({ id: 10, title: "Thông báo Một" }), notification({ id: 11, title: "Thông báo Hai" })],
    unreadCount: 2,
    nextCursor: "c1",
    morePages: {
      c1: {
        // id 11 CỐ Ý trùng trang 1 — canh dedupe theo id, không chỉ canh gộp mảng thô.
        notifications: [
          notification({ id: 11, title: "Thông báo Hai" }),
          notification({ id: 12, title: "Thông báo Ba" }),
        ],
        nextCursor: null,
      },
    },
  });
  try {
    await renderPage();
    await screen.findByRole("button", { name: /Thông báo Một/ });
    await screen.findByRole("button", { name: /Thông báo Hai/ });
    assert.equal(screen.queryAllByRole("button", { name: /Thông báo Ba/ }).length, 0);

    const nutXemThem = screen.getByRole("button", { name: "Xem thêm" });
    await act(async () => {
      await userEvent.click(nutXemThem);
    });

    await screen.findByRole("button", { name: /Thông báo Ba/ });
    // Dedupe: đúng MỘT dòng "Thông báo Hai" trên màn, không phải hai.
    assert.equal(screen.getAllByRole("button", { name: /Thông báo Hai/ }).length, 1);
    // Hết trang (nextCursor null) — nút "Xem thêm" biến mất.
    assert.equal(screen.queryAllByRole("button", { name: "Xem thêm" }).length, 0);
  } finally {
    restore();
    cleanup();
  }
});

// ── Thứ tự: đánh dấu đọc XONG rồi mới điều hướng ──────────────────────────

test("thành công: điều hướng CHỈ xảy ra SAU KHI markNotificationRead xong — không đảo thứ tự", async () => {
  const original = globalThis.fetch;
  let resolveRead!: (res: Response) => void;
  const items = [notification({ id: 20 })];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url === "/v1/me") return json(ME);
    if (url === "/v1/me/notifications/20/read" && method === "POST") {
      // TREO — không tự trả lời. Test tự quyết định lúc nào "server" xong.
      return new Promise<Response>((resolve) => {
        resolveRead = resolve;
      });
    }
    if (url.startsWith("/v1/me/notifications") && method === "GET") {
      return json({ success: true, next_cursor: null, unread_count: 1, data: items });
    }
    return json({ success: true, next_cursor: null, data: [] });
  }) as typeof fetch;

  try {
    const calls = await renderPage();
    const dong = await screen.findByRole("button", { name: /Buổi học đã đổi lịch/ });

    await act(async () => {
      await userEvent.click(dong);
    });

    // POST .../read ĐANG TREO — điều hướng CHƯA được phép xảy ra dù đã bấm.
    assert.deepEqual(calls.pushed, []);

    await act(async () => {
      resolveRead(json({ success: true, data: { id: 20, read_at: "2026-09-11T00:00:00.000Z" } }));
    });

    await waitFor(() => assert.deepEqual(calls.pushed, ["/lop-cua-toi/12/buoi/90"]));
  } finally {
    globalThis.fetch = original;
    cleanup();
  }
});

// ── D16 (Plan F task 2, remediation F-INT-REM) — session_location_changed điều hướng ─────

test("bấm thông báo session_location_changed ⇒ đánh dấu đọc XONG rồi mới điều hướng tới buổi", async () => {
  const restore = stubApp({
    notifications: [
      notification({
        id: 30,
        type: "session_location_changed",
        title: "Địa điểm buổi học đã thay đổi",
        body: "Địa điểm của một buổi học trong khoá của bạn vừa được cập nhật.",
        data_json: { cohort_id: 12, cohort_session_id: 90 },
      }),
    ],
    unreadCount: 1,
  });
  try {
    const calls = await renderPage();
    const dong = await screen.findByRole("button", { name: /Địa điểm buổi học đã thay đổi/ });
    assert.ok(within(dong).getByText("Chưa đọc"));

    await act(async () => {
      await userEvent.click(dong);
    });

    // Đọc XONG (chuông về 0) VÀ điều hướng đúng đường dẫn buổi — cùng route D2/D14, "web điều
    // hướng như D14" (DR §7 D16). Mutation gỡ case "session_location_changed" ở
    // `notificationTargetPath` sẽ làm `calls.pushed` rỗng dù chuông vẫn về 0 (vẫn đánh dấu đọc
    // được, chỉ KHÔNG điều hướng) — chốt đúng của test này là dòng `pushed` bên dưới, không phải
    // chuông.
    await waitFor(() => assert.equal(chuong().textContent?.trim(), ""));
    assert.deepEqual(calls.pushed, ["/lop-cua-toi/12/buoi/90"]);
  } finally {
    restore();
    cleanup();
  }
});

// ── Control ruling B-T5-rem: đánh dấu đọc hỏng KHÔNG được là ngõ cụt ──────

test("đánh dấu đọc thất bại NHƯNG thông báo CÓ đích ⇒ hiện liên kết dự phòng 'Đi tới nơi này'", async () => {
  const restore = stubApp({
    notifications: [notification({ id: 21 })],
    unreadCount: 1,
    failIds: new Set([21]),
  });
  try {
    await renderPage();
    const dong = await screen.findByRole("button", { name: /Buổi học đã đổi lịch/ });
    await act(async () => {
      await userEvent.click(dong);
    });

    await waitFor(() => assert.ok(screen.getByRole("alert")));
    const link = screen.getByRole("link", { name: "Đi tới nơi này" });
    assert.equal(link.getAttribute("href"), "/lop-cua-toi/12/buoi/90");
  } finally {
    restore();
    cleanup();
  }
});

test("đánh dấu đọc thất bại và KHÔNG có đích ⇒ không hiện liên kết giả", async () => {
  const restore = stubApp({
    notifications: [
      notification({ id: 22, type: "mot_loai_chua_tung_thay", title: "Thông báo loại mới", data_json: { bat_ky: "gi" } }),
    ],
    unreadCount: 1,
    failIds: new Set([22]),
  });
  try {
    await renderPage();
    const dong = await screen.findByRole("button", { name: /Thông báo loại mới/ });
    await act(async () => {
      await userEvent.click(dong);
    });

    await waitFor(() => assert.ok(screen.getByRole("alert")));
    assert.equal(screen.queryAllByRole("link", { name: "Đi tới nơi này" }).length, 0);
  } finally {
    restore();
    cleanup();
  }
});

// ── Link nhìn thấy được trong dòng ────────────────────────────────────────

test("thông báo có đích ⇒ có link chữ trong dòng, href đúng, bấm = đánh dấu đọc rồi điều hướng", async () => {
  const restore = stubApp({
    notifications: [
      notification({
        id: 31,
        type: "submission_reviewed",
        title: "Bài tập đã được chấm",
        data_json: { submission_id: 5, cohort_id: 12, cohort_session_id: 90 },
      }),
      notification({ id: 32, title: "Buổi học đã đổi lịch" }),
    ],
    unreadCount: 2,
  });
  try {
    const calls = await renderPage();
    const cham = await screen.findByRole("link", { name: "Xem bài đã chấm" });
    assert.equal(cham.getAttribute("href"), "/lop-cua-toi/12/buoi/90");
    assert.ok(cham.closest("button") === null, "không lồng <a> trong <button>");
    const chiTiet = screen.getByRole("link", { name: "Xem chi tiết" });
    assert.equal(chiTiet.getAttribute("href"), "/lop-cua-toi/12/buoi/90");

    await act(async () => {
      await userEvent.click(cham);
    });
    await waitFor(() => assert.deepEqual(calls.pushed, ["/lop-cua-toi/12/buoi/90"]));
    await waitFor(() => assert.equal(chuong().textContent?.trim(), "1"));
  } finally {
    restore();
    cleanup();
  }
});

test("thông báo không có đích (thiếu id hoặc type lạ) ⇒ không có link", async () => {
  const restore = stubApp({
    notifications: [
      notification({ id: 33, type: "submission_reviewed", title: "Bài tập đã được chấm", data_json: { submission_id: 5 } }),
      notification({ id: 34, type: "mot_loai_chua_tung_thay", title: "Thông báo loại mới" }),
    ],
    unreadCount: 2,
  });
  try {
    await renderPage();
    await screen.findByRole("button", { name: /Bài tập đã được chấm/ });
    assert.equal(screen.queryAllByRole("link", { name: /^Xem (chi tiết|bài đã chấm)$/ }).length, 0);
  } finally {
    restore();
    cleanup();
  }
});

// ── Rỗng thật — DESIGN-TOKENS §5 (Loading & rỗng): câu + không hình ──────────────────────────────

test("không có thông báo nào ⇒ câu rỗng, không có nút 'Đánh dấu tất cả'", async () => {
  const restore = stubApp({ notifications: [], unreadCount: 0 });
  try {
    await renderPage();
    await waitFor(() => assert.ok(screen.getByText("Chưa có thông báo nào")));
    assert.ok(screen.getByText("Chưa có thông báo nào").closest(".bg-background") !== null, "rỗng là khối EmptyState trong thẻ");
    assert.equal(screen.queryAllByRole("button", { name: "Đánh dấu tất cả đã đọc" }).length, 0);
  } finally {
    restore();
    cleanup();
  }
});

test("không có thông báo nào ⇒ chỉ một câu rỗng, không kèm 'Đã đọc hết'", async () => {
  const restore = stubApp({ notifications: [], unreadCount: 0 });
  try {
    await renderPage();
    await waitFor(() => assert.ok(screen.getByText("Chưa có thông báo nào")));
    assert.equal(screen.queryAllByText("Đã đọc hết").length, 0);
  } finally {
    restore();
    cleanup();
  }
});

test("có thông báo, đã đọc hết ⇒ vẫn ghi 'Đã đọc hết' trên danh sách", async () => {
  const restore = stubApp({ notifications: [notification({ id: 1, read_at: "2026-09-10T04:00:00.000Z" })], unreadCount: 0 });
  try {
    await renderPage();
    await screen.findByRole("button", { name: /Buổi học đã đổi lịch/ });
    assert.ok(screen.getByText("Đã đọc hết"));
  } finally {
    restore();
    cleanup();
  }
});

test("Thẻ đầu trang: h1 'Thông báo' không icon, nằm trong một thẻ; danh sách nằm ở thẻ riêng", async () => {
  const restore = stubApp({ notifications: [notification({ id: 1 })], unreadCount: 1 });
  try {
    await renderPage();
    await screen.findByRole("button", { name: /Buổi học đã đổi lịch/ });
    const h1 = screen.getByRole("heading", { level: 1, name: "Thông báo" });
    assert.equal(h1.querySelectorAll("svg").length, 0);
    assert.equal(h1.closest("[data-variant]")?.getAttribute("data-variant"), "thuong");
    assert.ok(screen.getByRole("heading", { level: 2, name: "Tất cả thông báo" }).closest("[data-variant]") !== h1.closest("[data-variant]"));
  } finally {
    restore();
    cleanup();
  }
});
