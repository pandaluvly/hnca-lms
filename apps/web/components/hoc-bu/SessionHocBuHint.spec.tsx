/**
 * Gợi ý "N học viên lớp trước cần học bù buổi này" trên buổi sắp tới của lớp sau: một nút xếp cho từng người,
 * có bước xác nhận, POST vào lớp GỐC của học viên với buổi này làm buổi học bù.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithRouter } from "../../test/kit.js";
import { SessionHocBuHint } from "./SessionHocBuHint.js";
import type { HocBuGoiY } from "@/lib/schemas";

const HINT: HocBuGoiY = {
  buoi_id: "300",
  so_thu_tu: 2,
  so_hoc_vien: 2,
  hoc_vien: [
    { enrollment_id: "9", ho_ten: "Lan", lop_id: "12", ten_lop: "K01", buoi_goc_id: "100" },
    { enrollment_id: "10", ho_ten: "Minh", lop_id: "11", ten_lop: "K00", buoi_goc_id: "90" },
  ],
};

function stub(status = 201) {
  const original = globalThis.fetch;
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? "GET", body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    return new Response(
      JSON.stringify(status === 201 ? { success: true, data: { id: "5", trang_thai: "da_xep" } } : { success: false, error: { code: "E", message: "x", details: null, correlation_id: "c" } }),
      { status, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

test("hiện số học viên và tên từng người; không có ai ⇒ không vẽ gì", async () => {
  await act(async () => { renderWithRouter(<SessionHocBuHint hint={HINT} onChanged={() => {}} />); });
  assert.ok(screen.getByText("2 học viên lớp trước cần học bù buổi này"));
  assert.ok(screen.getByText("Lan (K01)"));
  assert.ok(screen.getByText("Minh (K00)"));
  cleanup();
  await act(async () => { renderWithRouter(<SessionHocBuHint hint={{ ...HINT, so_hoc_vien: 0, hoc_vien: [] }} onChanged={() => {}} />); });
  assert.ok(screen.queryByText(/cần học bù buổi này/) === null, "không ai nợ ⇒ không vẽ gợi ý");
  cleanup();
  await act(async () => { renderWithRouter(<SessionHocBuHint hint={undefined} onChanged={() => {}} />); });
  assert.ok(screen.queryByText(/cần học bù buổi này/) === null, "chưa có dữ liệu gợi ý ⇒ không vẽ gì");
  cleanup();
});

test("xếp một cú bấm: xác nhận trước, POST vào lớp gốc của học viên với buổi này làm buổi bù, rồi báo onChanged", async () => {
  const { calls, restore } = stub();
  let changed = 0;
  try {
    await act(async () => { renderWithRouter(<SessionHocBuHint hint={HINT} onChanged={() => { changed += 1; }} />); });
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Xếp học bù Minh" })); });
    assert.equal(calls.length, 0, "chưa xác nhận thì chưa gửi");
    const hop = screen.getByRole("dialog", { name: "Xếp Minh học bù buổi này?" });
    assert.ok(within(hop).getByText("Học viên sẽ nhận email báo lịch."));
    await act(async () => { await userEvent.click(within(hop).getByRole("button", { name: "Xác nhận xếp" })); });
    await waitFor(() => assert.equal(changed, 1));
    assert.equal(screen.queryAllByRole("dialog").length, 0);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.url, "/v1/cohorts/11/hoc-bu");
    assert.deepEqual(calls[0]!.body, { enrollment_id: "10", buoi_goc_id: "90", buoi_bu_id: "300" });
  } finally {
    restore();
    cleanup();
  }
});

test("lỗi khi xếp ⇒ báo lỗi, không gọi onChanged", async () => {
  const { restore } = stub(500);
  let changed = 0;
  try {
    await act(async () => { renderWithRouter(<SessionHocBuHint hint={HINT} onChanged={() => { changed += 1; }} />); });
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Xếp học bù Lan" })); });
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Xác nhận xếp" })); });
    await waitFor(() => assert.ok(within(screen.getByRole("dialog", { name: "Xếp Lan học bù buổi này?" })).getByText("Chưa xếp được học bù. Hãy tải lại danh sách rồi thử lại.")));
    assert.equal(changed, 0);
    await act(async () => { await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Huỷ" })); });
    assert.equal(screen.queryAllByRole("dialog").length, 0);
    assert.ok(document.activeElement === screen.getByRole("button", { name: "Xếp học bù Lan" }), "đóng hộp thì focus về nút đã mở");
  } finally {
    restore();
    cleanup();
  }
});

test("đang tải ⇒ báo đang tải, chưa có nút xếp", async () => {
  try {
    await act(async () => { renderWithRouter(<SessionHocBuHint hint={undefined} trangThai="dang_tai" onChanged={() => {}} />); });
    assert.ok(screen.getByText("Đang tải gợi ý học bù…"));
    assert.equal(screen.queryAllByRole("button").length, 0);
  } finally {
    cleanup();
  }
});

test("tải lỗi ⇒ hiện thông báo lỗi (không im lặng như danh sách rỗng) và nút Tải lại gợi ý gọi onRetry", async () => {
  let retried = 0;
  try {
    await act(async () => { renderWithRouter(<SessionHocBuHint hint={undefined} trangThai="loi" onChanged={() => {}} onRetry={() => { retried += 1; }} />); });
    assert.ok(screen.getByRole("alert").textContent?.includes("Chưa tải được gợi ý học bù."));
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Tải lại gợi ý" })); });
    assert.equal(retried, 1);
  } finally {
    cleanup();
  }
});
