/**
 * Khung "Sẵn sàng khai giảng" (`docs/spec/SPEC-san-sang-khai-giang.md`): ba trạng thái có chữ, ẩn khi lớp đã bắt đầu,
 * loading / lỗi có thử lại, và lối sang thẻ sửa.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { deferredFetch, renderWithRouter } from "../../test/kit.js";
import { CohortTabs } from "./CohortTabs.js";
import { SanSangKhaiGiang, cauMuc, cumBuoi } from "./SanSangKhaiGiang.js";

type Muc = { ma: string; trang_thai: "dat" | "thieu" | "luu_y"; so_luong?: number; buoi?: number[] };

const DAT = (ma: string): Muc => ({ ma, trang_thai: "dat" });

const THIEU_VA_LUU_Y: Muc[] = [
  DAT("mo_ghi_danh"),
  DAT("lich_buoi"),
  { ma: "giang_vien", trang_thai: "thieu" },
  { ma: "phu_trach_buoi", trang_thai: "thieu", so_luong: 2, buoi: [2, 5] },
  DAT("zoom"),
  DAT("nhom_zalo"),
  { ma: "bai_tap", trang_thai: "thieu", buoi: [1, 2, 3] },
  DAT("khao_sat"),
  { ma: "tai_lieu_tro_ly", trang_thai: "luu_y" },
];

const TAT_CA_DAT: Muc[] = [
  "mo_ghi_danh", "lich_buoi", "giang_vien", "phu_trach_buoi", "zoom", "nhom_zalo", "bai_tap", "khao_sat", "tai_lieu_tro_ly",
].map(DAT);

function stubFetch(body: unknown, status = 200) {
  const urls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return urls;
}

const phanHoi = (muc: Muc[], daBatDau = false) => ({ success: true, data: { da_bat_dau: daBatDau, muc } });

test("hiện đủ ba trạng thái: mỗi dòng có biểu tượng VÀ chữ trạng thái, đếm đúng số việc còn thiếu", async () => {
  const urls = stubFetch(phanHoi(THIEU_VA_LUU_Y));
  await act(async () => {
    renderWithRouter(<SanSangKhaiGiang cohortId="42" />);
  });
  await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Còn 3 việc trước khai giảng" })));
  assert.equal(urls[0], "/v1/cohorts/42/san-sang-khai-giang");

  const dong = screen.getAllByRole("listitem");
  assert.equal(dong.length, 9);
  const nhan = dong.map((li) => li.querySelector("p")?.textContent);
  assert.deepEqual(nhan, ["Đã xong", "Đã xong", "Còn thiếu", "Còn thiếu", "Đã xong", "Đã xong", "Còn thiếu", "Đã xong", "Lưu ý"]);
  for (const li of dong) {
    const dongTrangThai = li.querySelector("p");
    assert.ok(dongTrangThai?.querySelector("svg[aria-hidden='true']"), "mỗi dòng trạng thái có biểu tượng ẩn với trình đọc");
    assert.match(dongTrangThai?.textContent ?? "", /^(Đã xong|Còn thiếu|Lưu ý)$/);
  }

  assert.ok(screen.getByText("Buổi 1, 2, 3 bật bài tập bắt buộc nhưng chưa có bài."));
  assert.ok(screen.getByText("Buổi 2, 5 chưa có người phụ trách."));
  assert.ok(screen.getByText("Lớp chưa có giảng viên chính."));
  assert.ok(screen.getByText("Khoá và lớp đều chưa có tài liệu cho Bé Thông."));
});

test("chữ trạng thái không phụ thuộc màu: bỏ class màu đi thì dòng vẫn nói rõ trạng thái bằng chữ", async () => {
  stubFetch(phanHoi(THIEU_VA_LUU_Y));
  await act(async () => {
    renderWithRouter(<SanSangKhaiGiang cohortId="42" />);
  });
  await waitFor(() => assert.ok(screen.getByRole("heading", { name: /Còn 3 việc/ })));
  for (const li of screen.getAllByRole("listitem")) {
    const chuTrangThai = li.querySelector("p")?.textContent ?? "";
    const cau = li.querySelectorAll("p")[1]?.textContent ?? "";
    assert.ok(["Đã xong", "Còn thiếu", "Lưu ý"].includes(chuTrangThai));
    assert.ok(cau.length > 0, "mỗi dòng có một câu nêu việc cụ thể");
  }
});

test("khung ẩn hẳn khi lớp đã bắt đầu (da_bat_dau = true)", async () => {
  const urls = stubFetch(phanHoi(THIEU_VA_LUU_Y, true));
  await act(async () => {
    renderWithRouter(<div data-testid="goc"><SanSangKhaiGiang cohortId="42" /></div>);
  });
  await waitFor(() => assert.equal(urls.length, 1));
  await waitFor(() => assert.ok(screen.queryByText("Đang tải…") === null));
  assert.ok(screen.queryByRole("heading") === null);
  assert.ok(screen.queryByRole("listitem") === null);
  assert.equal(screen.getByTestId("goc").textContent, "");
});

test("đủ hết: tiêu đề 'Lớp đã sẵn sàng khai giảng' và danh sách thu gọn, mở được bằng nút", async () => {
  stubFetch(phanHoi(TAT_CA_DAT));
  const user = userEvent.setup();
  await act(async () => {
    renderWithRouter(<SanSangKhaiGiang cohortId="42" />);
  });
  await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Lớp đã sẵn sàng khai giảng" })));
  assert.equal(screen.queryAllByRole("listitem").length, 0);
  const nut = screen.getByRole("button", { name: "Xem chi tiết" });
  assert.equal(nut.getAttribute("aria-expanded"), "false");
  await user.click(nut);
  assert.equal(screen.getAllByRole("listitem").length, 9);
  assert.equal(screen.getByRole("button", { name: "Thu gọn" }).getAttribute("aria-expanded"), "true");
});

test("chỉ còn mục lưu ý (không có việc thiếu): vẫn là 'đã sẵn sàng', nói rõ còn một lưu ý", async () => {
  stubFetch(phanHoi([...TAT_CA_DAT.slice(0, 8), { ma: "tai_lieu_tro_ly", trang_thai: "luu_y" }]));
  await act(async () => {
    renderWithRouter(<SanSangKhaiGiang cohortId="42" />);
  });
  await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Lớp đã sẵn sàng khai giảng" })));
  assert.ok(screen.getByText("Còn 1 mục cần lưu ý, không chặn việc khai giảng."));
});

test("đang tải rồi lỗi: có nút Thử lại gọi lại API, thành công thì hiện khung", async () => {
  const treo = deferredFetch();
  await act(async () => {
    renderWithRouter(<SanSangKhaiGiang cohortId="42" />);
  });
  assert.ok(screen.getByText("Đang tải…"));
  assert.equal(treo.calls.length, 1);
  await act(async () => {
    treo.finish(500);
  });
  await waitFor(() => assert.ok(screen.getByRole("alert")));
  assert.ok(screen.getByText("Chưa tải được khung sẵn sàng khai giảng"));

  const urls = stubFetch(phanHoi(THIEU_VA_LUU_Y));
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Thử lại" }));
  await waitFor(() => assert.ok(screen.getByRole("heading", { name: "Còn 3 việc trước khai giảng" })));
  assert.equal(urls.length, 1);
  assert.ok(screen.queryByRole("alert") === null);
});

test("lối sang thẻ: bấm 'Phân công nhân sự' chuyển sang thẻ Nhân sự; mục không có thẻ thì không có lối", async () => {
  stubFetch(phanHoi(THIEU_VA_LUU_Y));
  const user = userEvent.setup();
  await act(async () => {
    renderWithRouter(
      <CohortTabs
        header={(hang) => (
          <>
            <SanSangKhaiGiang cohortId="42" />
            {hang}
          </>
        )}
        tabs={[
          { key: "buoi-hoc", label: "Buổi học", content: <p>nội dung buổi</p> },
          { key: "nhan-su", label: "Nhân sự", content: <p>nội dung nhân sự</p> },
          { key: "cai-dat", label: "Cài đặt", content: <p>nội dung cài đặt</p> },
          { key: "tai-lieu", label: "Tài liệu Bé Thông", content: <p>nội dung tài liệu</p> },
        ]}
      />,
    );
  });
  await waitFor(() => assert.ok(screen.getByRole("heading", { name: /Còn 3 việc/ })));
  assert.equal(screen.getByRole("tab", { name: "Buổi học" }).getAttribute("aria-selected"), "true");

  const dongGiangVien = screen.getByText("Lớp chưa có giảng viên chính.").closest("li")!;
  await user.click(within(dongGiangVien).getByRole("button", { name: /Phân công nhân sự/ }));
  assert.equal(screen.getByRole("tab", { name: "Nhân sự" }).getAttribute("aria-selected"), "true");

  const dongDat = screen.getByText("Lớp đã mở ghi danh.").closest("li")!;
  assert.ok(within(dongDat).queryByRole("button") === null);
  const dongTaiLieu = screen.getByText("Khoá và lớp đều chưa có tài liệu cho Bé Thông.").closest("li")!;
  assert.ok(within(dongTaiLieu).getByRole("button", { name: /Tải tài liệu lên/ }));
});

test("ngoài CohortTabs: không có lối sang thẻ, vẫn đọc được danh sách", async () => {
  stubFetch(phanHoi(THIEU_VA_LUU_Y));
  await act(async () => {
    renderWithRouter(<SanSangKhaiGiang cohortId="42" />);
  });
  await waitFor(() => assert.ok(screen.getByRole("heading", { name: /Còn 3 việc/ })));
  assert.equal(screen.queryAllByRole("button").length, 0);
});

test("cumBuoi và cauMuc: gộp phần dư, đủ chín mã", () => {
  assert.equal(cumBuoi([1]), "Buổi 1");
  assert.equal(cumBuoi([1, 2, 3, 4, 5, 6]), "Buổi 1, 2, 3, 4, 5, 6");
  assert.equal(cumBuoi([1, 2, 3, 4, 5, 6, 7, 8]), "Buổi 1, 2, 3, 4, 5, 6 và 2 buổi khác");
  const cau = THIEU_VA_LUU_Y.concat(TAT_CA_DAT).map((m) => cauMuc(m as never));
  for (const c of cau) assert.ok(c.endsWith("."), c);
  assert.equal(cauMuc({ ma: "zoom", trang_thai: "thieu", buoi: [4] }), "Buổi 4 chưa có phòng Zoom và lớp chưa bật Zoom tự động.");
  assert.equal(cauMuc({ ma: "mo_ghi_danh", trang_thai: "thieu" }), "Lớp còn ở trạng thái nháp nên chưa nhận ghi danh.");
});
