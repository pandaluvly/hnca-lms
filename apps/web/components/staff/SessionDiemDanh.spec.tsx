/**
 * `SessionDiemDanh` — thẻ "Điểm danh" của trang buổi quản trị (`.ai/DC-sua-tay-diem-danh.md` T5; khớp Figma ở
 * `.ai/DC-khop-figma-diem-danh.md` T3).
 *
 * Mỗi test dựng một bảng `GET …/diem-danh` giả rồi đi qua giao diện thật (chuột/bàn phím); `fetch` giả ghi lại từng lệnh ghi để
 * khẳng định ĐÚNG đường dẫn, phương thức và thân gửi lên. Mười hai trạng thái Figma của thẻ được phủ ở đây (xem tên từng test).
 */

import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithRouter } from "../../test/kit.js";
import { SessionDiemDanh } from "./SessionDiemDanh.js";
import type { DiemDanhBoard, DiemDanhHocVien } from "@/lib/schemas";

const TZ = "Asia/Ho_Chi_Minh";

function hocVien(over: Partial<DiemDanhHocVien> = {}): DiemDanhHocVien {
  return {
    enrollment_id: "11",
    ho_ten: "Trần Minh Khoa",
    status: "present",
    source: "zoom_webhook",
    attendance_minutes: 118,
    vao_luc: "2026-11-10T12:24:00.000Z",
    checkin_luc: null,
    sua_tay: null,
    chung_nhan: { da_cap: false, khong_con_du_dieu_kien: false, mat_dieu_kien_neu: [] },
    ...over,
  };
}

function buoiMau(over: Partial<DiemDanhBoard["buoi"]> = {}): DiemDanhBoard["buoi"] {
  return { id: "501", da_ket_thuc: true, ket_thuc_luc: "2026-11-10T13:00:00.000Z", co_zoom: true, hoc_qua_zoom: true, attendance_status: "final", ...over };
}

function bang(over: Partial<DiemDanhBoard> = {}): DiemDanhBoard {
  return {
    buoi: buoiMau(),
    tong_hop: { so_hoc_vien: 3, co_mat: 1, muon: 1, vang: 1, co_phep: 0, chua_ro: 0 },
    hoc_vien: [
      hocVien(),
      hocVien({ enrollment_id: "12", ho_ten: "Lê Thu Hà", status: "late", attendance_minutes: 90, vao_luc: "2026-11-10T12:40:00.000Z" }),
      hocVien({ enrollment_id: "13", ho_ten: "Phạm Quốc Bảo", status: "absent", source: "zoom_webhook", attendance_minutes: 0, vao_luc: null }),
    ],
    khoang_chua_khop: [],
    khoang_da_khop: [],
    ...over,
  };
}

interface Goi {
  url: string;
  method: string;
  body: unknown;
}

/** `fetch` giả: `GET …/diem-danh` trả `board()` hiện tại; lệnh ghi trả `ghi(goi)` (mặc định 200) rồi ghi lại để test soi. */
type KetQuaGhi = { status: number; body: unknown };

/** Phản hồi thành công đúng hình T1: gán/bỏ gán trả `{ attendance_status: "pending" }`, sửa tay trả dòng đã ghi. */
function macDinhGhi(goi: Goi): KetQuaGhi {
  const data = goi.url.includes("/attendance/")
    ? { enrollment_id: "11", status: "present", source: "manual", attendance_status: "final" }
    : { attendance_status: "pending" };
  return { status: 200, body: { success: true, data } };
}
const TREO = (): Promise<KetQuaGhi> => new Promise(() => {});

