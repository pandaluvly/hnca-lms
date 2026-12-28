/**
 * `/quan-tri/[cohortId]` — học bù: tab "Chứng nhận" có mục "Học bù". `/quan-tri/[cohortId]/buoi/[sessionId]` — buổi sắp tới
 * của lớp sau có gợi ý "N học viên lớp trước cần học bù buổi này" (DR hoc-bu §D).
 */

import assert from "node:assert/strict";
import test from "node:test";
import { Suspense } from "react";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderInShell } from "../../../test/kit.js";
import QuanTriCohortPage from "./[cohortId]/page.js";
import QuanTriSessionPage from "./[cohortId]/buoi/[sessionId]/page.js";

function buoi(id: number) {
  return {
    id, session_date: "2099-09-14T13:00:00.000Z", duration_minutes: 120,
    end_time: "2099-09-14T15:00:00.000Z", status: "scheduled", is_released: false,
    lesson: { id, order_index: id, title: `Bài ${id}` },
    assignment_deadline: null, meeting_provider: null, meeting_url: null, meeting_passcode: null, meeting_recording_id: null,
    bai_tap_bat_buoc: true, co_bai_tap: false, location: null,
    staffing: { lead: null, assistant: null, technician: null, missingLead: true, missingAssistant: true },
  };
}

const LOP = {
  id: "12", code: "K12", title: "Lớp 12", status: "in_progress", start_date: "2099-09-14", end_date: null, timezone: "Asia/Ho_Chi_Minh",
  capacity: 30, enrolled_count: 1, my_role: "admin", delivery_mode: "live", self_paced_pace_days: null,
};

function stub(goiY: "ok" | "loi" | "cho" = "ok") {
  const original = globalThis.fetch;
  const gets: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    gets.push(url);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    if (url === "/v1/cohorts/12/hoc-bu/goi-y" && goiY === "cho") return new Promise<Response>(() => {});
    if (url === "/v1/cohorts/12/hoc-bu/goi-y" && goiY === "loi") {
      return new Response(JSON.stringify({ success: false, error: { code: "E", message: "x", details: null, correlation_id: "c" } }), { status: 500, headers: { "Content-Type": "application/json" } });
    }
    if (url === "/v1/cohorts/12/hoc-bu/goi-y") {
      return json({
        success: true,
        data: { buoi: [{ buoi_id: "1", so_thu_tu: 1, so_hoc_vien: 1, hoc_vien: [{ enrollment_id: "9", ho_ten: "Lan", lop_id: "11", ten_lop: "K11", buoi_goc_id: "50" }] }] },
      });
    }
    if (/^\/v1\/cohort-sessions\/\d+\/diem-danh$/.test(url)) {
      return json({
        success: true,
        data: {
          buoi: { id: "1", da_ket_thuc: false, ket_thuc_luc: "2026-11-10T13:00:00.000Z", co_zoom: false, hoc_qua_zoom: false, attendance_status: null },
          tong_hop: { so_hoc_vien: 0, co_mat: 0, muon: 0, vang: 0, co_phep: 0, chua_ro: 0 },
          hoc_vien: [], khoang_chua_khop: [], khoang_da_khop: [],
        },
      });
    }
    if (url === "/v1/cohorts/12/hoc-bu") return json({ success: true, data: { no_buoi: [] } });
    if (url.startsWith("/v1/staff/cohorts/")) return json({ success: true, next_cursor: null, data: [buoi(1), buoi(2)] });
    if (url.startsWith("/v1/staff/cohorts")) return json({ success: true, next_cursor: null, data: [LOP] });
    if (url.startsWith("/v1/me")) {
      return json({ success: true, data: { id: 1, email: "ad@hnca.vn", ho_ten: "Admin", avatar_url: null, sdt: null, roles: ["academic_admin"] } });
    }
    return json({ success: true, next_cursor: null, data: [] });
  }) as typeof fetch;
  return { gets, restore: () => { globalThis.fetch = original; } };
}

async function mount(search = "") {
  await act(async () => {
    renderInShell(
      <Suspense fallback={null}>
        <QuanTriCohortPage params={Promise.resolve({ cohortId: "12" })} />
      </Suspense>,
      "/quan-tri/12",
      search,
    );
  });
}

async function mountBuoi(sessionId: string) {
  await act(async () => {
    renderInShell(
      <Suspense fallback={null}>
        <QuanTriSessionPage params={Promise.resolve({ cohortId: "12", sessionId })} />
      </Suspense>,
      `/quan-tri/12/buoi/${sessionId}`,
    );
  });
}

test("trang buổi quản trị: gợi ý học bù chỉ hiện ở đúng buổi có người nợ, trong thẻ Bài tập", async () => {
  const { restore } = stub();
  try {
    await mountBuoi("1");
    await waitFor(() => assert.ok(screen.getByText("1 học viên lớp trước cần học bù buổi này")));
    assert.equal(screen.getAllByText(/cần học bù buổi này/).length, 1);
    assert.ok(screen.getByRole("button", { name: "Xếp học bù Lan" }));
    assert.ok(screen.getByRole("region", { name: "Bài tập" }).contains(screen.getByText("1 học viên lớp trước cần học bù buổi này")));
    cleanup();
    await mountBuoi("2");
    await waitFor(() => assert.ok(screen.getByRole("heading", { level: 1, name: "Bài 2" })));
    assert.equal(screen.queryAllByText(/cần học bù buổi này/).length, 0, "buổi 2 không có ai nợ");
  } finally {
    restore();
    cleanup();
  }
});

