// Unit test (fake PoolClient, KHÔNG cần Postgres thật) — PLAN-worker-phase2.md §3.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { PoolClient } from "pg";
import { insertDelivery, insertNotification, resolveSubmissionReviewedTarget, resolveTargetUserIds } from "./notification-fanout.repository.js";

function fakeClient(routeFn: (sql: string, params: unknown[]) => { rowCount?: number; rows?: unknown[] } | undefined): {
  client: PoolClient;
  calls: { sql: string; params: unknown[] }[];
} {
  const calls: { sql: string; params: unknown[] }[] = [];
  const client = {
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      return routeFn(sql, params) ?? { rowCount: 1, rows: [] };
    },
  } as unknown as PoolClient;
  return { client, calls };
}

// --- resolveTargetUserIds ----------------------------------------------------

test("resolveTargetUserIds: submission.reviewed join đúng assignment_submissions -> enrollments", async () => {
  const { client, calls } = fakeClient((sql) => {
    if (sql.includes("assignment_submissions")) return { rows: [{ user_id: 501 }] };
    return undefined;
  });

  const ids = await resolveTargetUserIds(client, "submission.reviewed", { submission_id: 123 });
  assert.deepEqual(ids, [501]);
  assert.equal(calls[0]!.params[0], 123);
});

test("resolveTargetUserIds: escalation.answered dùng escalation_tickets.user_id, KHÔNG phải answered_by_user_id", async () => {
  const { client, calls } = fakeClient((sql) => {
    if (sql.includes("escalation_tickets")) return { rows: [{ user_id: 77 }] };
    return undefined;
  });

  const ids = await resolveTargetUserIds(client, "escalation.answered", { ticket_id: 9, answered_by_user_id: 999 });
  assert.deepEqual(ids, [77]);
  assert.equal(calls[0]!.sql.includes("answered_by_user_id"), false, "KHÔNG được query theo answered_by_user_id");
});

test("resolveTargetUserIds: session.rescheduled fan-out mọi enrollment active trong cohort", async () => {
  const { client } = fakeClient((sql) => {
    if (sql.includes("lop_hoc.enrollments")) return { rows: [{ user_id: 1 }, { user_id: 2 }, { user_id: 3 }] };
    return undefined;
  });

  const ids = await resolveTargetUserIds(client, "session.rescheduled", { cohort_id: 5 });
  assert.deepEqual(ids, [1, 2, 3]);
});

test("resolveTargetUserIds: session.location_changed (D16) DÙNG LẠI đúng query session.rescheduled — cùng cột cohort_id, cùng điều kiện status='active'", async () => {
  const { client, calls } = fakeClient((sql) => {
    if (sql.includes("lop_hoc.enrollments")) return { rows: [{ user_id: 1 }, { user_id: 2 }] };
    return undefined;
  });

  const ids = await resolveTargetUserIds(client, "session.location_changed", { cohort_id: 8 });
  assert.deepEqual(ids, [1, 2]);
  assert.equal(calls[0]!.params[0], 8, "phải truyền cohort_id làm tham số $1");
  assert.match(calls[0]!.sql, /cohort_id = \$1/);
  assert.match(calls[0]!.sql, /status = 'active'/);
});

test("resolveTargetUserIds: submission.created -> mọi mentor (role='mentor') của cohort thuộc enrollment_id, qua trainer_assignments", async () => {
  const { client, calls } = fakeClient((sql) => {
    if (sql.includes("trainer_assignments")) return { rows: [{ user_id: 201 }, { user_id: 202 }] };
    return undefined;
  });

  const ids = await resolveTargetUserIds(client, "submission.created", { enrollment_id: "55" });
  assert.deepEqual(ids, [201, 202]);
  assert.equal(calls[0]!.params[0], "55");
  assert.ok(calls[0]!.sql.includes("role = 'mentor'"), "phải lọc đúng role='mentor', không phải lead_trainer/assistant");
});

test("resolveTargetUserIds: escalation.assigned lấy assigned_to_user_id từ payload, KHÔNG query DB (kể cả khi DB ticket đã đổi assigned_to)", async () => {
  const { client, calls } = fakeClient((sql) => {
    // Nếu ai đó query DB để lấy assigned_to (như 4 case kia)
    if (sql.includes("escalation_tickets")) return { rows: [{ user_id: 999 }] };
    return undefined;
  });

  const ids = await resolveTargetUserIds(client, "escalation.assigned", {
    ticket_id: "123",
    assigned_to_user_id: "501",
    assigned_by_user_id: "100",
    cohort_id: "10",
  });
  assert.deepEqual(ids, [501]);
  assert.equal(calls.length, 0, "KHÔNG được query DB — target đọc thẳng từ payload");
});

test("resolveTargetUserIds: zalo.link.created lấy user_id từ payload, KHÔNG query DB", async () => {
  const { client, calls } = fakeClient(() => undefined);

  const ids = await resolveTargetUserIds(client, "zalo.link.created", {
    link_id: "1",
    user_id: "42",
    zalo_display_name: "A",
    linked_via: "auto_phone",
    unlink_url: "https://x.test/huy-lien-ket-zalo?t=abc",
  });
  assert.deepEqual(ids, [42]);
  assert.equal(calls.length, 0, "KHÔNG được query DB — target đọc thẳng từ payload");
});

