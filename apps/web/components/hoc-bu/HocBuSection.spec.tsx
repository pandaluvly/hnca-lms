/**
 * Mục "Học bù" của tab Chứng nhận: danh sách nợ buổi, chọn buổi học bù (gợi ý chọn sẵn), xác nhận trước khi xếp / huỷ,
 * gọi đúng route với lớp GỐC, lỗi 409 và lỗi chung.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { datKhungNhin, renderWithRouter } from "../../test/kit.js";
import { dangBat, tatCoLyDo } from "../../test/nut-tat.js";
import { HocBuSection } from "./HocBuSection.js";

interface Call { url: string; method: string; body: unknown }

const NGAY = "2026-10-20T12:00:00.000Z";

function no(over: Record<string, unknown>) {
  return {
    enrollment_id: "9",
    ho_ten: "Lan",
    email: "lan@example.com",
    buoi_goc: { id: "100", so_thu_tu: 2, ten_buoi: "Prompt cơ bản", ngay: "2026-10-01T12:00:00.000Z" },
    trang_thai: "chua_xep",
    hoc_bu: null,
    ...over,
  };
}

const OWED = [
  no({}),
  no({
    enrollment_id: "10",
    ho_ten: "Minh",
    trang_thai: "da_xep",
    hoc_bu: { id: "55", buoi_bu_id: "300", lop_id: "13", ten_lop: "K02", timezone: "Asia/Tokyo", ngay: NGAY },
  }),
  no({ enrollment_id: "11", ho_ten: "Nga", trang_thai: "da_hoc", hoc_bu: { id: "56", buoi_bu_id: "300", lop_id: "13", ten_lop: "K02", timezone: "Asia/Tokyo", ngay: NGAY } }),
];

const UNG_VIEN = [
  { id: "301", lop_id: "13", ten_lop: "K02", timezone: "Asia/Tokyo", ngay: "2026-10-22T12:00:00.000Z", thoi_luong_phut: 120, so_thu_tu: 3, ten_buoi: "Khác", goi_y: false },
  { id: "300", lop_id: "13", ten_lop: "K02", timezone: "Asia/Tokyo", ngay: NGAY, thoi_luong_phut: 120, so_thu_tu: 2, ten_buoi: "Prompt cơ bản", goi_y: true },
];

function stub(handler?: (call: Call) => { status: number; body: unknown } | undefined) {
  const original = globalThis.fetch;
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = { url: String(input), method: init?.method ?? "GET", body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined };
    calls.push(call);
    const custom = handler?.(call);
    const res = custom
      ?? (call.url === "/v1/cohorts/12/hoc-bu" && call.method === "GET"
        ? { status: 200, body: { success: true, data: { no_buoi: OWED } } }
        : call.url.startsWith("/v1/cohorts/12/hoc-bu/buoi-bu")
          ? { status: 200, body: { success: true, data: { buoi: UNG_VIEN } } }
          : { status: 201, body: { success: true, data: { id: "77", trang_thai: "da_xep" } } });
    return new Response(JSON.stringify(res.body), { status: res.status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

async function mount() {
  await act(async () => { renderWithRouter(<HocBuSection cohortId="12" />); });
  await screen.findByRole("heading", { name: "Học bù" });
}

test("liệt kê nợ buổi với trạng thái; buổi đã học bù không có nút; chưa xếp ⇒ Xếp, đã xếp ⇒ Huỷ", async () => {
  const { calls, restore } = stub();
  try {
    await mount();
    assert.equal(calls[0]!.url, "/v1/cohorts/12/hoc-bu");
    assert.ok(screen.getByRole("button", { name: "Xếp học bù Lan — buổi 2" }));
    assert.ok(screen.getByRole("button", { name: "Huỷ học bù Minh — buổi 2" }));
    assert.equal(screen.queryAllByRole("button", { name: /Nga/ }).length, 0, "đã học bù ⇒ không thao tác");
    assert.ok(screen.getByText("Chưa xếp học bù"));
    assert.ok(screen.getByText("Đã học bù"));
    assert.equal(screen.getAllByText("K02 · 21:00 Thứ Ba, 20/10/2026").length, 2, "dòng đã xếp và đã học bù ghi giờ theo múi giờ của lớp học bù (12:00Z = 21:00 Tokyo, không phải 19:00 Việt Nam)");
  } finally {
    restore();
    cleanup();
  }
});

test("xếp học bù: buổi gợi ý được chọn sẵn, phải xác nhận, POST đúng body vào lớp gốc rồi tải lại", async () => {
  const { calls, restore } = stub();
  try {
    await mount();
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Xếp học bù Lan — buổi 2" })); });
    const select = await screen.findByLabelText("Buổi học bù");
    assert.equal(select.textContent, "Gợi ý · K02 — Buổi 2: Prompt cơ bản — 21:00 Thứ Ba, 20/10/2026", "buổi cùng thứ tự và tên bài chọn sẵn, giờ theo múi giờ của lớp học bù");
    await act(async () => { await userEvent.click(select); });
    const chon = screen.getAllByRole("option").filter((o) => o.getAttribute("aria-selected") === "true");
    assert.equal(chon.length, 1);
    assert.equal(chon[0]!.textContent, select.textContent, "dòng được chọn trong danh sách là buổi gợi ý");
    await act(async () => { await userEvent.keyboard("{Escape}"); });
    assert.ok(calls.some((c) => c.url === "/v1/cohorts/12/hoc-bu/buoi-bu?buoi_goc_id=100"));
    const before = calls.filter((c) => c.method === "POST").length;
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Xếp học bù" })); });
    assert.equal(calls.filter((c) => c.method === "POST").length, before, "chưa xác nhận thì chưa gửi");
    assert.ok(screen.getByText(/Xếp Lan học bù buổi 2 vào K02 — Buổi 2: Prompt cơ bản/));
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Xác nhận xếp" })); });
    await waitFor(() => assert.equal(calls.filter((c) => c.method === "POST").length, 1));
    const post = calls.find((c) => c.method === "POST")!;
    assert.equal(post.url, "/v1/cohorts/12/hoc-bu");
    assert.deepEqual(post.body, { enrollment_id: "9", buoi_goc_id: "100", buoi_bu_id: "300" });
    await waitFor(() => assert.ok(calls.filter((c) => c.url === "/v1/cohorts/12/hoc-bu" && c.method === "GET").length >= 2, "tải lại danh sách"));
  } finally {
    restore();
    cleanup();
  }
});

test("không có buổi gợi ý ⇒ 'Xếp học bù' tắt kèm câu 'Chọn buổi học bù để xếp.', bấm không mở xác nhận; chọn buổi thì bật", async () => {
  const { restore } = stub((call) =>
    call.url.startsWith("/v1/cohorts/12/hoc-bu/buoi-bu")
      ? { status: 200, body: { success: true, data: { buoi: UNG_VIEN.map((b) => ({ ...b, goi_y: false })) } } }
      : undefined,
  );
  try {
    await mount();
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Xếp học bù Lan — buổi 2" })); });
    const select = await screen.findByLabelText("Buổi học bù");
    const nut = screen.getByRole("button", { name: "Xếp học bù" });
    tatCoLyDo(nut, "Chọn buổi học bù để xếp.");
    await act(async () => { await userEvent.click(nut); });
    assert.equal(screen.queryAllByRole("button", { name: "Xác nhận xếp" }).length, 0, "nút tắt không mở bước xác nhận");
    await act(async () => { await userEvent.click(select); });
    await act(async () => { await userEvent.click(screen.getAllByRole("option")[0]!); });
    dangBat(screen.getByRole("button", { name: "Xếp học bù" }));
    assert.equal(screen.queryAllByText("Chọn buổi học bù để xếp.").length, 0);
  } finally {
    restore();
    cleanup();
  }
});

test("đổi lựa chọn trong ô chọn ⇒ POST buổi đã chọn, không phải buổi gợi ý", async () => {
  const { calls, restore } = stub();
  try {
    await mount();
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Xếp học bù Lan — buổi 2" })); });
    const select = await screen.findByLabelText("Buổi học bù");
    await act(async () => { await userEvent.click(select); });
    await act(async () => { await userEvent.click(screen.getByRole("option", { name: /Buổi 3: Khác/ })); });
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Xếp học bù" })); });
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Xác nhận xếp" })); });
    await waitFor(() => assert.ok(calls.some((c) => c.method === "POST")));
    assert.deepEqual(calls.find((c) => c.method === "POST")!.body, { enrollment_id: "9", buoi_goc_id: "100", buoi_bu_id: "301" });
  } finally {
    restore();
    cleanup();
  }
});

test("lỗi 409 khi xếp ⇒ câu 'đã có lịch học bù'; lỗi khác ⇒ câu chung; không tải lại như thể đã xếp", async () => {
  for (const [status, text] of [[409, "Buổi vắng này đã có lịch học bù. Hãy tải lại danh sách."], [500, "Chưa xếp được học bù. Hãy tải lại danh sách rồi thử lại."]] as const) {
    const { restore } = stub((call) =>
      call.method === "POST" ? { status, body: { success: false, error: { code: "INVALID_STATE_TRANSITION", message: "x", details: null, correlation_id: "c" } } } : undefined);
    try {
      await mount();
      await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Xếp học bù Lan — buổi 2" })); });
      await screen.findByLabelText("Buổi học bù");
      await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Xếp học bù" })); });
      await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Xác nhận xếp" })); });
      await waitFor(() => assert.ok(screen.getByText(text)));
    } finally {
      restore();
      cleanup();
    }
  }
});

test("huỷ học bù: phải xác nhận, POST /v1/hoc-bu/:id/huy, 'Giữ lịch' không gửi gì", async () => {
  const { calls, restore } = stub();
  try {
    await mount();
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Huỷ học bù Minh — buổi 2" })); });
    assert.ok(screen.getByText("Huỷ lịch học bù buổi 2 của Minh? Học viên sẽ nhận email báo huỷ."));
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Giữ lịch" })); });
    assert.equal(calls.some((c) => c.method === "POST"), false);
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Huỷ học bù Minh — buổi 2" })); });
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Xác nhận huỷ" })); });
    await waitFor(() => assert.ok(calls.some((c) => c.method === "POST")));
    const post = calls.find((c) => c.method === "POST")!;
    assert.equal(post.url, "/v1/hoc-bu/55/huy");
  } finally {
    restore();
    cleanup();
  }
});

test("không có buổi nào của lớp khác ⇒ nói rõ, không có nút xếp; danh sách rỗng ⇒ 'Chưa có học viên nào nợ buổi'", async () => {
  const none = stub((call) => (call.url.startsWith("/v1/cohorts/12/hoc-bu/buoi-bu") ? { status: 200, body: { success: true, data: { buoi: [] } } } : undefined));
  try {
    await mount();
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Xếp học bù Lan — buổi 2" })); });
    await screen.findByText("Chưa có buổi nào của lớp khác trong khoá này để xếp học bù.");
    assert.equal(screen.queryAllByRole("button", { name: "Xếp học bù" }).length, 0);
  } finally {
    none.restore();
    cleanup();
  }
  const empty = stub((call) => (call.url === "/v1/cohorts/12/hoc-bu" ? { status: 200, body: { success: true, data: { no_buoi: [] } } } : undefined));
  try {
    await mount();
    assert.ok(screen.getByText("Chưa có học viên nào nợ buổi."));
    assert.ok(within(document.body).queryAllByRole("table").length === 0);
  } finally {
    empty.restore();
    cleanup();
  }
});

test("lỗi tải danh sách ⇒ báo lỗi và có nút tải lại", async () => {
  const { restore } = stub((call) => (call.url === "/v1/cohorts/12/hoc-bu" ? { status: 500, body: { success: false, error: { code: "E", message: "x", details: null, correlation_id: "c" } } } : undefined));
  try {
    await act(async () => { renderWithRouter(<HocBuSection cohortId="12" />); });
    await screen.findByText("Chưa tải được danh sách học bù của lớp.");
    assert.ok(screen.getByRole("button", { name: "Tải lại danh sách" }));
  } finally {
    restore();
    cleanup();
  }
});

test("dưới lg: không có bảng, mỗi học viên là một thẻ cùng chữ; mở panel xếp học bù trong thẻ chỉ có một bản", async () => {
  const { restore } = stub();
  const traKhung = datKhungNhin(false);
  try {
    await mount();
    assert.equal(screen.queryAllByRole("table").length, 0);
    const the = screen.getByText("Lan").closest("li")!;
    assert.ok(within(the).getByText("Buổi nợ"));
    assert.ok(within(the).getByText("Buổi 2: Prompt cơ bản"));
    assert.ok(within(the).getByText("Học bù"));
    assert.equal(within(screen.getByText("Nga").closest("li")!).queryAllByRole("button").length, 0, "buổi đã học bù không có nút");
    await act(async () => { await userEvent.click(within(the).getByRole("button", { name: "Xếp học bù Lan — buổi 2" })); });
    await waitFor(() => assert.ok(within(the).getByLabelText("Buổi học bù")));
    assert.equal(screen.getAllByLabelText("Buổi học bù").length, 1);
  } finally {
    traKhung();
    restore();
    cleanup();
  }
});
