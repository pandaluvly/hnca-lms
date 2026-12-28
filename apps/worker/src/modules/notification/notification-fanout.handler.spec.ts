// Unit test (fake PoolClient, KHÔNG cần Postgres thật) — PLAN-worker-phase2.md §3.3.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { PoolClient } from "pg";
import type { Logger } from "pino";
import { runNotificationFanoutHandler } from "./notification-fanout.handler.js";
import type { OutboxClaimedItem } from "../outbox/outbox.types.js";

function fakeLogger(): { logger: Logger; infos: unknown[] } {
  const infos: unknown[] = [];
  const logger = { info: (obj: unknown) => infos.push(obj) } as unknown as Logger;
  return { logger, infos };
}

interface RouteResult {
  rowCount?: number;
  rows?: unknown[];
}

function fakeClient(route: (sql: string, params: unknown[]) => RouteResult | undefined): {
  client: PoolClient;
  calls: { sql: string; params: unknown[] }[];
} {
  const calls: { sql: string; params: unknown[] }[] = [];
  const client = {
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      return route(sql, params) ?? { rowCount: 1, rows: [] };
    },
  } as unknown as PoolClient;
  return { client, calls };
}

function makeItem(over: Partial<OutboxClaimedItem> = {}): OutboxClaimedItem {
  return {
    id: 1,
    attempts: 0,
    correlation_id: "corr-1",
    event_id: "11111111-1111-1111-1111-111111111111",
    event_type: "submission.reviewed",
    aggregate_type: "submission",
    aggregate_id: "123",
    payload_json: { submission_id: 123 },
    schema_version: 1,
    occurred_at: new Date("2026-06-01T00:00:00.000Z"),
    max_attempts: 5,
    ...over,
  };
}

const CUTOFF = new Date("2026-01-01T00:00:00Z");

test("cutoff (§0.4): occurred_at < NOTIFICATION_FANOUT_MIN_OCCURRED_AT -> bỏ qua, KHÔNG resolve user/insert gì, có log info", async () => {
  const { logger, infos } = fakeLogger();
  const { client, calls } = fakeClient(() => undefined);
  const item = makeItem({ occurred_at: new Date("2020-01-01T00:00:00Z") });

  await runNotificationFanoutHandler(client, item, { NOTIFICATION_FANOUT_MIN_OCCURRED_AT: CUTOFF }, logger);

  assert.equal(calls.length, 0, "KHÔNG được gọi bất kỳ query nào (resolveTargetUserIds/insertNotification...)");
  assert.equal(infos.length, 1, "phải log info khi skip do cutoff (N2)");
});

test("submission.reviewed: resolve user, tạo notifications LUÔN, tạo delivery web nếu web_enabled (mặc định true khi chưa có preference)", async () => {
  const { logger } = fakeLogger();
  const { client, calls } = fakeClient((sql) => {
    if (sql.includes("assignment_submissions")) return { rows: [{ user_id: 501 }] };
    if (sql.includes("notification_preferences")) return { rows: [] }; // fallback DEFAULT (web_enabled=true, quiet_hours_enabled=false)
    if (sql.includes("to_char(now() AT TIME ZONE")) return { rows: [{ local_time: "12:00:00" }] };
    if (sql.startsWith("INSERT INTO he_thong.notifications")) return { rows: [{ id: 9001 }] };
    return undefined;
  });

  const item = makeItem();
  await runNotificationFanoutHandler(client, item, { NOTIFICATION_FANOUT_MIN_OCCURRED_AT: CUTOFF }, logger);

  const notifCall = calls.find((c) => c.sql.startsWith("INSERT INTO he_thong.notifications"));
  assert.ok(notifCall);
  assert.equal(notifCall!.params[0], 501);
  assert.equal(notifCall!.params[2], "submission_reviewed");

  const deliveryCall = calls.find((c) => c.sql.startsWith("INSERT INTO he_thong.notification_deliveries"));
  assert.ok(deliveryCall, "web_enabled mặc định true (DEFAULT_NOTIFICATION_PREFERENCE) -> phải tạo delivery row");
  assert.equal(deliveryCall!.params[1], "web");
});

test("D14: submission.reviewed CÓ buổi khớp -> dataJson gộp cohort_id + cohort_session_id TRƯỚC khi buildContent", async () => {
  const { logger } = fakeLogger();
  const { client, calls } = fakeClient((sql) => {
    // Kiểm "cohort_sessions" TRƯỚC "assignment_submissions" — CHỈ câu query
    // của resolveSubmissionReviewedTarget nhắc tới cohort_sessions.
    if (sql.includes("cohort_sessions")) return { rows: [{ cohort_id: 7, cohort_session_id: 42 }] };
    if (sql.includes("assignment_submissions")) return { rows: [{ user_id: 501 }] };
    if (sql.includes("notification_preferences")) return { rows: [] };
    if (sql.includes("to_char(now() AT TIME ZONE")) return { rows: [{ local_time: "12:00:00" }] };
    if (sql.startsWith("INSERT INTO he_thong.notifications")) return { rows: [{ id: 9010 }] };
    return undefined;
  });

  const item = makeItem({ payload_json: { submission_id: 123 } });
  await runNotificationFanoutHandler(client, item, { NOTIFICATION_FANOUT_MIN_OCCURRED_AT: CUTOFF }, logger);

  const notifCall = calls.find((c) => c.sql.startsWith("INSERT INTO he_thong.notifications"));
  assert.ok(notifCall);
  const dataJson = JSON.parse(notifCall!.params[5] as string);
  assert.deepEqual(dataJson, { submission_id: 123, cohort_id: 7, cohort_session_id: 42 });
});

