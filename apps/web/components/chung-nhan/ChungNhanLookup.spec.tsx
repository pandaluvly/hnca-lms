/**
 * Trang tra cứu công khai: hợp lệ (có liên kết PDF), đã thu hồi (không lộ tên), không tìm thấy.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, screen } from "@testing-library/react";
import { renderWithRouter } from "../../test/kit.js";
import { ChungNhanLookup } from "./ChungNhanLookup.js";

function stub(status: number, body: unknown) {
  const original = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return { urls, restore: () => { globalThis.fetch = original; } };
}

test("chứng nhận hợp lệ: hiện tên, khoá học, ngày, người ký và liên kết PDF theo mã", async () => {
  const { urls, restore } = stub(200, {
    success: true,
    data: {
      ma: "ABCD-EFGH-JKMN",
      trang_thai: "hieu_luc",
      ho_ten: "Nguyễn Văn An",
      ten_khoa: "Khoá AI 101",
      ten_lop: "K01",
      so_buoi: 4,
      ngay_bat_dau: "2026-09-01",
      ngay_ket_thuc: "2026-09-22",
      ngay_cap: "2026-10-10",
      nguoi_ky: [{ ho_ten: "Trần Thị Bình", chuc_danh: "Giảng viên" }],
    },
  });
  try {
    await act(async () => { renderWithRouter(<ChungNhanLookup ma="ABCD-EFGH-JKMN" />); });
    await screen.findByText("Nguyễn Văn An");
    assert.equal(urls[0], "/v1/chung-nhan/ABCD-EFGH-JKMN");
    assert.ok(screen.getByText("Chứng nhận hợp lệ"));
    assert.ok(screen.getByText("Khoá AI 101"));
    assert.ok(screen.getByText("10/10/2026"));
    assert.ok(screen.getByText("Trần Thị Bình"));
    assert.ok(screen.getByText("Giảng viên"));
    assert.ok(screen.getByText("01/09/2026 – 22/09/2026"));
    assert.ok(screen.getByText("ABCD-EFGH-JKMN"));
    const link = screen.getByRole("link", { name: "Tải chứng nhận (PDF)" });
    assert.equal(link.getAttribute("href"), "/v1/chung-nhan/ABCD-EFGH-JKMN/pdf");
  } finally {
    restore();
    cleanup();
  }
});

test("chứng nhận đã thu hồi: chỉ hiện trạng thái và ngày, không có liên kết PDF", async () => {
  const { restore } = stub(200, { success: true, data: { ma: "ABCD-EFGH-JKMN", trang_thai: "da_thu_hoi", thu_hoi_ngay: "2026-10-11" } });
  try {
    await act(async () => { renderWithRouter(<ChungNhanLookup ma="ABCD-EFGH-JKMN" />); });
    await screen.findByText("Chứng nhận đã bị thu hồi");
    assert.ok(screen.getByText("Ngày thu hồi"));
    assert.ok(screen.getByText("11/10/2026"));
    assert.ok(screen.getByText("ABCD-EFGH-JKMN"));
    assert.ok(screen.queryByRole("link") === null, "không có liên kết PDF");
  } finally {
    restore();
    cleanup();
  }
});

test("mã không có (404): hiện câu không tìm thấy, không phải lỗi hệ thống", async () => {
  const { restore } = stub(404, { success: false, error: { code: "NOT_FOUND", message: "Certificate not found." } });
  try {
    await act(async () => { renderWithRouter(<ChungNhanLookup ma="ZZZZ-ZZZZ-ZZZZ" />); });
    await screen.findByText("Không tìm thấy chứng nhận");
    assert.ok(screen.getByText("ZZZZ-ZZZZ-ZZZZ"), "nhắc lại mã đã tra");
    assert.ok(screen.queryByRole("link") === null, "không có liên kết PDF");
  } finally {
    restore();
    cleanup();
  }
});

test("lỗi máy chủ (500): báo lỗi tạm thời, không kết luận mã không tồn tại", async () => {
  const { restore } = stub(500, { success: false, error: { code: "INTERNAL", message: "x" } });
  try {
    await act(async () => { renderWithRouter(<ChungNhanLookup ma="ABCD-EFGH-JKMN" />); });
    await screen.findByText("Chưa tra cứu được");
    assert.ok(screen.queryByText("Không tìm thấy chứng nhận") === null, "không kết luận mã không tồn tại");
  } finally {
    restore();
    cleanup();
  }
});
