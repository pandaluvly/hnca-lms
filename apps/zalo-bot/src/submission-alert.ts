import { cachGoi } from "@hnca/assistant";
import type pg from "pg";
import { pushKuma } from "./heartbeat.js";
import type { ZaloOutboundKind } from "./outbound.js";
import { escapeHtml } from "./zalo.client.js";

/**
 * Báo nhóm Zalo nội bộ khi học viên nộp bài lần đầu và khi gửi khảo sát (`.ai/DC-be-thong-bao-nop-bai.md`).
 *
 * Mỗi nhịp:
 *  1. Chưa có nhóm nội bộ nào (`removed_at IS NULL`) ⇒ không ghi gì, chờ.
 *  2. Ghi sự kiện mới (gửi từ mốc `he_thong.zalo_staff_alert_moc` trở đi) vào `he_thong.zalo_staff_alerts`:
 *     bản nộp đầu tiên của cặp (ghi danh, bài tập); lượt gửi khảo sát có tên; và, với mọi form không phải
 *     `identified`, một dòng cho mỗi (form, ngày) đã qua mốc gom 21:00 giờ VN.
 *  3. Tối đa `batchSize` dòng, MỖI DÒNG MỘT TRANSACTION: giành bằng `FOR UPDATE SKIP LOCKED`, gửi mỗi nhóm một
 *     tin (`kind = notification`), ít nhất một nhóm nhận ⇒ `sent`; không nhóm nào ⇒ `failed`, nhịp sau thử lại,
 *     xếp sau những dòng chưa từng gửi hỏng.
 *
 * INV-016: tên người chỉ xuất hiện trong tin khảo sát khi form là `identified`. `anonymous_to_staff` và
 * `student_choice` (học viên tự chọn, bot không được đọc câu trả lời để biết họ chọn gì) chỉ vào tin gom: đếm
 * lượt, không đọc ai. Role bot không có quyền trên `form_responses` / `form_answers`.
 * Tin không mang nội dung bài nộp, link ngoài, tên tệp hay câu trả lời. Log chỉ là enum.
 */

export const SUBMISSION_ALERT_INTERVAL_MS = 60_000;
export const SUBMISSION_ALERT_BATCH_SIZE = 20;
/** Giờ VN gửi tin gom khảo sát. Lượt gửi từ giờ này trở đi thuộc tin gom của ngày hôm sau. */
export const SURVEY_DIGEST_HOUR = 21;

const VN = "Asia/Ho_Chi_Minh";

export type SendOutbound = (chatId: string, text: string, kind: ZaloOutboundKind) => Promise<{ ok: boolean }>;

export type SubmissionAlertOutcome = "idle" | "notified" | "no_staff_group" | "send_failed";

export interface SubmissionAlertTickResult {
  outcome: SubmissionAlertOutcome;
  notified: number;
  pending: number;
}

type DanhXung = "anh" | "chi" | null;

/** Chữ do người dùng nhập đi vào tin `parse_mode` html: bỏ ký tự điều khiển (không cho chèn dòng) rồi escape. */
function clean(value: string): string {
  return escapeHtml(value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/g, " ").trim());
}

function person(danhXung: DanhXung, hoTen: string): string {
  return `${cachGoi(danhXung, null)} ${clean(hoTen)}`;
}

function webUrl(webBaseUrl: string, path: string): string {
  return `${webBaseUrl.replace(/\/+$/, "")}${path}`;
}

export interface NewSubmissionAlert {
  danhXung: DanhXung;
  hoTen: string;
  maLop: string;
  tenBai: string;
  nopTre: boolean;
  submissionId: string;
}

export function buildSubmissionAlertText(input: NewSubmissionAlert, webBaseUrl: string): string {
  return [
    "Bài nộp mới",
    `Học viên: ${person(input.danhXung, input.hoTen)}`,
    `Lớp: ${clean(input.maLop)}`,
    `Bài: ${clean(input.tenBai)}${input.nopTre ? " — nộp trễ" : ""}`,
    `Chấm tại: ${webUrl(webBaseUrl, `/giang-vien/bai-nop/${input.submissionId}`)}`,
  ].join("\n");
}