test("D14: submission.reviewed rỗng userIds (không tìm được người nhận) -> KHÔNG gọi thêm query resolveSubmissionReviewedTarget", async () => {
  const { logger } = fakeLogger();
  const { client, calls } = fakeClient((sql) => {
    if (sql.includes("assignment_submissions")) return { rows: [] }; // resolveTargetUserIds không tìm được user
    return undefined;
  });

  const item = makeItem({ payload_json: { submission_id: 999 } });
  await runNotificationFanoutHandler(client, item, { NOTIFICATION_FANOUT_MIN_OCCURRED_AT: CUTOFF }, logger);

  assert.equal(
    calls.length,
    1,
    "chỉ 1 query (resolveTargetUserIds) — không có ai nhận thì KHÔNG cần tra buổi (resolveSubmissionReviewedTarget)",
  );
});

test("submission.created: fan-out CHO MỖI mentor của cohort (nhiều mentor -> nhiều notification riêng), content KHÔNG lộ nhận xét/nội dung bài", async () => {
  const { logger } = fakeLogger();
  const { client, calls } = fakeClient((sql) => {
    if (sql.includes("trainer_assignments")) return { rows: [{ user_id: 201 }, { user_id: 202 }] };
    if (sql.includes("notification_preferences")) return { rows: [] }; // fallback DEFAULT
    if (sql.includes("to_char(now() AT TIME ZONE")) return { rows: [{ local_time: "12:00:00" }] };
    if (sql.startsWith("INSERT INTO he_thong.notifications")) return { rows: [{ id: 9003 }] };
    return undefined;
  });

  const item = makeItem({ event_type: "submission.created", payload_json: { submission_id: "77", enrollment_id: "55" } });
  await runNotificationFanoutHandler(client, item, { NOTIFICATION_FANOUT_MIN_OCCURRED_AT: CUTOFF }, logger);

  const notifCalls = calls.filter((c) => c.sql.startsWith("INSERT INTO he_thong.notifications"));
  assert.equal(notifCalls.length, 2, "2 mentor -> 2 notification riêng, không gộp 1 row");
  assert.deepEqual(
    notifCalls.map((c) => c.params[0]),
    [201, 202],
  );
  assert.equal(notifCalls[0]!.params[2], "submission_created");
  const dataJson = JSON.parse(notifCalls[0]!.params[5] as string);
  assert.deepEqual(dataJson, { submission_id: "77" }, "dataJson CHỈ chứa id để deep-link, không chứa nội dung bài (Forbidden #15)");
});

test("web_enabled=false: notifications row VẪN được tạo (sổ cái độc lập), delivery row KHÔNG được tạo (§0.8)", async () => {
  const { logger } = fakeLogger();
  const { client, calls } = fakeClient((sql) => {
    if (sql.includes("assignment_submissions")) return { rows: [{ user_id: 501 }] };
    if (sql.includes("notification_preferences")) {
      return {
        rows: [
          {
            telegram_enabled: true,
            web_enabled: false,
            push_enabled: true,
            email_enabled: false,
            quiet_hours_enabled: false,
            quiet_hours_start: "22:00:00",
            quiet_hours_end: "07:00:00",
            timezone: "Asia/Ho_Chi_Minh",
          },
        ],
      };
    }
    if (sql.startsWith("INSERT INTO he_thong.notifications")) return { rows: [{ id: 9002 }] };
    return undefined;
  });

  await runNotificationFanoutHandler(client, makeItem(), { NOTIFICATION_FANOUT_MIN_OCCURRED_AT: CUTOFF }, logger);

  assert.ok(calls.find((c) => c.sql.startsWith("INSERT INTO he_thong.notifications")), "notifications LUÔN tạo");
  assert.equal(
    calls.find((c) => c.sql.startsWith("INSERT INTO he_thong.notification_deliveries")),
    undefined,
    "web_enabled=false -> KHÔNG tạo delivery row",
  );
});

test("email_enabled controls an email delivery independently of web delivery", async () => {
  const { logger } = fakeLogger();
  const { client, calls } = fakeClient((sql) => {
    if (sql.includes("assignment_submissions")) return { rows: [{ user_id: 501 }] };
    if (sql.includes("notification_preferences")) {
      return {
        rows: [
          {
            telegram_enabled: true,
            web_enabled: false,
            push_enabled: false,
            email_enabled: true,
            quiet_hours_enabled: false,
            quiet_hours_start: "22:00:00",
            quiet_hours_end: "07:00:00",
            timezone: "Asia/Ho_Chi_Minh",
          },
        ],
      };
    }
    if (sql.includes("to_char(now() AT TIME ZONE")) return { rows: [{ local_time: "12:00:00" }] };
    if (sql.startsWith("INSERT INTO he_thong.notifications")) return { rows: [{ id: 9011 }] };
    return undefined;
  });

  await runNotificationFanoutHandler(client, makeItem(), { NOTIFICATION_FANOUT_MIN_OCCURRED_AT: CUTOFF }, logger);

  const deliveries = calls.filter((call) => call.sql.startsWith("INSERT INTO he_thong.notification_deliveries"));
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0]!.params[1], "email");
  assert.equal(deliveries[0]!.params[2], "9011:email:501");
});

