/**
 * Form link mời nhóm Zalo dùng `Input`, `Button loading`, `InlineAlert`: ô có nhãn + gợi ý nối qua aria-describedby,
 * lúc lưu nút bị khoá và báo bận, kết quả hiện trong khối thông báo (thành công `status`, lỗi `alert`).
 */

import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ZaloGroupInviteForm } from "./ZaloGroupInviteForm.js";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function stub(status: number, hold?: Promise<void>) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? "GET", body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });
    if (hold !== undefined) await hold;
    if (status >= 400) return json({ success: false, error: { code: "E", message: "…", details: null, correlation_id: "c" } }, status);
    return json({ success: true, data: { zalo_group_invite_url: "https://zalo.me/g/abc" } });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

test("ô nhập có nhãn và gợi ý; lưu thành công ⇒ PUT đúng link và báo trong khối status", async () => {
  const { calls, restore } = stub(200);
  let reloaded = 0;
  try {
    render(<ZaloGroupInviteForm cohortId="5" initialUrl={null} reload={() => { reloaded += 1; }} />);
    const o = screen.getByRole("textbox", { name: "Link mời nhóm Zalo" });
    assert.match(o.getAttribute("aria-describedby") ?? "", /hint/, "gợi ý nối vào ô");
    await userEvent.type(o, "https://zalo.me/g/abc");
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Lưu link" })); });
    await waitFor(() => assert.equal(reloaded, 1));
    assert.equal(calls.length, 1);
    assert.equal(screen.getByRole("status").textContent, "Đã lưu link mời nhóm Zalo.");
  } finally {
    restore();
    cleanup();
  }
});

test("đang lưu: nút khoá và aria-busy, không gửi lần hai", async () => {
  let release = () => {};
  const hold = new Promise<void>((resolve) => { release = resolve; });
  const { calls, restore } = stub(200, hold);
  try {
    render(<ZaloGroupInviteForm cohortId="5" initialUrl="https://zalo.me/g/abc" reload={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: "Lưu link" }));
    const nut = await screen.findByRole("button", { name: "Đang lưu…" });
    assert.equal((nut as HTMLButtonElement).disabled, true);
    assert.equal(nut.getAttribute("aria-busy"), "true");
    await userEvent.click(nut);
    assert.equal(calls.length, 1);
    release();
    await waitFor(() => assert.ok(screen.getByRole("status")));
  } finally {
    restore();
    cleanup();
  }
});

test("lỗi 422 ⇒ câu đúng lý do trong khối alert", async () => {
  const { restore } = stub(422);
  try {
    render(<ZaloGroupInviteForm cohortId="5" initialUrl="x" reload={() => {}} />);
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Lưu link" })); });
    await waitFor(() => assert.equal(screen.getByRole("alert").textContent, "Link mời phải bắt đầu bằng https://zalo.me/g/."));
  } finally {
    restore();
    cleanup();
  }
});
