// Notification fan-out repository — PLAN-worker-phase2.md §0.5/§0.6/§0.7. Mọi
// hàm nhận `PoolClient` (transaction do `outbox.poller.ts` mở, KHÔNG tự mở
// transaction riêng ở đây — §0.1 rule 1: dedupe INSERT + business write CÙNG
// 1 transaction cho `notification_fanout`).

import type { PoolClient } from "pg";
import type { NotificationPreferenceRow } from "@hnca/core";
import { HOC_BU_ORIGIN_STATUSES_SQL } from "../../config/constants.js";

export interface EnrollmentAccessTarget {
  enrollmentId: string;
  userId: number;
  registeredEmail: string;
  hoTen: string;
  danhXung: "anh" | "chi" | null;
  courseTitle: string;
  cohortTitle: string;
  zaloGroupInviteUrl: string | null;
  sessions: Array<{ title: string; start_time: string }>;
}

export interface SessionReminderTarget {
  userId: number;
}

export interface ThankYouTarget {
  userId: number;
}

export async function resolveSessionReminderTarget(
  client: PoolClient,
  input: { enrollmentId: string; userId: string; sessionId: string; sessionDate: string; hocBuId?: string | null },
): Promise<SessionReminderTarget | null> {
  if (input.hocBuId !== undefined && input.hocBuId !== null) {
    const { rows } = await client.query<SessionReminderTarget>(
      `SELECT e.user_id AS "userId"
         FROM lop_hoc.hoc_bu hb
         JOIN lop_hoc.enrollments e ON e.id = hb.enrollment_id
         JOIN lop_hoc.cohort_sessions cs ON cs.id = hb.buoi_bu_id
         JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id
        WHERE e.id = $1 AND e.user_id = $2 AND cs.id = $3 AND hb.trang_thai = 'da_xep' AND e.status IN ${HOC_BU_ORIGIN_STATUSES_SQL}
          AND cs.status = 'scheduled' AND c.status <> 'archived'
          AND now() < cs.session_date AND date_trunc('milliseconds', cs.session_date) = $4::timestamptz
        LIMIT 1`,
      [input.enrollmentId, input.userId, input.sessionId, input.sessionDate],
    );
    return rows[0] ?? null;
  }
  const { rows } = await client.query<SessionReminderTarget>(
    `SELECT e.user_id AS "userId"
       FROM lop_hoc.enrollments e
       JOIN lop_hoc.cohort_sessions cs ON cs.cohort_id = e.cohort_id
       JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id
      WHERE e.id = $1 AND e.user_id = $2 AND cs.id = $3 AND e.status = 'active'
        AND cs.status = 'scheduled' AND c.status <> 'archived'
        AND now() < cs.session_date AND date_trunc('milliseconds', cs.session_date) = $4::timestamptz`,
    [input.enrollmentId, input.userId, input.sessionId, input.sessionDate],
  );
  return rows[0] ?? null;
}

/** Người còn được phân công đứng lớp buổi này, buổi còn `scheduled`, chưa qua giờ và giờ khớp với lúc xếp nhắc. */
export async function resolveSessionStaffReminderTarget(
  client: PoolClient,
  input: { userId: string; sessionId: string; sessionDate: string },
): Promise<SessionReminderTarget | null> {
  const { rows } = await client.query<SessionReminderTarget>(
    `SELECT ss.user_id AS "userId"
       FROM lop_hoc.session_staff ss
       JOIN lop_hoc.cohort_sessions cs ON cs.id = ss.cohort_session_id
       JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id
      WHERE ss.user_id = $1 AND cs.id = $2
        AND cs.status = 'scheduled' AND c.status <> 'archived'
        AND now() < cs.session_date AND date_trunc('milliseconds', cs.session_date) = $3::timestamptz`,
    [input.userId, input.sessionId, input.sessionDate],
  );
  return rows[0] ?? null;
}

export interface ChungNhanTarget {
  userId: number;
}