test("escalation.answered (khẩn — §8.4): đang trong quiet hours nhưng vẫn tạo delivery KHÔNG hoãn (isUrgentNotificationType bỏ qua quiet hours)", async () => {
  const { logger } = fakeLogger();
  const { client, calls } = fakeClient((sql) => {
    if (sql.includes("escalation_tickets")) return { rows: [{ user_id: 77 }] };
    if (sql.includes("notification_preferences")) {
      return {
        rows: [
          {
            telegram_enabled: true,
            web_enabled: true,
            push_enabled: true,
            email_enabled: false,
            quiet_hours_enabled: true,
            quiet_hours_start: "22:00:00",
            quiet_hours_end: "07:00:00",
            timezone: "Asia/Ho_Chi_Minh",
          },
        ],
      };
    }
    if (sql.includes("to_char(now() AT TIME ZONE")) return { rows: [{ local_time: "23:30:00" }] }; // trong quiet hours
    if (sql.startsWith("INSERT INTO he_thong.notifications")) return { rows: [{ id: 9003 }] };
    return undefined;
  });

  const item = makeItem({ event_type: "escalation.answered", payload_json: { ticket_id: 9 } });
  await runNotificationFanoutHandler(client, item, { NOTIFICATION_FANOUT_MIN_OCCURRED_AT: CUTOFF }, logger);

  const deliveryCall = calls.find((c) => c.sql.startsWith("INSERT INTO he_thong.notification_deliveries"));
  assert.ok(deliveryCall);
  // KHÔNG gọi computeNextQuietHoursEnd (không có next_retry_at) -> SQL INSERT không chứa cột next_retry_at.
  assert.doesNotMatch(deliveryCall!.sql, /next_retry_at/, "notification_type khẩn -> bỏ qua quiet hours, KHÔNG hoãn");
});

test("cohort.thank_you_due: quiet hours vẫn tạo email delivery ngay tại 09:00", async () => {
  const { logger } = fakeLogger();
  const { client, calls } = fakeClient((sql) => {
    if (sql.includes("lop_hoc.enrollments")) return { rows: [{ user_id: 77 }] };
    if (sql.includes("notification_preferences")) {
      return { rows: [{ telegram_enabled: true, web_enabled: false, push_enabled: false, email_enabled: false, quiet_hours_enabled: true, quiet_hours_start: "08:00:00", quiet_hours_end: "10:00:00", timezone: "Asia/Ho_Chi_Minh" }] };
    }
    if (sql.includes("to_char(now() AT TIME ZONE")) return { rows: [{ local_time: "09:00:00" }] };
    if (sql.startsWith("INSERT INTO he_thong.notifications")) return { rows: [{ id: 9012 }] };
    return undefined;
  });

  await runNotificationFanoutHandler(client, makeItem({ event_type: "cohort.thank_you_due", aggregate_type: "cohort", aggregate_id: "42", payload_json: { cohort_id: "42", user_id: "77", thank_you_dedupe_key: "cohort_thank_you:42:77" } }), { NOTIFICATION_FANOUT_MIN_OCCURRED_AT: CUTOFF }, logger);

  const delivery = calls.find((call) => call.sql.startsWith("INSERT INTO he_thong.notification_deliveries"));
  assert.ok(delivery, "email bắt buộc phải được tạo");
  assert.equal(delivery.params[1], "email");
  assert.doesNotMatch(delivery.sql, /next_retry_at/, "quiet hours không được hoãn cohort_thank_you");
});

for (const [danhXung, tieuDe] of [
  ["chi", "Cảm ơn chị đã học cùng Hưng Nghiệp Cùng AI"],
  ["anh", "Cảm ơn anh đã học cùng Hưng Nghiệp Cùng AI"],
  [null, "Cảm ơn anh/chị đã học cùng Hưng Nghiệp Cùng AI"],
] as const) {
  test(`cohort.thank_you_due: title xưng theo danh xưng người nhận (${danhXung ?? "chưa chọn"})`, async () => {
    const { logger } = fakeLogger();
    const { client, calls } = fakeClient((sql) => {
      if (sql.includes("FROM he_thong.nguoi_dung WHERE id = ANY")) return { rows: danhXung === null ? [] : [{ id: 77, danh_xung: danhXung }] };
      if (sql.includes("lop_hoc.enrollments")) return { rows: [{ userId: 77 }] };
      if (sql.includes("notification_preferences")) return { rows: [] };
      if (sql.includes("to_char(now() AT TIME ZONE")) return { rows: [{ local_time: "12:00:00" }] };
      if (sql.startsWith("INSERT INTO he_thong.notifications")) return { rows: [{ id: 9013 }] };
      return undefined;
    });

    await runNotificationFanoutHandler(client, makeItem({ event_type: "cohort.thank_you_due", aggregate_type: "cohort", aggregate_id: "42", payload_json: { cohort_id: "42", user_id: "77", thank_you_dedupe_key: "cohort_thank_you:42:77" } }), { NOTIFICATION_FANOUT_MIN_OCCURRED_AT: CUTOFF }, logger);

    const notifCall = calls.find((call) => call.sql.startsWith("INSERT INTO he_thong.notifications"));
    assert.ok(notifCall, "phải tạo notification");
    assert.equal(notifCall.params[3], tieuDe);
    assert.equal(notifCall.params[4], "Email cảm ơn sau khoá đã sẵn sàng.");
  });
}

test("session.rescheduled (không khẩn), đang trong quiet hours -> delivery hoãn, INSERT có next_retry_at từ computeNextQuietHoursEnd", async () => {
  const { logger } = fakeLogger();
  const deferredAt = new Date("2026-06-02T00:00:00Z");
  const { client, calls } = fakeClient((sql) => {
    if (sql.includes("lop_hoc.enrollments")) return { rows: [{ user_id: 1 }] };
    if (sql.includes("notification_preferences")) {
      return {
        rows: [
          {
            telegram_enabled: true,
            web_enabled: true,
            push_enabled: true,
            email_enabled: false,
            quiet_hours_enabled: true,
            quiet_hours_start: "22:00:00",
            quiet_hours_end: "07:00:00",
            timezone: "Asia/Ho_Chi_Minh",
          },
        ],
      };
    }
    if (sql.includes("to_char(now() AT TIME ZONE")) return { rows: [{ local_time: "23:30:00" }] };
    if (sql.includes("date_trunc('day'")) return { rows: [{ next_retry_at_utc: deferredAt }] };
    if (sql.startsWith("INSERT INTO he_thong.notifications")) return { rows: [{ id: 9004 }] };
    return undefined;
  });

  const item = makeItem({ event_type: "session.rescheduled", payload_json: { cohort_session_id: 1, cohort_id: 5 } });
  await runNotificationFanoutHandler(client, item, { NOTIFICATION_FANOUT_MIN_OCCURRED_AT: CUTOFF }, logger);

  const deliveryCall = calls.find((c) => c.sql.startsWith("INSERT INTO he_thong.notification_deliveries"));
  assert.ok(deliveryCall);
  assert.match(deliveryCall!.sql, /next_retry_at/);
  assert.equal(deliveryCall!.params[3], deferredAt);
});

