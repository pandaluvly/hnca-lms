import type { Pool, PoolClient } from "pg";
import { HOC_BU_ORIGIN_STATUSES_SQL } from "../../config/constants.js";
import type { SettleFailureOutcome } from "../../runtime/poller.js";
import type { MailSendErrorKind } from "../mail/mail-sender.js";
import type { EmailDeliveryClaimedItem } from "./email-delivery.types.js";

export interface ThankYouDeliveryContext {
  cohortId: string;
  courseTitle: string;
  cohortTitle: string;
  hoTen: string;
  danhXung: "anh" | "chi" | null;
  totalSessions: number;
  assignmentDeadline: Date | null;
  zaloGroupInviteUrl: string | null;
  dongYNhanTin: boolean;
  hasSubmittedSurvey: boolean;
}

export interface ChungNhanDeliveryContext {
  chungNhanId: string;
  ma: string;
  hoTen: string;
  danhXung: "anh" | "chi" | null;
  tenKhoa: string;
  tenLop: string;
  soBuoi: number;
  ngayBatDau: string;
  ngayKetThuc: string;
  pdf: Buffer;
}

/**
 * Chứng nhận còn hiệu lực và ghi danh còn `active|completed`; ngược lại trả `null` để thư không đi.
 * `hoTen` là bản chụp lúc cấp, `danhXung` là hồ sơ hiện tại của học viên.
 */
export async function findChungNhanDeliveryContext(pool: Pool, input: { chungNhanId: string; userId: string }): Promise<ChungNhanDeliveryContext | null> {
  const { rows } = await pool.query<ChungNhanDeliveryContext>(
    `SELECT cn.id::text AS "chungNhanId", cn.ma, cn.ho_ten AS "hoTen", u.danh_xung AS "danhXung",
            cn.ten_khoa AS "tenKhoa", cn.ten_lop AS "tenLop", cn.so_buoi AS "soBuoi",
            to_char(cn.ngay_bat_dau, 'YYYY-MM-DD') AS "ngayBatDau", to_char(cn.ngay_ket_thuc, 'YYYY-MM-DD') AS "ngayKetThuc",
            cn.pdf
       FROM lop_hoc.chung_nhan cn
       JOIN lop_hoc.enrollments e ON e.id = cn.enrollment_id
       JOIN he_thong.nguoi_dung u ON u.id = e.user_id
      WHERE cn.id = $1
        AND e.user_id = $2
        AND cn.trang_thai = 'hieu_luc'
        AND e.status IN ('active', 'completed')`,
    [input.chungNhanId, input.userId],
  );
  return rows[0] ?? null;
}

export interface HocBuDeliveryContext {
  hoTen: string;
  danhXung: "anh" | "chi" | null;
  tenBuoi: string;
  soThuTu: number;
  lopGoc: string;
  lopBu: string;
  sessionDate: string;
  buoiBuId: string;
  cohortGocId: string;
}

/**
 * Dòng học bù ở đúng `trangThai` của đúng học viên (ghi danh gốc còn `active|completed`); ngược lại `null`
 * để thư không đi. Giờ buổi bù đọc lúc gửi, nên thư luôn khớp lịch hiện tại.
 */
export async function findHocBuDeliveryContext(
  pool: Pool,
  input: { hocBuId: string; userId: string; trangThai: "da_xep" | "da_huy" },
): Promise<HocBuDeliveryContext | null> {
  const { rows } = await pool.query<HocBuDeliveryContext>(
    `SELECT u.ho_ten AS "hoTen", u.danh_xung AS "danhXung", gl.title AS "tenBuoi",
            (SELECT count(*)::int FROM lop_hoc.cohort_sessions p
              WHERE p.cohort_id = goc.cohort_id AND p.status <> 'cancelled'
                AND (p.session_date, p.id) <= (goc.session_date, goc.id)) AS "soThuTu",
            gc.title AS "lopGoc", bc.title AS "lopBu",
            to_char(bu.session_date AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "sessionDate",
            bu.id::text AS "buoiBuId", goc.cohort_id::text AS "cohortGocId"
       FROM lop_hoc.hoc_bu hb
       JOIN lop_hoc.enrollments e ON e.id = hb.enrollment_id
       JOIN he_thong.nguoi_dung u ON u.id = e.user_id
       JOIN lop_hoc.cohort_sessions goc ON goc.id = hb.buoi_goc_id
       JOIN lop_hoc.lessons gl ON gl.id = goc.lesson_id
       JOIN lop_hoc.cohorts gc ON gc.id = goc.cohort_id
       JOIN lop_hoc.cohort_sessions bu ON bu.id = hb.buoi_bu_id
       JOIN lop_hoc.cohorts bc ON bc.id = bu.cohort_id
      WHERE hb.id = $1
        AND e.user_id = $2
        AND hb.trang_thai = $3
        AND e.status IN ('active', 'completed')`,
    [input.hocBuId, input.userId, input.trangThai],
  );
  return rows[0] ?? null;
}