/** Chứng nhận còn hiệu lực của đúng học viên, ghi danh còn `active|completed`. */
export async function resolveChungNhanTarget(
  client: PoolClient,
  input: { chungNhanId: string; userId: string },
): Promise<ChungNhanTarget | null> {
  const { rows } = await client.query<ChungNhanTarget>(
    `SELECT e.user_id AS "userId"
       FROM lop_hoc.chung_nhan cn
       JOIN lop_hoc.enrollments e ON e.id = cn.enrollment_id
      WHERE cn.id = $1
        AND e.user_id = $2
        AND cn.trang_thai = 'hieu_luc'
        AND e.status IN ('active', 'completed')`,
    [input.chungNhanId, input.userId],
  );
  return rows[0] ?? null;
}

export interface EnrollmentWithdrawnTarget {
  userId: number;
  cohortCode: string;
}

/**
 * Ghi danh đúng học viên, đúng lớp, đang ở `withdrawn` — ghi danh đã được mở lại (hoặc payload lệch) thì `null`.
 * Nhánh riêng cho `enrollment.withdrawn`: các truy vấn người nhận khác chỉ nhận ghi danh còn học, không nới chúng.
 */
export async function resolveEnrollmentWithdrawnTarget(
  client: PoolClient,
  input: { enrollmentId: string; userId: string; cohortId: string },
): Promise<EnrollmentWithdrawnTarget | null> {
  const { rows } = await client.query<EnrollmentWithdrawnTarget>(
    `SELECT e.user_id AS "userId", c.code AS "cohortCode"
       FROM lop_hoc.enrollments e
       JOIN lop_hoc.cohorts c ON c.id = e.cohort_id
      WHERE e.id = $1
        AND e.user_id = $2
        AND e.cohort_id = $3
        AND e.status = 'withdrawn'`,
    [input.enrollmentId, input.userId, input.cohortId],
  );
  return rows[0] ?? null;
}

export interface HocBuTarget {
  userId: number;
}

/** Dòng học bù đang ở đúng `trangThai` (xếp ⇒ `da_xep`, huỷ ⇒ `da_huy`) của đúng học viên, ghi danh gốc còn `active|completed`. */
export async function resolveHocBuTarget(
  client: PoolClient,
  input: { hocBuId: string; userId: string; trangThai: "da_xep" | "da_huy" },
): Promise<HocBuTarget | null> {
  const { rows } = await client.query<HocBuTarget>(
    `SELECT e.user_id AS "userId"
       FROM lop_hoc.hoc_bu hb
       JOIN lop_hoc.enrollments e ON e.id = hb.enrollment_id
      WHERE hb.id = $1
        AND e.user_id = $2
        AND hb.trang_thai = $3
        AND e.status IN ('active', 'completed')`,
    [input.hocBuId, input.userId, input.trangThai],
  );
  return rows[0] ?? null;
}

export async function resolveThankYouTarget(
  client: PoolClient,
  input: { cohortId: string; enrollmentId: string; userId: string },
): Promise<ThankYouTarget | null> {
  const { rows } = await client.query<ThankYouTarget>(
    `SELECT e.user_id AS "userId"
       FROM lop_hoc.enrollments e
       JOIN lop_hoc.cohorts c ON c.id = e.cohort_id
      WHERE e.cohort_id = $1
        AND e.id = $2
        AND e.user_id = $3
        AND e.status IN ('active', 'completed')
        AND c.status <> 'archived'`,
    [input.cohortId, input.enrollmentId, input.userId],
  );
  return rows[0] ?? null;
}