function stubApi(board: () => DiemDanhBoard, ghi: (goi: Goi) => KetQuaGhi | Promise<KetQuaGhi> = macDinhGhi) {
  const original = globalThis.fetch;
  const calls: Goi[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const goi: Goi = {
      url: String(input),
      method: init?.method ?? "GET",
      body: init?.body !== undefined ? JSON.parse(String(init.body)) : null,
    };
    calls.push(goi);
    const kq = goi.method === "GET" ? { status: 200, body: { success: true, data: board() } } : await ghi(goi);
    return new Response(JSON.stringify(kq.body), { status: kq.status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return { calls, ghi: () => calls.filter((c) => c.method !== "GET"), restore: () => { globalThis.fetch = original; } };
}

function loi(code: string) {
  return { success: false, error: { code, message: "…", details: null, correlation_id: "c1" } };
}

function ve(props: Partial<React.ComponentProps<typeof SessionDiemDanh>> = {}) {
  return renderWithRouter(<SessionDiemDanh sessionId="501" cohortCode="CB-K02" timeZone={TZ} {...props} />);
}

test("buổi Zoom đã chốt: tóm tắt, chip từng học viên kèm nguồn, nút Sửa mỗi dòng", async (t) => {
  const api = stubApi(() => bang());
  t.after(() => { api.restore(); cleanup(); });
  ve();
  await screen.findByText("Trần Minh Khoa");
  assert.ok(screen.getByText("Đã chốt"));
  assert.ok(screen.getByText("3 học viên · 1 có mặt · 1 muộn · 1 vắng · 0 có phép"));
  assert.ok(screen.getByText("Theo Zoom · 1 giờ 58 phút"));
  assert.ok(screen.getByText("Theo Zoom · vào lúc 19:40"));
  assert.ok(screen.getByText("Theo Zoom · không có khoảng nào khớp"));
  assert.ok(screen.getByText("Có mặt"));
  assert.ok(screen.getByText("Muộn"));
  assert.ok(screen.getByText("Vắng"));
  assert.equal(screen.getAllByRole("button", { name: /^Sửa điểm danh của / }).length, 3);
});

test("buổi đang tính lại: thông báo Đang tính lại, chip Đang tính lại, và tự tải lại theo nhịp", async (t) => {
  const api = stubApi(() => bang({ buoi: buoiMau({ da_ket_thuc: true, co_zoom: true, attendance_status: "pending" }) }));
  t.after(() => { api.restore(); cleanup(); });
  ve({ nhipTaiLaiMs: 30 });
  await screen.findByText("Đang tính lại điểm danh");
  assert.ok(screen.getByText("Kết quả mới hiện sau khoảng một phút; trang tự cập nhật."));
  assert.ok(screen.getAllByText("Đang tính lại").length >= 1);
  await waitFor(() => assert.ok(api.calls.filter((c) => c.method === "GET").length >= 3));
});

test("buổi đã chốt thì KHÔNG tự tải lại", async (t) => {
  const api = stubApi(() => bang());
  t.after(() => { api.restore(); cleanup(); });
  ve({ nhipTaiLaiMs: 20 });
  await screen.findByText("Trần Minh Khoa");
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(api.calls.filter((c) => c.method === "GET").length, 1);
});

const CHUNG_NHAN_MAT = { da_cap: true, khong_con_du_dieu_kien: true, mat_dieu_kien_neu: [] };
const CAU_CHUNG_NHAN = "Chứng nhận đã cấp vẫn giữ nguyên; thu hồi là việc riêng.";

test("cảnh báo chứng nhận (248:488, 249:926) — một người: tiêu đề, thân đầy đủ, chữ nguồn của dòng", async (t) => {
  const api = stubApi(() => bang({ hoc_vien: [hocVien({ chung_nhan: CHUNG_NHAN_MAT }), hocVien({ enrollment_id: "12", ho_ten: "Lê Thu Hà" })] }));
  t.after(() => { api.restore(); cleanup(); });
  ve();
  const canhBao = (await screen.findByText("1 học viên đã có chứng nhận nay không đủ điều kiện")).closest("[role=status]") as HTMLElement;
  assert.ok(canhBao);
  assert.ok(
    within(canhBao).getByText(`Trần Minh Khoa đã được cấp chứng nhận nhưng sau lần tính lại không còn đủ điều kiện. ${CAU_CHUNG_NHAN}`),
  );
  assert.ok(screen.getByText("Theo Zoom · đã có chứng nhận, nay không đủ điều kiện"));
  assert.ok(screen.getByText("Theo Zoom · 1 giờ 58 phút"), "dòng không mất điều kiện giữ chữ nguồn cũ");
});

test("cảnh báo chứng nhận — dòng check-in và nhập tệp mất điều kiện: chữ nguồn là nhãn nguồn + đuôi mất điều kiện (không ghi 'Theo Zoom')", async (t) => {
  const api = stubApi(() =>
    bang({
      buoi: buoiMau({ da_ket_thuc: true, co_zoom: false, hoc_qua_zoom: false, attendance_status: null }),
      hoc_vien: [
        hocVien({ enrollment_id: "31", ho_ten: "Có Giờ Check-in", status: "present", source: "self_checkin", attendance_minutes: null, checkin_luc: "2026-11-10T12:27:00.000Z", chung_nhan: CHUNG_NHAN_MAT }),
        hocVien({ enrollment_id: "32", ho_ten: "Không Giờ Check-in", status: "present", source: "self_checkin", attendance_minutes: null, checkin_luc: null, chung_nhan: CHUNG_NHAN_MAT }),
        hocVien({ enrollment_id: "33", ho_ten: "Nhập Từ Tệp", status: "present", source: "csv_import", attendance_minutes: null, chung_nhan: CHUNG_NHAN_MAT }),
        hocVien({ enrollment_id: "34", ho_ten: "Check-in Còn Đủ", status: "present", source: "self_checkin", attendance_minutes: null, checkin_luc: "2026-11-10T12:30:00.000Z" }),
      ],
      tong_hop: { so_hoc_vien: 4, co_mat: 4, muon: 0, vang: 0, co_phep: 0, chua_ro: 0 },
    }),
  );
  t.after(() => { api.restore(); cleanup(); });
  ve();
  await screen.findByText("Check-in lúc 19:27 · đã có chứng nhận, nay không đủ điều kiện");
  assert.ok(screen.getByText("Check-in · đã có chứng nhận, nay không đủ điều kiện"));
  assert.ok(screen.getByText("Nhập từ tệp · đã có chứng nhận, nay không đủ điều kiện"));
  assert.ok(screen.getByText("Check-in lúc 19:30"), "dòng không mất điều kiện giữ chữ cũ");
  assert.ok(screen.queryByText(/Theo Zoom/) === null, "dòng check-in/nhập tệp không bao giờ ghi 'Theo Zoom'");
});

test("cảnh báo chứng nhận — nhiều người: nối tên bằng dấu phẩy, 'đều đã được'; dòng sửa tay giữ chữ sửa tay", async (t) => {
  const suaTay = { boi: "Quản Trị", ly_do: "Xin phép", luc: "2026-11-11T01:00:00.000Z" };
  const api = stubApi(() =>
    bang({
      hoc_vien: [
        hocVien({ chung_nhan: CHUNG_NHAN_MAT }),
        hocVien({ enrollment_id: "12", ho_ten: "Lê Thu Hà", status: "excused", source: "manual", sua_tay: suaTay, chung_nhan: CHUNG_NHAN_MAT }),
      ],
    }),
  );
  t.after(() => { api.restore(); cleanup(); });
  ve();
  await screen.findByText("2 học viên đã có chứng nhận nay không đủ điều kiện");
  assert.ok(
    screen.getByText(`Trần Minh Khoa, Lê Thu Hà đều đã được cấp chứng nhận nhưng sau lần tính lại không còn đủ điều kiện. ${CAU_CHUNG_NHAN}`),
  );
  assert.equal(screen.getAllByText("Theo Zoom · đã có chứng nhận, nay không đủ điều kiện").length, 1);
  assert.ok(screen.getByText("Sửa tay · Quản Trị · “Xin phép”"));
});

test("buổi tại chỗ không Zoom (khung 248:805): không có hai mục khoảng Zoom, nguồn là check-in; không có dòng check-in thì 'Vắng · Không check-in'", async (t) => {
  const api = stubApi(() =>
    bang({
      buoi: buoiMau({ da_ket_thuc: true, co_zoom: false, attendance_status: null }),
      hoc_vien: [hocVien({ status: "present", source: "self_checkin", attendance_minutes: null, vao_luc: null, checkin_luc: "2026-11-10T12:27:00.000Z" }), hocVien({ enrollment_id: "12", ho_ten: "Lê Thu Hà", status: null, source: null, attendance_minutes: null, vao_luc: null })],
      tong_hop: { so_hoc_vien: 2, co_mat: 1, muon: 0, vang: 0, co_phep: 0, chua_ro: 1 },
    }),
  );
  t.after(() => { api.restore(); cleanup(); });
  ve();
  await screen.findByText("Trần Minh Khoa");
  assert.ok(screen.getByText(/Buổi học tại chỗ, không có phòng Zoom\./));
  assert.ok(screen.getByText("Check-in lúc 19:27"), "g: check-in có giờ lấy từ checkin_luc theo múi giờ lớp");
  assert.ok(screen.queryByText("Đã chốt") === null && screen.queryByText("Chưa có") === null, "g: buổi tại chỗ không có chip đầu thẻ");
  assert.ok(screen.getByText("Vắng"));
  assert.ok(screen.getByText("Không check-in"));
  assert.ok(screen.getByText("2 học viên · 1 có mặt · 0 muộn · 1 vắng · 0 có phép"));
  assert.ok(screen.queryByText("Chưa ghi") === null);
  assert.ok(screen.queryByText("KHOẢNG ZOOM CHƯA KHỚP") === null);
  assert.ok(screen.queryByText("KHOẢNG ZOOM ĐÃ KHỚP") === null);
  assert.ok(screen.queryByText("Trả về theo Zoom") === null);
});

const NOW_CUNG_NGAY = new Date("2026-11-10T10:00:00.000Z");
const KET_THUC_22H = "2026-11-10T15:00:00.000Z"; // 22:00 giờ Việt Nam

test("buổi chưa kết thúc, học qua Zoom (248:943): chip 'Chưa có', thân CHỈ một câu 'hôm nay', không tóm tắt/danh sách/khoảng/Sửa", async (t) => {
  const api = stubApi(() =>
    bang({
      buoi: buoiMau({ da_ket_thuc: false, ket_thuc_luc: KET_THUC_22H, co_zoom: false, hoc_qua_zoom: true, attendance_status: null }),
      khoang_chua_khop: KHOANG_CHUA_KHOP,
      khoang_da_khop: KHOANG_DA_KHOP,
    }),
  );
  t.after(() => { api.restore(); cleanup(); });
  ve({ now: NOW_CUNG_NGAY });
  await screen.findByText("Buổi chưa kết thúc. Điểm danh có sau 22:00 hôm nay, khi Zoom gửi báo cáo; lúc đó mới gán khoảng hoặc sửa được.");
  assert.ok(screen.getByText("Chưa có"), "chip đầu thẻ");
  const the = screen.getByRole("heading", { name: "Điểm danh" }).closest("section") as HTMLElement;
  assert.equal(within(the).queryAllByRole("button").length, 0);
  assert.equal(within(the).queryAllByRole("list").length, 0);
  assert.equal(within(the).queryAllByRole("checkbox").length, 0);
  assert.ok(screen.queryByText("Trần Minh Khoa") === null, "không có danh sách học viên");
  assert.ok(screen.queryByText(/học viên ·/) === null, "không có dòng tóm tắt");
  assert.ok(screen.queryByText("HỌC VIÊN") === null);
  assert.ok(screen.queryByText("KHOẢNG ZOOM CHƯA KHỚP") === null);
  assert.ok(screen.queryByText("KHOẢNG ZOOM ĐÃ KHỚP") === null);
});

test("buổi chưa kết thúc: khác ngày thì nói ngày của buổi (T6, 30/10; thêm năm khi khác năm); không Zoom thì không nhắc Zoom, không chip", async (t) => {
  let buoi = buoiMau({ da_ket_thuc: false, ket_thuc_luc: "2026-10-30T15:00:00.000Z", hoc_qua_zoom: true, attendance_status: null });
  const api = stubApi(() => bang({ buoi }));
  t.after(() => { api.restore(); cleanup(); });
  ve({ now: new Date("2026-10-28T03:00:00.000Z") });
  await screen.findByText("Buổi chưa kết thúc. Điểm danh có sau 22:00, T6, 30/10, khi Zoom gửi báo cáo; lúc đó mới gán khoảng hoặc sửa được.");
  cleanup();
  buoi = buoiMau({ da_ket_thuc: false, ket_thuc_luc: "2027-01-02T15:00:00.000Z", hoc_qua_zoom: true, attendance_status: null });
  ve({ now: new Date("2026-12-30T03:00:00.000Z") });
  await screen.findByText("Buổi chưa kết thúc. Điểm danh có sau 22:00, T7, 02/01/2027, khi Zoom gửi báo cáo; lúc đó mới gán khoảng hoặc sửa được.");
  cleanup();
  buoi = buoiMau({ da_ket_thuc: false, ket_thuc_luc: KET_THUC_22H, co_zoom: false, hoc_qua_zoom: false, attendance_status: null });
  ve({ now: NOW_CUNG_NGAY });
  await screen.findByText("Buổi chưa kết thúc. Điểm danh có sau 22:00 hôm nay; lúc đó mới sửa được.");
  assert.ok(screen.queryByText("Chưa có") === null, "g: buổi tại chỗ không chip đầu thẻ");
});

test("lớp đông: chỉ hiện bốn học viên đầu, 'Xem cả N học viên' mở hết, 'Thu gọn' gập lại", async (t) => {
  const nhieu = Array.from({ length: 9 }, (_, i) => hocVien({ enrollment_id: String(100 + i), ho_ten: `Học viên ${i + 1}` }));
  const api = stubApi(() => bang({ hoc_vien: nhieu, tong_hop: { so_hoc_vien: 9, co_mat: 9, muon: 0, vang: 0, co_phep: 0, chua_ro: 0 } }));
  t.after(() => { api.restore(); cleanup(); });
  ve();
  await screen.findByText("Học viên 1");
  assert.ok(screen.queryByText("Học viên 5") === null);
  await userEvent.click(screen.getByRole("button", { name: "Xem cả 9 học viên" }));
  assert.ok(screen.getByText("Học viên 9"));
  await userEvent.click(screen.getByRole("button", { name: "Thu gọn" }));
  assert.ok(screen.queryByText("Học viên 5") === null);
});

test("lỗi tải: báo lỗi và có nút Thử lại tải được lại", async (t) => {
  let lan = 0;
  const original = globalThis.fetch;
  globalThis.fetch = (async () => {
    lan += 1;
    if (lan === 1) return new Response(JSON.stringify(loi("INTERNAL")), { status: 500, headers: { "Content-Type": "application/json" } });
    return new Response(JSON.stringify({ success: true, data: bang() }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = original; cleanup(); });
  ve();
  const canhBao = (await screen.findByText("Không tải được điểm danh")).closest("[role=alert]") as HTMLElement;
  assert.ok(within(canhBao).getByText("Kiểm tra kết nối rồi thử lại. Các thẻ khác của buổi vẫn dùng được."));
  const thuLai = within(canhBao).getByRole("button", { name: "Thử lại" });
  assert.equal(screen.getAllByRole("button", { name: "Thử lại" }).length, 1);
  await userEvent.click(thuLai);
  await screen.findByText("Trần Minh Khoa");
});

test("sửa tay (khung 248:302 lưu xong): Lưu luôn bấm được; gửi PUT đúng thân; báo thành công ngay trên thẻ và tải lại", async (t) => {
  let hienTai = bang();
  const api = stubApi(() => hienTai, () => {
    hienTai = bang({ hoc_vien: [hocVien({ status: "excused", source: "manual", sua_tay: { boi: "Quản Trị", ly_do: "Xin phép trước", luc: "2026-11-11T01:00:00.000Z" } }), ...bang().hoc_vien.slice(1)] });
    return { status: 200, body: { success: true, data: { enrollment_id: "11", status: "excused", source: "manual", attendance_status: "final" } } };
  });
  t.after(() => { api.restore(); cleanup(); });
  ve();
  await userEvent.click(await screen.findByRole("button", { name: "Sửa điểm danh của Trần Minh Khoa" }));
  const hop = await screen.findByRole("dialog", { name: "Sửa điểm danh của Trần Minh Khoa?" });
  const luu = within(hop).getByRole("button", { name: "Lưu điểm danh" });
  assert.ok(!(luu as HTMLButtonElement).disabled, "chưa chọn trạng thái vẫn bấm được; thiếu gì thì báo khi bấm");
  await userEvent.click(within(hop).getByRole("radio", { name: "Có phép" }));
  await userEvent.type(within(hop).getByLabelText("Lý do (bắt buộc)"), "  Xin phép trước  ");
  await userEvent.click(luu);
  await screen.findByText("Đã lưu điểm danh của Trần Minh Khoa: Có phép.");
  assert.deepEqual(api.ghi(), [{ url: "/v1/cohort-sessions/501/attendance/11", method: "PUT", body: { status: "excused", ly_do: "Xin phép trước" } }]);
  assert.ok(screen.queryByRole("dialog") === null);
  await screen.findByText("Sửa tay · Quản Trị · “Xin phép trước”");
});

test("sửa tay: 'Trả về theo Zoom' không đòi lý do và gửi { tra_ve_zoom: true }", async (t) => {
  const suaTay = hocVien({ enrollment_id: "12", ho_ten: "Lê Thu Hà", status: "late", source: "manual", sua_tay: { boi: "Quản Trị", ly_do: "Vào muộn có báo", luc: "2026-11-11T01:00:00.000Z" } });
  let pending = false;
  const api = stubApi(
    () => bang({ buoi: buoiMau({ attendance_status: pending ? "pending" : "final" }), hoc_vien: [...bang().hoc_vien.slice(0, 1), suaTay, ...bang().hoc_vien.slice(2)] }),
    () => {
      pending = true;
      return { status: 200, body: { success: true, data: { enrollment_id: "12", status: "unknown", source: "zoom_webhook", attendance_status: "pending" } } };
    },
  );
  t.after(() => { api.restore(); cleanup(); });
  ve();
  await userEvent.click(await screen.findByRole("button", { name: "Sửa điểm danh của Lê Thu Hà" }));
  const hop = await screen.findByRole("dialog");
  assert.ok(within(hop).getByRole("button", { name: "Lưu điểm danh" }), "chưa chọn thì nút chính là Lưu điểm danh");
  await userEvent.click(within(hop).getByRole("radio", { name: "Trả về theo Zoom" }));
  assert.ok(within(hop).queryByLabelText("Lý do (bắt buộc)") === null);
  assert.ok(within(hop).getByText("Buổi sẽ được tính lại; kết quả mới hiện sau khoảng một phút."), "e: dòng phụ khi chọn trả về");
  assert.ok(within(hop).queryByRole("button", { name: "Lưu điểm danh" }) === null);
  await userEvent.click(within(hop).getByRole("button", { name: "Trả về theo Zoom" }));
  await screen.findByText("Vừa trả Lê Thu Hà về theo Zoom. Kết quả mới hiện sau khoảng một phút; trang tự cập nhật.");
  assert.ok(screen.queryByText(/Đã trả điểm danh/) === null, "c: không còn alert success trùng với alert info");
  assert.deepEqual(api.ghi(), [{ url: "/v1/cohort-sessions/501/attendance/12", method: "PUT", body: { tra_ve_zoom: true } }]);
});

test("sửa tay: người đã có chứng nhận chọn trạng thái làm mất điều kiện thì hiện cảnh báo; trạng thái khác thì không", async (t) => {
  const api = stubApi(() => bang({ hoc_vien: [hocVien({ chung_nhan: { da_cap: true, khong_con_du_dieu_kien: false, mat_dieu_kien_neu: ["absent"] } })] }));
  t.after(() => { api.restore(); cleanup(); });
  ve();
  await userEvent.click(await screen.findByRole("button", { name: "Sửa điểm danh của Trần Minh Khoa" }));
  const hop = await screen.findByRole("dialog");
  await userEvent.click(within(hop).getByRole("radio", { name: "Có phép" }));
  assert.ok(within(hop).queryByText("Học viên đã có chứng nhận") === null);
  await userEvent.click(within(hop).getByRole("radio", { name: "Vắng" }));
  assert.ok(within(hop).getByText("Học viên đã có chứng nhận"));
  assert.ok(within(hop).getByText(/Chứng nhận đã cấp vẫn giữ nguyên; thu hồi là việc riêng\./));
});

test("sửa tay: server từ chối thì giữ hộp thoại, giữ lý do đã gõ, hiện lỗi", async (t) => {
  const api = stubApi(() => bang(), () => ({ status: 409, body: loi("SESSION_NOT_ENDED") }));
  t.after(() => { api.restore(); cleanup(); });
  ve();
  await userEvent.click(await screen.findByRole("button", { name: "Sửa điểm danh của Trần Minh Khoa" }));
  const hop = await screen.findByRole("dialog");
  await userEvent.click(within(hop).getByRole("radio", { name: "Vắng" }));
  await userEvent.type(within(hop).getByLabelText("Lý do (bắt buộc)"), "Không vào lớp");
  await userEvent.click(within(hop).getByRole("button", { name: "Lưu điểm danh" }));
  await within(hop).findByText("Buổi chưa kết thúc nên chưa sửa được điểm danh.");
  assert.equal((within(hop).getByLabelText("Lý do (bắt buộc)") as HTMLTextAreaElement).value, "Không vào lớp");
});

for (const [ten, data] of [
  ["status ngoài enum T1", { enrollment_id: "11", status: "present_sai", source: "manual", attendance_status: "final" }],
  ["source ngoài enum T1", { enrollment_id: "11", status: "present", source: "giao_vien", attendance_status: "final" }],
] as const) {
  test(`sửa tay: phản hồi 200 có ${ten} bị coi là lỗi, không báo "Đã lưu"`, async (t) => {
    const api = stubApi(() => bang(), () => ({ status: 200, body: { success: true, data } }));
    t.after(() => { api.restore(); cleanup(); });
    ve();
    await userEvent.click(await screen.findByRole("button", { name: "Sửa điểm danh của Trần Minh Khoa" }));
    const hop = await screen.findByRole("dialog");
    await userEvent.click(within(hop).getByRole("radio", { name: "Vắng" }));
    await userEvent.type(within(hop).getByLabelText("Lý do (bắt buộc)"), "Không vào lớp");
    await userEvent.click(within(hop).getByRole("button", { name: "Lưu điểm danh" }));
    await within(hop).findByText("Chưa lưu được. Thử lại.");
    assert.ok(screen.queryByText(/Đã lưu điểm danh/) === null);
  });
}

test("sửa tay: phản hồi trả về theo Zoom (status unknown, source zoom_webhook) đúng enum T1 vẫn được nhận", async (t) => {
  const api = stubApi(() => bang(), () => ({ status: 200, body: { success: true, data: { enrollment_id: "11", status: "unknown", source: "zoom_webhook", attendance_status: "pending" } } }));
  t.after(() => { api.restore(); cleanup(); });
  ve();
  await userEvent.click(await screen.findByRole("button", { name: "Sửa điểm danh của Trần Minh Khoa" }));
  const hop = await screen.findByRole("dialog");
  await userEvent.click(within(hop).getByRole("radio", { name: "Vắng" }));
  await userEvent.type(within(hop).getByLabelText("Lý do (bắt buộc)"), "Không vào lớp");
  await userEvent.click(within(hop).getByRole("button", { name: "Lưu điểm danh" }));
  await waitFor(() => assert.ok(screen.queryByRole("dialog") === null));
  assert.ok(screen.getByText(/Đã lưu điểm danh/));
});

test("focus: hộp thoại sửa nhận focus khi mở, Escape đóng và trả focus về đúng nút Sửa đã mở", async (t) => {
  const api = stubApi(() => bang());
  t.after(() => { api.restore(); cleanup(); });
  ve();
  const nut = await screen.findByRole("button", { name: "Sửa điểm danh của Lê Thu Hà" });
  await userEvent.click(nut);
  const hop = await screen.findByRole("dialog");
  await waitFor(() => assert.ok(hop.contains(document.activeElement)), { timeout: 2000 });
  await userEvent.keyboard("{Escape}");
  await waitFor(() => assert.ok(screen.queryByRole("dialog") === null));
  assert.ok(document.activeElement === nut, "focus phải về nút đã mở hộp thoại");
});

const KHOANG_CHUA_KHOP = [
  { id: "901", display_name: "iPhone của Khoa", join_at: "2026-11-10T12:24:00.000Z", leave_at: "2026-11-10T13:10:00.000Z" },
  { id: "902", display_name: "iPhone của Khoa", join_at: "2026-11-10T13:20:00.000Z", leave_at: null },
];

test("gán khoảng Zoom: nút chỉ bật khi có khoảng được chọn, đếm số khoảng, gửi POST đúng thân, báo thành công", async (t) => {
  let hienTai = bang({ khoang_chua_khop: KHOANG_CHUA_KHOP });
  const api = stubApi(() => hienTai, () => {
    hienTai = bang({ buoi: buoiMau({ da_ket_thuc: true, co_zoom: true, attendance_status: "pending" }), khoang_chua_khop: [] });
    return { status: 200, body: { success: true, data: { attendance_status: "pending" } } };
  });
  t.after(() => { api.restore(); cleanup(); });
  ve();
  const nutGan = await screen.findByRole("button", { name: "Gán cho học viên" });
  assert.ok((nutGan as HTMLButtonElement).disabled);
  assert.ok(nutGan.classList.contains("bg-surface-disabled") && !nutGan.classList.contains("bg-primary"), "g: chưa chọn khoảng nào là nút tắt (nền surface-disabled), không mờ");
  await userEvent.click(screen.getByRole("checkbox", { name: /iPhone của Khoa 19:24 – 20:10/ }));
  await userEvent.click(screen.getByRole("checkbox", { name: /iPhone của Khoa 20:20 – chưa ra/ }));
  const nutGan2 = screen.getByRole("button", { name: "Gán 2 khoảng cho học viên" });
  assert.ok(nutGan2.classList.contains("bg-primary"), "g: đã chọn là nút primary");
  for (const cls of ["min-h-[var(--hnca-control-lg)]", "w-full", "sm:w-auto"]) assert.ok(nutGan2.classList.contains(cls), `g: nút Gán thiếu ${cls}`);
  await userEvent.click(nutGan2);
  const hop = await screen.findByRole("dialog", { name: "Gán 2 khoảng Zoom cho học viên?" });
  assert.ok(within(hop).getByText("Sau khi gán, buổi được tính lại; kết quả mới hiện sau khoảng một phút."));
  assert.ok(within(hop).getByText("Chỉ có học viên đang học hoặc đã học xong của lớp CB-K02."));
  const xacNhan = within(hop).getByRole("button", { name: "Gán cho học viên" });
  assert.ok((xacNhan as HTMLButtonElement).disabled, "chưa chọn học viên thì khoá");
  await userEvent.click(within(hop).getByLabelText("Học viên của lớp"));
  await userEvent.click(await screen.findByRole("option", { name: "Trần Minh Khoa" }));
  await userEvent.click(xacNhan);
  await screen.findByText("Vừa gán 2 khoảng cho Trần Minh Khoa. Kết quả mới hiện sau khoảng một phút; trang tự cập nhật.");
  assert.ok(screen.queryByText(/Đã gán/) === null, "c: không còn alert success trùng với alert info");
  assert.deepEqual(api.ghi(), [
    { url: "/v1/cohort-sessions/501/zoom-intervals/assign", method: "POST", body: { interval_ids: ["901", "902"], enrollment_id: "11" } },
  ]);
  await screen.findByText("Đang tính lại điểm danh");
  assert.ok(screen.getByText("3 học viên · kết quả bên dưới là lần tính trước"), "c: tóm tắt khi đang tính lại");
  assert.ok(screen.getByText("Theo Zoom · đang tính lại"), "c: dòng của người vừa gán");
  assert.equal(screen.getAllByText("Theo Zoom · đang tính lại").length, 1, "c: các dòng khác giữ nguyên");
});

test("gán khoảng Zoom: KHOANG_DA_DOI (249:728) — alert nằm TRÊN danh sách, danh sách và tiêu đề giữ nguyên, dropdown khoá, nút 'Chọn lại khoảng'", async (t) => {
  let hienTai = bang({ khoang_chua_khop: KHOANG_CHUA_KHOP });
  const api = stubApi(() => hienTai, () => {
    hienTai = bang({ khoang_chua_khop: [KHOANG_CHUA_KHOP[1]!] });
    return { status: 409, body: loi("KHOANG_DA_DOI") };
  });
  t.after(() => { api.restore(); cleanup(); });
  ve();
  await userEvent.click(await screen.findByRole("checkbox", { name: /19:24/ }));
  await userEvent.click(screen.getByRole("checkbox", { name: /20:20/ }));
  await userEvent.click(screen.getByRole("button", { name: "Gán 2 khoảng cho học viên" }));
  const hop = await screen.findByRole("dialog", { name: "Gán 2 khoảng Zoom cho học viên?" });
  assert.ok(!hop.querySelector("[class*='pb-[296px]']") && !hop.innerHTML.includes("296px"), "f: không còn đệm 296px");
  await userEvent.click(within(hop).getByLabelText("Học viên của lớp"));
  await userEvent.click(await screen.findByRole("option", { name: "Lê Thu Hà" }));
  await userEvent.click(within(hop).getByRole("button", { name: "Gán cho học viên" }));
  const canhBao = (await within(hop).findByText("Khoảng Zoom đã thay đổi")).closest("[role=alert]") as HTMLElement;
  assert.ok(
    within(canhBao).getByText(
      "Một khoảng vừa được gán hoặc tính lại trước khi lưu, nên chưa có gì thay đổi. Danh sách đã tải lại; hãy chọn lại khoảng cần gán.",
    ),
  );
  const getsTruoc = api.calls.filter((c) => c.method === "GET").length;
  assert.ok(getsTruoc >= 2, "phải tải lại danh sách sau khi bị từ chối");
  const danhSach = within(hop).getAllByText(/iPhone của Khoa · /);
  assert.equal(danhSach.length, 2, "danh sách khoảng đã chọn lúc mở vẫn hiện đủ hai khoảng dù bảng đã tải lại");
  assert.ok(canhBao.compareDocumentPosition(danhSach[0]!) & Node.DOCUMENT_POSITION_FOLLOWING, "alert nằm trên danh sách");
  assert.ok(hop.getAttribute("aria-labelledby") !== null);
  assert.ok(within(hop).getByRole("heading", { name: "Gán 2 khoảng Zoom cho học viên?" }), "tiêu đề giữ số khoảng lúc mở");
  assert.ok((within(hop).getByLabelText("Học viên của lớp") as HTMLButtonElement).disabled, "dropdown khoá tới khi chọn lại khoảng");
  await userEvent.click(within(hop).getByRole("button", { name: "Chọn lại khoảng" }));
  assert.ok(screen.queryByRole("dialog") === null);
  assert.ok((screen.getByRole("button", { name: "Gán cho học viên" }) as HTMLButtonElement).disabled, "lựa chọn cũ đã được bỏ");
});

test("gán khoảng Zoom: danh sách học viên vẽ qua portal (không nằm trong hộp cuộn), không đệm thêm chiều cao", async (t) => {
  const api = stubApi(() => bang({ khoang_chua_khop: KHOANG_CHUA_KHOP }));
  t.after(() => { api.restore(); cleanup(); });
  ve();
  await userEvent.click(await screen.findByRole("checkbox", { name: /19:24/ }));
  await userEvent.click(screen.getByRole("button", { name: "Gán 1 khoảng cho học viên" }));
  const hop = await screen.findByRole("dialog");
  await userEvent.click(within(hop).getByLabelText("Học viên của lớp"));
  const danhSach = await screen.findByRole("listbox");
  assert.ok(!hop.contains(danhSach), "listbox nằm ngoài hộp thoại, không bị overflow của hộp cắt");
  assert.equal(danhSach.parentElement, document.body);
  assert.ok(danhSach.className.includes("z-[var(--z-modal)]"));
  assert.ok(!hop.innerHTML.includes("296px"));
  assert.ok(within(danhSach).getByRole("option", { name: "Lê Thu Hà" }));
});

const KHOANG_DA_KHOP = [
  { id: "801", display_name: "Khoa iPad", join_at: "2026-11-10T12:24:00.000Z", leave_at: "2026-11-10T13:10:00.000Z", enrollment_id: "11", ho_ten: "Trần Minh Khoa", gan_tay: { boi: "Quản Trị" } },
  { id: "802", display_name: "Hà", join_at: "2026-11-10T12:40:00.000Z", leave_at: "2026-11-10T14:00:00.000Z", enrollment_id: "12", ho_ten: "Lê Thu Hà", gan_tay: null },
];

test("khoảng đã khớp: chỉ khoảng gán tay có 'Bỏ gán' (khoảng khớp bằng đăng ký thì không)", async (t) => {
  const api = stubApi(() => bang({ khoang_da_khop: KHOANG_DA_KHOP }));
  t.after(() => { api.restore(); cleanup(); });
  ve();
  await screen.findByText("KHOẢNG ZOOM ĐÃ KHỚP");
  assert.ok(screen.getByText(/gán tay bởi Quản Trị/));
  assert.ok(screen.getByText(/khớp qua link đăng ký/));
  assert.equal(screen.getAllByRole("button", { name: /^Bỏ gán/ }).length, 1);
});

test("bỏ gán (khung 245:1936): hộp thoại xác nhận nêu khoảng + học viên + hệ quả; 'Giữ lại' không gửi gì; 'Bỏ gán' gửi POST đúng thân rồi báo thành công", async (t) => {
  let hienTai = bang({ khoang_da_khop: KHOANG_DA_KHOP });
  const api = stubApi(() => hienTai, () => {
    hienTai = bang({ buoi: buoiMau({ da_ket_thuc: true, co_zoom: true, attendance_status: "pending" }) });
    return { status: 200, body: { success: true, data: { attendance_status: "pending" } } };
  });
  t.after(() => { api.restore(); cleanup(); });
  ve();
  const nut = await screen.findByRole("button", { name: "Bỏ gán khoảng của Trần Minh Khoa" });
  await userEvent.click(nut);
  const hop = await screen.findByRole("dialog", { name: "Bỏ gán khoảng Zoom này?" });
  assert.ok(
    within(hop).getByText(
      "Khoảng “Khoa iPad · 19:24 – 20:10” sẽ không còn tính cho Trần Minh Khoa. Buổi được tính lại sau khoảng một phút; trạng thái của học viên có thể đổi thành Vắng.",
    ),
  );
  assert.equal(api.ghi().length, 0, "mở hộp thoại chưa gửi gì");
  await userEvent.click(within(hop).getByRole("button", { name: "Giữ lại" }));
  assert.ok(screen.queryByRole("dialog") === null);
  assert.equal(api.ghi().length, 0, "Giữ lại không gửi gì");
  await userEvent.click(screen.getByRole("button", { name: "Bỏ gán khoảng của Trần Minh Khoa" }));
  const hop2 = await screen.findByRole("dialog", { name: "Bỏ gán khoảng Zoom này?" });
  await userEvent.click(within(hop2).getByRole("button", { name: "Bỏ gán" }));
  await screen.findByText("Vừa bỏ gán khoảng của Trần Minh Khoa. Kết quả mới hiện sau khoảng một phút; trang tự cập nhật.");
  assert.ok(screen.queryByText(/Đã bỏ gán/) === null, "c: không còn alert success trùng với alert info");
  assert.deepEqual(api.ghi(), [{ url: "/v1/cohort-sessions/501/zoom-intervals/unassign", method: "POST", body: { interval_ids: ["801"] } }]);
  assert.ok(screen.queryByRole("dialog") === null);
});

test("bỏ gán: nút xác nhận là nút nguy hiểm; đang gửi thì loading và khoá cả hai nút, Escape không đóng", async (t) => {
  const api = stubApi(() => bang({ khoang_da_khop: KHOANG_DA_KHOP }), TREO);
  t.after(() => { api.restore(); cleanup(); });
  ve();
  await userEvent.click(await screen.findByRole("button", { name: "Bỏ gán khoảng của Trần Minh Khoa" }));
  const hop = await screen.findByRole("dialog");
  const xacNhan = within(hop).getByRole("button", { name: "Bỏ gán" });
  assert.match(xacNhan.className, /bg-destructive/, "thao tác phá huỷ dùng màu danger");
  await userEvent.click(xacNhan);
  await waitFor(() => assert.ok((within(hop).getByRole("button", { name: /Đang bỏ gán/ }) as HTMLButtonElement).disabled));
  assert.ok((within(hop).getByRole("button", { name: "Giữ lại" }) as HTMLButtonElement).disabled);
  await userEvent.keyboard("{Escape}");
  assert.ok(screen.queryByRole("dialog") !== null, "đang gửi thì Escape không đóng hộp thoại");
});

test("bỏ gán: server từ chối thì giữ hộp thoại và báo lỗi, không báo thành công", async (t) => {
  const api = stubApi(() => bang({ khoang_da_khop: KHOANG_DA_KHOP }), () => ({ status: 409, body: loi("KHOANG_KHONG_BO_GAN_DUOC") }));
  t.after(() => { api.restore(); cleanup(); });
  ve();
  await userEvent.click(await screen.findByRole("button", { name: "Bỏ gán khoảng của Trần Minh Khoa" }));
  const hop = await screen.findByRole("dialog");
  await userEvent.click(within(hop).getByRole("button", { name: "Bỏ gán" }));
  await within(hop).findByText("Chưa bỏ gán được khoảng Zoom. Thử lại.");
  assert.ok(screen.queryByText(/Đã bỏ gán/) === null);
});

test("đang tải (khung 248:1012): tiêu đề thẻ + khối skeleton aria-busy, chưa có danh sách", async (t) => {
  const original = globalThis.fetch;
  globalThis.fetch = (() => new Promise<Response>(() => {})) as typeof fetch;
  t.after(() => { globalThis.fetch = original; cleanup(); });
  ve();
  assert.ok(screen.getByRole("heading", { name: "Điểm danh" }));
  const dangTai = screen.getByText("Đang tải điểm danh…").parentElement as HTMLElement;
  assert.equal(dangTai.getAttribute("aria-busy"), "true");
  assert.ok(screen.queryByText("HỌC VIÊN") === null);
});

test("không còn khoảng chưa khớp (khung 248:668): chỉ còn câu giải thích, không có nút Gán, mục đã khớp vẫn hiện", async (t) => {
  const api = stubApi(() => bang({ khoang_chua_khop: [], khoang_da_khop: KHOANG_DA_KHOP }));
  t.after(() => { api.restore(); cleanup(); });
  ve();
  await screen.findByText("Không còn khoảng Zoom nào chưa khớp. Mọi người vào Zoom đều đã tính cho một học viên.");
  assert.ok(screen.queryByRole("button", { name: /^Gán/ }) === null);
  assert.ok(screen.queryByText(/Người vào Zoom bằng tên khác/) === null);
  assert.ok(screen.getByText("KHOẢNG ZOOM ĐÃ KHỚP"));
});

test("lý do để trống (khung 249:836): bấm Lưu thì báo lỗi dưới ô Textarea, không gửi gì; gõ lý do thì lỗi tan", async (t) => {
  const api = stubApi(() => bang());
  t.after(() => { api.restore(); cleanup(); });
  ve();
  await userEvent.click(await screen.findByRole("button", { name: "Sửa điểm danh của Phạm Quốc Bảo" }));
  const hop = await screen.findByRole("dialog");
  assert.ok(within(hop).getByText("Hiện tại: Vắng, theo Zoom. Điểm danh sửa tay giữ nguyên khi buổi được tính lại."));
  await userEvent.click(within(hop).getByRole("radio", { name: "Có mặt" }));
  await userEvent.click(within(hop).getByRole("button", { name: "Lưu điểm danh" }));
  const o = within(hop).getByLabelText("Lý do (bắt buộc)");
  assert.ok(within(hop).getByText("Cần ghi lý do để sửa điểm danh."));
  assert.equal(o.getAttribute("aria-invalid"), "true");
  assert.ok((o.getAttribute("aria-describedby") ?? "").length > 0, "lỗi phải nối vào ô qua aria-describedby");
  assert.equal(api.ghi().length, 0, "lý do trống thì không gửi gì");
  assert.ok(screen.queryByRole("dialog") !== null);
  await userEvent.type(o, "Có vào lớp");
  assert.ok(within(hop).queryByText("Cần ghi lý do để sửa điểm danh.") === null);
});

test("đang gửi (khung 249:1137): nút Lưu loading 'Đang lưu…', khoá cả 'Để sau' lẫn các ô, Escape không đóng", async (t) => {
  const api = stubApi(() => bang(), TREO);
  t.after(() => { api.restore(); cleanup(); });
  ve();
  await userEvent.click(await screen.findByRole("button", { name: "Sửa điểm danh của Phạm Quốc Bảo" }));
  const hop = await screen.findByRole("dialog");
  await userEvent.click(within(hop).getByRole("radio", { name: "Có mặt" }));
  await userEvent.type(within(hop).getByLabelText("Lý do (bắt buộc)"), "Học viên vào bằng máy người nhà");
  await userEvent.click(within(hop).getByRole("button", { name: "Lưu điểm danh" }));
  const dangLuu = await within(hop).findByRole("button", { name: /Đang lưu/ });
  assert.ok((dangLuu as HTMLButtonElement).disabled);
  assert.equal(dangLuu.getAttribute("aria-busy"), "true");
  assert.ok((within(hop).getByRole("button", { name: "Để sau" }) as HTMLButtonElement).disabled);
  assert.ok((within(hop).getByLabelText("Lý do (bắt buộc)") as HTMLTextAreaElement).disabled);
  assert.ok((within(hop).getByRole("radio", { name: "Vắng" }) as HTMLInputElement).disabled);
  await userEvent.keyboard("{Escape}");
  assert.ok(screen.queryByRole("dialog") !== null, "đang gửi thì Escape không đóng hộp thoại");
});

test("lựa chọn Zoom cuối hộp sửa có ở MỌI dòng của buổi Zoom: sửa tay hoặc Có phép từ Zoom ⇒ 'Trả về theo Zoom'; thuần Zoom hoặc chưa có dòng ⇒ 'Tính lại theo Zoom'", async (t) => {
  const api = stubApi(() =>
    bang({
      hoc_vien: [
        hocVien({ enrollment_id: "21", ho_ten: "Thuần Zoom", status: "present", source: "zoom_webhook" }),
        hocVien({ enrollment_id: "22", ho_ten: "Sửa Tay", status: "absent", source: "manual", sua_tay: { boi: "Quản Trị", ly_do: "x", luc: "2026-11-11T01:00:00.000Z" } }),
        hocVien({ enrollment_id: "23", ho_ten: "Phép Từ Zoom", status: "excused", source: "zoom_webhook" }),
        hocVien({ enrollment_id: "24", ho_ten: "Chưa Có Dòng", status: null, source: null, attendance_minutes: null, vao_luc: null }),
      ],
    }),
  );
  t.after(() => { api.restore(); cleanup(); });
  ve();
  const mo = async (ten: string) => {
    await userEvent.click(await screen.findByRole("button", { name: `Sửa điểm danh của ${ten}` }));
    const hop = await screen.findByRole("dialog");
    const traVe = within(hop).queryByRole("radio", { name: "Trả về theo Zoom" }) !== null;
    const tinhLai = within(hop).queryByRole("radio", { name: "Tính lại theo Zoom" }) !== null;
    const cauDuoi = tinhLai ? within(hop).queryByText("Hệ thống lấy lại số liệu Zoom và tính lại cả buổi.") !== null : within(hop).queryByText("Bỏ sửa tay; hệ thống tính lại từ dữ liệu Zoom.") !== null;
    await userEvent.click(within(hop).getByRole("button", { name: "Để sau" }));
    await waitFor(() => assert.ok(screen.queryByRole("dialog") === null));
    return { traVe, tinhLai, cauDuoi };
  };
  assert.deepEqual(await mo("Thuần Zoom"), { traVe: false, tinhLai: true, cauDuoi: true });
  assert.deepEqual(await mo("Sửa Tay"), { traVe: true, tinhLai: false, cauDuoi: true });
  assert.deepEqual(await mo("Phép Từ Zoom"), { traVe: true, tinhLai: false, cauDuoi: true });
  assert.deepEqual(await mo("Chưa Có Dòng"), { traVe: false, tinhLai: true, cauDuoi: true });
});

test("buổi tại chỗ (không Zoom): hộp sửa không có lựa chọn Zoom nào, kể cả dòng đã có check-in", async (t) => {
  const api = stubApi(() =>
    bang({
      buoi: buoiMau({ co_zoom: false, hoc_qua_zoom: false, attendance_status: null }),
      hoc_vien: [hocVien({ enrollment_id: "31", ho_ten: "Tại Chỗ", status: "present", source: "self_checkin", checkin_luc: "2026-11-10T12:27:00.000Z", vao_luc: null })],
    }),
  );
  t.after(() => { api.restore(); cleanup(); });
  ve();
  await userEvent.click(await screen.findByRole("button", { name: "Sửa điểm danh của Tại Chỗ" }));
  const hop = await screen.findByRole("dialog");
  assert.ok(within(hop).queryByRole("radio", { name: /theo Zoom/ }) === null);
});

test("tính lại theo Zoom (dòng đang theo Zoom): gửi { tra_ve_zoom: true }, không đòi lý do, nút xác nhận 'Tính lại theo Zoom', rồi alert 'Đang tính lại' có câu 'Vừa đưa buổi về tính lại theo Zoom'", async (t) => {
  let pending = false;
  const api = stubApi(
    () => bang({ buoi: buoiMau({ attendance_status: pending ? "pending" : "final" }) }),
    () => {
      pending = true;
      return { status: 200, body: { success: true, data: { enrollment_id: "13", status: "absent", source: "zoom_webhook", attendance_status: "pending" } } };
    },
  );
  t.after(() => { api.restore(); cleanup(); });
  ve();
  await userEvent.click(await screen.findByRole("button", { name: "Sửa điểm danh của Phạm Quốc Bảo" }));
  const hop = await screen.findByRole("dialog");
  assert.ok(within(hop).getByRole("button", { name: "Lưu điểm danh" }), "chưa chọn thì nút chính là Lưu điểm danh");
  await userEvent.click(within(hop).getByRole("radio", { name: "Tính lại theo Zoom" }));
  assert.ok(within(hop).queryByLabelText("Lý do (bắt buộc)") === null);
  assert.ok(within(hop).getByText("Buổi sẽ được tính lại; kết quả mới hiện sau khoảng một phút."));
  assert.ok(within(hop).queryByRole("button", { name: "Lưu điểm danh" }) === null);
  await userEvent.click(within(hop).getByRole("button", { name: "Tính lại theo Zoom" }));
  await screen.findByText("Vừa đưa buổi về tính lại theo Zoom. Kết quả mới hiện sau khoảng một phút; trang tự cập nhật.");
  assert.deepEqual(api.ghi(), [{ url: "/v1/cohort-sessions/501/attendance/13", method: "PUT", body: { tra_ve_zoom: true } }]);
  assert.ok(screen.queryByRole("dialog") === null);
  await screen.findByText("Theo Zoom · đang tính lại");
});

test("tính lại cho học viên chưa có dòng: API trả status/source null vẫn là thành công (không báo 'Chưa lưu được')", async (t) => {
  let pending = false;
  const api = stubApi(
    () =>
      bang({
        buoi: buoiMau({ attendance_status: pending ? "pending" : "final" }),
        hoc_vien: [hocVien({ enrollment_id: "24", ho_ten: "Chưa Có Dòng", status: null, source: null, attendance_minutes: null, vao_luc: null })],
      }),
    () => {
      pending = true;
      return { status: 200, body: { success: true, data: { enrollment_id: "24", status: null, source: null, attendance_status: "pending" } } };
    },
  );
  t.after(() => { api.restore(); cleanup(); });
  ve();
  await userEvent.click(await screen.findByRole("button", { name: "Sửa điểm danh của Chưa Có Dòng" }));
  const hop = await screen.findByRole("dialog");
  await userEvent.click(within(hop).getByRole("radio", { name: "Tính lại theo Zoom" }));
  await userEvent.click(within(hop).getByRole("button", { name: "Tính lại theo Zoom" }));
  await screen.findByText(/Vừa đưa buổi về tính lại theo Zoom\./);
  assert.ok(screen.queryByText("Chưa lưu được. Thử lại.") === null);
  assert.deepEqual(api.ghi(), [{ url: "/v1/cohort-sessions/501/attendance/24", method: "PUT", body: { tra_ve_zoom: true } }]);
});

test("buổi đã huỷ (267:4198): thẻ Điểm danh chỉ có tiêu đề và một câu, không chip, không tóm tắt/danh sách/nút Sửa, KHÔNG gọi API điểm danh", async (t) => {
  const api = stubApi(() => bang());
  t.after(() => { api.restore(); cleanup(); });
  ve({ huy: true });
  const the = screen.getByRole("region", { name: "Điểm danh" });
  assert.equal(the.textContent, "Điểm danhBuổi đã huỷ nên không có điểm danh.");
  assert.equal(screen.queryAllByRole("button").length, 0);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(api.calls, [], "không một lời gọi mạng nào");
});

test("bỏ gán: KHOANG_DA_DOI báo 'Khoảng Zoom đã thay đổi' trong hộp thoại, tải lại danh sách, chỉ còn nút Đóng", async (t) => {
  const api = stubApi(() => bang({ khoang_da_khop: KHOANG_DA_KHOP }), () => ({ status: 409, body: loi("KHOANG_DA_DOI") }));
  t.after(() => { api.restore(); cleanup(); });
  ve();
  await userEvent.click(await screen.findByRole("button", { name: "Bỏ gán khoảng của Trần Minh Khoa" }));
  const hop = await screen.findByRole("dialog");
  await userEvent.click(within(hop).getByRole("button", { name: "Bỏ gán" }));
  await within(hop).findByText("Khoảng Zoom đã thay đổi");
  assert.ok(api.calls.filter((c) => c.method === "GET").length >= 2, "phải tải lại danh sách sau khi bị từ chối");
  assert.ok(within(hop).queryByRole("button", { name: "Bỏ gán" }) === null, "không mời bấm lại lệnh cũ");
  await userEvent.click(within(hop).getByRole("button", { name: "Đóng" }));
  assert.ok(screen.queryByRole("dialog") === null);
  assert.ok(screen.queryByText(/Đã bỏ gán/) === null);
});

test("phản hồi ghi sai hình (200 nhưng không phải kết quả T1) bị coi là lỗi, không báo thành công", async (t) => {
  const api = stubApi(() => bang({ khoang_chua_khop: KHOANG_CHUA_KHOP }), () => ({ status: 200, body: { success: true, data: {} } }));
  t.after(() => { api.restore(); cleanup(); });
  ve();
  await userEvent.click(await screen.findByRole("checkbox", { name: /19:24/ }));
  await userEvent.click(screen.getByRole("button", { name: "Gán 1 khoảng cho học viên" }));
  const hop = await screen.findByRole("dialog");
  await userEvent.click(within(hop).getByLabelText("Học viên của lớp"));
  await userEvent.click(await screen.findByRole("option", { name: "Lê Thu Hà" }));
  await userEvent.click(within(hop).getByRole("button", { name: "Gán cho học viên" }));
  await within(hop).findByText("Chưa gán được. Thử lại.");
  assert.ok(screen.queryByText(/Đã gán/) === null);
});

// ---------------------------------------------------------------------------------------------------------------------
// `.ai/DC-khop-figma-diem-danh.md` T3 mục c, e, g
// ---------------------------------------------------------------------------------------------------------------------

const BOARD_PENDING = (over: Partial<DiemDanhBoard> = {}) => bang({ buoi: buoiMau({ attendance_status: "pending" }), ...over });

test("c (248:74): thứ tự trong thẻ là tóm tắt → alert → mục HỌC VIÊN, cho cả alert đang tính lại lẫn cảnh báo chứng nhận (248:488)", async (t) => {
  const api = stubApi(() =>
    BOARD_PENDING({ hoc_vien: [hocVien({ chung_nhan: CHUNG_NHAN_MAT }), ...bang().hoc_vien.slice(1)] }),
  );
  t.after(() => { api.restore(); cleanup(); });
  ve();
  const tomTat = await screen.findByText("3 học viên · kết quả bên dưới là lần tính trước");
  const info = screen.getByText("Đang tính lại điểm danh").closest("[role=status]") as HTMLElement;
  const chungNhan = screen.getByText("1 học viên đã có chứng nhận nay không đủ điều kiện").closest("[role=status]") as HTMLElement;
  const muc = screen.getByText("HỌC VIÊN");
  const truoc = (a: Node, b: Node): boolean => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  assert.ok(truoc(tomTat, info), "tóm tắt đứng trước alert");
  assert.ok(truoc(info, chungNhan) && truoc(chungNhan, muc), "alert đứng trước mục HỌC VIÊN");
  assert.ok(screen.queryByText(/có mặt/) === null, "đang tính lại thì không nêu số có mặt/muộn/vắng của lần cũ");
});

test("c: không nhớ thao tác (tải lại trang, buổi đang pending sẵn) thì alert info chỉ có câu 'Kết quả mới hiện…', dòng học viên giữ nguyên", async (t) => {
  const api = stubApi(() => BOARD_PENDING());
  t.after(() => { api.restore(); cleanup(); });
  ve();
  const info = (await screen.findByText("Đang tính lại điểm danh")).closest("[role=status]") as HTMLElement;
  assert.equal(within(info).getByText("Kết quả mới hiện sau khoảng một phút; trang tự cập nhật.").textContent, "Kết quả mới hiện sau khoảng một phút; trang tự cập nhật.");
  assert.ok(screen.queryByText("Theo Zoom · đang tính lại") === null);
  assert.ok(screen.getByText("Theo Zoom · 1 giờ 58 phút"));
});

test("c: hết pending thì xoá thao tác đã nhớ — lần pending sau (do việc khác) không mang ngữ cảnh gán cũ", async (t) => {
  let trangThai: "final" | "pending" = "final";
  let conKhoang = true;
  const api = stubApi(
    () => bang({ buoi: buoiMau({ attendance_status: trangThai }), khoang_chua_khop: conKhoang ? KHOANG_CHUA_KHOP : [] }),
    (goi) => {
      if (goi.method === "POST") {
        trangThai = "pending";
        conKhoang = false;
        return { status: 200, body: { success: true, data: { attendance_status: "pending" } } };
      }
      trangThai = "pending"; // lệnh ghi thứ hai (sửa tay) cũng làm bảng tải lại ở trạng thái pending trong test này
      return { status: 200, body: { success: true, data: { enrollment_id: "12", status: "excused", source: "manual", attendance_status: "pending" } } };
    },
  );
  t.after(() => { api.restore(); cleanup(); });
  ve({ nhipTaiLaiMs: 30 });
  await userEvent.click(await screen.findByRole("checkbox", { name: /19:24/ }));
  await userEvent.click(screen.getByRole("button", { name: "Gán 1 khoảng cho học viên" }));
  const hopGan = await screen.findByRole("dialog");
  await userEvent.click(within(hopGan).getByLabelText("Học viên của lớp"));
  await userEvent.click(await screen.findByRole("option", { name: "Trần Minh Khoa" }));
  await userEvent.click(within(hopGan).getByRole("button", { name: "Gán cho học viên" }));
  await screen.findByText("Vừa gán 1 khoảng cho Trần Minh Khoa. Kết quả mới hiện sau khoảng một phút; trang tự cập nhật.");
  // Worker tính xong: pending → final. Thông báo và chữ "đang tính lại" ở dòng phải biến mất.
  trangThai = "final";
  await waitFor(() => assert.ok(screen.queryByText("Đang tính lại điểm danh") === null));
  assert.ok(screen.queryByText("Theo Zoom · đang tính lại") === null);
  // Một việc khác làm buổi tính lại lần nữa: alert hiện lại nhưng KHÔNG còn nhớ lần gán cũ.
  await userEvent.click(screen.getByRole("button", { name: "Sửa điểm danh của Lê Thu Hà" }));
  const hopSua = await screen.findByRole("dialog");
  await userEvent.click(within(hopSua).getByRole("radio", { name: "Có phép" }));
  await userEvent.type(within(hopSua).getByLabelText("Lý do (bắt buộc)"), "Xin phép");
  await userEvent.click(within(hopSua).getByRole("button", { name: "Lưu điểm danh" }));
  await screen.findByText("Đang tính lại điểm danh");
  assert.ok(screen.queryByText(/Vừa gán/) === null, "ngữ cảnh gán cũ đã bị xoá");
  assert.ok(screen.queryByText("Theo Zoom · đang tính lại") === null);
});

test("e: bấm Lưu khi chưa chọn trạng thái — báo 'Chọn trạng thái mới.' dưới nhóm lựa chọn và focus về lựa chọn đầu; thiếu cả lý do thì hiện cả hai lỗi", async (t) => {
  const api = stubApi(() => bang());
  t.after(() => { api.restore(); cleanup(); });
  ve();
  await userEvent.click(await screen.findByRole("button", { name: "Sửa điểm danh của Trần Minh Khoa" }));
  const hop = await screen.findByRole("dialog");
  const luu = within(hop).getByRole("button", { name: "Lưu điểm danh" });
  assert.ok(!(luu as HTMLButtonElement).disabled);
  await userEvent.click(luu);
  const loiChon = within(hop).getByText("Chọn trạng thái mới.");
  assert.ok(loiChon.closest("fieldset"), "lỗi nằm trong nhóm lựa chọn");
  assert.ok(within(hop).getByText("Cần ghi lý do để sửa điểm danh."), "thiếu cả hai thì hiện cả hai");
  assert.ok(document.activeElement === within(hop).getByRole("radio", { name: "Có mặt" }), "focus về lựa chọn đầu tiên");
  assert.equal(api.ghi().length, 0, "không gửi gì");
  await userEvent.click(within(hop).getByRole("radio", { name: "Muộn" }));
  assert.ok(within(hop).queryByText("Chọn trạng thái mới.") === null, "chọn rồi thì lỗi tan");
  assert.ok(within(hop).getByText("Cần ghi lý do để sửa điểm danh."), "lỗi lý do còn tới khi gõ");
});

test("e: chọn rồi nhưng thiếu lý do — chỉ lỗi lý do, focus về ô lý do", async (t) => {
  const api = stubApi(() => bang());
  t.after(() => { api.restore(); cleanup(); });
  ve();
  await userEvent.click(await screen.findByRole("button", { name: "Sửa điểm danh của Trần Minh Khoa" }));
  const hop = await screen.findByRole("dialog");
  await userEvent.click(within(hop).getByRole("radio", { name: "Vắng" }));
  await userEvent.click(within(hop).getByRole("button", { name: "Lưu điểm danh" }));
  assert.ok(within(hop).queryByText("Chọn trạng thái mới.") === null);
  assert.ok(document.activeElement === within(hop).getByLabelText("Lý do (bắt buộc)"));
});

test("e (247:1922, 245:2125): mô tả dòng sửa tay là 'Hiện tại: …, sửa tay bởi …', dòng Zoom giữ mô tả cũ; nhãn 'Trạng thái mới' nhạt; gợi ý 'Bỏ sửa tay' thẳng mép trái", async (t) => {
  const api = stubApi(() =>
    bang({
      hoc_vien: [
        hocVien({ enrollment_id: "12", ho_ten: "Lê Thu Hà", status: "excused", source: "manual", sua_tay: { boi: "Lê Thị Quản Trị", ly_do: "Xin nghỉ ốm", luc: "2026-11-11T01:00:00.000Z" } }),
        hocVien(),
      ],
    }),
  );
  t.after(() => { api.restore(); cleanup(); });
  ve();
  await userEvent.click(await screen.findByRole("button", { name: "Sửa điểm danh của Lê Thu Hà" }));
  let hop = await screen.findByRole("dialog");
  assert.ok(within(hop).getByText("Hiện tại: Có phép, sửa tay bởi Lê Thị Quản Trị."));
  assert.ok(within(hop).queryByText(/Điểm danh sửa tay giữ nguyên/) === null);
  const nhan = within(hop).getByText("Trạng thái mới");
  assert.ok(nhan.classList.contains("text-text-secondary") && !nhan.classList.contains("font-semibold"), "nhãn nhạt, chữ thường");
  const goiY = within(hop).getByText("Bỏ sửa tay; hệ thống tính lại từ dữ liệu Zoom.");
  assert.ok(!goiY.className.includes("ml-8"), "thẳng mép trái, không thụt ml-8");
  await userEvent.click(within(hop).getByRole("button", { name: "Để sau" }));
  await userEvent.click(screen.getByRole("button", { name: "Sửa điểm danh của Trần Minh Khoa" }));
  hop = await screen.findByRole("dialog");
  assert.ok(within(hop).getByText("Hiện tại: Có mặt, theo Zoom. Điểm danh sửa tay giữ nguyên khi buổi được tính lại."));
});

test("e (249:926): cảnh báo trong hộp sửa nêu tên người và câu chứng nhận đã cấp vẫn giữ nguyên", async (t) => {
  const api = stubApi(() => bang({ hoc_vien: [hocVien({ chung_nhan: { da_cap: true, khong_con_du_dieu_kien: false, mat_dieu_kien_neu: ["absent"] } })] }));
  t.after(() => { api.restore(); cleanup(); });
  ve();
  await userEvent.click(await screen.findByRole("button", { name: "Sửa điểm danh của Trần Minh Khoa" }));
  const hop = await screen.findByRole("dialog");
  await userEvent.click(within(hop).getByRole("radio", { name: "Vắng" }));
  assert.ok(within(hop).getByText(`Sau thay đổi này, Trần Minh Khoa không còn đủ điều kiện chứng nhận. ${CAU_CHUNG_NHAN}`));
});

test("g (243:47): dòng học viên có chip bên trái và chữ nguồn trong cột riêng bên phải chip", async (t) => {
  const dai = "Sửa tay · Lê Thị Quản Trị · “Xin nghỉ ốm, báo trước qua Zalo và đã có giấy xác nhận của phòng khám”";
  const api = stubApi(() =>
    bang({ hoc_vien: [hocVien({ status: "excused", source: "manual", sua_tay: { boi: "Lê Thị Quản Trị", ly_do: "Xin nghỉ ốm, báo trước qua Zalo và đã có giấy xác nhận của phòng khám", luc: "2026-11-11T01:00:00.000Z" } })] }),
  );
  t.after(() => { api.restore(); cleanup(); });
  ve();
  const nguon = await screen.findByText(dai);
  assert.ok(nguon.classList.contains("flex-1") && nguon.classList.contains("min-w-0") && nguon.classList.contains("break-words"), "chữ nguồn có cột riêng, dài thì xuống dòng trong cột");
  const hang = nguon.parentElement as HTMLElement;
  assert.ok(hang.classList.contains("flex") && !hang.classList.contains("flex-wrap"), "chip và cột chữ nằm cùng một hàng, không rơi xuống dưới chip");
  assert.equal(hang.children[0]?.textContent, "Có phép", "chip đứng trước (bên trái) cột chữ");
});

test("g: khoảng cách và căn lề theo Figma — tiêu mục cách trên 12, 'Xem cả …' thẳng mép trái, dòng khoảng chưa khớp có đệm dọc 10", async (t) => {
  const nhieu = Array.from({ length: 9 }, (_, i) => hocVien({ enrollment_id: String(100 + i), ho_ten: `Học viên ${i + 1}` }));
  const api = stubApi(() => bang({ hoc_vien: nhieu, tong_hop: { so_hoc_vien: 9, co_mat: 9, muon: 0, vang: 0, co_phep: 0, chua_ro: 0 }, khoang_chua_khop: KHOANG_CHUA_KHOP }));
  t.after(() => { api.restore(); cleanup(); });
  ve();
  for (const ten of ["HỌC VIÊN", "KHOẢNG ZOOM CHƯA KHỚP"]) {
    const tieuMuc = await screen.findByText(ten);
    assert.ok(tieuMuc.classList.contains("pt-3"), `${ten}: cách phần trên 12`);
    assert.ok(tieuMuc.parentElement?.classList.contains("gap-3"), `${ten}: mô tả/danh sách cách tiêu mục 12`);
  }
  const xemCa = screen.getByRole("button", { name: "Xem cả 9 học viên" });
  assert.ok(xemCa.classList.contains("px-0") && !xemCa.classList.contains("px-3"), "thẳng mép trái với danh sách");
  const dong = screen.getByRole("checkbox", { name: /19:24/ }).closest("li") as HTMLElement;
  assert.ok(dong.classList.contains("py-2.5"), "dòng khoảng chưa khớp: đệm dọc 10 ⇒ 65 ở 390 như component 243:85");
});
