import assert from "node:assert/strict";
import test from "node:test";
import { effectiveCohortStatus, effectiveSessionStatus, sessionTimeFlags } from "@hnca/shared";
import type { CohortSession } from "./schemas.js";
import { buoiDaHocGanNhat, buoiDaKetThuc, demBuoiTheoGio, soBuoiDaHoc, trangThaiLopTheoGio } from "./trang-thai-lop.js";

const GIO = 60 * 60 * 1000;
const NOW = new Date("2026-10-30T12:00:00.000Z");

/** Buổi bắt đầu `batDauGio` giờ so với NOW, dài 2 giờ; `status` mặc định là `scheduled` như trong DB. */
function buoi(id: number, batDauGio: number, status = "scheduled"): CohortSession {
  const bat = new Date(NOW.getTime() + batDauGio * GIO);
  return {
    id,
    session_date: bat.toISOString(),
    duration_minutes: 120,
    end_time: new Date(bat.getTime() + 2 * GIO).toISOString(),
    status,
    is_released: true,
    lesson: { id, order_index: id, title: `Buổi ${id}` },
  } as CohortSession;
}

test("effectiveSessionStatus: scheduled/live theo cờ giờ; completed, cancelled và giá trị lạ giữ nguyên", () => {
  const chua = { started: false, ended: false };
  const dang = { started: true, ended: false };
  const xong = { started: true, ended: true };
  assert.equal(effectiveSessionStatus("scheduled", chua), "scheduled");
  assert.equal(effectiveSessionStatus("scheduled", dang), "live");
  assert.equal(effectiveSessionStatus("scheduled", xong), "completed");
  assert.equal(effectiveSessionStatus("live", xong), "completed");
  assert.equal(effectiveSessionStatus("cancelled", xong), "cancelled");
  assert.equal(effectiveSessionStatus("completed", chua), "completed");
  assert.equal(effectiveSessionStatus("la-hoac", xong), "la-hoac");
});

test("sessionTimeFlags: chỉ xét giờ — chưa tới giờ kết thúc dự kiến thì chưa kết thúc", () => {
  const dangTrongGio = { sessionDate: new Date(NOW.getTime() - GIO), endTime: new Date(NOW.getTime() + GIO) };
  assert.deepEqual(sessionTimeFlags(dangTrongGio, NOW), { started: true, ended: false });
  assert.deepEqual(sessionTimeFlags({ ...dangTrongGio, endTime: new Date(NOW.getTime() - 1) }, NOW), { started: true, ended: true });
});

test("effectiveCohortStatus: có buổi bắt đầu ⇒ in_progress; mọi buổi xong ⇒ completed; chưa buổi nào, draft và archived giữ nguyên", () => {
  const dem = (total: number, started: number, ended: number) => ({ total, started, ended });
  assert.equal(effectiveCohortStatus("enrollment_open", dem(3, 1, 1)), "in_progress");
  assert.equal(effectiveCohortStatus("upcoming", dem(3, 1, 0)), "in_progress");
  assert.equal(effectiveCohortStatus("enrollment_open", dem(3, 3, 3)), "completed");
  assert.equal(effectiveCohortStatus("in_progress", dem(3, 3, 3)), "completed");
  assert.equal(effectiveCohortStatus("in_progress", dem(3, 2, 1)), "in_progress");
  assert.equal(effectiveCohortStatus("enrollment_open", dem(3, 0, 0)), "enrollment_open");
  assert.equal(effectiveCohortStatus("enrollment_open", dem(0, 0, 0)), "enrollment_open", "lớp chưa có buổi nào không tự 'kết thúc'");
  assert.equal(effectiveCohortStatus("draft", dem(3, 3, 3)), "draft");
  assert.equal(effectiveCohortStatus("archived", dem(3, 3, 3)), "archived");
});

test("demBuoiTheoGio: buổi huỷ không tính; buổi 'scheduled' đã qua giờ tính là đã kết thúc", () => {
  const dem = demBuoiTheoGio([buoi(1, -72), buoi(2, -24, "cancelled"), buoi(3, -1), buoi(4, 48)], NOW);
  assert.deepEqual(dem, { total: 3, started: 2, ended: 1 });
});

test("trangThaiLopTheoGio: lớp live theo giờ; lớp tự học giữ nguyên cột", () => {
  const buoiXong = [buoi(1, -72), buoi(2, -48)];
  assert.equal(trangThaiLopTheoGio({ status: "enrollment_open", delivery_mode: "live" }, buoiXong, NOW), "completed");
  assert.equal(trangThaiLopTheoGio({ status: "enrollment_open", delivery_mode: "live" }, [buoi(1, -72), buoi(2, 48)], NOW), "in_progress");
  assert.equal(trangThaiLopTheoGio({ status: "in_progress", delivery_mode: "self_paced" }, buoiXong, NOW), "in_progress");
});

test("soBuoiDaHoc: không dưới tiến độ API, không dưới số buổi đã diễn ra, không quá tổng số bài", () => {
  const buoiXong = [buoi(1, -72), buoi(2, -48), buoi(3, 48)];
  assert.equal(soBuoiDaHoc({ lessons_completed: 0, lessons_total: 3 }, buoiXong, NOW), 2);
  assert.equal(soBuoiDaHoc({ lessons_completed: 3, lessons_total: 3 }, buoiXong, NOW), 3);
  assert.equal(soBuoiDaHoc({ lessons_completed: 0, lessons_total: 1 }, buoiXong, NOW), 1);
});

test("buoiDaHocGanNhat: buổi xong có giờ kết thúc muộn nhất, bỏ buổi huỷ; không có buổi xong ⇒ null", () => {
  assert.equal(buoiDaHocGanNhat([buoi(1, -72), buoi(2, -24), buoi(3, -2, "cancelled"), buoi(4, 24)], NOW)?.id, 2);
  assert.equal(buoiDaHocGanNhat([buoi(1, 24), buoi(2, 48)], NOW), null);
});

test("buoiDaKetThuc: một định nghĩa chỉ xét giờ — qua end_time và không huỷ; status 'completed' mà chưa tới giờ không đủ", () => {
  // Bắt đầu 1 giờ trước, dài 2 giờ ⇒ end_time còn 1 giờ nữa.
  assert.equal(buoiDaKetThuc(buoi(1, -1), NOW), false, "đang diễn ra");
  assert.equal(buoiDaKetThuc(buoi(1, -1, "live"), NOW), false);
  assert.equal(buoiDaKetThuc(buoi(1, -1, "completed"), NOW), false, "cột status không thay cho giờ kết thúc");
  assert.equal(buoiDaKetThuc(buoi(2, -3), NOW), true, "qua end_time dù cột còn scheduled");
  assert.equal(buoiDaKetThuc(buoi(3, -3, "cancelled"), NOW), false);
  assert.equal(buoiDaKetThuc(buoi(4, -1, "cancelled"), NOW), false);
});

test("buổi đang diễn ra chưa hết giờ (kể cả API trả live sau một lượt Zoom kết thúc giữa chừng) không tính là đã học", () => {
  const sessions = [buoi(1, -72), buoi(2, -1, "live"), buoi(3, 48)];
  assert.deepEqual(demBuoiTheoGio(sessions, NOW), { total: 3, started: 2, ended: 1 });
  assert.equal(buoiDaHocGanNhat(sessions, NOW)?.id, 1);
  assert.equal(soBuoiDaHoc({ lessons_completed: 0, lessons_total: 3 }, sessions, NOW), 1);
});