export async function resolveEnrollmentAccessTarget(client: PoolClient, enrollmentId: string): Promise<EnrollmentAccessTarget | null> {
  const { rows } = await client.query<EnrollmentAccessTarget>(
    `SELECT e.id::text AS "enrollmentId", e.user_id AS "userId", u.email AS "registeredEmail", u.ho_ten AS "hoTen", u.danh_xung AS "danhXung",
            co.title AS "courseTitle", c.title AS "cohortTitle",
            c.zalo_group_invite_url AS "zaloGroupInviteUrl",
            COALESCE(json_agg(json_build_object('title', l.title, 'start_time', cs.session_date) ORDER BY cs.session_date)
              FILTER (WHERE cs.id IS NOT NULL), '[]'::json) AS sessions
       FROM lop_hoc.enrollments e
       JOIN he_thong.nguoi_dung u ON u.id = e.user_id
       JOIN lop_hoc.cohorts c ON c.id = e.cohort_id
       JOIN lop_hoc.courses co ON co.id = c.course_id
       LEFT JOIN lop_hoc.cohort_sessions cs ON cs.cohort_id = c.id
       LEFT JOIN lop_hoc.lessons l ON l.id = cs.lesson_id
      WHERE e.id = $1 AND e.status = 'active'
      GROUP BY e.id, e.user_id, u.email, u.ho_ten, u.danh_xung, co.title, c.title, c.zalo_group_invite_url`,
    [enrollmentId],
  );
  return rows[0] ?? null;
}