export interface NamedSurveyAlert {
  danhXung: DanhXung;
  hoTen: string;
  tenForm: string;
  /** Có khi form gắn vào một buổi. */
  tenBuoi: string | null;
  /** `null` khi form gắn cả khoá mà người gửi không có ghi danh nào đang học hoặc đã xong. */
  lop: { id: string; ma: string } | null;
  sessionId: string | null;
}

export function buildNamedSurveyAlertText(input: NamedSurveyAlert, webBaseUrl: string): string {
  const name = input.tenBuoi === null ? clean(input.tenForm) : `${clean(input.tenForm)} / ${clean(input.tenBuoi)}`;
  const path = input.lop === null
    ? "/giang-vien"
    : input.sessionId === null
      ? `/giang-vien/${input.lop.id}`
      : `/giang-vien/${input.lop.id}/buoi/${input.sessionId}`;
  return [
    `Khảo sát mới — ${person(input.danhXung, input.hoTen)} — lớp ${input.lop === null ? "(không rõ)" : clean(input.lop.ma)} — ${name}`,
    `Xem tại: ${webUrl(webBaseUrl, path)}`,
  ].join("\n");
}

export interface SurveyDigestAlert {
  tenForm: string;
  /** "lớp <mã>" hoặc, với form gắn cả khoá, "khoá <slug>". */
  phamVi: { loai: "lớp" | "khoá"; ma: string };
  moi: number;
  tong: number;
  siSo: number;
  /** Ngày của mốc gom, `dd/MM/yyyy`; `null` khi đó là hôm nay theo giờ VN. */
  ngayCu: string | null;
}

export function buildSurveyDigestAlertText(input: SurveyDigestAlert): string {
  const khiNao = input.ngayCu === null ? "hôm nay" : `ngày ${input.ngayCu}`;
  return `Khảo sát ${clean(input.tenForm)} ${input.phamVi.loai} ${clean(input.phamVi.ma)}: thêm ${input.moi} phản hồi ${khiNao} (tổng ${input.tong}/${input.siSo})`;
}

// ---- SQL ----------------------------------------------------------------------------------------------

/** Chỉ form `identified` được báo kèm tên; mọi chế độ khác đi đường gom ẩn danh. */
const NAMED_FORM = "fa.response_mode = 'identified'";
const afterCutover = (column: string): string => `${column} >= (SELECT bat_tu FROM he_thong.zalo_staff_alert_moc)`;
/** Ngày VN của mốc gom mà một lượt gửi thuộc về: cửa sổ ngày D là [D-1 21:00, D 21:00). */
const digestDay = (column: string): string =>
  `((${column} AT TIME ZONE '${VN}') + interval '${24 - SURVEY_DIGEST_HOUR} hours')::date`;
/** Ngày gần nhất đã qua mốc gom tính tới `param`. */
const lastClosedDay = (param: string): string =>
  `((${param}::timestamptz AT TIME ZONE '${VN}') - interval '${SURVEY_DIGEST_HOUR} hours')::date`;

/** Bản nộp đầu tiên của cặp: lượt 1 và không thay bản nào trước nó. Nộp lại và lượt 2+ không vào đây. */
const NEW_SUBMISSIONS = `
  SELECT 'bai_nop'::text AS loai, s.id AS ref_id, NULL::date AS ngay
  FROM lop_hoc.assignment_submissions s
  WHERE s.attempt_no = 1
    AND NOT EXISTS (
      SELECT 1 FROM lop_hoc.assignment_submissions earlier
      WHERE earlier.enrollment_id = s.enrollment_id AND earlier.assignment_id = s.assignment_id AND earlier.id < s.id
    )
    AND ${afterCutover("s.submitted_at")}
    AND NOT EXISTS (SELECT 1 FROM he_thong.zalo_staff_alerts a WHERE a.loai = 'bai_nop' AND a.ref_id = s.id)
`;

const NEW_NAMED_SURVEYS = `
  SELECT 'khao_sat'::text AS loai, p.id AS ref_id, NULL::date AS ngay
  FROM lop_hoc.form_participations p
  JOIN lop_hoc.form_assignments fa ON fa.id = p.form_assignment_id
  WHERE ${NAMED_FORM}
    AND ${afterCutover("p.submitted_at")}
    AND NOT EXISTS (SELECT 1 FROM he_thong.zalo_staff_alerts a WHERE a.loai = 'khao_sat' AND a.ref_id = p.id)
`;