test("trang buổi quản trị: thẻ Điểm danh nằm ngay dưới thẻ đầu trang, trước thẻ Nhân sự buổi", async () => {
  const { gets, restore } = stub();
  try {
    await mountBuoi("1");
    const diemDanh = await screen.findByRole("region", { name: "Điểm danh" });
    const nhanSu = screen.getByRole("region", { name: "Nhân sự buổi" });
    assert.ok(diemDanh.compareDocumentPosition(nhanSu) & Node.DOCUMENT_POSITION_FOLLOWING, "Điểm danh phải đứng trước Nhân sự buổi");
    assert.ok(gets.includes("/v1/cohort-sessions/1/diem-danh"));
  } finally {
    restore();
    cleanup();
  }
});

test("trang quản trị lớp: tab Chứng nhận có mục Học bù và gọi danh sách nợ buổi của lớp", async () => {
  const { gets, restore } = stub();
  try {
    await mount("?the=chung-nhan");
    await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Học bù" })));
    assert.ok(gets.includes("/v1/cohorts/12/hoc-bu"));
  } finally {
    restore();
    cleanup();
  }
});

test("trang buổi quản trị: gợi ý học bù đang tải ⇒ báo đang tải", async () => {
  const { restore } = stub("cho");
  try {
    await mountBuoi("1");
    await waitFor(() => assert.equal(screen.getAllByText("Đang tải gợi ý học bù…").length, 1));
  } finally {
    restore();
    cleanup();
  }
});

test("trang buổi quản trị: tải gợi ý học bù lỗi ⇒ hiện thông báo lỗi chứ không nuốt thành danh sách rỗng", async () => {
  const { restore } = stub("loi");
  try {
    await mountBuoi("1");
    await waitFor(() => assert.equal(screen.getAllByText("Chưa tải được gợi ý học bù.").length, 1));
    assert.equal(screen.queryAllByText(/cần học bù buổi này/).length, 0);
  } finally {
    restore();
    cleanup();
  }
});

test("trang quản trị lớp: xếp học bù xong ⇒ bảng chứng nhận tải lại và đổi lý do 'chưa xếp học bù'", async () => {
  const original = globalThis.fetch;
  const calls: Array<{ url: string; method: string }> = [];
  let daXep = false;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const base = stub();
  const fallback = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method });
    if (url === "/v1/cohorts/12/chung-nhan") {
      return json({
        success: true,
        data: {
          cohort: { ten_khoa: "Khoá AI 101", ten_lop: "K12", so_buoi: 2 },
          gate: { open: true, ly_do: [] },
          so_du_dieu_kien: 0,
          learners: [{
            enrollment_id: "9", ho_ten: "Lan", email: "lan@example.com", trang_thai_ghi_danh: "active", du_dieu_kien: false, chung_nhan: null,
            ly_do: [{
              code: "thieu_diem_danh", buoi: 2, ten_buoi: "Bài 2", trang_thai: "absent",
              hoc_bu: daXep ? "da_xep" : "chua_xep",
              hoc_bu_buoi: daXep ? { lop_id: "13", ten_lop: "K13", thoi_diem: "2099-10-20T12:00:00.000Z", timezone: "Asia/Tokyo" } : null,
            }],
          }],
        },
      });
    }
    if (url === "/v1/cohorts/12/hoc-bu" && method === "GET") {
      return json({
        success: true,
        data: { no_buoi: [{
          enrollment_id: "9", ho_ten: "Lan", email: "lan@example.com",
          buoi_goc: { id: "100", so_thu_tu: 2, ten_buoi: "Bài 2", ngay: "2026-10-01T12:00:00.000Z" },
          trang_thai: daXep ? "da_xep" : "chua_xep",
          hoc_bu: daXep ? { id: "55", buoi_bu_id: "300", lop_id: "13", ten_lop: "K13", timezone: "Asia/Tokyo", ngay: "2099-10-20T12:00:00.000Z" } : null,
        }] },
      });
    }
    if (url.startsWith("/v1/cohorts/12/hoc-bu/buoi-bu")) {
      return json({ success: true, data: { buoi: [{ id: "300", lop_id: "13", ten_lop: "K13", timezone: "Asia/Tokyo", ngay: "2099-10-20T12:00:00.000Z", thoi_luong_phut: 120, so_thu_tu: 2, ten_buoi: "Bài 2", goi_y: true }] } });
    }
    if (url === "/v1/cohorts/12/hoc-bu" && method === "POST") {
      daXep = true;
      return json({ success: true, data: { id: "55", trang_thai: "da_xep" } }, 201);
    }
    return fallback(input, init);
  }) as typeof fetch;
  try {
    await mount("?the=chung-nhan");
    await waitFor(() => assert.ok(screen.getByText(/chưa xếp học bù/)));
    const truoc = calls.filter((c) => c.url === "/v1/cohorts/12/chung-nhan").length;
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Xếp học bù Lan — buổi 2" })); });
    await screen.findByLabelText("Buổi học bù");
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Xếp học bù" })); });
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Xác nhận xếp" })); });
    await waitFor(() => assert.ok(calls.filter((c) => c.url === "/v1/cohorts/12/chung-nhan").length > truoc, "bảng chứng nhận gọi lại API"));
    await waitFor(() => assert.ok(screen.getByText(/đã xếp học bù cùng lớp K13/)));
    assert.ok(screen.queryByText(/— chưa xếp học bù/) === null, "lý do cũ không còn");
  } finally {
    base.restore();
    globalThis.fetch = original;
    cleanup();
  }
});
