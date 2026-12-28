/**
 * `/lop-cua-toi` — dòng "Buổi tiếp theo" của lớp trực tiếp (`live`): lấy lịch R-03 của từng lớp, chọn buổi chưa kết thúc,
 * chưa huỷ, sớm nhất; buổi chưa mở hiện đúng tên "Buổi N" như API trả, không lộ `meeting_url`; lịch của một lớp lỗi
 * thì thẻ lớp đó rơi về dạng không có dòng này, các lớp khác và cả trang vẫn đúng.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { act, screen, waitFor, within } from "@testing-library/react";
import { renderInShell } from "../../../test/kit.js";
import { quaKhu, tuongLai } from "../../../test/clock.js";
import MyCohortsPage from "./page.js";

const ME = { id: 1, email: "hocvien@example.test", ho_ten: "Panda", avatar_url: null, sdt: null, roles: ["student"] };

function enrollment(id: number, title: string, deliveryMode: "live" | "self_paced" = "live", cohortStatus = "in_progress") {
  return {
    id: 100 + id,
    status: "active",
    enrolled_at: "2026-09-01T00:00:00.000Z",
    activated_at: "2026-09-01T00:00:00.000Z",
    cohort: {
      id,
      code: `K${id}`,
      title,
      status: cohortStatus,
      delivery_mode: deliveryMode,
      start_date: "2026-09-01",
      timezone: "Asia/Ho_Chi_Minh",
      course: { id: 1, slug: "s", title: "t" },
    },
    progress: { lessons_total: 3, lessons_completed: 1, assignments_total: 0, assignments_passed: 0 },
  };
}

function session(id: number, order: number, batDauPhut: number, over: Record<string, unknown> = {}) {
  const batDau = batDauPhut >= 0 ? tuongLai(batDauPhut) : quaKhu(-batDauPhut);
  return {
    id,
    session_date: batDau,
    duration_minutes: 60,
    end_time: new Date(new Date(batDau).getTime() + 60 * 60_000).toISOString(),
    status: "scheduled",
    is_released: true,
    lesson_progress: { status: "not_started", missing: ["video"] },
    lesson: { id, order_index: order, title: `Tên buổi ${order}` },
    assignment_deadline: null,
    meeting_provider: "zoom",
    meeting_url: "https://zoom.example.test/j/bi-mat",
    meeting_passcode: "matkhau",
    recording_set_at: null,
    location: null,
    ...over,
  };
}

type Lich = readonly unknown[] | "loi";

function stub(enrollments: readonly unknown[], lichTheoLop: Readonly<Record<number, Lich>>) {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (url.startsWith("/v1/me/enrollments")) return json({ success: true, next_cursor: null, data: enrollments });
    if (url === "/v1/me") return json({ success: true, data: ME });
    const lich = /^\/v1\/me\/cohorts\/(\d+)\/sessions/.exec(url);
    if (lich !== null) {
      const ket = lichTheoLop[Number(lich[1])] ?? [];
      if (ket === "loi") {
        return json({ success: false, error: { code: "INTERNAL", message: "Lỗi hệ thống.", details: null, correlation_id: "c" } }, 500);
      }
      return json({ success: true, next_cursor: null, data: ket });
    }
    return json({ success: true, next_cursor: null, unread_count: 0, data: [] });
  }) as typeof fetch;
  return calls;
}

async function moTrang() {
  await act(async () => {
    renderInShell(<MyCohortsPage />, "/lop-cua-toi");
  });
  await waitFor(() => assert.ok(screen.queryAllByText(/^Chào /).length > 0));
}

/** Thẻ lớp: `<li>` chứa tên lớp. */
function theLop(ten: string): HTMLElement {
  const li = screen.getByText(ten).closest("li");
  assert.ok(li !== null, `không thấy thẻ của lớp "${ten}"`);
  return li as HTMLElement;
}

