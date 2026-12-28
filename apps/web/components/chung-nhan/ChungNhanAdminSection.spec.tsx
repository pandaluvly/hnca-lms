/**
 * Tab "Chứng nhận" của lớp: đủ điều kiện / lý do chưa đủ / đã cấp, nút cấp theo số người đủ điều kiện,
 * cấp một lần dù bấm đúp, thu hồi bắt buộc lý do.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithRouter } from "../../test/kit.js";
import { ChungNhanAdminSection } from "./ChungNhanAdminSection.js";

interface Call { url: string; method: string; body: unknown }

function learner(over: Record<string, unknown>) {
  return {
    enrollment_id: "1",
    ho_ten: "An",
    email: "an@example.com",
    trang_thai_ghi_danh: "active",
    du_dieu_kien: true,
    ly_do: [],
    chung_nhan: null,
    ...over,
  };
}

function listBody(over: { open?: boolean; ly_do?: string[]; learners: unknown[]; so_du_dieu_kien: number }) {
  return {
    success: true,
    data: {
      cohort: { ten_khoa: "Khoá AI 101", ten_lop: "K01", so_buoi: 4 },
      gate: { open: over.open ?? true, ly_do: over.ly_do ?? [] },
      so_du_dieu_kien: over.so_du_dieu_kien,
      learners: over.learners,
    },
  };
}

const MIXED = listBody({
  so_du_dieu_kien: 1,
  learners: [
    learner({ enrollment_id: "1", ho_ten: "An" }),
    learner({
      enrollment_id: "2",
      ho_ten: "Bình",
      du_dieu_kien: false,
      ly_do: [{ code: "thieu_diem_danh", buoi: 3, ten_buoi: "Bài 3", trang_thai: "absent", hoc_bu: "chua_xep", hoc_bu_buoi: null }, { code: "chua_nop_bai", buoi: 2 }],
    }),
    learner({
      enrollment_id: "4",
      ho_ten: "Dũng",
      du_dieu_kien: false,
      ly_do: [
        { code: "thieu_diem_danh", buoi: 2, ten_buoi: "Bài 2", trang_thai: "excused", hoc_bu: "da_xep", hoc_bu_buoi: { lop_id: "77", ten_lop: "K02", thoi_diem: "2026-10-20T11:00:00.000Z", timezone: "Asia/Tokyo" } },
        { code: "thieu_diem_danh", buoi: 4, ten_buoi: "Bài 4", trang_thai: "absent", hoc_bu: "vang_buoi_bu", hoc_bu_buoi: { lop_id: "77", ten_lop: "K02", thoi_diem: "2026-10-13T11:00:00.000Z", timezone: "Asia/Tokyo" } },
        { code: "thieu_diem_danh", buoi: 5, ten_buoi: "Bài 5", trang_thai: "chua_ghi", hoc_bu: "buoi_bu_bi_huy", hoc_bu_buoi: null },
      ],
    }),
    learner({
      enrollment_id: "3",
      ho_ten: "Cúc",
      du_dieu_kien: false,
      chung_nhan: { id: "90", ma: "ABCD-EFGH-JKMN", trang_thai: "hieu_luc", ngay_cap: "2026-10-10" },
    }),
  ],
});

function stub(handler: (call: Call) => { status: number; body: unknown } | Promise<{ status: number; body: unknown }>) {
  const original = globalThis.fetch;
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = {
      url: String(input),
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const res = await handler(call);
    return new Response(JSON.stringify(res.body), { status: res.status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

test("hiện người đủ điều kiện, lý do chưa đủ và chứng nhận đã cấp; nút ghi đúng số người đủ điều kiện", async () => {
  const { calls, restore } = stub(() => ({ status: 200, body: MIXED }));
  try {
    await act(async () => { renderWithRouter(<ChungNhanAdminSection cohortId="42" />); });
    await screen.findByRole("button", { name: "Cấp chứng nhận cho 1 học viên đủ điều kiện" });
    assert.equal(calls[0]!.url, "/v1/cohorts/42/chung-nhan");
    assert.ok(screen.getByText("Đủ điều kiện"));
    assert.ok(screen.getByText("Buổi 3 (Bài 3): vắng — chưa xếp học bù"));
    assert.ok(screen.getByText("Chưa nộp bài buổi 2"));
    assert.ok(screen.getByText("Buổi 2 (Bài 2): vắng có phép — đã xếp học bù cùng lớp K02, 20:00 Thứ Ba, 20/10/2026"));
    assert.ok(screen.getByText("Buổi 4 (Bài 4): vắng — vắng ở buổi bù lớp K02, 20:00 Thứ Ba, 13/10/2026"));
    assert.ok(screen.getByText("Buổi 5 (Bài 5): chưa ghi điểm danh — buổi học bù đã bị huỷ"));
    const link = screen.getByRole("link", { name: "ABCD-EFGH-JKMN" });
    assert.equal(link.getAttribute("href"), "/chung-nhan/ABCD-EFGH-JKMN");
    assert.match(link.parentElement?.textContent ?? "", /Hiệu lực/);
    assert.equal((screen.getByRole("button", { name: "Cấp chứng nhận cho 1 học viên đủ điều kiện" }) as HTMLButtonElement).disabled, false);
  } finally {
    restore();
    cleanup();
  }
});

test("không ai đủ điều kiện ⇒ nút ghi 0 và bị khoá", async () => {
  const { restore } = stub(() => ({ status: 200, body: listBody({ so_du_dieu_kien: 0, learners: [learner({ du_dieu_kien: false, ly_do: [{ code: "chua_nop_bai", buoi: 2 }] })] }) }));
  try {
    await act(async () => { renderWithRouter(<ChungNhanAdminSection cohortId="42" />); });
    const button = (await screen.findByRole("button", { name: "Cấp chứng nhận cho 0 học viên đủ điều kiện" })) as HTMLButtonElement;
    assert.equal(button.disabled, true);
  } finally {
    restore();
    cleanup();
  }
});

test("lớp chưa qua cổng: hiện lý do của lớp và khoá nút dù có người đủ điều kiện", async () => {
  const { restore } = stub(() => ({ status: 200, body: listBody({ open: false, ly_do: ["con_buoi_chua_ket_thuc"], so_du_dieu_kien: 2, learners: [learner({})] }) }));
  try {
    await act(async () => { renderWithRouter(<ChungNhanAdminSection cohortId="42" />); });
    await screen.findByText("Lớp còn buổi học chưa kết thúc.");
    assert.equal((screen.getByRole("button", { name: /^Cấp chứng nhận cho/ }) as HTMLButtonElement).disabled, true);
  } finally {
    restore();
    cleanup();
  }
});

test("bấm đúp nút cấp chỉ gọi POST một lần", async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const { calls, restore } = stub(async (call) => {
    if (call.method === "POST") {
      await gate;
      return { status: 201, body: { success: true, data: { issued: [{ enrollment_id: "1", ma: "AAAA-BBBB-CCCC" }], skipped_already_issued: 0 } } };
    }
    return { status: 200, body: MIXED };
  });
  try {
    await act(async () => { renderWithRouter(<ChungNhanAdminSection cohortId="42" />); });
    const button = await screen.findByRole("button", { name: "Cấp chứng nhận cho 1 học viên đủ điều kiện" });
    const user = userEvent.setup();
    await user.click(button);
    await user.dblClick(screen.getByRole("button", { name: "Xác nhận cấp" }));
    release();
    await screen.findByText("Đã cấp 1 chứng nhận.");
    assert.equal(calls.filter((c) => c.method === "POST").length, 1);
    assert.equal(calls.find((c) => c.method === "POST")!.url, "/v1/cohorts/42/chung-nhan");
  } finally {
    restore();
    cleanup();
  }
});

test("thu hồi: để trống lý do không gọi API; có lý do thì POST lyDo đã cắt khoảng trắng", async () => {
  const { calls, restore } = stub((call) =>
    call.method === "POST"
      ? { status: 200, body: { success: true, data: { id: "90", ma: "ABCD-EFGH-JKMN", trang_thai: "da_thu_hoi" } } }
      : { status: 200, body: MIXED });
  try {
    await act(async () => { renderWithRouter(<ChungNhanAdminSection cohortId="42" />); });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Thu hồi Cúc" }));
    await user.click(screen.getByRole("button", { name: "Xác nhận thu hồi" }));
    assert.ok(await screen.findByText("Hãy nhập lý do thu hồi."));
    assert.equal(calls.filter((c) => c.method === "POST").length, 0);

    await user.type(screen.getByLabelText("Lý do thu hồi"), "  Cấp nhầm  ");
    await user.click(screen.getByRole("button", { name: "Xác nhận thu hồi" }));
    await waitFor(() => assert.equal(calls.filter((c) => c.method === "POST").length, 1));
    const post = calls.find((c) => c.method === "POST")!;
    assert.equal(post.url, "/v1/chung-nhan/90/thu-hoi");
    assert.deepEqual(post.body, { lyDo: "Cấp nhầm" });
  } finally {
    restore();
    cleanup();
  }
});

test("bấm nút cấp chỉ mở bước xác nhận (nói rõ email kèm PDF); chưa xác nhận thì không POST, Huỷ thì thôi", async () => {
  const { calls, restore } = stub(() => ({ status: 200, body: MIXED }));
  try {
    await act(async () => { renderWithRouter(<ChungNhanAdminSection cohortId="42" />); });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Cấp chứng nhận cho 1 học viên đủ điều kiện" }));
    assert.ok(screen.getByText(/Mỗi học viên sẽ nhận một email kèm chứng nhận PDF/));
    assert.equal(calls.filter((c) => c.method === "POST").length, 0);
    await user.click(screen.getByRole("button", { name: "Huỷ" }));
    assert.ok(screen.queryByRole("button", { name: "Xác nhận cấp" }) === null, "đã đóng bước xác nhận");
    assert.equal(calls.filter((c) => c.method === "POST").length, 0);
  } finally {
    restore();
    cleanup();
  }
});

test("hàng đã thu hồi hiện mã có liên kết và trạng thái Đã thu hồi", async () => {
  const body = listBody({
    so_du_dieu_kien: 0,
    learners: [learner({ du_dieu_kien: false, chung_nhan: { id: "91", ma: "WXYZ-2345-6789", trang_thai: "da_thu_hoi", ngay_cap: "2026-10-10" } })],
  });
  const { restore } = stub(() => ({ status: 200, body }));
  try {
    await act(async () => { renderWithRouter(<ChungNhanAdminSection cohortId="42" />); });
    const link = await screen.findByRole("link", { name: "WXYZ-2345-6789" });
    assert.equal(link.getAttribute("href"), "/chung-nhan/WXYZ-2345-6789");
    assert.match(link.parentElement?.textContent ?? "", /Đã thu hồi/);
  } finally {
    restore();
    cleanup();
  }
});

test("học viên có ghi danh không hợp lệ vẫn có dòng, kèm lý do tiếng Việt", async () => {
  const body = listBody({
    so_du_dieu_kien: 0,
    learners: [learner({ ho_ten: "Dũng", trang_thai_ghi_danh: "withdrawn", du_dieu_kien: false, ly_do: [{ code: "ghi_danh_khong_hop_le", trang_thai: "withdrawn" }] })],
  });
  const { restore } = stub(() => ({ status: 200, body }));
  try {
    await act(async () => { renderWithRouter(<ChungNhanAdminSection cohortId="42" />); });
    await screen.findByText("Dũng");
    assert.ok(screen.getByText("Ghi danh không hợp lệ: đã rút"));
  } finally {
    restore();
    cleanup();
  }
});
