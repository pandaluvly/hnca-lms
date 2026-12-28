/**
 * Màn `/quan-tri/zalo` (DC-zalo-T1b Task 3 §"Quyết định thiết kế" mục 6).
 */

import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderInShell } from "../../../../test/kit.js";
import QuanTriZaloPage from "./page.js";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const REQUEST_1 = {
  id: 1,
  zalo_user_id: "zalo-abc",
  sdt_khai: "0912345678",
  created_at: "2026-09-22T12:00:00.000Z",
  zalo_display_name_suggestion: null,
};

function stubNet(opts: {
  roles?: readonly string[];
  requests?: unknown[];
  approve?: { status: number; code?: string };
  reject?: { status: number; code?: string };
}) {
  const calls: { url: string; method: string; body?: unknown }[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });

    if (url === "/v1/me") {
      return json({ success: true, data: { id: 1, email: "admin@example.test", ho_ten: "Admin", avatar_url: null, sdt: null, roles: opts.roles ?? ["academic_admin"] } });
    }
    if (url.startsWith("/v1/admin/zalo-link-requests") && method === "GET") {
      return json({ success: true, next_cursor: null, data: opts.requests ?? [REQUEST_1] });
    }
    if (url.includes("/approve")) {
      const outcome = opts.approve ?? { status: 200 };
      if (outcome.status >= 400) return json({ success: false, error: { code: outcome.code, message: "…", details: null, correlation_id: "c" } }, outcome.status);
      return json({ success: true, data: { link_id: 99 } }, outcome.status);
    }
    if (url.includes("/reject")) {
      const outcome = opts.reject ?? { status: 200 };
      if (outcome.status >= 400) return json({ success: false, error: { code: outcome.code, message: "…", details: null, correlation_id: "c" } }, outcome.status);
      return json({ success: true, data: { id: 1, status: "rejected" } }, outcome.status);
    }
    return json({ success: true, data: null });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = originalFetch; } };
}

test("academic_admin: hiện danh sách request pending", async () => {
  const { restore } = stubNet({ requests: [REQUEST_1] });
  try {
    await act(async () => {
      renderInShell(<QuanTriZaloPage />);
    });
    await waitFor(() => assert.ok(screen.getByText(/zalo-abc/)));
    assert.ok(screen.getByText(/0912345678/));
  } finally {
    restore();
    cleanup();
  }
});

test("không có request pending nào: hiện câu rỗng, không lỗi", async () => {
  const { restore } = stubNet({ requests: [] });
  try {
    await act(async () => {
      renderInShell(<QuanTriZaloPage />);
    });
    await waitFor(() => assert.ok(screen.getByText("Không có yêu cầu nào đang chờ xử lý.")));
  } finally {
    restore();
    cleanup();
  }
});

test("student (thiếu vai quản trị): hiện màn 403, không gọi được danh sách request", async () => {
  const { calls, restore } = stubNet({ roles: ["student"] });
  try {
    await act(async () => {
      renderInShell(<QuanTriZaloPage />);
    });
    await waitFor(() => assert.ok(screen.getByRole("alert")));
    assert.equal(
      calls.some((c) => c.url.startsWith("/v1/admin/zalo-link-requests")),
      false,
      "cổng vai chặn TRƯỚC khi gọi API danh sách — client tự chặn thêm một lớp, không chỉ dựa vào 403 của server",
    );
  } finally {
    restore();
    cleanup();
  }
});

test("duyệt: mở form, nhập mã học viên + tên hiển thị, gửi đúng body tới đúng route", async () => {
  const { calls, restore } = stubNet({ requests: [REQUEST_1] });
  try {
    await act(async () => {
      renderInShell(<QuanTriZaloPage />);
    });
    await waitFor(() => assert.ok(screen.getByText(/zalo-abc/)));

    await userEvent.click(screen.getByRole("button", { name: "Duyệt…" }));
    await userEvent.type(screen.getByLabelText(/Mã học viên/), "42");
    await userEvent.type(screen.getByLabelText(/Tên hiển thị Zalo/), "Nguyễn Văn A");
    await userEvent.click(screen.getByRole("button", { name: "Duyệt" }));

    await waitFor(() => assert.ok(calls.some((c) => c.url.includes("/approve"))));
    const approveCall = calls.find((c) => c.url.includes("/approve"));
    assert.equal(approveCall?.url, "/v1/admin/zalo-link-requests/1/approve");
    assert.deepEqual(approveCall?.body, { userId: 42, zaloDisplayName: "Nguyễn Văn A" });
  } finally {
    restore();
    cleanup();
  }
});

