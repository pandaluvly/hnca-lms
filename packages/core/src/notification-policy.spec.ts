// Unit test thuần — PLAN-worker-phase2.md §3.1. Không cần Postgres/pg.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_NOTIFICATION_PREFERENCE,
  enabledChannels,
  isInQuietHours,
  isUrgentNotificationType,
  type NotificationPreferenceRow,
} from "./notification-policy.js";

function makePref(over: Partial<NotificationPreferenceRow> = {}): NotificationPreferenceRow {
  return { ...DEFAULT_NOTIFICATION_PREFERENCE, ...over };
}

// --- isInQuietHours -------------------------------------------------------

test("isInQuietHours: quiet_hours_enabled=false -> luôn false, bất kể giờ nào", () => {
  const pref = makePref({ quiet_hours_enabled: false, quiet_hours_start: "22:00:00", quiet_hours_end: "07:00:00" });
  assert.equal(isInQuietHours(pref, "23:30:00"), false);
  assert.equal(isInQuietHours(pref, "12:00:00"), false);
});

test("isInQuietHours: khoảng thường (07:00-22:00, start < end) — trong khoảng -> true, ngoài khoảng -> false", () => {
  const pref = makePref({ quiet_hours_enabled: true, quiet_hours_start: "07:00:00", quiet_hours_end: "22:00:00" });
  assert.equal(isInQuietHours(pref, "12:00:00"), true);
  assert.equal(isInQuietHours(pref, "23:00:00"), false);
  assert.equal(isInQuietHours(pref, "03:00:00"), false);
});

test("isInQuietHours: khoảng qua đêm (22:00-07:00, start > end) — cả 2 nhánh OR", () => {
  const pref = makePref({ quiet_hours_enabled: true, quiet_hours_start: "22:00:00", quiet_hours_end: "07:00:00" });
  assert.equal(isInQuietHours(pref, "23:30:00"), true, "sau start, trước nửa đêm");
  assert.equal(isInQuietHours(pref, "03:00:00"), true, "sau nửa đêm, trước end");
});

test("isInQuietHours: khoảng qua đêm — giữa ban ngày phải false", () => {
  const pref = makePref({ quiet_hours_enabled: true, quiet_hours_start: "22:00:00", quiet_hours_end: "07:00:00" });
  assert.equal(isInQuietHours(pref, "12:00:00"), false);
});

test("isInQuietHours: biên start là inclusive, end là exclusive", () => {
  const pref = makePref({ quiet_hours_enabled: true, quiet_hours_start: "22:00:00", quiet_hours_end: "07:00:00" });
  assert.equal(isInQuietHours(pref, "22:00:00"), true, "đúng lúc start -> inclusive");
  assert.equal(isInQuietHours(pref, "07:00:00"), false, "đúng lúc end -> exclusive");
});

// --- isUrgentNotificationType ----------------------------------------------

test("isUrgentNotificationType: đúng các loại khẩn, không phải chuỗi event_type có dấu chấm", () => {
  assert.equal(isUrgentNotificationType("session_starting_soon"), true);
  assert.equal(isUrgentNotificationType("escalation_answered"), true);
  assert.equal(isUrgentNotificationType("payment_failed"), true);
  assert.equal(isUrgentNotificationType("zalo_link_created"), true, "thư mang nút hủy liên kết Zalo — không được hoãn theo quiet hours");
  assert.equal(isUrgentNotificationType("session_reminder"), true, "nhắc học không được hoãn qua giờ bắt đầu buổi");
  assert.equal(isUrgentNotificationType("cohort_thank_you"), true, "email cảm ơn phải gửi đúng 09:00, không bị quiet hours hoãn");
  assert.equal(isUrgentNotificationType("chung_nhan_issued"), true, "admin chọn thời điểm cấp; email chứng nhận đi ngay, không hoãn theo quiet hours");
  assert.equal(isUrgentNotificationType("hoc_bu_scheduled"), true, "lịch học bù đi ngay, không hoãn theo quiet hours");
  assert.equal(isUrgentNotificationType("hoc_bu_cancelled"), true, "thư huỷ học bù đi ngay, không hoãn theo quiet hours");
  assert.equal(isUrgentNotificationType("enrollment_withdrawn"), true, "thư báo đã rút khỏi lớp đi ngay, không hoãn theo quiet hours");
  assert.equal(isUrgentNotificationType("escalation.answered"), false, "event_type có dấu chấm KHÔNG phải notification_type");
  assert.equal(isUrgentNotificationType("submission_reviewed"), false);
  assert.equal(isUrgentNotificationType("session_rescheduled"), false);
});

// --- enabledChannels ---------------------------------------------------------

test("enabledChannels: từng cờ độc lập, mặc định (DEFAULT_NOTIFICATION_PREFERENCE)", () => {
  assert.deepEqual(enabledChannels(DEFAULT_NOTIFICATION_PREFERENCE), ["web", "telegram", "push_ios", "push_android"]);
});

test("enabledChannels: tắt hết -> mảng rỗng", () => {
  const pref = makePref({ telegram_enabled: false, web_enabled: false, push_enabled: false, email_enabled: false });
  assert.deepEqual(enabledChannels(pref), []);
});

test("enabledChannels: chỉ bật email", () => {
  const pref = makePref({ telegram_enabled: false, web_enabled: false, push_enabled: false, email_enabled: true });
  assert.deepEqual(enabledChannels(pref), ["email"]);
});
