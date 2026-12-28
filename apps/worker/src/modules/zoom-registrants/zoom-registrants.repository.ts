import type { PoolClient } from "pg";

/**
 * "Buổi chưa kết thúc": chưa có giờ kết thúc thực, chưa `completed`, và chưa qua giờ dự kiến kết thúc.
 * Zoom từ chối tạo registrant cho meeting đã qua (mã 3038), nên buổi đã kết thúc không còn việc gọi Zoom.
 */
const SESSION_NOT_ENDED = `cs.actual_ended_at IS NULL
        AND cs.status <> 'completed'
        AND cs.session_date + make_interval(mins => cs.duration_minutes) > COALESCE($1::timestamptz, now())`;

/** Buổi còn chỗ cho học viên: không bị huỷ. Ghi danh phải `active` mới có registrant. */
const WANTED = `e.status = 'active' AND cs.status IN ('scheduled', 'live')`;

/** Dòng chưa tới giờ thử lại (backoff) thì bỏ qua. */
const DUE = `(r.next_attempt_at IS NULL OR r.next_attempt_at <= COALESCE($1::timestamptz, now()))`;

export interface ReconcileCounts {
  /** Dòng `pending` mới chèn. */
  seeded: number;
  /** Dòng chưa từng tới Zoom mà ghi danh không còn `active`: đóng thẳng thành `cancelled`. */
  cancelledLocal: number;
  /** Dòng `created` mà ghi danh không còn `active` (hoặc buổi bị huỷ): chờ gọi Zoom huỷ. */
  queuedForCancel: number;
  /** Dòng `cancelled` chưa từng có registrant mà ghi danh `active` lại: về `pending`. */
  requeued: number;
}

/**
 * Đối soát phía DB, không gọi Zoom. Tập mong muốn = (buổi Zoom của lớp `zoom_auto`, đã được job T2 tạo meeting,
 * `scheduled`, chưa kết thúc) × (ghi danh `active` của lớp đó). Thiếu dòng ⇒ chèn `pending` (vừa là "khi ghi
 * danh", "khi tạo buổi" lẫn backfill). Dòng đã có mà không còn được mong muốn ⇒ chuyển sang hướng huỷ.
 *
 * Dòng `cancel_pending`/`cancelled` có `registrant_id` KHÔNG bao giờ được đổi về `created` ở đây: lệnh huỷ có
 * thể đã tới Zoom (Zoom huỷ xong mà ghi DB lỗi), nên chỉ lời gọi `approve` thành công mới đưa về `created`.
 *
 * Meeting nhập tay (`zoom_synced_sequence IS NULL`) không có registration bật nên không bao giờ được chèn.
 * Lớp tắt `zoom_auto` không được chèn thêm, nhưng dòng của học viên đã rút vẫn được huỷ: link riêng còn sống
 * là quyền vào phòng còn sống.
 */
export async function reconcileRegistrantRows(client: PoolClient, at?: Date): Promise<ReconcileCounts> {
  const params = [at ?? null];
  const seeded = await client.query(
    `INSERT INTO lop_hoc.zoom_registrants (cohort_session_id, enrollment_id)
     SELECT cs.id, e.id
       FROM lop_hoc.cohort_sessions cs
       JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id
       JOIN lop_hoc.enrollments e ON e.cohort_id = cs.cohort_id AND e.status = 'active'
      WHERE c.zoom_auto
        AND cs.meeting_id IS NOT NULL
        AND cs.meeting_provider = 'zoom'
        AND cs.zoom_synced_sequence IS NOT NULL
        AND cs.status = 'scheduled'
        AND ${SESSION_NOT_ENDED}
     ON CONFLICT (cohort_session_id, enrollment_id) DO NOTHING`,
    params,
  );

  const cancelledLocal = await client.query(
    `UPDATE lop_hoc.zoom_registrants r
        SET status = 'cancelled', attempts = 0, last_error_code = NULL, next_attempt_at = NULL, updated_at = now()
       FROM lop_hoc.cohort_sessions cs, lop_hoc.enrollments e
      WHERE cs.id = r.cohort_session_id AND e.id = r.enrollment_id
        AND r.status IN ('pending', 'failed') AND r.registrant_id IS NULL
        AND NOT (${WANTED})
        AND ${SESSION_NOT_ENDED}`,
    params,
  );

  const queuedForCancel = await client.query(
    `UPDATE lop_hoc.zoom_registrants r
        SET status = 'cancel_pending', attempts = 0, last_error_code = NULL, next_attempt_at = NULL, updated_at = now()
       FROM lop_hoc.cohort_sessions cs, lop_hoc.enrollments e
      WHERE cs.id = r.cohort_session_id AND e.id = r.enrollment_id
        AND r.status = 'created'
        AND NOT (${WANTED})
        AND ${SESSION_NOT_ENDED}`,
    params,
  );

  const requeued = await client.query(
    `UPDATE lop_hoc.zoom_registrants r
        SET status = 'pending', attempts = 0, last_error_code = NULL, next_attempt_at = NULL, updated_at = now()
       FROM lop_hoc.cohort_sessions cs, lop_hoc.cohorts c, lop_hoc.enrollments e
      WHERE cs.id = r.cohort_session_id AND c.id = cs.cohort_id AND e.id = r.enrollment_id
        AND r.status = 'cancelled' AND r.registrant_id IS NULL
        AND c.zoom_auto AND cs.meeting_id IS NOT NULL AND cs.zoom_synced_sequence IS NOT NULL
        AND ${WANTED}
        AND ${SESSION_NOT_ENDED}`,
    params,
  );

  return {
    seeded: seeded.rowCount ?? 0,
    cancelledLocal: cancelledLocal.rowCount ?? 0,
    queuedForCancel: queuedForCancel.rowCount ?? 0,
    requeued: requeued.rowCount ?? 0,
  };
}

