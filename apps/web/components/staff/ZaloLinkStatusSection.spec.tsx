/**
 * Khối "Đã nhắn Bé Thông x/y" (R-46) và câu lỗi 409 `COHORT_MISSING_ZALO_GROUP` ở ô link nhóm.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { datKhungNhin, renderWithRouter } from "../../test/kit.js";
import { ZaloLinkStatusSection } from "./ZaloLinkStatusSection.js";
import { ZaloGroupInviteForm } from "./ZaloGroupInviteForm.js";

function stubFetch(status: number, body: unknown) {
  const original = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return { urls, restore: () => { globalThis.fetch = original; } };
}

const STATUS = {
  success: true,
  data: {
    linked_count: 1,
    total: 3,
    students: [
      { enrollment_id: "11", user_id: "1", ho_ten: "An", linked: false, linked_at: null, last_reminder_sent_at: null },
      { enrollment_id: "12", user_id: "2", ho_ten: "Cường", linked: false, linked_at: null, last_reminder_sent_at: "2026-10-08T03:00:00.000Z" },
      { enrollment_id: "13", user_id: "3", ho_ten: "Bảo", linked: true, linked_at: "2026-10-07T03:00:00.000Z", last_reminder_sent_at: null },
    ],
  },
};

test("hiện x/y, giữ thứ tự server (chưa nhắn lên trước), ✓ + ngày cho người đã nhắn", async () => {
  const { urls, restore } = stubFetch(200, STATUS);
  try {
    await act(async () => {
      renderWithRouter(<ZaloLinkStatusSection cohortId="42" />);
    });
    await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Đã nhắn Bé Thông 1/3" })));
    assert.equal(urls[0], "/v1/staff/cohorts/42/zalo-link-status");
    const rows = screen.getAllByRole("row").slice(1);
    assert.deepEqual(rows.map((row) => within(row).getAllByRole("cell")[0]!.textContent), ["An", "Cường", "Bảo"]);
    assert.equal(within(rows[0]!).getAllByRole("cell")[1]!.textContent, "—");
    assert.match(within(rows[2]!).getAllByRole("cell")[1]!.textContent ?? "", /^✓ .*07\/10$/);
    assert.match(within(rows[1]!).getAllByRole("cell")[2]!.textContent ?? "", /08\/10$/);
    assert.equal(screen.queryAllByRole("button", { name: /Gửi/ }).length, 0);
  } finally {
    restore();
    cleanup();
  }
});

test("dưới lg: không có bảng, mỗi học viên là một thẻ cùng chữ và cùng thứ tự", async () => {
  const { restore } = stubFetch(200, STATUS);
  const traKhung = datKhungNhin(false);
  try {
    await act(async () => {
      renderWithRouter(<ZaloLinkStatusSection cohortId="42" />);
    });
    await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Đã nhắn Bé Thông 1/3" })));
    assert.equal(screen.queryAllByRole("table").length, 0);
    const the = screen.getAllByRole("listitem");
    assert.deepEqual(the.map((li) => li.querySelector("p")?.textContent), ["An", "Cường", "Bảo"]);
    assert.match(the[2]!.textContent ?? "", /✓ .*07\/10/);
    assert.match(the[1]!.textContent ?? "", /08\/10/);
    assert.ok(within(the[0]!).getByText("Đã nhắn Bé Thông"));
    assert.ok(within(the[0]!).getByText("Nhắc gần nhất"));
  } finally {
    traKhung();
    restore();
    cleanup();
  }
});

function stubStatusAndReminder(reminder: { status: number; body: unknown }) {
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(`${init?.method ?? "GET"} ${url}`);
    const [status, body] = url.endsWith("/zalo-link-reminders") ? [reminder.status, reminder.body] : [200, STATUS];
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

test("admin: hỏi xác nhận đúng số người chưa nhắn, gửi POST một lần, báo kết quả và tải lại", async () => {
  const { calls, restore } = stubStatusAndReminder({ status: 200, body: { success: true, data: { queued: 1, skipped_recent: 1 } } });
  try {
    await act(async () => {
      renderWithRouter(<ZaloLinkStatusSection cohortId="42" canSendReminders />);
    });
    await waitFor(() => assert.ok(screen.getByRole("button", { name: "Gửi lại email nhắc liên kết" })));
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Gửi lại email nhắc liên kết" }));
    });
    const hop = screen.getByRole("dialog", { name: "Gửi email nhắc cho 2 học viên chưa nhắn Bé Thông?" });
    assert.equal(calls.filter((c) => c.startsWith("POST")).length, 0, "chưa xác nhận thì chưa gửi");
    await act(async () => {
      await userEvent.click(within(hop).getByRole("button", { name: "Gửi email nhắc" }));
    });
    await waitFor(() => assert.ok(screen.getByText("Đã xếp hàng 1 email nhắc. Bỏ qua 1 học viên đã được nhắc hôm nay.")));
    assert.equal(screen.queryAllByRole("dialog").length, 0);
    assert.deepEqual(calls.filter((c) => c.startsWith("POST")), ["POST /v1/staff/cohorts/42/zalo-link-reminders"]);
    await waitFor(() => assert.equal(calls.filter((c) => c === "GET /v1/staff/cohorts/42/zalo-link-status").length, 2));
  } finally {
    restore();
    cleanup();
  }
});

test("admin: 429 ⇒ nói rõ vừa gửi trong 1 giờ, không phải lỗi chung", async () => {
  const { restore } = stubStatusAndReminder({ status: 429, body: { success: false, error: { code: "TOO_MANY_REQUESTS", message: "x", details: null, correlation_id: "c" } } });
  try {
    await act(async () => {
      renderWithRouter(<ZaloLinkStatusSection cohortId="42" canSendReminders />);
    });
    await waitFor(() => assert.ok(screen.getByRole("button", { name: "Gửi lại email nhắc liên kết" })));
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Gửi lại email nhắc liên kết" }));
      await userEvent.click(screen.getByRole("button", { name: "Gửi email nhắc" }));
    });
    await waitFor(() => assert.ok(within(screen.getByRole("dialog")).getByText(/vừa được gửi nhắc trong vòng 1 giờ/)));
    assert.equal(screen.queryAllByText("Chưa gửi được email nhắc. Hãy thử lại.").length, 0);
    await act(async () => { await userEvent.keyboard("{Escape}"); });
    assert.equal(screen.queryAllByRole("dialog").length, 0);
    assert.ok(document.activeElement === screen.getByRole("button", { name: "Gửi lại email nhắc liên kết" }), "đóng hộp thì focus về nút đã mở");
  } finally {
    restore();
    cleanup();
  }
});

test("API lỗi ⇒ báo ngay trong khối, có nút thử lại", async () => {
  const { restore } = stubFetch(500, { success: false, error: { code: "INTERNAL_ERROR", message: "x", details: null, correlation_id: "c" } });
  try {
    await act(async () => {
      renderWithRouter(<ZaloLinkStatusSection cohortId="42" />);
    });
    await waitFor(() => assert.ok(screen.getByRole("alert")));
    assert.match(screen.getByRole("alert").textContent ?? "", /Chưa tải được danh sách học viên đã nhắn Bé Thông/);
    assert.ok(screen.getByRole("button", { name: "Tải lại danh sách" }));
  } finally {
    restore();
    cleanup();
  }
});

test("xoá link khi lớp đang nhận ghi danh ⇒ 409 hiện đúng lý do, không phải câu lỗi chung", async () => {
  const { restore } = stubFetch(409, { success: false, error: { code: "COHORT_MISSING_ZALO_GROUP", message: "x", details: null, correlation_id: "c" } });
  try {
    await act(async () => {
      renderWithRouter(<ZaloGroupInviteForm cohortId="42" initialUrl="https://zalo.me/g/abc" reload={() => {}} />);
    });
    await act(async () => {
      await userEvent.clear(screen.getByLabelText("Link mời nhóm Zalo"));
      await userEvent.click(screen.getByRole("button", { name: "Lưu link" }));
    });
    await waitFor(() => assert.ok(screen.getByText(/không xoá được link nhóm Zalo/)));
    assert.equal(screen.queryAllByText("Chưa lưu được link mời. Hãy thử lại.").length, 0);
  } finally {
    restore();
    cleanup();
  }
});
