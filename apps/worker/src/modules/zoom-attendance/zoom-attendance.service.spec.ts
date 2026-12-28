import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ReportParticipant } from "@hnca/zoom-client";
import { ZOOM_ATTENDANCE_JOB } from "../../config/constants.js";
import { computeAttendance } from "./zoom-attendance.compute.js";
import { AttendanceWindowError, windowOf, type ReportData } from "./zoom-attendance.service.js";

const MIN = 60_000;
/** Lịch 19:30 giờ VN (12:30 UTC). */
const LICH_START = Date.UTC(2035, 9, 31, 12, 30);
const at = (minutesFromLich: number): Date => new Date(LICH_START + minutesFromLich * MIN);
const THRESHOLDS = { presentPercent: ZOOM_ATTENDANCE_JOB.presentPercent, lateAfterMs: ZOOM_ATTENDANCE_JOB.lateAfterMs };

/** Buổi trên lịch 19:30, `durationMinutes` phút; phòng thực theo phút lệch so với giờ lịch (`null` = thiếu giờ bắt đầu thực). */
function session(room: { from: number | null; to: number }, durationMinutes = 180) {
  return { scheduledStartAt: at(0), durationMinutes, startedAt: room.from === null ? null : at(room.from), endedAt: at(room.to) };
}

function report(...joins: number[]): ReportData {
  return {
    rows: joins.map((minute) => ({
      meetingUuid: "uuid-1",
      row: {
        id: undefined,
        userId: undefined,
        name: "Người trong phòng",
        registrantId: undefined,
        status: "in_meeting",
        joinTime: at(minute),
        leaveTime: undefined,
      } satisfies ReportParticipant,
    })),
  };
}

const stay = (from: number, to: number) => [{ joinMs: at(from).getTime(), leaveMs: at(to).getTime() }];

describe("windowOf — cửa sổ tính theo giờ học trên lịch", () => {
  it("phòng mở sớm (19:04): vào 19:31 không late, vào 19:50 late", () => {
    const window = windowOf(session({ from: -26, to: 180 }), undefined);
    assert.deepEqual(window, { startMs: at(0).getTime(), endMs: at(180).getTime() });
    assert.equal(computeAttendance(stay(1, 180), window, THRESHOLDS).status, "present");
    assert.equal(computeAttendance(stay(20, 180), window, THRESHOLDS).status, "late");
  });

  it("host quên đóng phòng 6 tiếng (19:19 → 01:37): ngồi đủ 3 tiếng là present, vào muộn mà đủ là late, không absent", () => {
    const window = windowOf(session({ from: -11, to: 367 }), undefined);
    assert.deepEqual(window, { startMs: at(0).getTime(), endMs: at(180).getTime() });
    const full = computeAttendance(stay(-5, 195), window, THRESHOLDS);
    assert.deepEqual([full.status, full.minutes], ["present", 180]);
    assert.equal(computeAttendance(stay(20, 200), window, THRESHOLDS).status, "late");
  });

  it("host vào muộn 15 phút: cửa sổ bắt đầu từ phòng mở thực, vào ngay khi phòng mở không late", () => {
    const window = windowOf(session({ from: 15, to: 180 }), undefined);
    assert.deepEqual(window, { startMs: at(15).getTime(), endMs: at(180).getTime() });
    assert.equal(computeAttendance(stay(16, 180), window, THRESHOLDS).status, "present");
    // Vào 31 phút sau giờ lịch = 16 phút sau phòng mở ⇒ late (so với mốc cửa sổ, không so với lịch).
    assert.equal(computeAttendance(stay(31, 180), window, THRESHOLDS).status, "late");
  });

  it("kết thúc sớm (21:30 thay vì 22:30): cửa sổ co còn 120 phút, ở 90 phút là present", () => {
    const window = windowOf(session({ from: 0, to: 120 }), undefined);
    assert.deepEqual(window, { startMs: at(0).getTime(), endMs: at(120).getTime() });
    assert.equal(computeAttendance(stay(0, 90), window, THRESHOLDS).status, "present");
  });

  it("phòng hoàn toàn ngoài lịch (họp hôm sau) ⇒ rơi về cửa sổ phòng thực", () => {
    const window = windowOf(session({ from: 24 * 60, to: 24 * 60 + 120 }), undefined);
    assert.deepEqual(window, { startMs: at(24 * 60).getTime(), endMs: at(24 * 60 + 120).getTime() });
    assert.equal(computeAttendance(stay(24 * 60, 24 * 60 + 120), window, THRESHOLDS).status, "present");
  });

  it("thiếu actual_started_at: phòng bắt đầu từ lần vào sớm nhất trong Report rồi mới giao với lịch", () => {
    assert.deepEqual(windowOf(session({ from: null, to: 180 }), report(-20, 5)), { startMs: at(0).getTime(), endMs: at(180).getTime() });
    assert.deepEqual(windowOf(session({ from: null, to: 180 }), report(10, 30)), { startMs: at(10).getTime(), endMs: at(180).getTime() });
  });

  it("thiếu actual_started_at và không có Report (provisional) ⇒ no_window như cũ, không tự lấy giờ lịch", () => {
    assert.throws(() => windowOf(session({ from: null, to: 180 }), undefined), AttendanceWindowError);
    assert.throws(() => windowOf(session({ from: null, to: 180 }), report()), AttendanceWindowError);
  });
});
