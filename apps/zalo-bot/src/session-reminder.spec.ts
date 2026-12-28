import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildSessionReminderText, formatZoomMeetingId } from "./copy.js";

describe("copy nhắc lịch học", () => {
  it("dùng giờ Việt Nam, đường dẫn buổi học và câu mở đầu đổi giờ khi cần", () => {
    assert.equal(
      buildSessionReminderText({
        ordinal: 2,
        total: 3,
        lessonTitle: "Dùng AI cho việc thật",
        cohortCode: "CB-K02",
        sessionId: "42",
        cohortId: "12",
        sessionDate: new Date("2026-10-16T12:30:00.000Z"),
        webBaseUrl: "https://app.hnca.test/",
        rescheduled: true,
      }),
      [
        "Lưu ý: buổi học đã đổi giờ.",
        'Nhắc lịch: Buổi 2/3 "Dùng AI cho việc thật" lớp CB-K02 bắt đầu lúc 19:30 hôm nay. Vào lớp: https://app.hnca.test/lop-cua-toi/12/buoi/42',
        "Anh/chị vào sớm 5–10 phút để kiểm tra âm thanh nhé ạ.",
      ].join("\n"),
    );
  });

  it("tin riêng gọi danh xưng + tên gọi (chữ cuối họ tên), NULL là anh/chị và escape dữ liệu hiển thị", () => {
    const common = {
      ordinal: 1,
      total: 1,
      lessonTitle: "<Bài>&",
      cohortCode: "K<01>",
      sessionId: "1",
      cohortId: "12",
      sessionDate: new Date("2026-10-16T12:30:00.000Z"),
      webBaseUrl: "https://app.hnca.test",
      rescheduled: false,
    };
    assert.match(buildSessionReminderText({ ...common, recipient: { displayName: "Nguyễn Thị Lan", salutation: "chi" } }), /^Chào chị Lan,\n/);
    assert.match(buildSessionReminderText({ ...common, recipient: { displayName: "Trần <A>", salutation: "anh" } }), /^Chào anh &lt;A&gt;,\n/);
    assert.match(buildSessionReminderText({ ...common, recipient: { displayName: "Minh", salutation: null } }), /^Chào anh\/chị Minh,\n/);
    assert.match(buildSessionReminderText({ ...common, recipient: { displayName: "  ", salutation: "anh" } }), /^Chào anh,\n/);
    assert.doesNotMatch(buildSessionReminderText({ ...common, recipient: { displayName: "Minh", salutation: null } }), /bạn/iu);
  });

  it("tin nhóm lớp và tin riêng của học viên chính lớp: link buổi nằm dưới lớp chứa buổi, không còn link ngắn /buoi/<mã>", () => {
    const common = {
      ordinal: 1,
      total: 3,
      lessonTitle: "Bài",
      cohortCode: "CB-K02",
      sessionId: "42",
      cohortId: "12",
      sessionDate: new Date("2026-10-16T12:30:00.000Z"),
      webBaseUrl: "https://app.hnca.test",
      rescheduled: false,
    };
    for (const text of [
      buildSessionReminderText(common),
      buildSessionReminderText({ ...common, recipient: { displayName: "Minh", salutation: null } }),
    ]) {
      assert.ok(text.includes("Vào lớp: https://app.hnca.test/lop-cua-toi/12/buoi/42"), text);
      assert.doesNotMatch(text, /app\.hnca\.test\/buoi\//);
    }
  });

  it("học bù: thêm dòng 'Buổi học bù' sau lời chào và link buổi qua lớp gốc", () => {
    const text = buildSessionReminderText({
      ordinal: 2,
      total: 3,
      lessonTitle: "Dùng AI cho việc thật",
      cohortCode: "CB-K02",
      sessionId: "42",
      cohortId: "12",
      sessionDate: new Date("2026-10-16T12:30:00.000Z"),
      webBaseUrl: "https://app.hnca.test/",
      rescheduled: false,
      hocBu: { cohortGocId: "7" },
      recipient: { displayName: "Lê Quang Minh", salutation: "anh" },
    });
    assert.equal(
      text,
      [
        "Chào anh Minh,",
        "Buổi học bù",
        'Nhắc lịch: Buổi 2/3 "Dùng AI cho việc thật" lớp CB-K02 bắt đầu lúc 19:30 hôm nay. Vào lớp: https://app.hnca.test/lop-cua-toi/7/buoi/42',
        "Anh/chị vào sớm 5–10 phút để kiểm tra âm thanh nhé ạ.",
      ].join("\n"),
    );
  });

  describe("link vào lớp riêng", () => {
    const common = {
      ordinal: 2,
      total: 3,
      lessonTitle: "Dùng AI cho việc thật",
      cohortCode: "CB-K02",
      sessionId: "42",
      cohortId: "12",
      sessionDate: new Date("2026-10-16T12:30:00.000Z"),
      webBaseUrl: "https://app.hnca.test",
      rescheduled: false,
    };

    it("tin riêng có dòng link riêng, escape HTML, giữ nguyên các dòng còn lại", () => {
      const text = buildSessionReminderText({
        ...common,
        recipient: { displayName: "Lê Quang Minh", salutation: "anh", joinUrl: "https://zoom.us/w/123?tk=abc&pwd=x" },
      });
      assert.equal(
        text,
        [
          "Chào anh Minh,",
          'Nhắc lịch: Buổi 2/3 "Dùng AI cho việc thật" lớp CB-K02 bắt đầu lúc 19:30 hôm nay. Vào lớp: https://app.hnca.test/lop-cua-toi/12/buoi/42',
          "Link vào lớp của anh/chị (link riêng, vui lòng không chia sẻ): https://zoom.us/w/123?tk=abc&amp;pwd=x",
          "Anh/chị vào sớm 5–10 phút để kiểm tra âm thanh nhé ạ.",
        ].join("\n"),
      );
    });

    it("không có link, link rỗng hoặc scheme khác https ⇒ tin giống hệt bản không link", () => {
      const base = buildSessionReminderText({ ...common, recipient: { displayName: "Minh", salutation: null } });
      for (const joinUrl of [undefined, null, "", "javascript:alert(1)", "http://zoom.us/j/1", "không phải url"]) {
        assert.equal(buildSessionReminderText({ ...common, recipient: { displayName: "Minh", salutation: null, joinUrl } }), base);
      }
    });

    it("tin nhóm (không có recipient) không bao giờ có link riêng", () => {
      const text = buildSessionReminderText(common);
      assert.doesNotMatch(text, /Link vào lớp của anh|zoom/);
    });

    it("dòng dự phòng Meeting ID + passcode: ID nhóm 3-4-4, escape HTML, thiếu passcode chỉ in ID, thiếu ID không in gì", () => {
      const recipient = { displayName: "Minh", salutation: null } as const;
      const base = buildSessionReminderText({ ...common, recipient });
      const both = buildSessionReminderText({ ...common, recipient: { ...recipient, joinUrl: "https://zoom.us/w/1", zoomMeetingId: "82370357497", zoomPasscode: "a<b>9" } });
      assert.ok(both.includes("Nếu link không mở được: mở app Zoom → Join → nhập Meeting ID: 823 7035 7497 · Passcode: a&lt;b&gt;9"));
      assert.ok(both.indexOf("Link vào lớp của anh/chị") < both.indexOf("Nếu link không mở được"));
      const idOnly = buildSessionReminderText({ ...common, recipient: { ...recipient, zoomMeetingId: "82370357497", zoomPasscode: null } });
      assert.ok(idOnly.includes("nhập Meeting ID: 823 7035 7497\n"));
      assert.doesNotMatch(idOnly, /Passcode/);
      for (const zoomMeetingId of [undefined, null, "", "  "]) {
        assert.equal(buildSessionReminderText({ ...common, recipient: { ...recipient, zoomMeetingId, zoomPasscode: "khong-in" } }), base);
      }
      assert.equal(formatZoomMeetingId("8237035749"), "823 703 5749");
      assert.doesNotMatch(buildSessionReminderText({ ...common, zoomMeetingId: "82370357497" } as never), /Meeting ID/, "không có recipient (nhóm) ⇒ không bao giờ in");
    });
  });
});
