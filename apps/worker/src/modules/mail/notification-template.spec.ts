import assert from "node:assert/strict";
import { test } from "node:test";
import { buildEnrollmentAccessEmail, buildNotificationEmail, buildSessionReminderEmail, buildSessionReminderInAppBody, formatZoomMeetingId, buildThankYouEmail, buildZaloLinkEmail, buildChungNhanEmail, buildHocBuScheduledEmail, buildHocBuCancelledEmail, soBuoiDauCau } from "./notification-template.js";

const BOT = "https://zalo.me/1000000000000000000";
const WEB = "https://app.hungnghiepcungai.test";
const SESSION = { title: "Buổi 1", start_time: "2026-10-16T12:00:00.000Z" };

function visibleText(html: string): string {
  return html
    .replace(/<\/(p|h1|h2|li)>/g, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

test("email vào học escape dữ liệu động, kể cả link bot/QR/nhóm", () => {
  const msg = buildEnrollmentAccessEmail({
    cohortTitle: "<b>Lớp</b>",
    registeredEmail: 'a"<x>@example.test',
    sessions: [{ title: "<script>", start_time: "2026-10-05T10:00:00.000Z" }],
    zaloGroupInviteUrl: 'https://zalo.me/g/abc"><x',
    zaloBotChatUrl: 'https://zalo.me/1"><y',
    zaloBotQrUrl: 'https://cdn.example.test/qr.png"><z',
    webBaseUrl: WEB,
  });
  assert.match(msg.html, /&lt;b&gt;Lớp&lt;\/b&gt;/);
  assert.match(msg.html, /&lt;script&gt;/);
  assert.doesNotMatch(msg.html, /<script>|"><x|"><y|"><z|<x>/);
  assert.match(msg.html, /src="https:\/\/app\.hungnghiepcungai\.test\/brand\/email-logo\.png"/);
});

test("email vào học: lịch buổi rồi đủ 3 khối đúng thứ tự, ở cả html lẫn text", () => {
  const msg = buildEnrollmentAccessEmail({
    cohortTitle: "Lớp A",
    registeredEmail: "hocvien@example.test",
    sessions: [SESSION],
    zaloGroupInviteUrl: "https://zalo.me/g/abc",
    zaloBotChatUrl: BOT,
    webBaseUrl: WEB,
    supportPhone: "0900000000",
  });
  const order = ["Buổi 1", "Đăng nhập với Google", "hocvien@example.test", "Nhắn Bé Thông", BOT, "Vào nhóm Zalo", "https://zalo.me/g/abc"];
  for (const body of [msg.html, msg.text]) {
    let last = -1;
    for (const needle of order) {
      const at = body.indexOf(needle, last + 1);
      assert.ok(at > last, `thiếu hoặc sai thứ tự '${needle}'`);
      last = at;
    }
  }
  assert.match(msg.html, /href="https:\/\/app\.hungnghiepcungai\.test"/);
  assert.ok(msg.text.includes(WEB));
  assert.doesNotMatch(msg.html + msg.text, /https?:\/\/[^\s"<]*hungnghiepcungai\.com/);
  for (const support of ["support@hungnghiepcungai.com", "Zalo 0900000000"]) {
    assert.ok(visibleText(msg.html).includes(support), `html thiếu '${support}'`);
    assert.ok(msg.text.includes(support), `text thiếu '${support}'`);
  }
  assert.doesNotMatch(msg.html + msg.text, /\bbạn\b/);
  assert.doesNotMatch(msg.html, /alt="Mã QR/);
});

test("email vào học: không có số hỗ trợ ⇒ câu hỗ trợ chỉ nêu email, không in undefined", () => {
  const msg = buildEnrollmentAccessEmail({ cohortTitle: "Lớp A", registeredEmail: "a@example.test", sessions: [SESSION], zaloGroupInviteUrl: null, zaloBotChatUrl: BOT, webBaseUrl: WEB });
  for (const body of [visibleText(msg.html), msg.text]) {
    assert.match(body, /qua email support@hungnghiepcungai\.com\./);
    assert.doesNotMatch(body, /undefined/);
  }
});

test("email vào học: xưng theo danh xưng, chào bằng tên gọi; chưa có danh xưng thì anh/chị", () => {
  const base = { cohortTitle: "CB-K02", courseTitle: "Khoá Cơ bản", hoTen: " Nguyễn Thị  Lan ", registeredEmail: "a@example.test", sessions: [SESSION], zaloGroupInviteUrl: null, zaloBotChatUrl: BOT, webBaseUrl: WEB };
  const chi = buildEnrollmentAccessEmail({ ...base, danhXung: "chi" });
  assert.ok(chi.text.startsWith("Chào chị Lan,"));
  assert.match(chi.text, /Chị chỉ cần nhắn Bé Thông/);
  assert.match(chi.text, /đăng ký Khoá Cơ bản — lớp CB-K02/);
  assert.equal(chi.subject, "Chào mừng chị đến với lớp CB-K02 — 3 bước để sẵn sàng vào học");
  assert.doesNotMatch(chi.text, /anh\/chị|\banh\b/);
  const none = buildEnrollmentAccessEmail({ ...base, danhXung: null });
  assert.ok(none.text.startsWith("Chào anh/chị Lan,"));
  assert.match(none.text, /Anh\/chị chỉ cần/);
  const old = buildEnrollmentAccessEmail({ cohortTitle: "CB-K02", registeredEmail: "a@example.test", sessions: [], zaloGroupInviteUrl: null, zaloBotChatUrl: BOT });
  assert.ok(old.text.startsWith("Chào anh/chị,"));
  assert.match(old.text, /đã đăng ký lớp CB-K02\. /);
});

test("email vào học: lịch ghi đủ thứ, ngày, giờ Việt Nam", () => {
  const msg = buildEnrollmentAccessEmail({ cohortTitle: "A", registeredEmail: "a@example.test", sessions: [{ title: "X", start_time: "2026-10-16T12:00:00Z" }, { title: "Y", start_time: "2026-10-18T12:00:00Z" }], zaloGroupInviteUrl: null, zaloBotChatUrl: BOT });
  assert.match(msg.text, /Buổi 1 — X: 19:00 thứ Sáu, 16\/10\/2026/);
  assert.match(msg.text, /Buổi 2 — Y: 19:00 Chủ nhật, 18\/10\/2026/);
});

test("email vào học: có QR thì thêm ảnh, nút bot vẫn giữ", () => {
  const msg = buildEnrollmentAccessEmail({ cohortTitle: "Lớp A", registeredEmail: "a@example.test", sessions: [], zaloGroupInviteUrl: null, zaloBotChatUrl: BOT, zaloBotQrUrl: "https://cdn.example.test/qr.png", webBaseUrl: WEB });
  assert.match(msg.html, /<img src="https:\/\/cdn\.example\.test\/qr\.png"[^>]*alt="Mã QR/);
  assert.ok(msg.html.includes(`href="${BOT}"`));
});

test("email vào học: link nhóm null ⇒ bỏ hẳn khối 3, không có câu thay thế, lịch vẫn có", () => {
  const msg = buildEnrollmentAccessEmail({ cohortTitle: "Lớp A", registeredEmail: "a@example.test", sessions: [SESSION], zaloGroupInviteUrl: null, zaloBotChatUrl: BOT, webBaseUrl: WEB });
  assert.doesNotMatch(msg.html + msg.text, /nhóm Zalo|3\. |gửi sau/i);
  assert.ok(msg.html.includes("Buổi 1") && msg.text.includes("Buổi 1"));
  assert.ok(msg.text.includes(BOT));
});

test("email vào học: mọi dòng chữ hiển thị của html đều có trong text", () => {
  const msg = buildEnrollmentAccessEmail({ cohortTitle: "Lớp A", registeredEmail: "a@example.test", sessions: [SESSION], zaloGroupInviteUrl: "https://zalo.me/g/abc", zaloBotChatUrl: BOT, webBaseUrl: WEB });
  const buttons = new Set(["app.hungnghiepcungai.test"]);
  const words = visibleText(msg.html).split(/\s+/).filter((w) => w.length > 0);
  for (const word of words) {
    if (buttons.has(word)) continue;
    assert.ok(msg.text.includes(word), `text thiếu '${word}'`);
  }
});

test("email nhắc liên kết: cùng nội dung email vào học, chỉ khác tiêu đề", () => {
  const base = { cohortTitle: "Lớp A", registeredEmail: "a@example.test", sessions: [SESSION], zaloGroupInviteUrl: "https://zalo.me/g/abc", zaloBotChatUrl: BOT, webBaseUrl: WEB };
  const access = buildEnrollmentAccessEmail(base);
  const reminder = buildEnrollmentAccessEmail({ ...base, variant: "link_reminder" });
  assert.equal(reminder.subject, "Nhắc: anh/chị chưa nhắn Bé Thông — lớp Lớp A");
  assert.equal(reminder.html.replace(reminder.subject, ""), access.html.replace(access.subject, ""));
  assert.equal(reminder.text.replace(reminder.subject, ""), access.text.replace(access.subject, ""));
});

test("email vào học: không có webBaseUrl thì không bịa domain", () => {
  const msg = buildEnrollmentAccessEmail({ cohortTitle: "Lớp A", registeredEmail: "a@example.test", sessions: [], zaloGroupInviteUrl: null, zaloBotChatUrl: BOT });
  assert.doesNotMatch(msg.html + msg.text, /https:\/\/app\./);
  assert.ok(msg.text.includes("hệ thống học Hưng Nghiệp Cùng AI"));
  assert.doesNotMatch(msg.html, /Mở hệ thống học<\/a>/);
});

test("generic notification email escapes HTML while retaining a plain-text alternative", () => {
  const message = buildNotificationEmail({ title: "<b>Title</b>", body: "A & B", webBaseUrl: "https://app.hungnghiepcungai.test" });
  assert.equal(message.subject, "<b>Title</b>");
  assert.match(message.html, /&lt;b&gt;Title&lt;\/b&gt;/);
  assert.match(message.html, /A &amp; B/);
  assert.match(message.html, /<img src="https:\/\/app\.hungnghiepcungai\.test\/brand\/email-logo\.png" width="160" alt="Hưng Nghiệp Cùng AI">/);
  assert.equal(message.text, "<b>Title</b>\n\nA & B");
});

test("notification email không bịa URL ảnh khi thiếu web base URL", () => {
  const message = buildNotificationEmail({ title: "Thông báo", body: "Nội dung" });
  assert.doesNotMatch(message.html, /email-logo\.png/);
});

test("email nhắc học giữ copy duyệt, xưng hô và chỉ hiện khối nhóm khi có link", () => {
  const base = { sessionId: "42", sessionDate: "2026-10-16T12:00:00.000Z", durationMinutes: 120, lessonTitle: "Tự động hoá", sessionNumber: 2, totalSessions: 3, cohortTitle: "CB-K02", registeredEmail: "lan@example.test", hoTen: "Nguyễn Thị Lan", danhXung: null, isRescheduled: false, webBaseUrl: WEB } as const;
  const withoutGroup = buildSessionReminderEmail({ ...base, zaloGroupInviteUrl: null });
  assert.equal(withoutGroup.subject, "Nhắc lịch: Buổi 2 bắt đầu lúc 19:00 hôm nay");
  assert.match(withoutGroup.text, /^Chào anh\/chị Lan,/);
  assert.match(withoutGroup.text, /Hôm nay mình tiếp tục Tự động hoá — buổi 2\/3 của lớp CB-K02\./);
  assert.match(withoutGroup.text, /Hẹn gặp anh\/chị hôm nay\./);
  assert.doesNotMatch(withoutGroup.html + withoutGroup.text, /\bbạn\b|tối nay|nhóm Zalo/i);
  const changed = buildSessionReminderEmail({ ...base, danhXung: "chi", isRescheduled: true, zaloGroupInviteUrl: "https://zalo.me/g/session" });
  assert.equal(changed.subject, "Đổi giờ: Buổi 2 bắt đầu lúc 19:00 hôm nay");
  assert.match(changed.text, /^Lưu ý: buổi học đã đổi giờ\./);
  assert.match(changed.html + changed.text, /Vào nhóm Zalo lớp/);
  assert.doesNotMatch(changed.html + changed.text, /tối nay|\bbạn\b/i);
});

test("email nhắc học: link vào lớp riêng chỉ hiện khi là https, được escape, và không đổi gì khác khi vắng", () => {
  const base = { sessionId: "42", cohortId: "12", sessionDate: "2026-10-16T12:00:00.000Z", durationMinutes: 120, lessonTitle: "Tự động hoá", sessionNumber: 2, totalSessions: 3, cohortTitle: "CB-K02", registeredEmail: "lan@example.test", hoTen: "Nguyễn Thị Lan", danhXung: "chi", isRescheduled: false, zaloGroupInviteUrl: null, webBaseUrl: WEB } as const;
  const plain = buildSessionReminderEmail(base);
  const joinUrl = "https://zoom.us/w/123456789?tk=abc&pwd=xyz";
  const withLink = buildSessionReminderEmail({ ...base, joinUrl });
  assert.ok(withLink.text.includes(`Link vào lớp của chị (link riêng, vui lòng không chia sẻ):\n${joinUrl}`));
  assert.ok(withLink.html.includes('<a href="https://zoom.us/w/123456789?tk=abc&amp;pwd=xyz">https://zoom.us/w/123456789?tk=abc&amp;pwd=xyz</a>'));
  assert.ok(withLink.text.includes(`${WEB}/lop-cua-toi/12/buoi/42`), "vẫn giữ link trang buổi học");
  assert.ok(withLink.html.includes(`${WEB}/lop-cua-toi/12/buoi/42`));
  for (const vang of [undefined, null, ""] as const) {
    assert.deepEqual(buildSessionReminderEmail({ ...base, joinUrl: vang }), plain);
  }
  for (const khongHopLe of ["javascript:alert(1)", "http://zoom.us/j/1", "không phải url", "ftp://zoom.us/x"]) {
    assert.deepEqual(buildSessionReminderEmail({ ...base, joinUrl: khongHopLe }), plain);
  }
  const hostile = buildSessionReminderEmail({ ...base, joinUrl: 'https://zoom.us/j/1?x="><script>alert(1)</script>' });
  assert.doesNotMatch(hostile.html, /<script>/);
  assert.doesNotMatch(hostile.html, /href="[^"]*"[^>]*>[^<]*"><script/);
});

test("email nhắc học: dòng dự phòng Meeting ID + passcode chỉ in khi có ID; thiếu passcode thì chỉ in ID; ID nhóm 3-4-4", () => {
  const base = { sessionId: "42", sessionDate: "2026-10-16T12:00:00.000Z", durationMinutes: 120, lessonTitle: "Tự động hoá", sessionNumber: 2, totalSessions: 3, cohortTitle: "CB-K02", registeredEmail: "lan@example.test", hoTen: "Nguyễn Thị Lan", danhXung: null, isRescheduled: false, zaloGroupInviteUrl: null, webBaseUrl: WEB } as const;
  const plain = buildSessionReminderEmail(base);
  const both = buildSessionReminderEmail({ ...base, zoomMeetingId: "82370357497", zoomPasscode: "aB3<&>9" });
  assert.ok(both.text.includes("Nếu link không mở được: mở app Zoom → Join → nhập Meeting ID: 823 7035 7497 · Passcode: aB3<&>9"));
  assert.ok(both.html.includes("Meeting ID: 823 7035 7497 · Passcode: aB3&lt;&amp;&gt;9"));
  const idOnly = buildSessionReminderEmail({ ...base, zoomMeetingId: "82370357497", zoomPasscode: null });
  assert.ok(idOnly.text.includes("nhập Meeting ID: 823 7035 7497\n"));
  assert.doesNotMatch(idOnly.text + idOnly.html, /Passcode/);
  for (const vang of [undefined, null, "", "  "] as const) {
    assert.deepEqual(buildSessionReminderEmail({ ...base, zoomMeetingId: vang, zoomPasscode: "khong-in" }), plain, "thiếu ID ⇒ không in dòng nào, kể cả passcode");
  }
  assert.equal(formatZoomMeetingId("82370357497"), "823 7035 7497");
  assert.equal(formatZoomMeetingId("823 7035 7497"), "823 7035 7497");
  assert.equal(formatZoomMeetingId("8237035749"), "823 703 5749");
  assert.equal(formatZoomMeetingId("abc"), "abc");
  const withLink = buildSessionReminderEmail({ ...base, joinUrl: "https://zoom.us/w/1?tk=a", zoomMeetingId: "82370357497" });
  assert.ok(withLink.text.indexOf("Link vào lớp của") < withLink.text.indexOf("Nếu link không mở được"), "dòng dự phòng nằm sau link riêng");
});

test("thông báo trong app của nhắc học: câu giờ học; thêm link riêng và dòng dự phòng khi có; vắng thì chỉ câu giờ học", () => {
  const base = { sessionNumber: 2, sessionDate: "2026-10-16T12:00:00.000Z" };
  assert.equal(buildSessionReminderInAppBody(base), "Buổi 2 bắt đầu lúc 19:00 hôm nay.");
  assert.equal(
    buildSessionReminderInAppBody({ ...base, joinUrl: "https://zoom.us/w/1?tk=a&pwd=b", zoomMeetingId: "82370357497", zoomPasscode: "abc123" }),
    "Buổi 2 bắt đầu lúc 19:00 hôm nay. Link Zoom riêng của anh/chị: https://zoom.us/w/1?tk=a&pwd=b (vui lòng không chia sẻ). Nếu link không mở được: mở app Zoom → Join → nhập Meeting ID: 823 7035 7497 · Passcode: abc123",
  );
  assert.equal(
    buildSessionReminderInAppBody({ ...base, zoomMeetingId: "82370357497" }),
    "Buổi 2 bắt đầu lúc 19:00 hôm nay. Nếu link không mở được: mở app Zoom → Join → nhập Meeting ID: 823 7035 7497",
  );
  assert.equal(buildSessionReminderInAppBody({ ...base, joinUrl: "javascript:alert(1)", zoomMeetingId: null, zoomPasscode: "khong-in" }), "Buổi 2 bắt đầu lúc 19:00 hôm nay.");
});

test("email cảm ơn: chỉ hiện từng khối theo dữ liệu hiện tại và không dùng bạn", () => {
  const base = {
    cohortId: "42",
    courseTitle: "Khoá Cơ bản",
    cohortTitle: "CB-K02",
    hoTen: "Nguyễn Thị Lan",
    danhXung: "chi" as const,
    totalSessions: 3,
    assignmentDeadline: new Date("2026-10-18T16:59:59.000Z"),
    zaloGroupInviteUrl: "https://zalo.me/g/lop",
    dongYNhanTin: true,
    surveyAvailable: true,
    hasSubmittedSurvey: false,
    webBaseUrl: WEB,
  };
  const pending = buildThankYouEmail(base);
  assert.equal(pending.subject, "Cảm ơn chị đã dành 3 buổi học cùng Hưng Nghiệp Cùng AI");
  assert.match(pending.text, /^Chào chị Lan,/);
  assert.match(pending.html + pending.text, /Bài tập thực hành/);
  assert.match(pending.html + pending.text, /Nhóm Zalo lớp vẫn mở để trao đổi và chia sẻ cách áp dụng/);
  assert.match(pending.html + pending.text, /Góp ý về khoá học/);
  assert.match(pending.html + pending.text, /tự động hoá quy trình/);
  assert.match(pending.text, /https:\/\/app\.hungnghiepcungai\.test\/lop-cua-toi\/42\/khao-sat/);
  assert.doesNotMatch(pending.html + pending.text, /\bbạn\b/i);
  for (const body of [pending.text, visibleText(pending.html)]) assert.ok(body.includes("đến hết ngày 18/10/2026."), "hạn 16:59Z phải hiện đúng ngày Việt Nam ở cả text và html");

  const nextVietnamDay = buildThankYouEmail({ ...base, assignmentDeadline: new Date("2026-10-18T17:00:00.000Z") });
  for (const body of [nextVietnamDay.text, visibleText(nextVietnamDay.html)]) assert.ok(body.includes("đến hết ngày 19/10/2026."), "mốc qua nửa đêm Việt Nam phải hiện ngày kế tiếp ở cả text và html");

  const submitted = buildThankYouEmail({ ...base, assignmentDeadline: null, zaloGroupInviteUrl: null, dongYNhanTin: false, hasSubmittedSurvey: true, danhXung: null });
  assert.match(submitted.text, /^Chào anh\/chị Lan,/);
  assert.match(submitted.html + submitted.text, /Cảm ơn anh\/chị đã gửi góp ý\./);
  assert.doesNotMatch(submitted.html + submitted.text, /Góp ý về khoá học|\/khao-sat|Bài tập thực hành|Nhóm Zalo lớp|tự động hoá quy trình|\bbạn\b/i);

  const unavailable = buildThankYouEmail({ ...base, surveyAvailable: false });
  assert.doesNotMatch(unavailable.html + unavailable.text, /Góp ý về khoá học|\/khao-sat|Cảm ơn anh\/chị đã gửi góp ý\./);
});

test("zalo link email nêu tên Zalo + giờ VN, chứa nút huỷ trỏ đúng unlinkUrl, cả html lẫn text", () => {
  const message = buildZaloLinkEmail({
    zaloDisplayName: "Nguyễn Văn A",
    unlinkUrl: "https://app.hungnghiepcungai.com/huy-lien-ket-zalo?t=abc.def",
    linkedAt: new Date("2026-09-22T10:00:00Z"), // 17:00 giờ VN (UTC+7)
    webBaseUrl: "https://app.hungnghiepcungai.com",
  });

  assert.match(message.html, /Nguyễn Văn A/);
  assert.match(message.html, /src="https:\/\/app\.hungnghiepcungai\.com\/brand\/email-logo\.png"/);
  assert.match(message.html, /href="https:\/\/app\.hungnghiepcungai\.com\/huy-lien-ket-zalo\?t=abc\.def"/);
  assert.match(message.text, /https:\/\/app\.hungnghiepcungai\.com\/huy-lien-ket-zalo\?t=abc\.def/);
  assert.match(message.text, /Nguyễn Văn A/);
  // Không khẳng định định dạng giờ chính xác (phụ thuộc ICU của runtime) — chỉ khẳng định GIỜ VN
  // (17h) có mặt, khác giờ UTC gốc (10h) — chứng minh có quy đổi timezone, không phải in thẳng UTC.
  assert.match(message.text, /17:00|5:00 CH|5:00 chiều|17h/i);
  assert.doesNotMatch(message.subject + message.html + message.text, /\b[Bb]ạn\b/);
  assert.match(message.text, /Không phải anh\/chị\? Hu\u1ef7 liên kết: https:/u);
  assert.match(message.html, /<p>Nếu đây không phải anh\/chị, bấm nút dưới đây để hu\u1ef7 liên kết ngay:<\/p>/u);
  assert.match(message.html, />Không phải tôi — hu\u1ef7 liên kết<\/a>/u);
  assert.doesNotMatch((message.subject + message.html + message.text).normalize("NFD"), /[uU]\u0309[yY]/u, "chính tả đã chốt là 'huỷ', không phải 'hủy'");
});

test("zalo link email escape HTML trong tên hiển thị Zalo (phòng XSS qua display_name tự khai)", () => {
  const message = buildZaloLinkEmail({
    zaloDisplayName: '<img src=x onerror=alert(1)>',
    unlinkUrl: "https://app.hungnghiepcungai.com/huy-lien-ket-zalo?t=abc.def",
    linkedAt: new Date("2026-09-22T10:00:00Z"),
  });

  assert.doesNotMatch(message.html, /<img/);
  assert.match(message.html, /&lt;img/);
});

test("email liên kết Zalo xưng theo danh xưng, không đổi tên Zalo", () => {
  const base = { zaloDisplayName: "Lan", unlinkUrl: "https://app.hungnghiepcungai.test/huy-lien-ket-zalo?t=x", linkedAt: new Date("2026-09-22T10:00:00Z") };
  const chi = buildZaloLinkEmail({ ...base, danhXung: "chi" });
  assert.equal(chi.subject, "Tài khoản Zalo vừa được liên kết với tài khoản của chị");
  assert.match(chi.text, /Không phải chị\? Hu\u1ef7 liên kết: https:/u);
  assert.match(chi.html, /<p>Nếu đây không phải chị, bấm nút dưới đây để hu\u1ef7 liên kết ngay:<\/p>/u);
  assert.match(chi.html, />Không phải tôi — hu\u1ef7 liên kết<\/a>/u);
  assert.doesNotMatch((chi.subject + chi.html + chi.text).normalize("NFD"), /[uU]\u0309[yY]/u, "chính tả đã chốt là 'huỷ', không phải 'hủy'");
  assert.doesNotMatch(chi.html + chi.text, /anh\/chị/);
  const none = buildZaloLinkEmail(base);
  assert.match(none.text, /Không phải anh\/chị\?/);
  const anh = buildZaloLinkEmail({ ...base, danhXung: "anh" });
  assert.match(anh.text, /Không phải anh\? Hu\u1ef7 liên kết: https:/u);
  assert.match(anh.html, /<p>Nếu đây không phải anh, bấm nút dưới đây để hu\u1ef7 liên kết ngay:<\/p>/u);
  assert.match(anh.html, />Không phải tôi — hu\u1ef7 liên kết<\/a>/u);
});

const CHUNG_NHAN_BASE = {
  hoTen: "Nguyễn Thị Hằng",
  danhXung: null as "anh" | "chi" | null,
  tenKhoa: "Khoá cơ bản — Ứng dụng AI trong công việc",
  tenLop: "CB-K02",
  soBuoi: 3,
  ngayBatDau: "2026-10-16",
  ngayKetThuc: "2026-10-23",
  ma: "7K2M-9QXA-4TBD",
  webBaseUrl: "https://app.example.test",
};

test("email chứng nhận: tiêu đề, ngày dd/mm/yyyy, link tra cứu, số buổi bằng chữ ở đầu câu", () => {
  const email = buildChungNhanEmail(CHUNG_NHAN_BASE);
  assert.equal(email.subject, "Chứng nhận hoàn thành — Khoá cơ bản — Ứng dụng AI trong công việc");
  for (const body of [email.text, email.html]) {
    assert.match(body, /diễn ra từ 16\/10\/2026 đến 23\/10\/2026/);
    assert.match(body, /Ba buổi học đã kết thúc, nhưng phần quan trọng nhất bắt đầu từ đây/);
    assert.match(body, /https:\/\/app\.example\.test\/chung-nhan\/7K2M-9QXA-4TBD/);
    assert.match(body, /được đính kèm trong email này dưới dạng PDF/);
  }
  assert.match(email.text, /^Chào anh\/chị Hằng,/);
});

test("email chứng nhận: xưng theo danh xưng, NULL ⇒ anh/chị viết hoa đầu câu, không có 'bạn' hay Otanic", () => {
  const anh = buildChungNhanEmail({ ...CHUNG_NHAN_BASE, danhXung: "anh" });
  assert.match(anh.text, /^Chào anh Hằng,/);
  assert.match(anh.text, /Chúc mừng anh đã hoàn thành/);
  assert.match(anh.text, /\nAnh cũng có thể xem và tải lại chứng nhận tại:/);
  const chi = buildChungNhanEmail({ ...CHUNG_NHAN_BASE, danhXung: "chi" });
  assert.match(chi.text, /\nChị cũng có thể xem và tải lại chứng nhận tại:/);
  const none = buildChungNhanEmail(CHUNG_NHAN_BASE);
  assert.match(none.text, /\nAnh\/chị cũng có thể xem và tải lại chứng nhận tại:/);
  for (const email of [anh, chi, none]) {
    for (const body of [email.text, email.html, email.subject]) {
      assert.doesNotMatch(body, /\bbạn\b/i);
      assert.doesNotMatch(body, /otanic/i);
    }
  }
});

test("số buổi bằng chữ: 3 ⇒ Ba, 9 ⇒ Chín, 12 ⇒ Mười hai, 13 trở lên giữ chữ số", () => {
  assert.equal(soBuoiDauCau(3), "Ba");
  assert.equal(soBuoiDauCau(9), "Chín");
  assert.equal(soBuoiDauCau(12), "Mười hai");
  assert.equal(soBuoiDauCau(13), "13");
  assert.match(buildChungNhanEmail({ ...CHUNG_NHAN_BASE, soBuoi: 9 }).text, /Chín buổi học đã kết thúc/);
});

test("email chứng nhận escape dữ liệu động trong html", () => {
  const email = buildChungNhanEmail({ ...CHUNG_NHAN_BASE, tenKhoa: "<b>Khoá</b>", tenLop: "A&B", hoTen: "Lê <i>X</i>" });
  assert.doesNotMatch(email.html, /<b>Khoá<\/b>/);
  assert.match(email.html, /&lt;b&gt;Khoá&lt;\/b&gt;/);
  assert.match(email.html, /A&amp;B/);
});

const HOC_BU_BASE = {
  hoTen: "Nguyễn Thị Hằng",
  tenBuoi: "Viết prompt hiệu quả",
  soThuTu: 2,
  lopGoc: "CB-K01",
  lopBu: "CB-K02",
  sessionDate: "2026-10-20T12:00:00.000Z",
  buoiBuId: "901",
  cohortGocId: "12",
  webBaseUrl: WEB,
};

test("email xếp học bù: tiêu đề, giờ VN, lớp gốc và lớp bù, link buổi bù, xưng hô theo danh xưng", () => {
  const cases: Array<["anh" | "chi" | null, string]> = [["anh", "anh"], ["chi", "chị"], [null, "anh/chị"]];
  for (const [danhXung, xung] of cases) {
    const email = buildHocBuScheduledEmail({ ...HOC_BU_BASE, danhXung });
    assert.equal(email.subject, "Lịch học bù: Buổi 2 — Viết prompt hiệu quả");
    assert.equal(
      email.text,
      `Chào ${xung} Hằng,\n\nĐội ngũ đã xếp cho ${xung} học bù Viết prompt hiệu quả (buổi 2 của lớp CB-K01) cùng lớp CB-K02, vào 19:00 ngày 20/10/2026.\n\n` +
        `Xem buổi học\n${WEB}/lop-cua-toi/12/buoi/901\n\nKhi vào học, ${xung} điểm danh như buổi thường để được tính đủ buổi. Hoàn thành học bù và bài tập bắt buộc, ${xung} sẽ được cấp chứng nhận hoàn thành khoá học.\n\nĐội ngũ Hưng Nghiệp Cùng AI`,
    );
    assert.match(email.html, new RegExp(`href="${WEB}/lop-cua-toi/12/buoi/901"`));
    assert.doesNotMatch(`${email.text}${visibleText(email.html)}`, /\bbạn\b|otanic/i);
  }
});

test("email huỷ học bù: tiêu đề theo số buổi, nêu buổi và giờ đã huỷ, hẹn báo lịch mới", () => {
  const email = buildHocBuCancelledEmail({ ...HOC_BU_BASE, danhXung: "chi" });
  assert.equal(email.subject, "Huỷ lịch học bù buổi 2");
  assert.equal(email.text, "Chào chị Hằng,\n\nLịch học bù Viết prompt hiệu quả vào 19:00 ngày 20/10/2026 đã được huỷ. Đội ngũ sẽ báo lịch mới khi có.\n\nĐội ngũ Hưng Nghiệp Cùng AI");
  assert.doesNotMatch(visibleText(buildHocBuCancelledEmail({ ...HOC_BU_BASE, danhXung: null }).html), /\bbạn\b/i);
});

test("email học bù escape dữ liệu động trong html", () => {
  const email = buildHocBuScheduledEmail({ ...HOC_BU_BASE, danhXung: null, tenBuoi: "<b>Buổi</b>", lopBu: "A&B" });
  assert.doesNotMatch(email.html, /<b>Buổi<\/b>/);
  assert.match(email.html, /&lt;b&gt;Buổi&lt;\/b&gt;/);
  assert.match(email.html, /A&amp;B/);
});

test("email vào học báo buổi trực tuyến được ghi hình và chuyển chữ bằng AI bên ngoài, kèm link chính sách theo web của môi trường", () => {
  const cau = "Các buổi học trực tuyến được ghi hình và ghi âm để học viên xem lại, và được lưu lâu dài. Khung chat và tiếng riêng của từng người trong buổi cũng được lưu lâu dài, nhưng chỉ giảng viên được phân công lớp và quản trị học vụ được truy cập. Tiếng trong buổi được chuyển thành chữ làm phụ đề, có dùng dịch vụ AI bên ngoài. Hưng Nghiệp Cùng AI có thể cắt phần giảng của giảng viên để đăng lên mạng; đoạn nào có hình, tiếng hoặc tên của học viên thì sẽ hỏi học viên đó trước khi đăng.";
  const base = { cohortTitle: "Lớp A", registeredEmail: "a@example.test", sessions: [SESSION], zaloGroupInviteUrl: null, zaloBotChatUrl: BOT };
  const msg = buildEnrollmentAccessEmail({ ...base, webBaseUrl: `${WEB}/duong-dan-thua` });
  assert.ok(visibleText(msg.html).includes(cau));
  assert.ok(msg.text.includes(`${cau} Chi tiết: Chính sách quyền riêng tư — ${WEB}/chinh-sach-quyen-rieng-tu#ghi-hinh`));
  assert.match(msg.html, /<a href="https:\/\/app\.hungnghiepcungai\.test\/chinh-sach-quyen-rieng-tu#ghi-hinh">Chính sách quyền riêng tư<\/a>/);

  const khongWeb = buildEnrollmentAccessEmail(base);
  assert.ok(khongWeb.text.includes(`${cau} Chi tiết ở trang Chính sách quyền riêng tư trong hệ thống học.`));
  assert.doesNotMatch(khongWeb.html, /chinh-sach-quyen-rieng-tu/);
});

test("email nhắc lịch: link buổi học nằm dưới lớp chứa buổi; học bù đi qua lớp gốc; thiếu lớp (thông báo cũ) ⇒ link ngắn /buoi/<mã>", () => {
  const base = { sessionId: "42", sessionDate: "2026-10-16T12:00:00.000Z", durationMinutes: 120, lessonTitle: "Tự động hoá", sessionNumber: 2, totalSessions: 3, cohortTitle: "CB-K02", registeredEmail: "lan@example.test", hoTen: "Nguyễn Thị Lan", danhXung: null, isRescheduled: false, zaloGroupInviteUrl: null, webBaseUrl: WEB } as const;
  const own = buildSessionReminderEmail({ ...base, cohortId: "12" });
  assert.ok(own.text.includes(`Vào lớp học\n${WEB}/lop-cua-toi/12/buoi/42\n`), own.text);
  assert.ok(own.html.includes(`href="${WEB}/lop-cua-toi/12/buoi/42"`));
  assert.doesNotMatch(own.text + own.html, new RegExp(`${WEB.replace(/\./g, "\\.")}/buoi/`));
  const makeUp = buildSessionReminderEmail({ ...base, cohortId: "12", hocBu: { cohortGocId: "7" } });
  assert.ok(makeUp.text.includes(`${WEB}/lop-cua-toi/7/buoi/42`));
  assert.doesNotMatch(makeUp.text, /lop-cua-toi\/12\//);
  const legacy = buildSessionReminderEmail(base);
  assert.ok(legacy.text.includes(`${WEB}/buoi/42`));
});
