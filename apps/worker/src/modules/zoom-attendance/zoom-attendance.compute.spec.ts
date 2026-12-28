import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ZOOM_ATTENDANCE_JOB } from "../../config/constants.js";
import { attendanceWindowOf, computeAttendance, isUsableWindow, mergeIntervals, type PresenceInterval } from "./zoom-attendance.compute.js";

const MIN = 60_000;
const START = Date.UTC(2035, 9, 30, 14, 0, 0);
/** Cửa sổ tính 90 phút: 70% = đúng 63 phút. */
const WINDOW = { startMs: START, endMs: START + 90 * MIN };
const THRESHOLDS = { presentPercent: ZOOM_ATTENDANCE_JOB.presentPercent, lateAfterMs: ZOOM_ATTENDANCE_JOB.lateAfterMs };

/** Khoảng tính theo phút kể từ mốc bắt đầu cửa sổ. */
function at(fromMin: number, toMin: number | null): PresenceInterval {
  return { joinMs: START + fromMin * MIN, leaveMs: toMin === null ? null : START + toMin * MIN };
}

describe("ngưỡng cấu hình", () => {
  it("70% và 15 phút đúng quyết định của Panda (08/10)", () => {
    assert.equal(ZOOM_ATTENDANCE_JOB.presentPercent, 70);
    assert.equal(ZOOM_ATTENDANCE_JOB.lateAfterMs, 15 * MIN);
  });
});

describe("mergeIntervals — hợp và cắt", () => {
  it("hợp khoảng chồng nhau (hai thiết bị cùng lúc không cộng đôi)", () => {
    const merged = mergeIntervals([at(0, 60), at(30, 90)], WINDOW);
    assert.deepEqual(merged.segments, [[START, START + 90 * MIN]]);
    const nested = mergeIntervals([at(10, 80), at(20, 30)], WINDOW);
    assert.deepEqual(nested.segments, [[START + 10 * MIN, START + 80 * MIN]]);
  });

  it("hai khoảng liền nhau hoặc chạm nhau gộp thành một; có khoảng trống thì tách", () => {
    assert.deepEqual(mergeIntervals([at(0, 30), at(30, 60)], WINDOW).segments, [[START, START + 60 * MIN]]);
    assert.equal(mergeIntervals([at(0, 30), at(31, 60)], WINDOW).segments.length, 2);
  });

  it("cắt phần nằm ngoài cửa sổ: vào trước giờ bắt đầu, rời sau giờ kết thúc", () => {
    const merged = mergeIntervals([at(-30, 10), at(80, 200)], WINDOW);
    assert.deepEqual(merged.segments, [
      [START, START + 10 * MIN],
      [START + 80 * MIN, START + 90 * MIN],
    ]);
  });

  it("khoảng nằm hẳn ngoài cửa sổ hoặc dài 0 bị bỏ; khoảng đảo ngược bị bỏ", () => {
    const merged = mergeIntervals([at(-60, -10), at(100, 120), at(40, 40), at(50, 20)], WINDOW);
    assert.deepEqual(merged.segments, []);
    assert.equal(merged.firstJoinMs, undefined);
  });

  it("khoảng chưa có giờ rời kéo tới hết cửa sổ; thứ tự đầu vào không ảnh hưởng", () => {
    const forward = mergeIntervals([at(0, 10), at(70, null)], WINDOW);
    const backward = mergeIntervals([at(70, null), at(0, 10)], WINDOW);
    assert.deepEqual(forward.segments, [
      [START, START + 10 * MIN],
      [START + 70 * MIN, START + 90 * MIN],
    ]);
    assert.deepEqual(backward, forward);
  });

  it("mốc vào đầu là điểm đầu của đoạn sớm nhất SAU khi cắt (vào trước giờ bắt đầu ⇒ đúng giờ bắt đầu)", () => {
    assert.equal(mergeIntervals([at(-20, 40)], WINDOW).firstJoinMs, START);
    assert.equal(mergeIntervals([at(25, 40), at(5, 6)], WINDOW).firstJoinMs, START + 5 * MIN);
  });
});

