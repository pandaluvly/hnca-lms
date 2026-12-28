import assert from "node:assert/strict";
import test from "node:test";
import { selectInstructorSessions } from "./instructor-home.js";

const cohort = (id: string, status = "in_progress") => ({
  id, code: `K${id}`, title: `Lớp ${id}`, status, start_date: "2026-09-01", end_date: null,
  timezone: "Asia/Ho_Chi_Minh", capacity: 30, enrolled_count: 12, my_role: "trainer", delivery_mode: "live" as const, self_paced_pace_days: null, zalo_group_invite_url: null,
});

const session = (id: number, start: string, end: string, status = "scheduled") => ({
  id, session_date: start, duration_minutes: 120, end_time: end, status, is_released: true,
  lesson: { id, order_index: id, title: `Bài ${id}` }, assignment_deadline: null,
  meeting_provider: "zoom", meeting_url: "https://example.test", meeting_passcode: null,
  meeting_recording_id: null, bai_tap_bat_buoc: true, co_bai_tap: false, location: null,
  staffing: { lead: null, assistant: null, technician: null, missingLead: true, missingAssistant: true },
});

test("B6: buổi đang diễn ra thắng buổi sau; buổi kết thúc, cancelled, completed và archived không góp", () => {
  const now = new Date("2026-09-22T13:30:00.000Z");
  const result = selectInstructorSessions(
    [cohort("1"), cohort("2"), cohort("3", "completed"), cohort("4", "archived")],
    new Map([
      ["1", [session(1, "2026-09-22T13:00:00.000Z", "2026-09-22T15:00:00.000Z"), session(2, "2026-09-23T13:00:00.000Z", "2026-09-23T15:00:00.000Z")]],
      ["2", [session(3, "2026-09-22T10:00:00.000Z", "2026-09-22T12:00:00.000Z"), session(4, "2026-09-22T14:00:00.000Z", "2026-09-22T16:00:00.000Z", "cancelled")]],
      ["3", [session(5, "2026-09-22T14:00:00.000Z", "2026-09-22T16:00:00.000Z")]],
      ["4", [session(6, "2026-09-22T14:00:00.000Z", "2026-09-22T16:00:00.000Z")]],
    ]),
    now,
  );
  assert.equal(result.next?.session.id, 1);
  assert.deepEqual(result.upcoming.map((item) => item.session.id), [2]);
});

test("B6: trộn nhiều lớp theo thời gian, upcoming tối đa ba, lớp tự học không có lịch không góp", () => {
  const now = new Date("2026-09-22T00:00:00.000Z");
  const result = selectInstructorSessions(
    [cohort("1"), cohort("2"), cohort("3")],
    new Map([
      ["1", [session(1, "2026-09-23T10:00:00.000Z", "2026-09-23T12:00:00.000Z"), session(5, "2026-09-27T10:00:00.000Z", "2026-09-27T12:00:00.000Z")]],
      ["2", [session(2, "2026-09-24T10:00:00.000Z", "2026-09-24T12:00:00.000Z"), session(3, "2026-09-25T10:00:00.000Z", "2026-09-25T12:00:00.000Z"), session(4, "2026-09-26T10:00:00.000Z", "2026-09-26T12:00:00.000Z")]],
      ["3", []],
    ]),
    now,
  );
  assert.equal(result.next?.session.id, 1);
  assert.deepEqual(result.upcoming.map((item) => item.session.id), [2, 3, 4]);
});