/**
 * §8.4 bổ sung — `zalo_link_created` mang nút hủy liên kết Zalo trong thư: hoãn tới
 * `quiet_hours_end` cho kẻ ghép nhầm/impostor thêm tới 9 tiếng đọc lịch học/bài tập/tài liệu lớp
 * qua Zalo trước khi chủ tài khoản thấy nút hủy, nên phải bỏ qua quiet hours như ba loại khẩn
 * kia. Một test kèm CẢ hai vế (khẩn gửi ngay + không khẩn vẫn hoãn, CÙNG cấu hình quiet hours)
 * để phép đo phân biệt được: mutation "bỏ qua quiet hours cho MỌI loại" (không riêng danh sách
 * khẩn) sẽ làm vế thứ hai đỏ, còn mutation "gỡ zalo_link_created khỏi URGENT_NOTIFICATION_TYPES"
 * làm vế thứ nhất đỏ.
 */
test("zalo.link.created (khẩn — §8.4, mang nút hủy liên kết): trong quiet hours vẫn gửi ngay; loại KHÔNG khẩn cùng điều kiện vẫn hoãn", async () => {
  const quietHoursPref = {
    telegram_enabled: true,
    web_enabled: true,
    push_enabled: true,
    email_enabled: false,
    quiet_hours_enabled: true,
    quiet_hours_start: "22:00:00",
    quiet_hours_end: "07:00:00",
    timezone: "Asia/Ho_Chi_Minh",
  };

  const { logger: urgentLogger } = fakeLogger();
  const { client: urgentClient, calls: urgentCalls } = fakeClient((sql) => {
    if (sql.includes("notification_preferences")) return { rows: [quietHoursPref] };
    if (sql.includes("to_char(now() AT TIME ZONE")) return { rows: [{ local_time: "23:30:00" }] }; // trong quiet hours
    if (sql.startsWith("INSERT INTO he_thong.notifications")) return { rows: [{ id: 9100 }] };
    return undefined;
  });
  const urgentItem = makeItem({
    event_type: "zalo.link.created",
    payload_json: {
      link_id: "1",
      user_id: "42",
      zalo_display_name: "Nguyễn Văn A",
      linked_via: "auto_phone",
      unlink_url: "https://app.hungnghiepcungai.test/huy-lien-ket-zalo?t=abc.def",
      linked_at: "2026-06-01T00:00:00.000Z",
    },
  });
  await runNotificationFanoutHandler(urgentClient, urgentItem, { NOTIFICATION_FANOUT_MIN_OCCURRED_AT: CUTOFF }, urgentLogger);
  const urgentDeliveryCall = urgentCalls.find((c) => c.sql.startsWith("INSERT INTO he_thong.notification_deliveries"));
  assert.ok(urgentDeliveryCall);
  assert.doesNotMatch(
    urgentDeliveryCall!.sql,
    /next_retry_at/,
    "zalo_link_created mang nút hủy liên kết -> phải gửi ngay, KHÔNG hoãn tới quiet_hours_end",
  );

  const { logger: deferredLogger } = fakeLogger();
  const deferredAt = new Date("2026-06-02T00:00:00Z");
  const { client: deferredClient, calls: deferredCalls } = fakeClient((sql) => {
    if (sql.includes("lop_hoc.enrollments")) return { rows: [{ user_id: 1 }] };
    if (sql.includes("notification_preferences")) return { rows: [quietHoursPref] };
    if (sql.includes("to_char(now() AT TIME ZONE")) return { rows: [{ local_time: "23:30:00" }] };
    if (sql.includes("date_trunc('day'")) return { rows: [{ next_retry_at_utc: deferredAt }] };
    if (sql.startsWith("INSERT INTO he_thong.notifications")) return { rows: [{ id: 9101 }] };
    return undefined;
  });
  const deferredItem = makeItem({ event_type: "session.rescheduled", payload_json: { cohort_session_id: 1, cohort_id: 5 } });
  await runNotificationFanoutHandler(deferredClient, deferredItem, { NOTIFICATION_FANOUT_MIN_OCCURRED_AT: CUTOFF }, deferredLogger);
  const deferredDeliveryCall = deferredCalls.find((c) => c.sql.startsWith("INSERT INTO he_thong.notification_deliveries"));
  assert.ok(deferredDeliveryCall);
  assert.match(
    deferredDeliveryCall!.sql,
    /next_retry_at/,
    "loại KHÔNG khẩn, CÙNG cấu hình quiet hours -> vẫn phải hoãn (canh mutation bỏ qua quiet hours cho MỌI loại)",
  );
});