describe("computeAttendance — present / late / absent", () => {
  it("đúng 70% (63/90 phút) là present; thiếu 1 phút (62/90) là absent", () => {
    assert.equal(computeAttendance([at(0, 63)], WINDOW, THRESHOLDS).status, "present");
    assert.equal(computeAttendance([at(0, 62)], WINDOW, THRESHOLDS).status, "absent");
    // Thiếu đúng 1 mili giây cũng là absent: so số nguyên, không làm tròn.
    const justShort = { joinMs: START, leaveMs: START + 63 * MIN - 1 };
    assert.equal(computeAttendance([justShort], WINDOW, THRESHOLDS).status, "absent");
  });

  it("70% đạt được bằng nhiều đoạn rời nhau vẫn là present; số phút là tổng sau khi hợp", () => {
    const result = computeAttendance([at(0, 30), at(40, 60), at(65, 78)], WINDOW, THRESHOLDS);
    assert.deepEqual([result.status, result.minutes], ["present", 63]);
  });

  it("dưới 70% là absent nhưng vẫn lưu số phút đã ở trong phòng", () => {
    const result = computeAttendance([at(0, 20)], WINDOW, THRESHOLDS);
    assert.deepEqual([result.status, result.minutes], ["absent", 20]);
  });

  it("không có khoảng nào: absent, 0 phút", () => {
    assert.deepEqual(computeAttendance([], WINDOW, THRESHOLDS), { status: "absent", minutes: 0, coveredMs: 0 });
  });

  it("vào đầu đúng 15 phút sau giờ bắt đầu vẫn là present; muộn thêm 1 mili giây là late", () => {
    assert.equal(computeAttendance([at(15, 90)], WINDOW, THRESHOLDS).status, "present");
    const justLate = { joinMs: START + 15 * MIN + 1, leaveMs: START + 90 * MIN };
    assert.equal(computeAttendance([justLate], WINDOW, THRESHOLDS).status, "late");
  });

  it("late chỉ khi ĐÃ đủ 70%: vào muộn mà ở không đủ là absent chứ không phải late", () => {
    // Vào phút 30, ở 60 phút = 66,7% < 70%.
    assert.equal(computeAttendance([at(30, 90)], WINDOW, THRESHOLDS).status, "absent");
    // Vào phút 20, ở 70 phút = 77,8%.
    assert.equal(computeAttendance([at(20, 90)], WINDOW, THRESHOLDS).status, "late");
  });

  it("vào đúng giờ rồi rớt mạng vào lại muộn: lần vào ĐẦU quyết định, không phải lần vào lại", () => {
    assert.equal(computeAttendance([at(2, 10), at(25, 90)], WINDOW, THRESHOLDS).status, "present");
  });

  it("vào trước mốc bắt đầu cửa sổ không bị coi là muộn; phần trước giờ không được cộng", () => {
    const result = computeAttendance([at(-45, 63)], WINDOW, THRESHOLDS);
    assert.deepEqual([result.status, result.minutes], ["present", 63]);
  });

  it("hai thiết bị cùng một người chồng nhau: 100% thật chứ không phải 200%", () => {
    const result = computeAttendance([at(0, 90), at(0, 90)], WINDOW, THRESHOLDS);
    assert.equal(result.minutes, 90);
  });

  it("số phút làm tròn xuống", () => {
    assert.equal(computeAttendance([{ joinMs: START, leaveMs: START + 10 * MIN + 59_999 }], WINDOW, THRESHOLDS).minutes, 10);
  });

  it("cửa sổ không dùng được ⇒ ném RangeError thay vì chia cho 0", () => {
    assert.equal(isUsableWindow({ startMs: START, endMs: START }), false);
    assert.equal(isUsableWindow({ startMs: Number.NaN, endMs: START }), false);
    assert.throws(() => computeAttendance([at(0, 10)], { startMs: START, endMs: START - 1 }, THRESHOLDS), RangeError);
  });
});

describe("attendanceWindowOf — giao của giờ học trên lịch với phòng thực", () => {
  /** Lịch 19:30 giờ VN (12:30 UTC), 180 phút. */
  const LICH = { startMs: Date.UTC(2035, 9, 31, 12, 30), endMs: Date.UTC(2035, 9, 31, 15, 30) };
  const t = (minutesFromLich: number): number => LICH.startMs + minutesFromLich * MIN;

  it("phòng mở sớm, đóng muộn (host quên đóng): cửa sổ = đúng giờ học trên lịch", () => {
    assert.deepEqual(attendanceWindowOf({ startMs: t(-11), endMs: t(367) }, LICH), LICH);
  });

  it("host vào muộn: cửa sổ bắt đầu từ phòng mở thực; kết thúc sớm: cửa sổ dừng ở phòng đóng thực", () => {
    assert.deepEqual(attendanceWindowOf({ startMs: t(15), endMs: t(180) }, LICH), { startMs: t(15), endMs: t(180) });
    assert.deepEqual(attendanceWindowOf({ startMs: t(0), endMs: t(120) }, LICH), { startMs: t(0), endMs: t(120) });
    assert.deepEqual(attendanceWindowOf({ startMs: t(-30), endMs: t(120) }, LICH), { startMs: t(0), endMs: t(120) });
  });

  it("phòng nằm hoàn toàn ngoài lịch hoặc chỉ chạm mép lịch ⇒ dùng nguyên phòng thực", () => {
    const nextDay = { startMs: t(12 * 60), endMs: t(14 * 60) };
    assert.deepEqual(attendanceWindowOf(nextDay, LICH), nextDay);
    const touching = { startMs: t(180), endMs: t(240) };
    assert.deepEqual(attendanceWindowOf(touching, LICH), touching);
  });

  it("lịch không dùng được (thiếu mốc) ⇒ dùng nguyên phòng thực", () => {
    const room = { startMs: t(-11), endMs: t(367) };
    assert.deepEqual(attendanceWindowOf(room, { startMs: Number.NaN, endMs: Number.NaN }), room);
  });

  it("buổi 31/10: phòng 19:19 → 01:37, học viên ngồi 19:25 → 22:45 ⇒ present 180 phút (cửa sổ phòng thực thì absent)", () => {
    const room = { startMs: t(-11), endMs: t(367) };
    const sat = [{ joinMs: t(-5), leaveMs: t(195) }];
    const theoLich = computeAttendance(sat, attendanceWindowOf(room, LICH), THRESHOLDS);
    assert.deepEqual([theoLich.status, theoLich.minutes], ["present", 180]);
    assert.equal(computeAttendance(sat, room, THRESHOLDS).status, "absent");
  });

  it("buổi 30/10: phòng mở 19:04, vào 19:31 ⇒ present (không late); vào 19:50 ⇒ late", () => {
    const window = attendanceWindowOf({ startMs: t(-26), endMs: t(180) }, LICH);
    assert.equal(computeAttendance([{ joinMs: t(1), leaveMs: t(180) }], window, THRESHOLDS).status, "present");
    assert.equal(computeAttendance([{ joinMs: t(20), leaveMs: t(180) }], window, THRESHOLDS).status, "late");
  });
});