const NEW_SURVEY_DIGESTS = `
  SELECT DISTINCT 'khao_sat_gom'::text AS loai, fa.id AS ref_id, ${digestDay("p.submitted_at")} AS ngay
  FROM lop_hoc.form_participations p
  JOIN lop_hoc.form_assignments fa ON fa.id = p.form_assignment_id
  WHERE NOT (${NAMED_FORM})
    AND ${afterCutover("p.submitted_at")}
    AND ${digestDay("p.submitted_at")} <= ${lastClosedDay("$1")}
    AND NOT EXISTS (
      SELECT 1 FROM he_thong.zalo_staff_alerts a
      WHERE a.loai = 'khao_sat_gom' AND a.ref_id = fa.id AND a.ngay = ${digestDay("p.submitted_at")}
    )
`;

const enqueue = (candidates: string): string =>
  `INSERT INTO he_thong.zalo_staff_alerts (loai, ref_id, ngay) ${candidates} ON CONFLICT DO NOTHING`;

/** Dòng còn phải gửi và còn nguồn để dựng tin. Dòng khảo sát có tên mà form không còn `identified` thì không gửi. */
const SENDABLE = `
  a.trang_thai <> 'sent'
  AND CASE a.loai
    WHEN 'bai_nop' THEN EXISTS (SELECT 1 FROM lop_hoc.assignment_submissions s WHERE s.id = a.ref_id)
    WHEN 'khao_sat' THEN EXISTS (
      SELECT 1 FROM lop_hoc.form_participations p
      JOIN lop_hoc.form_assignments fa ON fa.id = p.form_assignment_id
      WHERE p.id = a.ref_id AND ${NAMED_FORM}
    )
    ELSE EXISTS (SELECT 1 FROM lop_hoc.form_participations p WHERE p.form_assignment_id = a.ref_id)
  END
`;

const HAS_WAITING_SQL = `
  SELECT EXISTS (${NEW_SUBMISSIONS})
    OR EXISTS (${NEW_NAMED_SURVEYS})
    OR EXISTS (${NEW_SURVEY_DIGESTS})
    OR EXISTS (SELECT 1 FROM he_thong.zalo_staff_alerts a WHERE ${SENDABLE}) AS waiting
`;

const CLAIM_SQL = `
  SELECT a.id::text AS id, a.loai, a.ref_id::text AS ref_id, to_char(a.ngay, 'YYYY-MM-DD') AS ngay
  FROM he_thong.zalo_staff_alerts a
  WHERE ${SENDABLE} AND NOT (a.id = ANY($1::bigint[]))
  ORDER BY a.attempted_at NULLS FIRST, a.id
  LIMIT 1
  FOR UPDATE SKIP LOCKED
`;

/**
 * Tin mang bản đang hiệu lực mới nhất của cặp: lượt nộp đầu tiên đã bị nộp lại khi tin chưa kịp đi thì link
 * chấm trỏ vào bản thay, không vào bản đã bỏ. Cặp không còn bản hiệu lực nào thì lấy bản mới nhất: câu này luôn
 * trả một dòng, nên không sự kiện nào làm nhịp chết giữa chừng và chặn các sự kiện sau.
 */
const SUBMISSION_DETAIL_SQL = `
  SELECT u.ho_ten, u.danh_xung, c.code AS ma_lop, task.title AS ten_bai, live.id::text AS submission_id, live.is_late
  FROM lop_hoc.assignment_submissions first_row
  JOIN LATERAL (
    SELECT s.id, s.is_late FROM lop_hoc.assignment_submissions s
    WHERE s.enrollment_id = first_row.enrollment_id AND s.assignment_id = first_row.assignment_id
    ORDER BY (s.status = 'superseded'), s.id DESC
    LIMIT 1
  ) live ON TRUE
  JOIN lop_hoc.enrollments e ON e.id = first_row.enrollment_id
  JOIN lop_hoc.cohorts c ON c.id = e.cohort_id
  JOIN he_thong.nguoi_dung u ON u.id = e.user_id
  JOIN lop_hoc.assignments task ON task.id = first_row.assignment_id
  WHERE first_row.id = $1
`;