/** Ghi danh vẫn đang `withdrawn`; đã mở lại trước giờ gửi thì thư "đã rút khỏi lớp" không đi. */
export async function isEnrollmentWithdrawnDeliverable(pool: Pool, input: { enrollmentId: string; userId: string }): Promise<boolean> {
  const { rows } = await pool.query<{ deliverable: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM lop_hoc.enrollments e WHERE e.id = $1 AND e.user_id = $2 AND e.status = 'withdrawn'
     ) AS deliverable`,
    [input.enrollmentId, input.userId],
  );
  return rows[0]?.deliverable === true;
}

export async function isSessionReminderDeliverable(
  pool: Pool,
  input: { sessionId: string; sessionDate: string; userId: string; hocBuId?: string | null },
): Promise<boolean> {
  if (input.hocBuId !== undefined && input.hocBuId !== null) {
    const { rows } = await pool.query<{ deliverable: boolean }>(
      `SELECT EXISTS (
         SELECT 1
           FROM lop_hoc.hoc_bu hb
           JOIN lop_hoc.enrollments e ON e.id = hb.enrollment_id AND e.user_id = $3 AND e.status IN ${HOC_BU_ORIGIN_STATUSES_SQL}
           JOIN lop_hoc.cohort_sessions cs ON cs.id = hb.buoi_bu_id
           JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id
          WHERE hb.trang_thai = 'da_xep'
            AND cs.id = $1
            AND cs.status = 'scheduled'
            AND c.status <> 'archived'
            AND now() < cs.session_date
            AND date_trunc('milliseconds', cs.session_date) = $2::timestamptz
       ) AS deliverable`,
      [input.sessionId, input.sessionDate, input.userId],
    );
    return rows[0]?.deliverable === true;
  }
  const { rows } = await pool.query<{ deliverable: boolean }>(
    `SELECT EXISTS (
       SELECT 1
         FROM lop_hoc.cohort_sessions cs
         JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id
         JOIN lop_hoc.enrollments e ON e.cohort_id = cs.cohort_id AND e.user_id = $3 AND e.status = 'active'
        WHERE cs.id = $1
          AND cs.status = 'scheduled'
          AND c.status <> 'archived'
          AND now() < cs.session_date
          AND date_trunc('milliseconds', cs.session_date) = $2::timestamptz
     ) AS deliverable`,
    [input.sessionId, input.sessionDate, input.userId],
  );
  return rows[0]?.deliverable === true;
}

export async function isSessionStaffReminderDeliverable(
  pool: Pool,
  input: { sessionId: string; sessionDate: string; userId: string },
): Promise<boolean> {
  const { rows } = await pool.query<{ deliverable: boolean }>(
    `SELECT EXISTS (
       SELECT 1
         FROM lop_hoc.session_staff ss
         JOIN lop_hoc.cohort_sessions cs ON cs.id = ss.cohort_session_id
         JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id
        WHERE ss.user_id = $3
          AND cs.id = $1
          AND cs.status = 'scheduled'
          AND c.status <> 'archived'
          AND now() < cs.session_date
          AND date_trunc('milliseconds', cs.session_date) = $2::timestamptz
     ) AS deliverable`,
    [input.sessionId, input.sessionDate, input.userId],
  );
  return rows[0]?.deliverable === true;
}

export async function findThankYouDeliveryContext(pool: Pool, input: { cohortId: string; userId: string }): Promise<ThankYouDeliveryContext | null> {
  const { rows } = await pool.query<ThankYouDeliveryContext>(
    `WITH last_session AS (
       SELECT cs.assignment_deadline
         FROM lop_hoc.cohort_sessions cs
        WHERE cs.cohort_id = $1 AND cs.status <> 'cancelled'
        ORDER BY cs.session_date DESC, cs.id DESC
        LIMIT 1
     )
     SELECT c.id::text AS "cohortId", co.title AS "courseTitle", c.title AS "cohortTitle",
            u.ho_ten AS "hoTen", u.danh_xung AS "danhXung",
            (SELECT count(*)::int FROM lop_hoc.cohort_sessions cs WHERE cs.cohort_id = c.id AND cs.status <> 'cancelled') AS "totalSessions",
            (SELECT assignment_deadline FROM last_session) AS "assignmentDeadline",
            c.zalo_group_invite_url AS "zaloGroupInviteUrl", e.dong_y_nhan_tin AS "dongYNhanTin",
            EXISTS (
              SELECT 1
                FROM lop_hoc.form_assignments fa
                JOIN lop_hoc.form_versions fv ON fv.id = fa.form_version_id
                JOIN lop_hoc.forms f ON f.id = fv.form_id
                JOIN lop_hoc.form_participations fp ON fp.form_assignment_id = fa.id AND fp.user_id = e.user_id
               WHERE fa.target_type = 'cohort'
                 AND fa.target_id = c.id
                 AND f.code = 'khao-sat-cuoi-khoa-co-ban'
            ) AS "hasSubmittedSurvey"
       FROM lop_hoc.enrollments e
       JOIN lop_hoc.cohorts c ON c.id = e.cohort_id
       JOIN lop_hoc.courses co ON co.id = c.course_id
       JOIN he_thong.nguoi_dung u ON u.id = e.user_id
      WHERE e.cohort_id = $1
        AND e.user_id = $2
        AND e.status IN ('active', 'completed')
        AND c.status <> 'archived'`,
    [input.cohortId, input.userId],
  );
  return rows[0] ?? null;
}

export async function claim(
  client: PoolClient,
  batchSize: number,
  leaseToken: string,
  leaseTtlSec: number,
): Promise<EmailDeliveryClaimedItem[]> {
  const { rows } = await client.query<{
    id: number;
    notification_id: number;
    attempts: number;
    max_attempts: number;
    recipient: string | null;
    title: string;
    body: string;
    notification_type: string;
    notification_data_json: unknown;
    notification_created_at: Date;
  }>(
    `WITH claimed AS (
       SELECT id
         FROM he_thong.notification_deliveries
        WHERE status = 'pending' AND next_retry_at <= now() AND channel = 'email'
        ORDER BY id
        LIMIT $1
        FOR UPDATE SKIP LOCKED
     )
     UPDATE he_thong.notification_deliveries d
        SET status = 'processing', lease_token = $2, lease_expires_at = now() + ($3 || ' seconds')::interval
       FROM claimed c
       JOIN he_thong.notifications n ON true
       LEFT JOIN he_thong.nguoi_dung u ON u.id = n.user_id
      WHERE d.id = c.id AND n.id = d.notification_id
     RETURNING d.id, d.notification_id, d.attempts, d.max_attempts, NULLIF(trim(u.email), '') AS recipient,
               n.title, n.body, n.type AS notification_type, n.data_json AS notification_data_json,
               n.created_at AS notification_created_at`,
    [batchSize, leaseToken, leaseTtlSec],
  );
  return rows.map((row) => ({ ...row, correlation_id: null }));
}

export async function settleSuccess(item: EmailDeliveryClaimedItem, tx: PoolClient, leaseToken: string): Promise<number> {
  const result = await tx.query(
    `UPDATE he_thong.notification_deliveries
        SET status = 'sent', sent_at = now(), lease_token = NULL, lease_expires_at = NULL, error_message = NULL
      WHERE id = $1 AND lease_token = $2`,
    [item.id, leaseToken],
  );
  return result.rowCount ?? 0;
}

export async function settleFailure(
  item: EmailDeliveryClaimedItem,
  tx: PoolClient,
  leaseToken: string,
  outcome: SettleFailureOutcome,
  errorCode: MailSendErrorKind,
): Promise<number> {
  const result = await tx.query(
    `UPDATE he_thong.notification_deliveries
        SET status = CASE WHEN $3::boolean THEN 'dead_letter' ELSE 'pending' END,
            attempts = $4,
            next_retry_at = COALESCE($5, next_retry_at),
            error_message = $6,
            dead_letter_metadata = CASE WHEN $3::boolean THEN $7::jsonb ELSE dead_letter_metadata END,
            lease_token = NULL,
            lease_expires_at = NULL
      WHERE id = $1 AND lease_token = $2`,
    [item.id, leaseToken, outcome.deadLetter, outcome.attempts, outcome.nextAttemptAt, errorCode, outcome.metadata ? JSON.stringify(outcome.metadata) : null],
  );
  return result.rowCount ?? 0;
}

export async function releaseLease(item: EmailDeliveryClaimedItem, client: PoolClient, leaseToken: string): Promise<void> {
  await client.query(
    `UPDATE he_thong.notification_deliveries
        SET status = 'pending', lease_token = NULL, lease_expires_at = NULL
      WHERE id = $1 AND lease_token = $2`,
    [item.id, leaseToken],
  );
}