/** Học viên đã có liên kết Zalo đang hiệu lực, hoặc email nhắc với `dedupeKey` đã được xếp hàng. */
export async function isLinkReminderSkippable(client: PoolClient, userId: number, dedupeKey: string): Promise<boolean> {
  const { rows } = await client.query<{ skip: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM he_thong.zalo_links WHERE user_id = $1 AND unlinked_at IS NULL)
         OR EXISTS (SELECT 1 FROM he_thong.notification_deliveries WHERE dedupe_key = $2) AS skip`,
    [userId, dedupeKey],
  );
  return rows[0]?.skip === true;
}

/**
 * §0.6 — resolve user_id đích cho từng event_type. Trả mảng RỖNG nếu không
 * tìm thấy target hợp lệ (submission/ticket đã bị xoá, cohort không còn
 * enrollment active...) — KHÔNG throw, đây là trường hợp dữ liệu bình thường
 * (race giữa nghiệp vụ và fan-out), không phải lỗi hạ tầng.
 */
export async function resolveTargetUserIds(client: PoolClient, eventType: string, payloadJson: unknown): Promise<number[]> {
  switch (eventType) {
    case "submission.reviewed": {
      const { submission_id } = payloadJson as { submission_id: number };
      const { rows } = await client.query<{ user_id: number }>(
        `SELECT e.user_id
           FROM lop_hoc.assignment_submissions s
           JOIN lop_hoc.enrollments e ON e.id = s.enrollment_id
          WHERE s.id = $1`,
        [submission_id],
      );
      return rows.map((r) => r.user_id);
    }
    case "escalation.answered": {
      const { ticket_id } = payloadJson as { ticket_id: number };
      const { rows } = await client.query<{ user_id: number }>(
        `SELECT user_id FROM ho_tro.escalation_tickets WHERE id = $1`,
        [ticket_id],
      );
      return rows.map((r) => r.user_id);
    }
    // `session.location_changed` (D16, PLAN-web-hoc-vien-F-offline.md task 2)
    // DÙNG LẠI nguyên bộ tìm người nhận của session.rescheduled — cùng payload
    // shape { cohort_id }, cùng luật "mọi enrollment active trong CHÍNH cohort
    // này" (không phải mọi học viên của course — course có thể có nhiều
    // cohort). Cố ý fall-through, không tách case riêng, để không lệch nhau
    // sau này.
    case "session.rescheduled":
    case "session.location_changed": {
      const { cohort_id } = payloadJson as { cohort_id: number };
      const { rows } = await client.query<{ user_id: number }>(
        `SELECT user_id FROM lop_hoc.enrollments WHERE cohort_id = $1 AND status = 'active'`,
        [cohort_id],
      );
      return rows.map((r) => r.user_id);
    }
    // Thêm 2026-08-27 (KNOWN_ISSUES.md — mở rộng scope notification_fanout,
    // Panda chốt). Target = MỌI trainer có role='mentor' trong
    // `trainer_assignments` cho cohort của enrollment nộp bài (không phải 1
    // mentor duy nhất — cohort có thể có nhiều mentor, §15 migration 003).
    // Payload `enrollment_id` là chuỗi số (Zod `.string()`,
    // `submissionCreatedEmitSchema`) — Postgres tự ép kiểu tham số text sang
    // bigint trong JOIN, không cần parseInt tay ở đây.
    case "submission.created": {
      const { enrollment_id } = payloadJson as { enrollment_id: string };
      const { rows } = await client.query<{ user_id: number }>(
        `SELECT ta.trainer_id AS user_id
           FROM lop_hoc.enrollments e
           JOIN lop_hoc.trainer_assignments ta ON ta.cohort_id = e.cohort_id AND ta.role = 'mentor'
          WHERE e.id = $1`,
        [enrollment_id],
      );
      return rows.map((r) => r.user_id);
    }
    // Thêm 2026-08-31 (DR #10, PLAN §2.5). Target lấy THẲNG từ payload event,
    // KHÔNG query lại DB — đây là case DUY NHẤT khác 4 case còn lại trong switch.
    // Lý do: target đã được xác định chính xác tại thời điểm emit; nếu query lại
    // DB `ho_tro.escalation_tickets.assigned_to`, trong trường hợp ticket bị
    // re-assign giữa lúc emit và lúc worker fan-out, query sẽ trả về người MỚI
    // và gửi thông báo nhầm người (người mới nhận thông báo của lượt gán cũ).
    case "escalation.assigned": {
      const { assigned_to_user_id } = payloadJson as { assigned_to_user_id: string | number };
      return [Number(assigned_to_user_id)];
    }
    // DC-zalo-T1b Task 2 — cùng lý do `escalation.assigned`: target đã được `ZaloLinkService
    // .resolveByPhone` xác định chính xác tại thời điểm emit (đúng học viên vừa ghép), không
    // cần/không nên query lại DB.
    case "zalo.link.created": {
      const { user_id } = payloadJson as { user_id: string | number };
      return [Number(user_id)];
    }
    // Mục Tài liệu (`.ai/DC-thu-vien-pr3-tuong-tac.md` N2): người nhận nằm SẴN trong payload (`nguoi_nhan_ids`), API tính lúc phát.
    // Worker không đọc được bảng thư viện nên không có đường nào khác để biết ai theo dõi ai, ai viết bình luận nào.
    case "thu_vien.bai.duyet":
    case "thu_vien.bai.tu_choi":
    case "thu_vien.bai.go":
    case "thu_vien.bai.moi":
    case "thu_vien.binh_luan.moi": {
      const { nguoi_nhan_ids } = payloadJson as { nguoi_nhan_ids?: unknown };
      if (!Array.isArray(nguoi_nhan_ids)) return [];
      const ids = nguoi_nhan_ids.map((id) => Number(id)).filter((id) => Number.isSafeInteger(id) && id > 0);
      return [...new Set(ids)];
    }
    default:
      // Không nên xảy ra — chỉ 6 event_type này có notification_fanout trong
      // OUTBOX_HANDLER_REGISTRY (constants.ts). Hàng rào phòng thủ.
      return [];
  }
}

export interface SubmissionReviewedTarget {
  cohortId: number;
  cohortSessionId: number;
}