const NAMED_SURVEY_DETAIL_SQL = `
  SELECT u.ho_ten, u.danh_xung, f.title AS ten_form, lesson.title AS ten_buoi,
    session.id::text AS session_id, cohort.id::text AS cohort_id, cohort.code AS ma_lop
  FROM lop_hoc.form_participations p
  JOIN lop_hoc.form_assignments fa ON fa.id = p.form_assignment_id
  JOIN lop_hoc.form_versions v ON v.id = fa.form_version_id
  JOIN lop_hoc.forms f ON f.id = v.form_id
  JOIN he_thong.nguoi_dung u ON u.id = p.user_id
  LEFT JOIN lop_hoc.cohort_sessions session ON fa.target_type = 'cohort_session' AND session.id = fa.target_id
  LEFT JOIN lop_hoc.lessons lesson ON lesson.id = session.lesson_id
  LEFT JOIN LATERAL (
    SELECT e.cohort_id FROM lop_hoc.enrollments e
    JOIN lop_hoc.cohorts of_course ON of_course.id = e.cohort_id
    WHERE fa.target_type = 'course' AND e.user_id = p.user_id AND of_course.course_id = fa.target_id
      AND e.status IN ('active', 'completed')
    ORDER BY e.id DESC
    LIMIT 1
  ) own ON TRUE
  LEFT JOIN lop_hoc.cohorts cohort ON cohort.id = CASE fa.target_type
    WHEN 'cohort' THEN fa.target_id
    WHEN 'cohort_session' THEN session.cohort_id
    ELSE own.cohort_id
  END
  WHERE p.id = $1
`;

/** Sĩ số = ghi danh `active` | `completed`, như thống kê khảo sát của web. */
const DIGEST_DETAIL_SQL = `
  SELECT f.title AS ten_form, fa.target_type, cohort.code AS ma_lop, course.slug AS khoa,
    (
      SELECT count(*)::int FROM lop_hoc.form_participations p
      WHERE p.form_assignment_id = fa.id AND ${afterCutover("p.submitted_at")} AND ${digestDay("p.submitted_at")} = $2::date
    ) AS moi,
    (
      SELECT count(*)::int FROM lop_hoc.form_participations p
      WHERE p.form_assignment_id = fa.id AND ${digestDay("p.submitted_at")} <= $2::date
    ) AS tong,
    (
      SELECT count(DISTINCT e.user_id)::int FROM lop_hoc.enrollments e
      JOIN lop_hoc.cohorts of_target ON of_target.id = e.cohort_id
      WHERE e.status IN ('active', 'completed')
        AND CASE WHEN fa.target_type = 'course' THEN of_target.course_id = fa.target_id ELSE of_target.id = cohort.id END
    ) AS si_so,
    CASE WHEN $2::date = ($3::timestamptz AT TIME ZONE '${VN}')::date THEN NULL ELSE to_char($2::date, 'DD/MM/YYYY') END AS ngay_cu
  FROM lop_hoc.form_assignments fa
  JOIN lop_hoc.form_versions v ON v.id = fa.form_version_id
  JOIN lop_hoc.forms f ON f.id = v.form_id
  LEFT JOIN lop_hoc.cohort_sessions session ON fa.target_type = 'cohort_session' AND session.id = fa.target_id
  LEFT JOIN lop_hoc.cohorts cohort ON cohort.id = CASE fa.target_type
    WHEN 'cohort' THEN fa.target_id
    WHEN 'cohort_session' THEN session.cohort_id
  END
  LEFT JOIN lop_hoc.courses course ON fa.target_type = 'course' AND course.id = fa.target_id
  WHERE fa.id = $1
`;

const ACTIVE_GROUPS_SQL = `
  SELECT zalo_chat_id FROM he_thong.zalo_staff_groups WHERE removed_at IS NULL ORDER BY zalo_chat_id
`;
const MARK_SENT_SQL = "UPDATE he_thong.zalo_staff_alerts SET trang_thai = 'sent', sent_at = now() WHERE id = $1";
const MARK_FAILED_SQL = "UPDATE he_thong.zalo_staff_alerts SET trang_thai = 'failed', attempted_at = now() WHERE id = $1";

