import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { buildSessionStaffReminderText } from "./copy.js";
import { sessionStaffReminderParagraphs, type SessionStaffReminderInput } from "./session-staff-reminder-text.js";

const base: SessionStaffReminderInput = {
  role: "lead",
  hoTen: "Trần Văn Hùng",
  danhXung: "anh",
  sessionId: "42",
  sessionDate: new Date("2026-10-30T12:30:00.000Z"),
  timeZone: "Asia/Ho_Chi_Minh",
  cohortCode: "CB-K02",
  sessionNumber: 21,
  totalSessions: 23,
  lessonTitle: "Dùng AI cho việc thật",
  isRescheduled: false,
  webBaseUrl: "https://app.hnca.test/",
  zoomMeetingId: "82370357497",
  zoomPasscode: "Pw1234",
  locationName: null,
  locationAddress: null,
  leadName: "Trần Văn Hùng",
  assistantName: "Lê Thị Mai",
  technicianName: "Phạm Quốc Bảo",
};

describe("nội dung nhắc người đứng lớp", () => {
  it("bản sao trong bot giống từng byte nguồn chung của packages/shared", () => {
    const shared = readFileSync(new URL("../../../packages/shared/src/session-staff-reminder.ts", import.meta.url), "utf8");
    const copy = readFileSync(new URL("./session-staff-reminder-text.ts", import.meta.url), "utf8");
    assert.equal(copy, shared);
  });

  it("giảng viên chính: mở trang dạy từ 30 phút trước giờ, có đường dự phòng, phòng chờ, đồng chủ trì và đồng đội", () => {
    assert.deepEqual(sessionStaffReminderParagraphs(base), [
      'Chào anh Hùng, hôm nay 19:30 anh đứng lớp chính lớp CB-K02 buổi 21/23 "Dùng AI cho việc thật".',
      "Từ 19:00 anh bấm link này để mở phòng Zoom làm chủ phòng: https://app.hnca.test/zoom/day.html?buoi=42",
      "Nếu link lỗi: vào https://app.hnca.test/giang-vien bấm Bắt đầu dạy.",
      "Phòng chờ đang bật: bấm Admit để cho học viên vào.",
      "Khi trợ giảng/kỹ thuật vào, anh gán đồng chủ trì: Participants → tên → More → Make co-host.",
      "Cùng đứng lớp: Trợ giảng: Lê Thị Mai; Kỹ thuật: Phạm Quốc Bảo.",
    ]);
  });

  it("giảng viên chính bỏ vai trò vắng khỏi dòng đồng đội", () => {
    const text = sessionStaffReminderParagraphs({ ...base, technicianName: null }).join("\n");
    assert.ok(text.includes("Cùng đứng lớp: Trợ giảng: Lê Thị Mai."));
    assert.equal(text.includes("Kỹ thuật:"), false);
    assert.equal(sessionStaffReminderParagraphs({ ...base, assistantName: null, technicianName: null }).join("\n").includes("Cùng đứng lớp"), false);
  });

  it("trợ giảng: link khách, Meeting ID nhóm 3-4-4, passcode, nhờ giảng viên chính gán đồng chủ trì, không giao việc phòng chờ", () => {
    assert.deepEqual(sessionStaffReminderParagraphs({ ...base, role: "assistant", hoTen: "Lê Thị Mai", danhXung: "chi" }), [
      'Chào chị Mai, hôm nay 19:30 chị là trợ giảng lớp CB-K02 buổi 21/23 "Dùng AI cho việc thật", giảng viên chính Trần Văn Hùng.',
      "Vào phòng Zoom: https://zoom.us/j/82370357497 (Meeting ID 823 7035 7497 · Passcode Pw1234) — điền tên và email để vào, rồi nhờ giảng viên chính gán đồng chủ trì.",
    ]);
  });

  it("kỹ thuật viên: thêm việc trông phòng chờ; thiếu passcode chỉ in ID", () => {
    const paragraphs = sessionStaffReminderParagraphs({ ...base, role: "technician", hoTen: "Phạm Quốc Bảo", zoomPasscode: null });
    assert.ok(paragraphs[1]!.includes("(Meeting ID 823 7035 7497) —"));
    assert.equal(paragraphs[1]!.includes("Passcode"), false);
    assert.equal(paragraphs[2], "Anh trông phòng chờ và bấm Admit cho học viên.");
  });

  it("không có Zoom thì không có dòng Zoom nào, vẫn có địa điểm; đổi giờ có lưu ý mở đầu; danh xưng trống là anh/chị", () => {
    const paragraphs = sessionStaffReminderParagraphs({ ...base, role: "technician", hoTen: "Phạm Quốc Bảo", zoomMeetingId: null, zoomPasscode: null, locationName: "Phòng 3", locationAddress: "12 Lê Lợi", isRescheduled: true, danhXung: null });
    assert.deepEqual(paragraphs, [
      "Lưu ý: buổi học đã đổi giờ.",
      'Chào anh/chị Bảo, hôm nay 19:30 anh/chị là kỹ thuật viên lớp CB-K02 buổi 21/23 "Dùng AI cho việc thật", giảng viên chính Trần Văn Hùng.',
      "Địa điểm: Phòng 3, 12 Lê Lợi.",
    ]);
  });

  it("tin Zalo escape dữ liệu hiển thị một lần", () => {
    const text = buildSessionStaffReminderText({ ...base, lessonTitle: "<b>A</b> & B" });
    assert.ok(text.includes("&lt;b&gt;A&lt;/b&gt; &amp; B"));
    assert.equal(text.includes("<b>"), false);
  });
});