/**
 * D14 (PLAN-web-hoc-vien-C.md task 5) — `submission_id` -> `{cohort_id,
 * cohort_session_id}` để web điều hướng thông báo "bài đã chấm" thẳng tới
 * trang buổi (`/lop-cua-toi/{cohort_id}/buoi/{cohort_session_id}`). Đường đi:
 * submission -> enrollment.cohort_id, submission -> assignment.lesson_id ->
 * cohort_sessions CÙNG cohort (UNIQUE(cohort_id, lesson_id), migration 003).
 * INNER JOIN `cohort_sessions` có chủ đích: dữ liệu lệch (lesson của
 * assignment không có buổi nào trong cohort của enrollment — không nên xảy ra
 * ở luồng bình thường nhưng KHÔNG được throw) -> không có row -> `null`. Caller
 * (`runNotificationFanoutHandler`) vẫn phải tạo được notification, chỉ thiếu
 * hai id này — không làm hỏng fanout (Task 5 behaviour).
 */
export async function resolveSubmissionReviewedTarget(client: PoolClient, submissionId: number): Promise<SubmissionReviewedTarget | null> {
  const { rows } = await client.query<{ cohort_id: number; cohort_session_id: number }>(
    `SELECT e.cohort_id, cs.id AS cohort_session_id
       FROM lop_hoc.assignment_submissions s
       JOIN lop_hoc.enrollments e ON e.id = s.enrollment_id
       JOIN lop_hoc.assignments a ON a.id = s.assignment_id
       JOIN lop_hoc.cohort_sessions cs ON cs.cohort_id = e.cohort_id AND cs.lesson_id = a.lesson_id
      WHERE s.id = $1`,
    [submissionId],
  );
  const row = rows[0];
  return row ? { cohortId: row.cohort_id, cohortSessionId: row.cohort_session_id } : null;
}

/**
 * §0.7 — khoá `(user_id, notification_type)`, KHÔNG phải `(user_id)` (1 row
 * cho MỖI loại thông báo, không phải 1 row/user). Trả `null` nếu user chưa
 * có preference cho loại thông báo này — caller fallback
 * `DEFAULT_NOTIFICATION_PREFERENCE` (@hnca/core).
 */
/** Danh xưng của từng người nhận (`he_thong.nguoi_dung.danh_xung`), một câu cho cả lượt fan-out. */
export async function fetchDanhXung(client: PoolClient, userIds: number[]): Promise<Map<number, "anh" | "chi" | null>> {
  const { rows } = await client.query<{ id: number; danh_xung: "anh" | "chi" | null }>(
    "SELECT id, danh_xung FROM he_thong.nguoi_dung WHERE id = ANY($1::bigint[])",
    [userIds],
  );
  return new Map(rows.map((row) => [Number(row.id), row.danh_xung]));
}

export async function fetchPreferences(
  client: PoolClient,
  userId: number,
  notificationType: string,
): Promise<NotificationPreferenceRow | null> {
  const { rows } = await client.query<NotificationPreferenceRow>(
    `SELECT telegram_enabled, web_enabled, push_enabled, email_enabled,
            quiet_hours_enabled,
            quiet_hours_start::text AS quiet_hours_start,
            quiet_hours_end::text AS quiet_hours_end,
            timezone
       FROM he_thong.notification_preferences
      WHERE user_id = $1 AND notification_type = $2`,
    [userId, notificationType],
  );
  return rows[0] ?? null;
}

/** §0.6 — giờ hiện tại quy đổi theo timezone user, tính bằng Postgres (IANA tz database), KHÔNG dùng thư viện JS nào. */
export async function fetchLocalTime(client: PoolClient, timezone: string): Promise<string> {
  const { rows } = await client.query<{ local_time: string }>(`SELECT to_char(now() AT TIME ZONE $1, 'HH24:MI:SS') AS local_time`, [
    timezone,
  ]);
  return rows[0]!.local_time;
}

/**
 * §0.6 — thời điểm UTC tuyệt đối kế tiếp khớp `quiet_hours_end`. CHỈ gọi khi
 * đang trong quiet hours VÀ không phải notification_type khẩn. `::time` ép cả
 * 2 vế so sánh (D5, review round 3 — tránh Postgres suy luận kiểu tham số sai
 * khi so sánh kết quả `to_char()` dạng text với tham số TIME).
 */