test("tên Zalo đề xuất được điền sẵn nhưng staff vẫn sửa được", async () => {
  const request = { ...REQUEST_1, zalo_display_name_suggestion: "Tên từ Zalo" };
  const { calls, restore } = stubNet({ requests: [request] });
  try {
    await act(async () => {
      renderInShell(<QuanTriZaloPage />);
    });
    await waitFor(() => assert.ok(screen.getByText(/zalo-abc/)));
    await userEvent.click(screen.getByRole("button", { name: "Duyệt…" }));
    const nameInput = screen.getByLabelText(/Tên hiển thị Zalo/) as HTMLInputElement;
    assert.equal(nameInput.value, "Tên từ Zalo");
    assert.equal(nameInput.required, true);
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, "Tên staff xác minh");
    await userEvent.type(screen.getByLabelText(/Mã học viên/), "42");
    await userEvent.click(screen.getByRole("button", { name: "Duyệt" }));
    await waitFor(() => assert.ok(calls.some((call) => call.url.includes("/approve"))));
    assert.deepEqual(calls.find((call) => call.url.includes("/approve"))?.body, {
      userId: 42,
      zaloDisplayName: "Tên staff xác minh",
    });
  } finally {
    restore();
    cleanup();
  }
});

test("duyệt trùng (409 ZALO_LINK_REQUEST_NOT_PENDING): hiện câu riêng, không phải lỗi chung", async () => {
  const { restore } = stubNet({ requests: [REQUEST_1], approve: { status: 409, code: "ZALO_LINK_REQUEST_NOT_PENDING" } });
  try {
    await act(async () => {
      renderInShell(<QuanTriZaloPage />);
    });
    await waitFor(() => assert.ok(screen.getByText(/zalo-abc/)));
    await userEvent.click(screen.getByRole("button", { name: "Duyệt…" }));
    await userEvent.type(screen.getByLabelText(/Mã học viên/), "42");
    await userEvent.type(screen.getByLabelText(/Tên hiển thị Zalo/), "A");
    await userEvent.click(screen.getByRole("button", { name: "Duyệt" }));

    await waitFor(() => assert.ok(screen.getByText(/vừa được xử lý ở nơi khác/)));
  } finally {
    restore();
    cleanup();
  }
});

test("từ chối: gọi đúng route reject, không cần form", async () => {
  const { calls, restore } = stubNet({ requests: [REQUEST_1] });
  try {
    await act(async () => {
      renderInShell(<QuanTriZaloPage />);
    });
    await waitFor(() => assert.ok(screen.getByText(/zalo-abc/)));
    await userEvent.click(screen.getByRole("button", { name: "Từ chối" }));

    await waitFor(() => assert.ok(calls.some((c) => c.url.includes("/reject"))));
    const rejectCall = calls.find((c) => c.url.includes("/reject"));
    assert.equal(rejectCall?.url, "/v1/admin/zalo-link-requests/1/reject");
  } finally {
    restore();
    cleanup();
  }
});

test("Thẻ đầu trang: một thẻ chứa ← Học viên · eyebrow 'Quản trị' · h1 'Liên kết Zalo' (không icon), link quay lại đứng trước h1", async () => {
  const { restore } = stubNet({ requests: [REQUEST_1] });
  try {
    await act(async () => {
      renderInShell(<QuanTriZaloPage />);
    });
    await waitFor(() => assert.ok(screen.getByText(/zalo-abc/)));
    const main = screen.getByRole("main");
    const h1 = within(main).getByRole("heading", { level: 1 });
    assert.equal(h1.textContent, "Liên kết Zalo");
    assert.ok(h1.querySelector("svg") === null, "mẫu không có icon ở thẻ đầu trang");
    const the = h1.closest("section");
    assert.ok(the !== null);
    assert.equal(the.getAttribute("data-variant"), "thuong");
    assert.ok(within(the).getByText("Quản trị"), "eyebrow");
    const back = within(the).getByRole("link", { name: "← Học viên" });
    assert.equal(back.getAttribute("href"), "/quan-tri/hoc-vien");
    assert.match(back.className, /\bmin-h-11\b/);
    assert.ok(back.compareDocumentPosition(h1) & Node.DOCUMENT_POSITION_FOLLOWING, "link quay lại đứng trước h1");
  } finally {
    restore();
    cleanup();
  }
});