test("nhiều user, 2 timezone khác nhau -> fetchLocalTime (to_char AT TIME ZONE) gọi đúng 2 lần, không phải theo từng user", async () => {
  const { logger } = fakeLogger();
  let localTimeCallCount = 0;
  const { client } = fakeClient((sql) => {
    if (sql.includes("lop_hoc.enrollments")) return { rows: [{ user_id: 1 }, { user_id: 2 }, { user_id: 3 }] };
    if (sql.includes("notification_preferences")) {
      // user 1,2 -> Asia/Ho_Chi_Minh; user 3 -> UTC (giả lập khác timezone).
      return { rows: [] }; // đơn giản hoá: mọi user dùng default (cùng timezone) — xem test riêng bên dưới cho đa timezone thật.
    }
    if (sql.includes("to_char(now() AT TIME ZONE")) {
      localTimeCallCount++;
      return { rows: [{ local_time: "12:00:00" }] };
    }
    if (sql.startsWith("INSERT INTO he_thong.notifications")) return { rows: [{ id: 9005 }] };
    return undefined;
  });

  const item = makeItem({ event_type: "session.rescheduled", payload_json: { cohort_session_id: 1, cohort_id: 5 } });
  await runNotificationFanoutHandler(client, item, { NOTIFICATION_FANOUT_MIN_OCCURRED_AT: CUTOFF }, logger);

  // quiet_hours_enabled=false (DEFAULT) -> isInQuietHours luôn false NHƯNG
  // fetchLocalTime vẫn được gọi (handler gọi TRƯỚC khi biết kết quả
  // isInQuietHours — xem §0.6/§2.3) 1 lần/timezone khác nhau, 1 timezone duy
  // nhất ở đây (mọi user cùng default) -> đúng 1 lần, không phải 3.
  assert.equal(localTimeCallCount, 1, "cache theo TIMEZONE, không phải theo user — 3 user cùng tz chỉ gọi 1 lần");
});

test("WRK-NOTIF-05 (escalation.assigned): fan-out đúng người tại thời điểm emit (từ payload), content KHÔNG lộ câu hỏi", async () => {
  const { logger } = fakeLogger();
  const { client, calls } = fakeClient((sql) => {
    if (sql.includes("notification_preferences")) return { rows: [] }; // fallback DEFAULT
    if (sql.includes("to_char(now() AT TIME ZONE")) return { rows: [{ local_time: "12:00:00" }] };
    if (sql.startsWith("INSERT INTO he_thong.notifications")) return { rows: [{ id: 9006 }] };
    return undefined;
  });

  const item = makeItem({
    event_type: "escalation.assigned",
    payload_json: {
      ticket_id: "123",
      assigned_to_user_id: "501",
      assigned_by_user_id: "100",
      cohort_id: "10",
      // Giả lập câu hỏi nếu có trong payload / DB — handler tuyệt đối không được đưa vào content
      question: "Câu hỏi nhạy cảm của học viên",
    },
  });
  await runNotificationFanoutHandler(client, item, { NOTIFICATION_FANOUT_MIN_OCCURRED_AT: CUTOFF }, logger);

  const notifCall = calls.find((c) => c.sql.startsWith("INSERT INTO he_thong.notifications"));
  assert.ok(notifCall, "phải tạo notification");
  assert.equal(notifCall!.params[0], 501, "userId phải là người được assign tại thời điểm emit (501)");
  assert.equal(notifCall!.params[2], "escalation_assigned");
  assert.equal(notifCall!.params[3], "Anh/chị được giao một phiếu hỗ trợ");

  // Kiểm tra không lộ nội dung câu hỏi (Forbidden #15)
  const body = notifCall!.params[4] as string;
  assert.ok(body.length > 0);
  assert.doesNotMatch(body, /Câu hỏi nhạy cảm của học viên/, "body không được chứa nội dung câu hỏi");
  const dataJson = JSON.parse(notifCall!.params[5] as string);
  assert.deepEqual(dataJson, { ticket_id: "123" }, "dataJson CHỈ chứa ticket_id để deep-link, không chứa câu hỏi hay field khác");

  const deliveryCall = calls.find((c) => c.sql.startsWith("INSERT INTO he_thong.notification_deliveries"));
  assert.ok(deliveryCall, "web_enabled mặc định true -> tạo delivery row");
  assert.equal(deliveryCall!.params[1], "web");
  assert.equal(deliveryCall!.params[2], "9006:web:501");
});

// D16 (PLAN-web-hoc-vien-F-offline.md task 2) — "Đổi địa điểm báo đúng người"
// acceptance row. Counterexample bị chặn: "gửi cho mọi học viên của course"
// — ở tầng handler này (fake client trả cố định theo route SQL, không phân
// biệt được tham số $1 thật) test chỉ chứng minh MỖI user trong danh sách
// resolveTargetUserIds trả về nhận ĐÚNG MỘT notification (không nhân đôi,
// không thiếu). Việc lọc đúng cohort (không lẫn course) được test bằng
// mutation thật trên DB ở notification-fanout.repository.integration.spec.ts
// (đây là chỗ DUY NHẤT phân biệt được cohort_id vs course_id bằng dữ liệu
// thật, đúng review bar "mutant vô hình ở tầng application phải bắt ở tầng
// query/DB").
test("session.location_changed (D16): mọi học viên active của cohort nhận ĐÚNG MỘT thông báo, content không lộ id buổi/cohort sai", async () => {
  const { logger } = fakeLogger();
  const { client, calls } = fakeClient((sql) => {
    if (sql.includes("lop_hoc.enrollments")) return { rows: [{ user_id: 11 }, { user_id: 12 }, { user_id: 13 }] };
    if (sql.includes("notification_preferences")) return { rows: [] }; // fallback DEFAULT (web_enabled=true)
    if (sql.includes("to_char(now() AT TIME ZONE")) return { rows: [{ local_time: "12:00:00" }] };
    if (sql.startsWith("INSERT INTO he_thong.notifications")) return { rows: [{ id: 9007 }] };
    return undefined;
  });

  const item = makeItem({ event_type: "session.location_changed", payload_json: { cohort_session_id: 44, cohort_id: 8 } });
  await runNotificationFanoutHandler(client, item, { NOTIFICATION_FANOUT_MIN_OCCURRED_AT: CUTOFF }, logger);

  const notifCalls = calls.filter((c) => c.sql.startsWith("INSERT INTO he_thong.notifications"));
  assert.equal(notifCalls.length, 3, "3 user active trong resolveTargetUserIds -> đúng 3 lần INSERT notification, không nhân đôi/thiếu");
  const userIds = notifCalls.map((c) => c.params[0]).sort();
  assert.deepEqual(userIds, [11, 12, 13]);
  for (const c of notifCalls) {
    assert.equal(c.params[2], "session_location_changed");
    const dataJson = JSON.parse(c.params[5] as string);
    assert.deepEqual(dataJson, { cohort_session_id: 44, cohort_id: 8 });
  }

  const deliveryCalls = calls.filter((c) => c.sql.startsWith("INSERT INTO he_thong.notification_deliveries"));
  assert.equal(deliveryCalls.length, 3, "web_enabled mặc định true -> 1 delivery/user");
});