export async function computeNextQuietHoursEnd(client: PoolClient, timezone: string, quietHoursEnd: string): Promise<Date> {
  const { rows } = await client.query<{ next_retry_at_utc: Date }>(
    `SELECT (
       (date_trunc('day', now() AT TIME ZONE $1)
         + $2::time
         + CASE WHEN (now() AT TIME ZONE $1)::time >= $2::time
                THEN interval '1 day' ELSE interval '0' END
       ) AT TIME ZONE $1
     ) AS next_retry_at_utc`,
    [timezone, quietHoursEnd],
  );
  return rows[0]!.next_retry_at_utc;
}

export interface InsertNotificationInput {
  userId: number;
  sourceEventId: string;
  type: string;
  title: string;
  body: string;
  dataJson?: unknown;
}

/**
 * §0.8 — sổ cái, LUÔN gọi (độc lập `web_enabled`). `ON CONFLICT` tham chiếu
 * ĐÚNG partial unique index `uq_notifications_event_user` (migration 006) —
 * KHÔNG dùng `ON CONFLICT ON CONSTRAINT` (đây là INDEX, không phải named
 * constraint). Bảng `notifications` là MULTI-WRITER (hnca-api cũng ghi) nên
 * conflict thật có thể xảy ra (hiếm) — fallback SELECT lại thay vì giả định
 * `RETURNING` luôn có row.
 */
export async function insertNotification(client: PoolClient, input: InsertNotificationInput): Promise<number> {
  const { rows } = await client.query<{ id: number }>(
    `INSERT INTO he_thong.notifications (user_id, target_type, source_event_id, type, title, body, data_json)
     VALUES ($1, 'user', $2, $3, $4, $5, $6)
     ON CONFLICT (source_event_id, user_id) WHERE source_event_id IS NOT NULL AND user_id IS NOT NULL
     DO NOTHING
     RETURNING id`,
    [input.userId, input.sourceEventId, input.type, input.title, input.body, input.dataJson ? JSON.stringify(input.dataJson) : null],
  );
  if (rows[0]) return rows[0].id;

  const existing = await client.query<{ id: number }>(`SELECT id FROM he_thong.notifications WHERE source_event_id = $1 AND user_id = $2`, [
    input.sourceEventId,
    input.userId,
  ]);
  if (!existing.rows[0]) {
    throw new Error(
      `insertNotification: conflict nhưng không SELECT lại được (source_event_id=${input.sourceEventId}, user_id=${input.userId}) — không nên xảy ra theo constraint.`,
    );
  }
  return existing.rows[0].id;
}

export interface GopBinhLuanInput {
  userId: number;
  sourceEventId: string;
  baiId: string;
  /** Tiêu đề bài, dùng cho câu "N bình luận mới ở bài …" khi gộp. */
  tieuDe: string;
  title: string;
  body: string;
  /** `data_json` của một thông báo mới (một bình luận): `bai_id`, `slug`; `so_binh_luan` và `bat_dau_luc` do hàm này đặt. */
  dataJson: Record<string, unknown>;
}

/** Cửa sổ gộp bình luận: tính từ bình luận ĐẦU của thông báo, không trượt theo lần gộp (`.ai/DC-thu-vien-pr3-tuong-tac.md` N3). */
export const THU_VIEN_GOP_BINH_LUAN_PHUT = 60;

/**
 * Thông báo bình luận của Tài liệu (`.ai/DC-thu-vien-pr3-tuong-tac.md` N3). Người nhận đã có một thông báo `thu_vien_binh_luan`
 * CHƯA ĐỌC của cùng bài mà bình luận đầu của nó nằm trong 60 phút qua ⇒ cập nhật thông báo đó (đếm thêm một, đổi chữ thành "N bình
 * luận mới ở bài …", đưa lên đầu danh sách) và trả `gop: true`; ngược lại tạo thông báo mới (`gop: false`, chính nó mang
 * `source_event_id`).
 *
 * Kiểm và ghi là một việc nên chạy dưới khoá advisory theo (người nhận, bài): hai fan-out song song cho cùng người nhận không
 * cùng thấy "chưa có thông báo" rồi cùng tạo hai dòng. Việc gộp cần quyền UPDATE (`body`, `data_json`, `created_at`)
 * của role worker trên `he_thong.notifications`; mỗi event chỉ chạy một lần nhờ dedupe `consumer_processed_events`.
 */