test("BTT-1: lớp live ⇒ gọi lịch R-03 và hiện buổi chưa kết thúc sớm nhất, bỏ buổi đã qua và buổi đã huỷ", async () => {
  const calls = stub([enrollment(12, "Lớp trực tiếp")], {
    12: [
      session(1, 1, -300),
      session(2, 2, 30, { status: "cancelled" }),
      session(3, 3, 120),
      session(4, 4, 600),
    ],
  });
  await moTrang();
  assert.ok(calls.some((u) => u.startsWith("/v1/me/cohorts/12/sessions")), "không gọi lịch lớp 12");
  const the = within(theLop("Lớp trực tiếp"));
  await waitFor(() => assert.ok(the.queryAllByText("Buổi tiếp theo").length === 1));
  assert.ok(the.queryAllByText("Tên buổi 3").length === 1, "phải hiện buổi 3 (sớm nhất chưa qua, chưa huỷ, theo thứ tự lịch server trả)");
  assert.ok(the.queryAllByText("Tên buổi 1").length === 0, "buổi đã qua không được hiện");
  assert.ok(the.queryAllByText("Tên buổi 2").length === 0, "buổi đã huỷ không được hiện");
  assert.ok(the.queryAllByText("Tên buổi 4").length === 0, "chỉ hiện một buổi");
});

test("BTT-2: buổi chưa mở hiện đúng 'Buổi N' như API trả; trang không chứa meeting_url hay mật khẩu phòng", async () => {
  stub([enrollment(12, "Lớp trực tiếp")], {
    12: [session(7, 7, 60, { is_released: false, lesson: { id: 7, order_index: 7, title: "Buổi 7" }, meeting_url: null, meeting_passcode: null })],
  });
  await moTrang();
  const the = within(theLop("Lớp trực tiếp"));
  await waitFor(() => assert.ok(the.queryAllByText("Buổi 7").length === 1));
  assert.ok(document.body.innerHTML.includes("zoom.example.test") === false, "không được in meeting_url");
});

test("BTT-3: buổi đã mở vẫn không in meeting_url/mật khẩu ở thẻ lớp (chỉ link vào lớp)", async () => {
  stub([enrollment(12, "Lớp trực tiếp")], { 12: [session(3, 3, 60)] });
  await moTrang();
  await waitFor(() => assert.ok(screen.queryAllByText("Tên buổi 3").length === 1));
  assert.ok(document.body.innerHTML.includes("zoom.example.test") === false);
  assert.ok(document.body.innerHTML.includes("matkhau") === false);
});

test("BTT-4: lịch của MỘT lớp lỗi 500 ⇒ lớp đó không có dòng buổi tiếp theo, lớp kia vẫn có, trang vẫn hiện đủ hai thẻ", async () => {
  stub([enrollment(12, "Lớp lỗi lịch"), enrollment(13, "Lớp lịch tốt")], {
    12: "loi",
    13: [session(31, 1, 90)],
  });
  await moTrang();
  await waitFor(() => assert.ok(within(theLop("Lớp lịch tốt")).queryAllByText("Buổi tiếp theo").length === 1));
  const loi = within(theLop("Lớp lỗi lịch"));
  assert.ok(loi.queryAllByText("Buổi tiếp theo").length === 0);
  assert.ok(loi.queryAllByRole("link", { name: /Vào lớp/ }).length === 1, "thẻ lớp lỗi lịch vẫn có đường vào lớp");
  assert.ok(screen.queryAllByRole("alert").length === 0, "không được hiện màn lỗi toàn trang");
});

test("BTT-5: lớp live hết buổi chưa qua ⇒ không có dòng 'Buổi tiếp theo'", async () => {
  stub([enrollment(12, "Lớp trực tiếp")], { 12: [session(1, 1, -300), session(2, 2, -120)] });
  await moTrang();
  assert.ok(screen.queryAllByText("Lớp trực tiếp").length > 0);
  assert.ok(screen.queryAllByText("Buổi tiếp theo").length === 0);
});

test("BTT-6: lớp live đã kết thúc không gọi lịch; lớp tự học vẫn có 'Tiếp tục học' và không có dòng 'Buổi tiếp theo'", async () => {
  const calls = stub(
    [enrollment(12, "Lớp live xong", "live", "completed"), enrollment(13, "Lớp tự học", "self_paced"), enrollment(14, "Lớp live đang học")],
    { 13: [session(51, 1, -10)], 14: [session(61, 1, 45)] },
  );
  await moTrang();
  await waitFor(() => assert.ok(within(theLop("Lớp live đang học")).queryAllByText("Buổi tiếp theo").length === 1));
  assert.ok(calls.some((u) => u.startsWith("/v1/me/cohorts/12/sessions")) === false, "lớp đã kết thúc không được gọi lịch");
  const tuHoc = within(theLop("Lớp tự học"));
  assert.ok(tuHoc.queryAllByRole("link", { name: /Tiếp tục học/ }).length === 1);
  assert.ok(tuHoc.queryAllByText("Buổi tiếp theo").length === 0);
});