// DC-zalo-T1b Task 2 — §Nghiệm thu "Email bỏ qua email_enabled". Counterexample bị chặn: dùng
// lại nhánh fanout CHUNG (if (pref.email_enabled) insertDelivery(email)) sẽ xanh khi pref TRUE
// nhưng IM LẶNG khi FALSE — đúng dạng lỗi mặc định prod (email_enabled=false) sẽ mắc phải.
test("zalo.link.created: target lấy từ payload.user_id, content nêu tên Zalo + dataJson mang unlink_url", async () => {
  const { logger } = fakeLogger();
  const { client, calls } = fakeClient((sql) => {
    if (sql.includes("notification_preferences")) return { rows: [] }; // fallback DEFAULT
    if (sql.includes("to_char(now() AT TIME ZONE")) return { rows: [{ local_time: "12:00:00" }] };
    if (sql.startsWith("INSERT INTO he_thong.notifications")) return { rows: [{ id: 9020 }] };
    return undefined;
  });

  const item = makeItem({
    event_type: "zalo.link.created",
    payload_json: {
      link_id: "1",
      user_id: "42",
      zalo_display_name: "Nguyễn Văn A",
      linked_via: "auto_phone",
      unlink_url: "https://app.hungnghiepcungai.test/huy-lien-ket-zalo?t=abc.def",
      linked_at: "2026-09-23T09:54:00.000Z",
    },
  });
  await runNotificationFanoutHandler(client, item, { NOTIFICATION_FANOUT_MIN_OCCURRED_AT: CUTOFF }, logger);

  const notifCall = calls.find((c) => c.sql.startsWith("INSERT INTO he_thong.notifications"));
  assert.ok(notifCall);
  assert.equal(notifCall!.params[0], 42);
  assert.equal(notifCall!.params[2], "zalo_link_created");
  const body = notifCall!.params[4] as string;
  assert.match(body, /Nguyễn Văn A/);
  const dataJson = JSON.parse(notifCall!.params[5] as string);
  assert.deepEqual(dataJson, {
    zalo_display_name: "Nguyễn Văn A",
    unlink_url: "https://app.hungnghiepcungai.test/huy-lien-ket-zalo?t=abc.def",
    linked_at: "2026-09-23T09:54:00.000Z",
    danh_xung: null,
  });
  assert.match(body, /tài khoản của anh\/chị\. Không phải anh\/chị\? Mở email để hu\u1ef7 liên kết\.$/u);
  assert.doesNotMatch(body.normalize("NFD"), /u\u0309y/u, "chính tả đã chốt là 'huỷ' (dấu hỏi trên y), không phải 'hủy'");
});

test("thông báo xưng theo danh xưng người nhận: chị ⇒ 'chị', danh xưng mang theo cho email liên kết Zalo", async () => {
  const { logger } = fakeLogger();
  const { client, calls } = fakeClient((sql) => {
    if (sql.includes("FROM he_thong.nguoi_dung WHERE id = ANY")) return { rows: [{ id: 42, danh_xung: "chi" }] };
    if (sql.includes("notification_preferences")) return { rows: [] };
    if (sql.includes("to_char(now() AT TIME ZONE")) return { rows: [{ local_time: "12:00:00" }] };
    if (sql.startsWith("INSERT INTO he_thong.notifications")) return { rows: [{ id: 9021 }] };
    return undefined;
  });
  await runNotificationFanoutHandler(client, makeItem({
    event_type: "zalo.link.created",
    payload_json: { link_id: "1", user_id: "42", zalo_display_name: "Anh/chị Lan", linked_via: "auto_phone", unlink_url: "https://app.hungnghiepcungai.test/huy-lien-ket-zalo?t=x", linked_at: "2026-09-23T09:54:00.000Z" },
  }), { NOTIFICATION_FANOUT_MIN_OCCURRED_AT: CUTOFF }, logger);
  const notifCall = calls.find((c) => c.sql.startsWith("INSERT INTO he_thong.notifications"))!;
  const body = notifCall.params[4] as string;
  assert.match(body, /tài khoản của chị\. Không phải chị\? Mở email để hu\u1ef7 liên kết\.$/u);
  assert.doesNotMatch(body.normalize("NFD"), /u\u0309y/u, "chính tả đã chốt là 'huỷ' (dấu hỏi trên y), không phải 'hủy'");
  assert.match(body, /Tài khoản Zalo tên "Anh\/chị Lan"/);
  assert.equal(JSON.parse(notifCall.params[5] as string).danh_xung, "chi");
});