/** Zoom giới hạn mỗi trường tên 64 ký tự. */
export const ZOOM_NAME_MAX_CHARS = 64;

const FALLBACK_NAME = "Học viên";

function clip(value: string): string {
  return Array.from(value).slice(0, ZOOM_NAME_MAX_CHARS).join("").trim();
}

/**
 * Tách họ tên thành cặp Zoom đòi: `lastName` = từ cuối (tên gọi), `firstName` = phần còn lại; tên một từ thì
 * cả hai trường là từ đó; tên rỗng dùng "Học viên". Mỗi trường cắt theo ký tự Unicode, không quá 64.
 */
export function splitRegistrantName(hoTen: string | null | undefined): { firstName: string; lastName: string } {
  const words = (hoTen ?? "").trim().split(/\s+/u).filter((w) => w !== "");
  if (words.length === 0) words.push(FALLBACK_NAME);
  const last = words[words.length - 1]!;
  const rest = words.slice(0, -1).join(" ");
  return { firstName: clip(rest === "" ? last : rest), lastName: clip(last) };
}

/** Việc tạo registrant: cần email + tên để gửi lên Zoom; chưa có `registrant_id`. */
export interface CreateWork {
  rowId: string;
  meetingId: string;
  email: string;
  firstName: string;
  lastName: string;
  attempts: number;
}

/** Việc huỷ hoặc duyệt lại: đã có `registrant_id`. */
export interface StatusWork {
  rowId: string;
  meetingId: string;
  registrantId: string;
  email: string;
  attempts: number;
}

/**
 * Dòng `pending`/`failed` cần tạo registrant. Chỉ lớp còn `zoom_auto` (tắt cờ ⇒ job không tạo thêm), ghi danh
 * `active`, buổi chưa kết thúc, tới hạn thử lại. Sắp theo meeting rồi theo dòng để lô gom ổn định.
 */
export async function findCreateWork(client: PoolClient, limit: number, at?: Date): Promise<CreateWork[]> {
  const { rows } = await client.query<{ id: string; meeting_id: string; email: string; ho_ten: string | null; attempts: number }>(
    `SELECT r.id::text AS id, cs.meeting_id, u.email, u.ho_ten, r.attempts
       FROM lop_hoc.zoom_registrants r
       JOIN lop_hoc.cohort_sessions cs ON cs.id = r.cohort_session_id
       JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id
       JOIN lop_hoc.enrollments e ON e.id = r.enrollment_id
       JOIN he_thong.nguoi_dung u ON u.id = e.user_id
      WHERE r.status IN ('pending', 'failed') AND r.registrant_id IS NULL
        AND c.zoom_auto AND cs.meeting_id IS NOT NULL AND cs.zoom_synced_sequence IS NOT NULL
        AND ${WANTED}
        AND ${SESSION_NOT_ENDED}
        AND ${DUE}
      ORDER BY cs.meeting_id, r.id
      LIMIT $2`,
    [at ?? null, limit],
  );
  return rows.map((row) => ({
    rowId: row.id,
    meetingId: row.meeting_id,
    email: row.email,
    ...splitRegistrantName(row.ho_ten),
    attempts: row.attempts,
  }));
}

/**
 * Dòng `cancel_pending` cần huỷ trên Zoom. Không đòi lớp còn `zoom_auto`: học viên đã rút thì link riêng phải
 * bị thu hồi dù lớp đã tắt cờ. Ghi danh `active` lại thì không huỷ nữa mà đi đường duyệt lại (`findApproveWork`).
 */
export async function findCancelWork(client: PoolClient, limit: number, at?: Date): Promise<StatusWork[]> {
  return findStatusWork(client, limit, at, `r.status = 'cancel_pending' AND NOT (${WANTED})`);
}

/**
 * Dòng `cancelled` hoặc `cancel_pending` đã có `registrant_id` mà ghi danh `active` lại (hết `suspended`…):
 * duyệt lại đúng `registrant_id` cũ để giữ danh tính điểm danh. `cancel_pending` cũng phải qua `approve` vì
 * lệnh huỷ có thể đã tới Zoom. Cần lớp còn `zoom_auto`.
 */
