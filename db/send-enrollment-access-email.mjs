import { createHash } from "node:crypto";
import process from "node:process";
import pg from "pg";

const args = process.argv.slice(2);
const cohortIndex = args.indexOf("--cohort");
const confirmIndex = args.indexOf("--confirm");
const cohortId = cohortIndex < 0 ? null : args[cohortIndex + 1];
const confirmation = confirmIndex < 0 ? null : args[confirmIndex + 1];
const knownArgs = new Set(["--cohort", "--confirm"]);
const hasUnexpectedArg = args.some((arg, index) => !knownArgs.has(arg) && args[index - 1] !== "--cohort" && args[index - 1] !== "--confirm");
if (
  cohortId === null
  || !/^\d+$/.test(cohortId)
  || (confirmation !== null && !/^[a-f0-9]{64}$/.test(confirmation))
  || args.includes("--send")
  || args.includes("--yes")
  || hasUnexpectedArg
) {
  throw new Error("Usage: DATABASE_URL=... node db/send-enrollment-access-email.mjs --cohort <id> [--confirm <sha256>]");
}
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required.");

function confirmationCode(cohortId, rows) {
  const canonicalRecipients = rows.map(({ enrollment_id, email }) => ({ enrollment_id, email }));
  return createHash("sha256").update(JSON.stringify({ cohort_id: cohortId, recipients: canonicalRecipients })).digest("hex");
}

/** UUID tất định, CHỈ làm source_event_id nội bộ cho sổ notification của lệnh gửi bù. */
function backfillSourceId(enrollmentId) {
  const hash = createHash("sha256").update(`enrollment-access-backfill:${enrollmentId}`).digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20, 32)}`;
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
try {
  const { rows } = await pool.query(
    `SELECT e.id::text AS enrollment_id, e.user_id, u.email, u.ho_ten, u.danh_xung, co.title AS course_title, c.title AS cohort_title,
            c.zalo_group_invite_url,
            COALESCE(json_agg(json_build_object('title', l.title, 'start_time', cs.session_date) ORDER BY cs.session_date)
              FILTER (WHERE cs.id IS NOT NULL), '[]'::json) AS sessions
       FROM lop_hoc.enrollments e
       JOIN he_thong.nguoi_dung u ON u.id = e.user_id
       JOIN lop_hoc.cohorts c ON c.id = e.cohort_id
       JOIN lop_hoc.courses co ON co.id = c.course_id
       LEFT JOIN lop_hoc.cohort_sessions cs ON cs.cohort_id = c.id
       LEFT JOIN lop_hoc.lessons l ON l.id = cs.lesson_id
      WHERE e.cohort_id = $1 AND e.status = 'active'
      GROUP BY e.id, e.user_id, u.email, u.ho_ten, u.danh_xung, co.title, c.title, c.zalo_group_invite_url
      ORDER BY e.id`,
    [cohortId],
  );
  const code = confirmationCode(cohortId, rows);
  console.table(rows);
  console.log(`Mã xác nhận danh sách hiện tại: ${code}`);
  if (confirmation === null) {
    console.log(`DRY RUN: ${rows.length} học viên; chưa tạo hàng đợi email và chưa gửi email.`);
  } else {
    if (confirmation !== code) throw new Error("Mã xác nhận không khớp danh sách hiện tại; không tạo hàng đợi email.");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      for (const row of rows) {
        const sourceEventId = backfillSourceId(row.enrollment_id);
        const dataJson = {
          cohortTitle: row.cohort_title,
          courseTitle: row.course_title,
          hoTen: row.ho_ten,
          danhXung: row.danh_xung,
          registeredEmail: row.email,
          sessions: row.sessions,
          zaloGroupInviteUrl: row.zalo_group_invite_url,
        };
        const inserted = await client.query(
          `INSERT INTO he_thong.notifications (user_id, target_type, source_event_id, type, title, body, data_json)
           VALUES ($1, 'user', $2, 'enrollment_access', 'Thông tin vào học', 'Thông tin vào học của anh/chị đã sẵn sàng.', $3::jsonb)
           ON CONFLICT (source_event_id, user_id) WHERE source_event_id IS NOT NULL AND user_id IS NOT NULL
           DO NOTHING
           RETURNING id`,
          [row.user_id, sourceEventId, JSON.stringify(dataJson)],
        );
        const notificationId = inserted.rows[0]?.id ?? (
          await client.query(
            "SELECT id FROM he_thong.notifications WHERE source_event_id = $1 AND user_id = $2",
            [sourceEventId, row.user_id],
          )
        ).rows[0]?.id;
        if (notificationId === undefined) throw new Error(`Không tìm được notification gửi bù cho enrollment ${row.enrollment_id}.`);
        await client.query(
          `INSERT INTO he_thong.notification_deliveries (notification_id, channel, dedupe_key, status)
           VALUES ($1, 'email', $2, 'pending')
           ON CONFLICT (dedupe_key) DO NOTHING`,
          [notificationId, `enrollment:${row.enrollment_id}:email`],
        );
      }
      await client.query("COMMIT");
      console.log(`Đã bảo đảm hàng đợi email cho ${rows.length} học viên. Worker sẽ thực hiện gửi email.`);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
} finally {
  await pool.end();
}