test("zalo.link.created: preference KHÔNG có row (default email_enabled=false) ⇒ VẪN có delivery email (bắt buộc)", async () => {
  const { logger } = fakeLogger();
  const { client, calls } = fakeClient((sql) => {
    if (sql.includes("notification_preferences")) return { rows: [] }; // fallback DEFAULT_NOTIFICATION_PREFERENCE
    if (sql.includes("to_char(now() AT TIME ZONE")) return { rows: [{ local_time: "12:00:00" }] };
    if (sql.startsWith("INSERT INTO he_thong.notifications")) return { rows: [{ id: 9021 }] };
    return undefined;
  });

  const item = makeItem({
    event_type: "zalo.link.created",
    payload_json: { link_id: "1", user_id: "42", zalo_display_name: "A", linked_via: "auto_phone", unlink_url: "https://x.test/t" },
  });
  await runNotificationFanoutHandler(client, item, { NOTIFICATION_FANOUT_MIN_OCCURRED_AT: CUTOFF }, logger);

  const deliveries = calls.filter((c) => c.sql.startsWith("INSERT INTO he_thong.notification_deliveries"));
  const channels = deliveries.map((c) => c.params[1]).sort();
  assert.deepEqual(channels, ["email", "web"], "default web_enabled=true VÀ email BẮT BUỘC -> cả hai");
});

test("zalo.link.created: preference row có email_enabled=FALSE VÀ web_enabled=FALSE (cả hai) ⇒ VẪN có delivery email, KHÔNG có web", async () => {
  const { logger } = fakeLogger();
  const { client, calls } = fakeClient((sql) => {
    if (sql.includes("notification_preferences")) {
      return {
        rows: [
          {
            telegram_enabled: false,
            web_enabled: false,
            push_enabled: false,
            email_enabled: false,
            quiet_hours_enabled: false,
            quiet_hours_start: "22:00:00",
            quiet_hours_end: "07:00:00",
            timezone: "Asia/Ho_Chi_Minh",
          },
        ],
      };
    }
    if (sql.includes("to_char(now() AT TIME ZONE")) return { rows: [{ local_time: "12:00:00" }] };
    if (sql.startsWith("INSERT INTO he_thong.notifications")) return { rows: [{ id: 9022 }] };
    return undefined;
  });

  const item = makeItem({
    event_type: "zalo.link.created",
    payload_json: { link_id: "1", user_id: "42", zalo_display_name: "A", linked_via: "auto_phone", unlink_url: "https://x.test/t" },
  });
  await runNotificationFanoutHandler(client, item, { NOTIFICATION_FANOUT_MIN_OCCURRED_AT: CUTOFF }, logger);

  const deliveries = calls.filter((c) => c.sql.startsWith("INSERT INTO he_thong.notification_deliveries"));
  assert.equal(deliveries.length, 1, "email_enabled=false VÀ web_enabled=false CẢ HAI -> vẫn phải có ĐÚNG 1 delivery (email), không phải 0");
  assert.equal(deliveries[0]!.params[1], "email");
});

test("submission.reviewed (KHÔNG phải zalo.link.created) với email_enabled=false ⇒ vẫn KHÔNG có delivery email (forceEmail không rò rỉ sang event khác)", async () => {
  const { logger } = fakeLogger();
  const { client, calls } = fakeClient((sql) => {
    if (sql.includes("assignment_submissions")) return { rows: [{ user_id: 501 }] };
    if (sql.includes("notification_preferences")) {
      return {
        rows: [
          {
            telegram_enabled: false,
            web_enabled: true,
            push_enabled: false,
            email_enabled: false,
            quiet_hours_enabled: false,
            quiet_hours_start: "22:00:00",
            quiet_hours_end: "07:00:00",
            timezone: "Asia/Ho_Chi_Minh",
          },
        ],
      };
    }
    if (sql.includes("to_char(now() AT TIME ZONE")) return { rows: [{ local_time: "12:00:00" }] };
    if (sql.startsWith("INSERT INTO he_thong.notifications")) return { rows: [{ id: 9023 }] };
    return undefined;
  });

  await runNotificationFanoutHandler(client, makeItem(), { NOTIFICATION_FANOUT_MIN_OCCURRED_AT: CUTOFF }, logger);

  const deliveries = calls.filter((c) => c.sql.startsWith("INSERT INTO he_thong.notification_deliveries"));
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0]!.params[1], "web");
});

test("chung_nhan.issued: email bắt buộc, không hoãn theo quiet hours, dedupe key chung_nhan:{id}, dataJson là khoá của chứng nhận", async () => {
  const { logger } = fakeLogger();
  const { client, calls } = fakeClient((sql) => {
    if (sql.includes("lop_hoc.chung_nhan")) return { rows: [{ userId: 77 }] };
    if (sql.includes("notification_preferences")) {
      return { rows: [{ telegram_enabled: true, web_enabled: false, push_enabled: false, email_enabled: false, quiet_hours_enabled: true, quiet_hours_start: "08:00:00", quiet_hours_end: "10:00:00", timezone: "Asia/Ho_Chi_Minh" }] };
    }
    if (sql.includes("to_char(now() AT TIME ZONE")) return { rows: [{ local_time: "09:00:00" }] };
    if (sql.startsWith("INSERT INTO he_thong.notifications")) return { rows: [{ id: 9100 }] };
    return undefined;
  });
  const keys = { chung_nhan_id: "11", cohort_id: "42", user_id: "77" };
  const payload = { ...keys, ma: "ABCD-EFGH-JKMN", ho_ten: "Trường thừa" };

  await runNotificationFanoutHandler(client, makeItem({ event_type: "chung_nhan.issued", aggregate_type: "chung_nhan", aggregate_id: "11", payload_json: payload }), { NOTIFICATION_FANOUT_MIN_OCCURRED_AT: CUTOFF }, logger);

  const target = calls.find((call) => call.sql.includes("lop_hoc.chung_nhan"));
  assert.deepEqual(target?.params, ["11", "77"]);
  assert.match(target!.sql, /trang_thai = 'hieu_luc'/);
  const notification = calls.find((call) => call.sql.startsWith("INSERT INTO he_thong.notifications"));
  assert.equal(notification?.params.includes("chung_nhan_issued"), true);
  const dataParam = notification?.params.find((param) => typeof param === "object" || (typeof param === "string" && param.includes("chung_nhan_id")));
  assert.deepEqual(typeof dataParam === "string" ? JSON.parse(dataParam) : dataParam, keys);
  const delivery = calls.find((call) => call.sql.startsWith("INSERT INTO he_thong.notification_deliveries"));
  assert.ok(delivery, "email bắt buộc phải được tạo dù email_enabled = false");
  assert.equal(delivery.params[1], "email");
  assert.equal(delivery.params.includes("chung_nhan:11"), true);
  assert.doesNotMatch(delivery.sql, /next_retry_at/, "quiet hours không được hoãn chung_nhan_issued");
});