export async function findApproveWork(client: PoolClient, limit: number, at?: Date): Promise<StatusWork[]> {
  return findStatusWork(client, limit, at, `r.status IN ('cancelled', 'cancel_pending') AND c.zoom_auto AND ${WANTED}`);
}

async function findStatusWork(client: PoolClient, limit: number, at: Date | undefined, condition: string): Promise<StatusWork[]> {
  const { rows } = await client.query<{ id: string; meeting_id: string; registrant_id: string; email: string; attempts: number }>(
    `SELECT r.id::text AS id, cs.meeting_id, r.registrant_id, u.email, r.attempts
       FROM lop_hoc.zoom_registrants r
       JOIN lop_hoc.cohort_sessions cs ON cs.id = r.cohort_session_id
       JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id
       JOIN lop_hoc.enrollments e ON e.id = r.enrollment_id
       JOIN he_thong.nguoi_dung u ON u.id = e.user_id
      WHERE r.registrant_id IS NOT NULL AND cs.meeting_id IS NOT NULL
        AND ${condition}
        AND ${SESSION_NOT_ENDED}
        AND ${DUE}
      ORDER BY cs.meeting_id, r.id
      LIMIT $2`,
    [at ?? null, limit],
  );
  return rows.map((row) => ({
    rowId: row.id,
    meetingId: row.meeting_id,
    registrantId: row.registrant_id,
    email: row.email,
    attempts: row.attempts,
  }));
}

export interface CreatedRegistrant {
  rowId: string;
  registrantId: string;
  joinUrl: string;
}

/**
 * Ghi kết quả Zoom trả cho các dòng vừa gửi. `join_url` là bí mật của riêng học viên: chỉ được ghi vào đây.
 * Điều kiện `registrant_id IS NULL` + trạng thái chờ tạo để một lần ghi muộn không đè dòng đã đổi hướng.
 */
export async function recordRegistrantsCreated(client: PoolClient, created: readonly CreatedRegistrant[]): Promise<void> {
  if (created.length === 0) return;
  await client.query(
    `UPDATE lop_hoc.zoom_registrants r
        SET registrant_id = v.registrant_id, join_url = v.join_url, status = 'created',
            attempts = 0, last_error_code = NULL, next_attempt_at = NULL, updated_at = now()
       FROM unnest($1::bigint[], $2::text[], $3::text[]) AS v(id, registrant_id, join_url)
      WHERE r.id = v.id AND r.status IN ('pending', 'failed') AND r.registrant_id IS NULL`,
    [created.map((c) => c.rowId), created.map((c) => c.registrantId), created.map((c) => c.joinUrl)],
  );
}

/** Zoom đã huỷ: dòng thành `cancelled`, giữ `registrant_id` + `join_url` để duyệt lại đúng danh tính. */
export async function recordRegistrantsCancelled(client: PoolClient, rowIds: readonly string[]): Promise<void> {
  if (rowIds.length === 0) return;
  await client.query(
    `UPDATE lop_hoc.zoom_registrants
        SET status = 'cancelled', attempts = 0, last_error_code = NULL, next_attempt_at = NULL, updated_at = now()
      WHERE id = ANY($1::bigint[]) AND status = 'cancel_pending'`,
    [rowIds],
  );
}

/** Zoom đã duyệt lại: dòng `cancelled`/`cancel_pending` thành `created`. Đây là đường DUY NHẤT về `created` của dòng đã có `registrant_id`. */
export async function recordRegistrantsApproved(client: PoolClient, rowIds: readonly string[]): Promise<void> {
  if (rowIds.length === 0) return;
  await client.query(
    `UPDATE lop_hoc.zoom_registrants
        SET status = 'created', attempts = 0, last_error_code = NULL, next_attempt_at = NULL, updated_at = now()
      WHERE id = ANY($1::bigint[]) AND status IN ('cancelled', 'cancel_pending') AND registrant_id IS NOT NULL AND join_url IS NOT NULL`,
    [rowIds],
  );
}

/**
 * Ghi một lần lỗi. `markFailed` chỉ dùng cho dòng chờ tạo bị Zoom từ chối terminal (`pending` → `failed`);
 * dòng chờ huỷ/duyệt lại giữ nguyên trạng thái vì ý định (huỷ, duyệt) vẫn còn.
 */
export async function recordRegistrantFailure(
  client: PoolClient,
  input: { rowIds: readonly string[]; errorCode: string; nextAt: Date; markFailed: boolean },
): Promise<void> {
  if (input.rowIds.length === 0) return;
  await client.query(
    `UPDATE lop_hoc.zoom_registrants
        SET attempts = attempts + 1, last_error_code = $2, next_attempt_at = $3, updated_at = now(),
            status = CASE WHEN $4::boolean AND status = 'pending' THEN 'failed' ELSE status END
      WHERE id = ANY($1::bigint[])`,
    [input.rowIds, input.errorCode, input.nextAt, input.markFailed],
  );
}