// ---- Vòng báo -----------------------------------------------------------------------------------------

interface ClaimedAlert {
  id: string;
  loai: "bai_nop" | "khao_sat" | "khao_sat_gom";
  ref_id: string;
  ngay: string | null;
}

async function buildText(client: pg.PoolClient, alert: ClaimedAlert, webBaseUrl: string, now: Date): Promise<string> {
  if (alert.loai === "bai_nop") {
    const { rows } = await client.query<{
      ho_ten: string; danh_xung: DanhXung; ma_lop: string; ten_bai: string; submission_id: string; is_late: boolean;
    }>(SUBMISSION_DETAIL_SQL, [alert.ref_id]);
    const row = rows[0]!;
    return buildSubmissionAlertText(
      { danhXung: row.danh_xung, hoTen: row.ho_ten, maLop: row.ma_lop, tenBai: row.ten_bai, nopTre: row.is_late, submissionId: row.submission_id },
      webBaseUrl,
    );
  }
  if (alert.loai === "khao_sat") {
    const { rows } = await client.query<{
      ho_ten: string; danh_xung: DanhXung; ten_form: string; ten_buoi: string | null;
      session_id: string | null; cohort_id: string | null; ma_lop: string | null;
    }>(NAMED_SURVEY_DETAIL_SQL, [alert.ref_id]);
    const row = rows[0]!;
    return buildNamedSurveyAlertText(
      {
        danhXung: row.danh_xung,
        hoTen: row.ho_ten,
        tenForm: row.ten_form,
        tenBuoi: row.ten_buoi,
        lop: row.cohort_id === null || row.ma_lop === null ? null : { id: row.cohort_id, ma: row.ma_lop },
        sessionId: row.session_id,
      },
      webBaseUrl,
    );
  }
  const { rows } = await client.query<{
    ten_form: string; target_type: string; ma_lop: string | null; khoa: string | null;
    moi: number; tong: number; si_so: number; ngay_cu: string | null;
  }>(DIGEST_DETAIL_SQL, [alert.ref_id, alert.ngay, now]);
  const row = rows[0]!;
  return buildSurveyDigestAlertText({
    tenForm: row.ten_form,
    phamVi: row.target_type === "course" ? { loai: "khoá", ma: row.khoa ?? "(không rõ)" } : { loai: "lớp", ma: row.ma_lop ?? "(không rõ)" },
    moi: row.moi,
    tong: row.tong,
    siSo: row.si_so,
    ngayCu: row.ngay_cu,
  });
}

type RowOutcome = "none" | "notified" | "no_staff_group" | "send_failed";

async function alertOne(
  client: pg.PoolClient,
  options: { send: SendOutbound; webBaseUrl: string; now: Date },
  skipIds: string[],
): Promise<{ outcome: RowOutcome; id?: string }> {
  await client.query("BEGIN");
  try {
    const claimed = await client.query<ClaimedAlert>(CLAIM_SQL, [skipIds]);
    const alert = claimed.rows[0];
    if (!alert) {
      await client.query("COMMIT");
      return { outcome: "none" };
    }
    const groups = await client.query<{ zalo_chat_id: string }>(ACTIVE_GROUPS_SQL);
    if (groups.rows.length === 0) {
      await client.query("COMMIT");
      return { outcome: "no_staff_group", id: alert.id };
    }
    const text = await buildText(client, alert, options.webBaseUrl, options.now);
    let delivered = 0;
    for (const group of groups.rows) {
      const result = await options.send(group.zalo_chat_id, text, "notification");
      if (result.ok) delivered += 1;
    }
    await client.query(delivered === 0 ? MARK_FAILED_SQL : MARK_SENT_SQL, [alert.id]);
    await client.query("COMMIT");
    return { outcome: delivered === 0 ? "send_failed" : "notified", id: alert.id };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  }
}