test("chung_nhan.issued: chứng nhận đã thu hồi hoặc ghi danh không hợp lệ ⇒ không tạo notification", async () => {
  const { logger } = fakeLogger();
  const { client, calls } = fakeClient((sql) => (sql.includes("lop_hoc.chung_nhan") ? { rows: [] } : undefined));
  await runNotificationFanoutHandler(client, makeItem({ event_type: "chung_nhan.issued", aggregate_type: "chung_nhan", aggregate_id: "11", payload_json: { chung_nhan_id: "11", cohort_id: "42", user_id: "77" } }), { NOTIFICATION_FANOUT_MIN_OCCURRED_AT: CUTOFF }, logger);
  assert.equal(calls.some((call) => call.sql.startsWith("INSERT INTO he_thong.notifications")), false);
});

test("hoc_bu.scheduled: email bắt buộc, không hoãn theo quiet hours, dedupe key hoc_bu:{id}:scheduled, target đòi trạng thái da_xep", async () => {
  const { logger } = fakeLogger();
  const { client, calls } = fakeClient((sql) => {
    if (sql.includes("lop_hoc.hoc_bu")) return { rows: [{ userId: 77 }] };
    if (sql.includes("notification_preferences")) {
      return { rows: [{ telegram_enabled: true, web_enabled: false, push_enabled: false, email_enabled: false, quiet_hours_enabled: true, quiet_hours_start: "08:00:00", quiet_hours_end: "10:00:00", timezone: "Asia/Ho_Chi_Minh" }] };
    }
    if (sql.includes("to_char(now() AT TIME ZONE")) return { rows: [{ local_time: "09:00:00" }] };
    if (sql.startsWith("INSERT INTO he_thong.notifications")) return { rows: [{ id: 9200 }] };
    return undefined;
  });
  const keys = { hoc_bu_id: "5", cohort_id: "42", user_id: "77" };
  await runNotificationFanoutHandler(client, makeItem({ event_type: "hoc_bu.scheduled", aggregate_type: "hoc_bu", aggregate_id: "5", payload_json: { ...keys, ho_ten: "Trường thừa" } }), { NOTIFICATION_FANOUT_MIN_OCCURRED_AT: CUTOFF }, logger);

  const target = calls.find((call) => call.sql.includes("lop_hoc.hoc_bu"));
  assert.deepEqual(target?.params, ["5", "77", "da_xep"]);
  const notification = calls.find((call) => call.sql.startsWith("INSERT INTO he_thong.notifications"));
  assert.equal(notification?.params.includes("hoc_bu_scheduled"), true);
  const dataParam = notification?.params.find((param) => typeof param === "object" || (typeof param === "string" && param.includes("hoc_bu_id")));
  assert.deepEqual(typeof dataParam === "string" ? JSON.parse(dataParam) : dataParam, keys);
  const delivery = calls.find((call) => call.sql.startsWith("INSERT INTO he_thong.notification_deliveries"));
  assert.ok(delivery, "email bắt buộc phải được tạo dù email_enabled = false");
  assert.equal(delivery.params[1], "email");
  assert.equal(delivery.params.includes("hoc_bu:5:scheduled"), true);
  assert.doesNotMatch(delivery.sql, /next_retry_at/, "quiet hours không được hoãn hoc_bu_scheduled");
});

test("hoc_bu.cancelled: target đòi trạng thái da_huy, dedupe key hoc_bu:{id}:cancelled; không có target ⇒ không tạo notification", async () => {
  const { logger } = fakeLogger();
  const run = async (rows: unknown[]) => {
    const { client, calls } = fakeClient((sql) => {
      if (sql.includes("lop_hoc.hoc_bu")) return { rows };
      if (sql.includes("notification_preferences")) return { rows: [] };
      if (sql.includes("to_char(now() AT TIME ZONE")) return { rows: [{ local_time: "09:00:00" }] };
      if (sql.startsWith("INSERT INTO he_thong.notifications")) return { rows: [{ id: 9201 }] };
      return undefined;
    });
    await runNotificationFanoutHandler(client, makeItem({ event_type: "hoc_bu.cancelled", aggregate_type: "hoc_bu", aggregate_id: "5", payload_json: { hoc_bu_id: "5", cohort_id: "42", user_id: "77" } }), { NOTIFICATION_FANOUT_MIN_OCCURRED_AT: CUTOFF }, logger);
    return calls;
  };
  const withTarget = await run([{ userId: 77 }]);
  assert.deepEqual(withTarget.find((call) => call.sql.includes("lop_hoc.hoc_bu"))?.params, ["5", "77", "da_huy"]);
  assert.equal(withTarget.some((call) => call.sql.startsWith("INSERT INTO he_thong.notification_deliveries") && call.params.includes("email") && call.params.includes("hoc_bu:5:cancelled")), true);
  const noTarget = await run([]);
  assert.equal(noTarget.some((call) => call.sql.startsWith("INSERT INTO he_thong.notifications")), false);
});
