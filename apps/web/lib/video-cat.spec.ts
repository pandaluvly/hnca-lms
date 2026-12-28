import assert from "node:assert/strict";
import test from "node:test";
import { formatMocDayDu, formatThoiLuongGiay } from "./format";
import { chuLoiCat, docMoc, kiemMoc, khungDangXem, LOI_QUA_NGAN, LOI_THU_TU } from "./video-cat";
import type { VideoCat } from "./schemas";

const video = { so_doan_ghi: 1, thoi_luong_dau_giay: 3600.7, thoi_luong_cuoi_giay: 3600.7 };

test("docMoc chỉ nhận giờ:phút:giây", () => {
  assert.equal(docMoc("00:12:40"), 760);
  assert.equal(docMoc("1:00:00"), 3600);
  for (const sai of ["12:40", "00:60:00", "00:00:60", "760", ""]) assert.equal(docMoc(sai), null, sai);
});

test("kiemMoc: đầu 0 và cuối bằng độ dài ⇒ null; ô cuối trống chỉ hợp lệ khi chưa biết độ dài", () => {
  assert.deepEqual(kiemMoc(video, "00:00:00", "01:00:00"), { loiDau: null, loiCuoi: null, dauGiay: null, cuoiGiay: null, giuLaiGiay: 3600 });
  assert.notEqual(kiemMoc(video, "00:00:00", "").loiCuoi, null);
  const chuaBiet = { so_doan_ghi: 1, thoi_luong_dau_giay: null, thoi_luong_cuoi_giay: null };
  assert.equal(kiemMoc(chuaBiet, "00:00:00", "").loiCuoi, null);
  assert.equal(kiemMoc(video, "00:00:00", "00:00:00").loiCuoi, LOI_THU_TU);
});

test("kiemMoc một đoạn: cắt đầu quá sát cuối báo ở ô đầu khi không cắt cuối", () => {
  assert.equal(kiemMoc(video, "00:59:30", "01:00:00").loiDau, LOI_QUA_NGAN);
  assert.equal(kiemMoc(video, "00:59:00", "01:00:00").loiDau, null);
});

test("kiemMoc nhiều đoạn: mỗi đoạn còn đủ 60 giây, mốc cuối nhỏ hơn mốc đầu vẫn hợp lệ", () => {
  const nhieu = { so_doan_ghi: 2, thoi_luong_dau_giay: 3600, thoi_luong_cuoi_giay: 1800 };
  assert.deepEqual(kiemMoc(nhieu, "00:40:00", "00:20:00"), { loiDau: null, loiCuoi: null, dauGiay: 2400, cuoiGiay: 1200, giuLaiGiay: null });
  assert.equal(kiemMoc(nhieu, "00:59:30", "00:20:00").loiDau, LOI_QUA_NGAN);
  assert.equal(kiemMoc(nhieu, "00:00:00", "00:00:59").loiCuoi, LOI_QUA_NGAN);
});

test("khungDangXem nhiều đoạn: chỉ lấy bản cắt ở đầu mà mốc duyệt đòi", () => {
  const nen = {
    so_doan_ghi: 2,
    thoi_luong_cuoi_giay: 1800,
    khung_da_cat: [{ part: 1, tu_giay: 598, den_giay: null }, { part: 2, tu_giay: 0, den_giay: 1201 }],
  };
  const voi = (dau: number | null, cuoi: number | null) => khungDangXem({ ...nen, duyet: { dau_giay: dau, cuoi_giay: cuoi } } as unknown as VideoCat);
  assert.deepEqual(voi(600, 1200), { tu: 598, den: 1201 });
  assert.deepEqual(voi(600, null), { tu: 598, den: 1800 });
  assert.deepEqual(voi(null, 1200), { tu: 0, den: 1201 });
  assert.equal(voi(null, null), null);
});

test("chuLoiCat không để lộ mã", () => {
  assert.equal(chuLoiCat("r2:http_503"), "kho lưu video báo lỗi");
  assert.equal(chuLoiCat("ffmpeg_timeout"), "cắt quá lâu nên đã dừng");
  assert.equal(chuLoiCat("ffmpeg_failed"), "công cụ cắt video báo lỗi");
  assert.equal(chuLoiCat("unexpected"), "lỗi không xác định");
  assert.equal(chuLoiCat(null), "lỗi không xác định");
});

test("định dạng độ dài và mốc đầy đủ", () => {
  assert.equal(formatThoiLuongGiay(45.9), "45 giây");
  assert.equal(formatThoiLuongGiay(485), "8 phút 05 giây");
  assert.equal(formatThoiLuongGiay(10170), "2 giờ 49 phút 30 giây");
  assert.equal(formatThoiLuongGiay(3600), "1 giờ 0 phút 00 giây");
  assert.equal(formatMocDayDu("2026-12-15T18:05:00.000Z", "Asia/Ho_Chi_Minh"), "01:05, T4, 16/12/2026");
});