/** Một nhịp của vòng báo. Ném lỗi khi DB lỗi (nhịp đó không đẩy Kuma). */
export async function runSubmissionAlertTick(options: {
  pool: pg.Pool;
  send: SendOutbound;
  webBaseUrl: string;
  batchSize?: number;
  /** Đồng hồ cho mốc gom 21:00; mặc định giờ hiện tại. */
  now?: Date;
}): Promise<SubmissionAlertTickResult> {
  const batchSize = options.batchSize ?? SUBMISSION_ALERT_BATCH_SIZE;
  const now = options.now ?? new Date();
  const client = await options.pool.connect();
  const skipIds: string[] = [];
  let notified = 0;
  let pending = 0;
  let noStaffGroup = false;
  try {
    const groups = await client.query<{ zalo_chat_id: string }>(ACTIVE_GROUPS_SQL);
    if (groups.rows.length === 0) {
      const { rows } = await client.query<{ waiting: boolean }>(HAS_WAITING_SQL, [now]);
      noStaffGroup = rows[0]?.waiting === true;
      if (noStaffGroup) pending = 1;
    } else {
      await client.query(enqueue(NEW_SUBMISSIONS));
      await client.query(enqueue(NEW_NAMED_SURVEYS));
      await client.query(enqueue(NEW_SURVEY_DIGESTS), [now]);
      for (let i = 0; i < batchSize; i += 1) {
        const { outcome, id } = await alertOne(client, { send: options.send, webBaseUrl: options.webBaseUrl, now }, skipIds);
        if (outcome === "none") break;
        if (outcome === "notified") {
          notified += 1;
          continue;
        }
        pending += 1;
        if (id) skipIds.push(id);
        if (outcome === "no_staff_group") {
          noStaffGroup = true;
          break;
        }
      }
    }
  } finally {
    client.release();
  }

  if (noStaffGroup) {
    console.warn("[zalo-bot] submission_alert_no_staff_group");
    return { outcome: "no_staff_group", notified, pending };
  }
  if (pending > 0) {
    console.warn("[zalo-bot] submission_alert_send_failed");
    return { outcome: "send_failed", notified, pending };
  }
  return { outcome: notified > 0 ? "notified" : "idle", notified, pending };
}

export type StopSubmissionAlert = () => Promise<void>;

/**
 * Chạy vòng báo mỗi `intervalMs`. Sau mỗi nhịp đọc DB thành công thì đẩy Kuma: `up` khi không còn sự kiện nào
 * tới lượt mà chưa báo được, `down` kèm enum (`no_staff_group` / `send_failed`) khi còn. Nhịp lỗi DB không đẩy
 * gì, Kuma tự đỏ sau cửa sổ chờ (cửa sổ phải ≥ 2 nhịp, `09. SPEC-deployment.md`). Thiếu URL Kuma thì vòng vẫn
 * chạy, chỉ không đẩy.
 */
export function startSubmissionAlertLoop(options: {
  pool: pg.Pool;
  send: SendOutbound;
  webBaseUrl: string;
  intervalMs?: number;
  kumaPushUrl?: string;
  cfAccessClientId?: string;
  cfAccessClientSecret?: string;
}): StopSubmissionAlert {
  const intervalMs = options.intervalMs !== undefined && Number.isFinite(options.intervalMs) && options.intervalMs > 0
    ? options.intervalMs
    : SUBMISSION_ALERT_INTERVAL_MS;

  let inFlight = false;
  let current: Promise<void> = Promise.resolve();

  const tick = async (): Promise<void> => {
    inFlight = true;
    try {
      let result: SubmissionAlertTickResult;
      try {
        result = await runSubmissionAlertTick({ pool: options.pool, send: options.send, webBaseUrl: options.webBaseUrl });
      } catch {
        console.warn("[zalo-bot] submission_alert_tick_failed");
        return;
      }
      if (!options.kumaPushUrl) return;
      const healthy = result.outcome === "idle" || result.outcome === "notified";
      try {
        await pushKuma(options.kumaPushUrl, {
          status: healthy ? "up" : "down",
          msg: healthy ? "OK" : `SUBMISSION ALERT ${result.outcome}`,
          cfAccessClientId: options.cfAccessClientId,
          cfAccessClientSecret: options.cfAccessClientSecret,
        });
      } catch {
        console.warn("[zalo-bot] submission_alert_kuma_push_failed");
      }
    } finally {
      inFlight = false;
    }
  };

  const run = (): void => {
    if (inFlight) return;
    current = tick();
  };
  const handle = setInterval(run, intervalMs);
  handle.unref?.();
  run();

  return async () => {
    clearInterval(handle);
    await current;
  };
}