export async function gopHoacTaoThongBaoBinhLuan(client: PoolClient, input: GopBinhLuanInput): Promise<{ id: number; gop: boolean }> {
  await client.query(`SELECT pg_advisory_xact_lock(hashtext('thu_vien_thong_bao_binh_luan'), hashtext($1))`, [`${input.userId}:${input.baiId}`]);
  const gop = await client.query<{ id: number }>(
    `UPDATE he_thong.notifications n
        SET data_json = jsonb_set(n.data_json, '{so_binh_luan}', to_jsonb(g.so)),
            body = g.so::text || ' bình luận mới ở bài “' || $3 || '”.',
            created_at = now()
       FROM (SELECT id, COALESCE((data_json->>'so_binh_luan')::int, 1) + 1 AS so
               FROM he_thong.notifications
              WHERE user_id = $1
                AND type = 'thu_vien_binh_luan'
                AND read_at IS NULL
                AND data_json->>'bai_id' = $2
                AND (data_json->>'bat_dau_luc')::timestamptz > now() - make_interval(mins => $4::int)
              ORDER BY created_at DESC
              LIMIT 1
                FOR UPDATE) g
      WHERE n.id = g.id
      RETURNING n.id`,
    [input.userId, input.baiId, input.tieuDe, THU_VIEN_GOP_BINH_LUAN_PHUT],
  );
  if (gop.rows[0]) return { id: gop.rows[0].id, gop: true };
  const { rows } = await client.query<{ bat_dau_luc: string }>(`SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS bat_dau_luc`);
  const id = await insertNotification(client, {
    userId: input.userId,
    sourceEventId: input.sourceEventId,
    type: "thu_vien_binh_luan",
    title: input.title,
    body: input.body,
    dataJson: { ...input.dataJson, so_binh_luan: 1, bat_dau_luc: rows[0]!.bat_dau_luc },
  });
  return { id, gop: false };
}

export interface InsertDeliveryInput {
  notificationId: number;
  channel: string;
  /** CHỈ dùng để dựng `dedupe_key` (§8.2) — bảng `notification_deliveries` KHÔNG có cột `user_id`. */
  dedupeTarget: string;
  /** Khoá nghiệp vụ thay cho mặc định per-notification, khi cùng một effect phải chỉ chạy một lần qua nhiều event. */
  dedupeKey?: string;
  nextRetryAt?: Date;
}

export async function insertDelivery(client: PoolClient, input: InsertDeliveryInput): Promise<void> {
  const dedupeKey = input.dedupeKey ?? `${input.notificationId}:${input.channel}:${input.dedupeTarget}`;
  if (input.nextRetryAt) {
    await client.query(
      `INSERT INTO he_thong.notification_deliveries (notification_id, channel, dedupe_key, status, next_retry_at)
       VALUES ($1, $2, $3, 'pending', $4)
       ON CONFLICT (dedupe_key) DO NOTHING`,
      [input.notificationId, input.channel, dedupeKey, input.nextRetryAt],
    );
  } else {
    // KHÔNG đưa next_retry_at vào câu lệnh -> DB DEFAULT now() tự điền
    // (tránh lệch đồng hồ Node/DB).
    await client.query(
      `INSERT INTO he_thong.notification_deliveries (notification_id, channel, dedupe_key, status)
       VALUES ($1, $2, $3, 'pending')
       ON CONFLICT (dedupe_key) DO NOTHING`,
      [input.notificationId, input.channel, dedupeKey],
    );
  }
}