test("resolveTargetUserIds: event_type lạ -> mảng rỗng, không throw", async () => {
  const { client } = fakeClient(() => undefined);
  const ids = await resolveTargetUserIds(client, "unknown.event", {});
  assert.deepEqual(ids, []);
});

// --- resolveSubmissionReviewedTarget (D14) ----------------------------------
// Test này chỉ chứng minh "gọi đúng SQL với đúng tham số + map đúng field" —
// KHÔNG chứng minh JOIN đúng ngữ nghĩa (fake PoolClient không phân biệt được
// JOIN đúng/sai điều kiện, chỉ trả đúng data mình mock — xem header file
// `notification-fanout.repository.integration.spec.ts` cho bằng chứng JOIN
// thật trên DB, cô lập từng vế `cohort_id`/`lesson_id`).

test("resolveSubmissionReviewedTarget: có row -> map đúng cohortId/cohortSessionId, WHERE s.id = $1 đúng submissionId", async () => {
  const { client, calls } = fakeClient((sql) => {
    if (sql.includes("cohort_sessions")) return { rows: [{ cohort_id: 7, cohort_session_id: 42 }] };
    return undefined;
  });

  const target = await resolveSubmissionReviewedTarget(client, 123);
  assert.deepEqual(target, { cohortId: 7, cohortSessionId: 42 });
  assert.equal(calls[0]!.params[0], 123);
});

test("resolveSubmissionReviewedTarget: không có row khớp (dữ liệu lệch) -> null, không throw", async () => {
  const { client } = fakeClient(() => ({ rows: [] }));
  const target = await resolveSubmissionReviewedTarget(client, 999);
  assert.equal(target, null);
});

// --- insertNotification -------------------------------------------------------

test("insertNotification: RETURNING có id -> dùng thẳng, không SELECT lại", async () => {
  const { client, calls } = fakeClient((sql) => {
    if (sql.startsWith("INSERT INTO he_thong.notifications")) return { rows: [{ id: 42 }] };
    return undefined;
  });

  const id = await insertNotification(client, {
    userId: 1,
    sourceEventId: "evt-1",
    type: "submission_reviewed",
    title: "t",
    body: "b",
  });

  assert.equal(id, 42);
  assert.equal(calls.length, 1, "không SELECT lại khi INSERT trả row ngay");
});

test("insertNotification: conflict (RETURNING rỗng) -> fallback SELECT lại đúng id", async () => {
  const { client } = fakeClient((sql) => {
    if (sql.startsWith("INSERT INTO he_thong.notifications")) return { rows: [] }; // ON CONFLICT DO NOTHING
    if (sql.startsWith("SELECT id FROM he_thong.notifications")) return { rows: [{ id: 99 }] };
    return undefined;
  });

  const id = await insertNotification(client, {
    userId: 1,
    sourceEventId: "evt-1",
    type: "submission_reviewed",
    title: "t",
    body: "b",
  });

  assert.equal(id, 99);
});

test("insertNotification: conflict NHƯNG SELECT lại cũng rỗng -> throw rõ ràng (không nên xảy ra theo constraint)", async () => {
  const { client } = fakeClient((sql) => {
    if (sql.startsWith("INSERT INTO he_thong.notifications")) return { rows: [] };
    if (sql.startsWith("SELECT id FROM he_thong.notifications")) return { rows: [] };
    return undefined;
  });

  await assert.rejects(
    insertNotification(client, { userId: 1, sourceEventId: "evt-1", type: "x", title: "t", body: "b" }),
    /không SELECT lại được/,
  );
});

// --- insertDelivery -------------------------------------------------------

test("insertDelivery: dedupe_key = notificationId:channel:dedupeTarget", async () => {
  const { client, calls } = fakeClient(() => ({ rowCount: 1, rows: [] }));

  await insertDelivery(client, { notificationId: 42, channel: "web", dedupeTarget: "501" });

  assert.equal(calls[0]!.params[2], "42:web:501");
});

test("insertDelivery: dedupeKey nghiệp vụ ghi đè khoá mặc định", async () => {
  const { client, calls } = fakeClient(() => ({ rowCount: 1, rows: [] }));

  await insertDelivery(client, { notificationId: 42, channel: "email", dedupeTarget: "501", dedupeKey: "enrollment:88:email" });

  assert.equal(calls[0]!.params[2], "enrollment:88:email");
});

test("insertDelivery: có nextRetryAt -> câu lệnh INSERT chứa next_retry_at; không có -> để DB DEFAULT now()", async () => {
  const { client: clientWith, calls: callsWith } = fakeClient(() => ({ rowCount: 1, rows: [] }));
  const nextRetryAt = new Date("2026-01-01T00:00:00Z");
  await insertDelivery(clientWith, { notificationId: 1, channel: "web", dedupeTarget: "1", nextRetryAt });
  assert.match(callsWith[0]!.sql, /next_retry_at/);
  assert.equal(callsWith[0]!.params[3], nextRetryAt);

  const { client: clientWithout, calls: callsWithout } = fakeClient(() => ({ rowCount: 1, rows: [] }));
  await insertDelivery(clientWithout, { notificationId: 1, channel: "web", dedupeTarget: "1" });
  assert.doesNotMatch(callsWithout[0]!.sql, /next_retry_at/, "không truyền next_retry_at -> để DB DEFAULT tự điền");
});
